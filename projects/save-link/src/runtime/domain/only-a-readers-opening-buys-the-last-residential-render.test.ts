import assert from "node:assert/strict";
import { ANONYMOUS_VIEWER, GENERATED_CONTENT_OUTSIDE_A_REQUEST, type SaveAttemptId, SaveAttemptIdSchema } from "@packages/domain/article";
import type { Article } from "@packages/domain/article-aggregate";
import { RenderCrawlCommand, SimpleCrawlUnsupportedEvent } from "@packages/infra-components";
import type { PublishEvent } from "@packages/infra-components/runtime";
import { noopLogger } from "@packages/logger";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { initInMemoryArticleCrawl, initInMemoryClaimResolutionOnView } from "@packages/test-fixtures/providers/article-crawl";
import { initInMemoryGeneratedSummary } from "@packages/test-fixtures/providers/article-summary";
import { initInMemoryMeteredLegLedger } from "@packages/test-fixtures/providers/metered-leg-ledger";
import { buildSqsEvent } from "@packages/test-fixtures/sqs";
import { initEmitSimpleCrawlUnsupported } from "../dep-bundles/events";
import { initRenderCrawlHandler } from "./render-crawl/render-crawl-handler";
import type { BrowserEgress, RenderOutcome } from "./render-crawl/render-page.types";
import { initResolveArticleOnViewHandler } from "./resolve-on-view/resolve-article-on-view-handler";
import { initRunCrawlFromTier1 } from "./save-link/run-crawl-from-tier1";
import { initSimpleCrawlUnsupportedPolicyHandler } from "./simple-crawl-unsupported-policy/simple-crawl-unsupported-policy-handler";

const ARTICLE = "https://publisher.example/refuses-every-datacentre";
const NOW = new Date("2026-12-25T00:00:00.000Z");
const EVIDENCE = {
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
	resourceHosts: { initialSite: "publisher.example", finalSite: "publisher.example", buckets: [], overflowedRequests: 0 },
	botChecks: { met: 0, pressed: 0 },
};
const PENDING_ROW: Article = {
	url: ARTICLE,
	metadata: { title: "Title", siteName: "publisher.example", excerpt: "x", wordCount: 10 },
	freshness: { contentFetchedAt: NOW.toISOString() },
	estimatedReadTime: 1,
	crawl: { kind: "pending", pendingSince: NOW.toISOString() },
	summary: { kind: "pending", pendingSince: NOW.toISOString() },
	summaryAutoHeal: { attempts: 0 },
};

const attempt = (id: string) => SaveAttemptIdSchema.parse(id);

