import assert from "node:assert/strict";
import { NoSuchKey, S3ServiceException, type S3Client } from "@aws-sdk/client-s3";
import type { SQSEvent } from "aws-lambda";
import { z } from "zod";
import { ALL_COVERAGE_RULES_OFF, SaveAttemptIdSchema } from "@packages/domain/article";
import { type Article, initTransitionAndPersist } from "@packages/domain/article-aggregate";
import { UserIdSchema } from "@packages/domain/user";
import type { FinalizeArticle } from "@packages/finalize-article";
import { RecrawlContentExtractedEvent, RenderCrawlCommand, TierContentExtractedEvent } from "@packages/infra-components";
import { noopLogger } from "@packages/logger";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-aggregate";
import { initRecordingPublishEvent } from "@packages/test-fixtures/providers/events";
import { initInMemoryMeteredLegLedger } from "@packages/test-fixtures/providers/metered-leg-ledger";
import { candidateProvenance, initPutTierSource, type VerifiedTierSource } from "@packages/tier-source";
import { initReadTierSource } from "../providers/article-store/read-tier-source";
import { initRunMeteredLeg } from "./metered-leg/run-metered-leg";
import { initRenderCrawlHandler } from "./render-crawl/render-crawl-handler";
import type { RenderOutcome } from "./render-crawl/render-page.types";
import { initListAvailableTierSources } from "./select-content/list-available-tier-sources";
import { initSelectMostCompleteContent } from "./select-content/select-content";
import { labelForIndex } from "./select-content/select-content-prompt";
import { initSelectContentWork } from "./select-content/select-content-work";
import { SELECTION_SOURCE_POLICIES } from "./select-content/selection-source-policies";

const PAGE_URL = "https://pages.example.com/story";
const REDDIT_POST_URL = "https://www.reddit.com/r/books/comments/1abcde/what_are_you_reading/";
const NOW = new Date("2026-12-30T00:00:00.000Z");
const ATTEMPT = SaveAttemptIdSchema.parse("attempt-rejected-page");
const READER = UserIdSchema.parse("reader-1");
const VERDICT = "Only the shell of a page";
const REPLAYED_REFUSAL = "no readable article candidate: the content judge already settled this candidate set (none)";
const MAX_ROUNDS = 5;
const SHELL_HTML = "<noscript>Please turn on scripts to read this page</noscript><footer><p>About us. Contact the desk. Terms of use. Privacy notice. Careers. Advertise with the paper. Copyright of the example paper, all rights are reserved</p></footer>";
const LONGER_SHELL_HTML = `${SHELL_HTML}<p>The story could not be loaded.</p>`;
const ARTICLE_SENTENCE = "Listening well means giving the other person your whole attention.";
const ARTICLE_HTML = `<article>${`<p>${ARTICLE_SENTENCE}</p>`.repeat(20)}</article>`;
const COOKIE_NOTICE_HTML = `<article>${"<p>We and our partners store cookies on your device to measure visits and show advertising.</p>".repeat(20)}</article>`;
const COOKIE_WALL_PAGE_HTML = `<header><p>${ARTICLE_SENTENCE}</p></header>${COOKIE_NOTICE_HTML}`;
const UNPARSEABLE_HTML = "<div id=\"app\"></div>";
const PARSER_REFUSAL = "empty document";
const NAVIGATION = {
	requests: {
		proxiedRequestLimit: 40,
		continued: 1,
		continuedProxied: 0,
		continuedDirect: 1,
		continuedNavigations: 1,
		abortedByBudget: 0,
		abortedByType: 0,
		abortedBy: { type: 0, address: 0, budget: 0 },
		continuedByResourceType: { document: 1 },
	},
	resourceHosts: { initialSite: "pages.example.com", finalSite: "pages.example.com", buckets: [], overflowedRequests: 0 },
	botChecks: { met: 0, pressed: 0 },
};

const SELECTION_KIND_OF_EVENT = new Map([
	[TierContentExtractedEvent.detailType, "tier-content-extracted" as const],
	[RecrawlContentExtractedEvent.detailType, "recrawl-content-extracted" as const],
]);

const rendered = (html: string): RenderOutcome => ({ kind: "rendered", html, finalUrl: PAGE_URL, httpStatus: 200, ...NAVIGATION });
const noPage = (): RenderOutcome => ({ kind: "failed", detail: "net::ERR_CONNECTION_CLOSED", ...NAVIGATION });

const blockedPage = (httpStatus: number): RenderOutcome => ({ kind: "blocked", httpStatus, ...NAVIGATION });

const pendingRow: Article = {
	url: PAGE_URL,
	metadata: { title: "Story", siteName: "pages.example.com", excerpt: "", wordCount: 0 },
	freshness: { contentFetchedAt: "" },
	estimatedReadTime: 0,
	crawl: { kind: "pending", pendingSince: NOW.toISOString() },
	summary: { kind: "pending", pendingSince: NOW.toISOString() },
	summaryAutoHeal: { attempts: 0 },
};

const failedRowAfterOperatorStart = (url: string): Article => ({
	...pendingRow,
	url,
	summary: { kind: "failed", reason: { kind: "crawl-failed" } },
	operatorRecrawl: { attemptId: ATTEMPT, requestedAt: NOW.toISOString(), outcome: { kind: "pending" } },
});

const metadataOf = (html: string) => ({
	title: "Story",
	siteName: "pages.example.com",
	excerpt: "",
	wordCount: html.replace(/<[^>]+>/g, " ").trim().split(/\s+/).length,
	estimatedReadTime: 1,
});

const finalizeArticle: FinalizeArticle = async ({ html }) => {
	if (html === UNPARSEABLE_HTML) return { ok: false, reason: PARSER_REFUSAL };
	const parsed = /<article>.*<\/article>/s.exec(html)?.[0] ?? html;
	return { ok: true, article: { html: parsed, metadata: metadataOf(parsed) } };
};

const S3CommandSchema = z.object({ input: z.object({ Key: z.string(), Body: z.string().optional(), IfNoneMatch: z.string().optional() }) });

function contentBucket() {
	const objects = new Map<string, string>();
	const send = async (command: unknown) => {
		const { Key, Body, IfNoneMatch } = S3CommandSchema.parse(command).input;
		if (Body !== undefined) {
			if (IfNoneMatch === "*" && objects.has(Key)) throw new S3ServiceException({ name: "PreconditionFailed", $fault: "client", $metadata: { httpStatusCode: 412 }, message: "already exists" });
			objects.set(Key, Body);
			return {};
		}
		const body = objects.get(Key);
		if (body === undefined) throw new NoSuchKey({ $metadata: {}, message: "missing" });
		return { Body: { transformToString: async () => body } };
	};
	const client = { send } as unknown as Pick<S3Client, "send">;
	const { putTierSource } = initPutTierSource({ client, bucketName: "content" });
	const { readTierSource } = initReadTierSource({ client, bucketName: "content", logger: noopLogger });
	return { putTierSource, readTierSource };
}

function sqsEventOf(params: { messageId: string; detail: unknown }): SQSEvent {
	return {
		Records: [{
			messageId: params.messageId,
			receiptHandle: "receipt",
			body: JSON.stringify({ detail: params.detail }),
			attributes: { ApproximateReceiveCount: "1", SentTimestamp: "1620000000000", SenderId: "TESTID", ApproximateFirstReceiveTimestamp: "1620000000001" },
			messageAttributes: {},
			md5OfBody: "",
			eventSource: "aws:sqs",
			eventSourceARN: "arn:aws:sqs:ap-southeast-2:123456789:RenderCrawlCommand",
			awsRegion: "ap-southeast-2",
		}],
	};
}