function pipeline(answers: { residential: "readable" | "refused" }) {
	const crawl = initInMemoryArticleCrawl({ now: () => NOW });
	const summary = initInMemoryGeneratedSummary({ findItemOwner: async () => undefined });
	const claimResolutionOnView = initInMemoryClaimResolutionOnView({ crawl, summary, findItemOwner: async () => undefined, now: () => NOW });
	const navigations: string[] = [];
	let delivered = 0;

	const renderIn = (browser: "headless" | "chrome") => async ({ egress }: { egress: BrowserEgress }): Promise<RenderOutcome> => {
		navigations.push(`${browser} ${egress.kind}`);
		return egress.kind === "residential" && answers.residential === "readable"
			? { kind: "rendered", html: "<article>Readable</article>", finalUrl: ARTICLE, httpStatus: 200, ...EVIDENCE }
			: { kind: "blocked", httpStatus: 403, ...EVIDENCE };
	};

	const deliver = async (handler: ReturnType<typeof initRenderCrawlHandler>, detail: unknown) => {
		delivered += 1;
		const response = await handler(
			buildSqsEvent([{ messageId: `message-${delivered}`, body: JSON.stringify({ detail }) }]),
			{ ...buildLambdaContext(), getRemainingTimeInMillis: () => 900_000 },
			() => {},
		);
		assert.deepEqual(response, { batchItemFailures: [] });
	};
	const publishEvent: PublishEvent = async (event, detail) => {
		const parsed = event.detailSchema.parse(detail);
		if (event.detailType === SimpleCrawlUnsupportedEvent.detailType) await deliver(policy, parsed);
		if (event.detailType === RenderCrawlCommand.detailType) await deliver(render, parsed);
	};

	const shared = {
		putTierSource: async <T>({ metadata }: { metadata: T }) => metadata,
		updateFetchTimestamp: async () => {},
		transitionAndPersist: async () => {},
		markCrawlStage: async () => {},
		adoptCanonicalIdentity: async () => {},
		isSiteRuleUrl: () => false,
		publishEvent,
		now: () => NOW,
		logger: noopLogger,
		logParseError: () => {},
		logCrawlOutcome: () => {},
		readTierSnapshot: async () => ({ tier0Status: "not_attempted" as const, tier1Status: "not_attempted" as const, pickedTier: "none" as const }),
		resolveOriginalUrl: async (url: string) => url,
		stagePdf: async () => assert.fail("no route here stages a PDF"),
		verifyWrapperSource: async ({ articleUrl, sourceUrl }: { articleUrl: string; sourceUrl: string }) => ({ originalUrl: articleUrl, sourceUrl }),
	};
	const policy = initSimpleCrawlUnsupportedPolicyHandler({ publishEvent, logger: noopLogger });
	const render = initRenderCrawlHandler({
		...shared,
		prepareArticleIdentity: async (url) => ({ status: "resolved", url, originalUrl: url }),
		findAdoptedFetchUrl: async () => undefined,
		crawlArticle: async () => ({ status: "failed", decision: undefined }),
		proxiedCrawlArticle: async () => ({ status: "blocked", httpStatus: 403 }),
		finalizeArticle: async () => ({
			ok: true,
			article: { html: "<p>Readable</p>", metadata: { title: "Title", siteName: "publisher.example", excerpt: "Readable", wordCount: 120, estimatedReadTime: 1 } },
		}),
		consumeRenderCrawlBudget: async () => ({ allowed: true, consumed: true }),
		...initInMemoryMeteredLegLedger({ isMeteredLegsDeferred: crawl.isMeteredLegsDeferred, readerOpenedAttemptId: crawl.readerOpenedAttemptId, now: () => NOW }),
		renderPage: renderIn("headless"),
		renderInChrome: renderIn("chrome"),
		residentialEgress: () => ({ kind: "residential", proxy: { server: "http://residential.example-egress.test:1", username: "u", password: "p" } }),
		webUnlockerEgress: { kind: "web-unlocker", proxy: { server: "http://unlocker.example-egress.test:1", username: "u", password: "p" } },
		reportProxiedRenderAttempt: () => {},
	});
	const runCrawlFromTier1 = initRunCrawlFromTier1({
		...shared,
		crawlAndFinalizeArticle: async () => ({ status: "blocked", httpStatus: 403 }),
		emitSimpleCrawlUnsupported: initEmitSimpleCrawlUnsupported({ publishEvent }),
		findContentSourceUrl: async () => undefined,
		logPrefix: "[test]",
	});
	const resolveOnView = initResolveArticleOnViewHandler({ ...shared, loadArticle: async () => PENDING_ROW, runCrawlFromTier1 });

	const navigationsOf = async (crawling: Promise<unknown>) => {
		navigations.length = 0;
		await crawling;
		return [...navigations];
	};
	const crawlFromTier1 = (recrawl: boolean) => (saveAttemptId: SaveAttemptId) =>
		navigationsOf(runCrawlFromTier1({ url: ARTICLE, saveAttemptId, recrawl, sourceOriginalUrl: undefined, userId: undefined }));
	const resolve = (surface: "reader" | "queue-digest") => async (saveAttemptId: SaveAttemptId) => {
		await crawl.markCrawlFailed({ url: ARTICLE, reason: "blocked" });
		await claimResolutionOnView({
			url: ARTICLE,
			axes: "crawl-and-summary",
			viewer: ANONYMOUS_VIEWER,
			generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
			readerOpenedAttemptId: surface === "reader" ? saveAttemptId : undefined,
		});
		return navigationsOf(deliver(resolveOnView, { url: ARTICLE, saveAttemptId, axes: "crawl-and-summary", surface }));
	};

	return {
		save: crawlFromTier1(false),
		recrawl: crawlFromTier1(true),
		refresh: (saveAttemptId: SaveAttemptId) => navigationsOf(publishEvent(SimpleCrawlUnsupportedEvent, { url: ARTICLE, saveAttemptId, trigger: "refresh", unsupportedReason: "blocked" })),
		readerOpens: resolve("reader"),
		digest: resolve("queue-digest"),
	};
}

const EVERY_OTHER_LEG = ["headless direct", "headless web-unlocker", "chrome direct"];

describe("the last residential render", () => {
	it("runs in the crawl a reader's opening started, once every other leg was refused", async () => {
		const { readerOpens } = pipeline({ residential: "readable" });

		assert.deepEqual(await readerOpens(attempt("reader-opens")), [...EVERY_OTHER_LEG, "chrome residential"]);
	});

	it.each(["save", "recrawl", "refresh", "digest"] as const)("never runs in the crawl a first %s started", async (starter) => {
		const starts = pipeline({ residential: "readable" });

		assert.deepEqual(await starts[starter](attempt("first")), EVERY_OTHER_LEG);
	});

	it.each(["save", "recrawl", "refresh"] as const)("never runs in a later %s of an article a reader opened", async (starter) => {
		const starts = pipeline({ residential: "refused" });
		assert.deepEqual(await starts.readerOpens(attempt("reader-opens")), [...EVERY_OTHER_LEG, "chrome residential"]);

		assert.deepEqual(await starts[starter](attempt("later")), EVERY_OTHER_LEG);
	});
});