async function runChain(params: {
	row: Article;
	extractedEvent: typeof TierContentExtractedEvent | typeof RecrawlContentExtractedEvent;
	directRender: RenderOutcome;
	chromeRender: RenderOutcome;
}) {
	const { url: pageUrl } = params.row;
	const memory = initInMemoryArticleStore();
	memory.seed(params.row);
	const { transitionAndPersist } = initTransitionAndPersist({ store: memory, dispatchEffect: async () => {}, logCrawlSettled: () => {}, now: () => NOW });
	const { putTierSource, readTierSource } = contentBucket();
	const { publishEvent, published } = initRecordingPublishEvent();
	const ledger = initInMemoryMeteredLegLedger({ isMeteredLegsDeferred: () => false, now: () => NOW });
	const committed: VerifiedTierSource[] = [];
	const navigations: string[] = [];
	const paidLegs: string[] = [];
	const judgedPages: string[][] = [];

	const selectContent = initSelectContentWork({
		coverageRuleModes: ALL_COVERAGE_RULES_OFF,
		readServedBody: async () => undefined,
		listAvailableTierSources: initListAvailableTierSources({ readTierSource }).listAvailableTierSources,
		selectMostCompleteContent: async (judged) => initSelectMostCompleteContent({
			logger: noopLogger,
			deepseekCallFailedLog: noopLogger,
			createChatCompletion: async () => {
				judgedPages.push(judged.candidates.map(({ html }) => html));
				const readability = judged.candidates.map(({ html }, index) => ({ candidate: labelForIndex(index), readable: html.includes(ARTICLE_SENTENCE) }));
				const winner = readability.find(({ readable }) => readable);
				const answer = winner === undefined ? { kind: "none", reason: VERDICT } : { kind: "winner", candidate: winner.candidate, reason: "The story" };
				return { choices: [{ message: { content: JSON.stringify({ ...answer, readability }) } }] };
			},
		}).selectMostCompleteContent(judged),
		runMeteredLeg: initRunMeteredLeg({ ...ledger, logger: noopLogger, now: () => NOW }),
		writeCanonicalContent: async ({ source }) => {
			committed.push(source);
			return { contentLocation: "s3://content/story.html", candidateId: source.metadata.id, tier: source.tier };
		},
		recordCrawlVersion: async () => {},
		loadArticle: memory.load,
		readCanonicalContent: async () => undefined,
		transitionAndPersist,
		resolveOriginalUrl: async (url) => url,
		verifyWrapperSource: async ({ articleUrl, sourceUrl }) => ({ originalUrl: articleUrl, sourceUrl }),
		fetchYouTubeVideoCard: async () => undefined,
		fetchRedditPostCard: async () => undefined,
		putTierSource,
		publishRenderCrawlCommand: (command) => publishEvent(RenderCrawlCommand, command),
		now: () => NOW,
		logger: noopLogger,
	});

	const render = initRenderCrawlHandler({
		resolveOriginalUrl: async (url) => url,
		prepareArticleIdentity: async (url) => ({ status: "resolved", url, originalUrl: url }),
		findAdoptedFetchUrl: async () => undefined,
		verifyWrapperSource: async ({ articleUrl, sourceUrl }) => ({ originalUrl: articleUrl, sourceUrl }),
		crawlArticle: async () => { throw new Error("the render worker fetches no archive capture here"); },
		proxiedCrawlArticle: async () => { throw new Error("no paid fetch may run"); },
		finalizeArticle,
		putTierSource,
		updateFetchTimestamp: async () => {},
		transitionAndPersist,
		markCrawlStage: async () => {},
		stagePdf: async () => { throw new Error("the page is not a PDF"); },
		consumeRenderCrawlBudget: async () => ({ allowed: true, consumed: true }),
		claimMeteredLeg: async (claim) => {
			const answer = await ledger.claimMeteredLeg(claim);
			if (answer.kind === "granted") paidLegs.push(claim.leg);
			return answer;
		},
		settleMeteredLeg: ledger.settleMeteredLeg,
		releaseMeteredLeg: ledger.releaseMeteredLeg,
		adoptCanonicalIdentity: async () => {},
		publishEvent,
		renderPage: async ({ egress }) => {
			navigations.push(egress.kind);
			return params.directRender;
		},
		renderInChrome: async ({ egress }) => {
			navigations.push(`chrome-${egress.kind}`);
			return params.chromeRender;
		},
		residentialEgress: () => ({ kind: "residential", proxy: { server: "http://residential.example-egress.test:1", username: "u", password: "p" } }),
		webUnlockerEgress: { kind: "web-unlocker", proxy: { server: "http://unlocker.example-egress.test:1", username: "u", password: "p" } },
		reportProxiedRenderAttempt: () => {},
		now: () => NOW,
		logger: noopLogger,
		logParseError: () => {},
		logCrawlOutcome: () => {},
		readTierSnapshot: async () => ({ tier0Status: "not_attempted", tier1Status: "not_attempted", pickedTier: "none" }),
	});

	const shell = await putTierSource({
		url: pageUrl,
		tier: "tier-1",
		html: SHELL_HTML,
		metadata: candidateProvenance({
			metadata: metadataOf(SHELL_HTML), html: SHELL_HTML, evaluationHtml: SHELL_HTML, attemptId: ATTEMPT, originalUrl: pageUrl, sourceUrl: pageUrl, kind: "live", fetchedAt: NOW.toISOString(), httpStatus: 200,
		}),
	});
	await publishEvent(params.extractedEvent, { url: pageUrl, userId: READER, saveAttemptId: ATTEMPT, candidates: [{ tier: "tier-1", id: shell.id }], liveAttempt: { outcome: "body" }, extractedAt: NOW.toISOString() });

	let delivered = 0;
	for (let round = 0; delivered < published.length; round += 1) {
		assert(round < MAX_ROUNDS, `the chain still publishes after ${MAX_ROUNDS} rounds: ${published.map(({ detailType }) => detailType).join(", ")}`);
		const batch = published.slice(delivered);
		for (const { detailType, detail } of batch) {
			delivered += 1;
			const messageId = `message-${delivered}`;
			const selectionKind = SELECTION_KIND_OF_EVENT.get(detailType);
			if (selectionKind !== undefined) {
				await selectContent({ ...SELECTION_SOURCE_POLICIES[selectionKind].toRequest(detail, messageId), claimId: messageId, remainingTimeMs: () => 300_000 });
			} else if (detailType === RenderCrawlCommand.detailType) {
				const response = await render(sqsEventOf({ messageId, detail }), { ...buildLambdaContext(), getRemainingTimeInMillis: () => 900_000 }, () => {});
				assert.deepEqual(response, { batchItemFailures: [] });
			}
		}
	}

	const row = await memory.load(pageUrl);
	assert(row, "the row is still stored");
	const renderCommands = published.filter(({ detailType }) => detailType === RenderCrawlCommand.detailType).map(({ detail }) => RenderCrawlCommand.detailSchema.parse(detail));
	return { row, committed, navigations, paidLegs, judgedPages, shell: { id: shell.id, tier: "tier-1" }, renderCommands, publishedTypes: published.map(({ detailType }) => detailType) };
}

const saveForTheFirstTime = (renders: { directRender: RenderOutcome; chromeRender: RenderOutcome }) =>
	runChain({ row: pendingRow, extractedEvent: TierContentExtractedEvent, ...renders });

const recrawlFailedRow = (params: { url: string; directRender: RenderOutcome; chromeRender: RenderOutcome }) =>
	runChain({ row: failedRowAfterOperatorStart(params.url), extractedEvent: RecrawlContentExtractedEvent, directRender: params.directRender, chromeRender: params.chromeRender });

function assertOneFreeRender(chain: Awaited<ReturnType<typeof runChain>>, trigger: "save" | "recrawl" = "save") {
	assert.deepEqual(chain.renderCommands.map((command) => ({ unsupportedReason: command.unsupportedReason, saveAttemptId: command.saveAttemptId, trigger: command.trigger, candidates: command.candidates })), [{ unsupportedReason: "judged-unreadable", saveAttemptId: ATTEMPT, trigger, candidates: [chain.shell] }]);
	assert.deepEqual(chain.paidLegs, []);
}

describe("a page the judge rejects gets one free render", () => {
	it("publishes the article that the direct render opened", async () => {
		const chain = await saveForTheFirstTime({ directRender: rendered(ARTICLE_HTML), chromeRender: noPage() });

		assertOneFreeRender(chain);
		assert.deepEqual(chain.navigations, ["direct"]);
		assert.deepEqual(chain.row.crawl, { kind: "ready" });
		assert.deepEqual(chain.committed.map(({ html, metadata }) => ({ html, renderedThrough: metadata.renderedThrough })), [{ html: ARTICLE_HTML, renderedThrough: "direct-egress" }]);
		assert.equal(chain.row.contentSelection?.candidateId, chain.committed[0]?.metadata.id);
	});

	it("fails the save when neither free browser opens the page", async () => {
		const chain = await saveForTheFirstTime({ directRender: noPage(), chromeRender: noPage() });

		assertOneFreeRender(chain);
		assert.deepEqual(chain.navigations, ["direct", "chrome-direct"]);
		assert.deepEqual(chain.committed, []);
		assert.deepEqual(chain.row.crawl, { kind: "failed", reason: { kind: "parse-error", detail: REPLAYED_REFUSAL } });
		assert.notEqual(chain.row.summary.kind, "pending");
		assert.equal(chain.judgedPages.length, 1);
	});

	it("fails the save when the parser refuses what the direct render returns", async () => {
		const chain = await saveForTheFirstTime({ directRender: rendered(UNPARSEABLE_HTML), chromeRender: noPage() });

		assertOneFreeRender(chain);
		assert.deepEqual(chain.committed, []);
		assert(chain.row.crawl.kind === "failed");
		assert.equal(chain.row.crawl.reason.kind, "parse-error");
		assert.notEqual(chain.row.summary.kind, "pending");
	});

	it("fails the save when the article parsed from the direct render is only a cookie notice", async () => {
		const chain = await saveForTheFirstTime({ directRender: rendered(COOKIE_WALL_PAGE_HTML), chromeRender: noPage() });

		assert(metadataOf(COOKIE_NOTICE_HTML).wordCount > 100);
		assert.deepEqual(chain.row.crawl, { kind: "failed", reason: { kind: "parse-error", detail: `no readable article candidate after render (direct-egress): ${VERDICT}` } });
		assert.deepEqual(chain.navigations, ["direct"]);
		assert.deepEqual(chain.judgedPages, [[SHELL_HTML], [SHELL_HTML, COOKIE_NOTICE_HTML]]);
		assert.deepEqual(chain.committed, []);
		assert.notEqual(chain.row.summary.kind, "pending");
		assertOneFreeRender(chain);
	});

	it("fails the save as unreadable when the direct render returns the same shell", async () => {
		const chain = await saveForTheFirstTime({ directRender: rendered(SHELL_HTML), chromeRender: noPage() });

		assertOneFreeRender(chain);
		assert.deepEqual(chain.navigations, ["direct"]);
		assert.deepEqual(chain.committed, []);
		assert(chain.row.crawl.kind === "failed");
		assert(chain.row.crawl.reason.kind === "parse-error");
		assert.equal(chain.row.crawl.reason.detail, REPLAYED_REFUSAL);
	});

	it("fails the save as unreadable after the render when the direct render returns a slightly longer shell", async () => {
		const chain = await saveForTheFirstTime({ directRender: rendered(LONGER_SHELL_HTML), chromeRender: noPage() });

		assertOneFreeRender(chain);
		assert.deepEqual(chain.navigations, ["direct"]);
		assert.deepEqual(chain.committed, []);
		assert(chain.row.crawl.kind === "failed");
		assert(chain.row.crawl.reason.kind === "parse-error");
		assert.match(chain.row.crawl.reason.detail, /after render \(direct-egress\)/);
	});

	it("asks for no second render when a blocked Reddit recrawl lists the rejected page again", async () => {
		const chain = await recrawlFailedRow({ url: REDDIT_POST_URL, directRender: blockedPage(403), chromeRender: noPage() });

		assertOneFreeRender(chain, "recrawl");
		assert.deepEqual(chain.publishedTypes, [RecrawlContentExtractedEvent.detailType, RenderCrawlCommand.detailType, RecrawlContentExtractedEvent.detailType]);
		assert.deepEqual(chain.committed, []);
		assert(chain.row.crawl.kind === "failed");
		assert.deepEqual(chain.row.crawl.reason, { kind: "parse-error", detail: REPLAYED_REFUSAL });
		assert.deepEqual(chain.row.operatorRecrawl?.outcome, { kind: "failed", reason: chain.row.crawl.reason, settledAt: NOW.toISOString() });
	});

	it("publishes the article that the direct render opened on a recrawl of a failed article", async () => {
		const chain = await recrawlFailedRow({ url: PAGE_URL, directRender: rendered(ARTICLE_HTML), chromeRender: noPage() });

		assertOneFreeRender(chain, "recrawl");
		assert.deepEqual(chain.navigations, ["direct"]);
		assert.deepEqual(chain.row.crawl, { kind: "ready" });
		assert.deepEqual(chain.committed.map(({ html, metadata }) => ({ html, renderedThrough: metadata.renderedThrough })), [{ html: ARTICLE_HTML, renderedThrough: "direct-egress" }]);
		assert.equal(chain.row.contentSelection?.candidateId, chain.committed[0]?.metadata.id);
		assert.deepEqual(chain.row.operatorRecrawl?.outcome, { kind: "replaced", settledAt: NOW.toISOString() });
	});

	it("fails the recrawl of a failed article when neither free browser opens the page", async () => {
		const chain = await recrawlFailedRow({ url: PAGE_URL, directRender: noPage(), chromeRender: noPage() });

		assertOneFreeRender(chain, "recrawl");
		assert.deepEqual(chain.navigations, ["direct", "chrome-direct"]);
		assert.deepEqual(chain.committed, []);
		assert(chain.row.crawl.kind === "failed");
		assert.deepEqual(chain.row.crawl.reason, { kind: "parse-error", detail: REPLAYED_REFUSAL });
		assert.deepEqual(chain.row.operatorRecrawl?.outcome, { kind: "failed", reason: chain.row.crawl.reason, settledAt: NOW.toISOString() });
	});
});
