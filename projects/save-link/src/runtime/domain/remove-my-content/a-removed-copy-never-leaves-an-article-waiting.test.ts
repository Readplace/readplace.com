import assert from "node:assert/strict";
import type { SQSEvent } from "aws-lambda";
import type { CreateDeepseekChatCompletion } from "@packages/ai-message";
import {
	ALL_COVERAGE_RULES_OFF,
	type CandidateId,
	type CaptureTrigger,
	GENERATED_CONTENT_OUTSIDE_A_REQUEST,
	type SaveAttemptId,
	SaveAttemptIdSchema,
	type Viewer,
	articleDestinationUrl,
	articleDisplayMetadata,
	calculateReadTime,
	shownSummary,
	stubMetadataFor,
	viewerFor,
} from "@packages/domain/article";
import { type Article, initTransitionAndPersist } from "@packages/domain/article-aggregate";
import { UserIdSchema } from "@packages/domain/user";
import type { CrawlAndFinalizeArticle } from "@packages/finalize-article";
import { RecrawlLinkInitiatedEvent, ReselectAfterRemovalEvent } from "@packages/infra-components";
import { noopLogger } from "@packages/logger";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-aggregate";
import { initRecordingPublishEvent } from "@packages/test-fixtures/providers/events";
import { initInMemoryMeteredLegLedger } from "@packages/test-fixtures/providers/metered-leg-ledger";
import { type VerifiedTierSource, candidateProvenance } from "@packages/tier-source";
import { initRecrawlLinkInitiatedDlqHandler } from "../crawl-article-state/recrawl-link-initiated-dlq-handler";
import { computeCanonicalContentHash } from "../generate-summary/compute-canonical-content-hash";
import { initRunMeteredLeg } from "../metered-leg/run-metered-leg";
import { initRecrawlLinkInitiatedHandler } from "../save-link/recrawl-link-initiated-handler";
import { SELECT_CONTENT_MAX_RECEIVE_COUNT } from "../select-content/max-receive-count";
import { initRecrawlContentExtractedHandler } from "../select-content/recrawl-content-extracted-handler";
import { initRefreshContentExtractedHandler } from "../select-content/refresh-content-extracted-handler";
import { initSelectMostCompleteContent } from "../select-content/select-content";
import { labelForIndex } from "../select-content/select-content-prompt";
import { initSelectMostCompleteContentHandler } from "../select-content/select-most-complete-content-handler";
import { initRemoveMyContentCommandHandler } from "./remove-my-content-command-handler";
import { initReselectAfterRemovalHandler } from "./reselect-after-removal-handler";

const URL_SAVED = "https://example.com/article";
const HOSTNAME = "example.com";
const READER = UserIdSchema.parse("reader-1");
const CO_SAVER = UserIdSchema.parse("reader-2");
const EARLIER_SAVE = SaveAttemptIdSchema.parse("earlier-save");
const LATER_WORK = SaveAttemptIdSchema.parse("later-work");
const COPIED_AT = "2026-12-01T00:00:00.000Z";
const REMOVED_AT = "2026-12-27T00:00:00.000Z";
const NOW = new Date("2026-12-27T00:00:01.000Z");

function candidate(params: { tier: "tier-0" | "tier-1"; attemptId: SaveAttemptId; title: string; html: string; wordCount: number; httpStatus?: number; captureTrigger?: CaptureTrigger }): VerifiedTierSource {
	return {
		tier: params.tier, html: params.html, evaluationHtml: params.html,
		metadata: candidateProvenance({
			metadata: { title: params.title, siteName: HOSTNAME, excerpt: `Extract of ${params.title}`, wordCount: params.wordCount, estimatedReadTime: 1 },
			html: params.html, evaluationHtml: params.html, attemptId: params.attemptId, originalUrl: URL_SAVED, sourceUrl: URL_SAVED,
			kind: params.tier === "tier-0" ? "extension" : "live", fetchedAt: params.attemptId === EARLIER_SAVE ? COPIED_AT : NOW.toISOString(), httpStatus: params.httpStatus, captureTrigger: params.captureTrigger,
		}),
	};
}

const removedCopy = candidate({ tier: "tier-0", attemptId: EARLIER_SAVE, title: "The copy", html: "<article><p>The page as the reader's browser copied it.</p></article>", wordCount: 900 });
const publicPage = candidate({ tier: "tier-1", attemptId: LATER_WORK, title: "The public page", html: `<article><p>${"public words ".repeat(600)}</p></article>`, wordCount: 1200, httpStatus: 200 });
const survivingPage = candidate({ tier: "tier-1", attemptId: EARLIER_SAVE, title: "A short page", html: "<article><p>A short public page.</p></article>", wordCount: 4, httpStatus: 200 });
const blockedPage = candidate({ tier: "tier-1", attemptId: LATER_WORK, title: "A bot check", html: "<p>Verify you are human</p>", wordCount: 4, httpStatus: 403 });
const laterCapture = (captureTrigger: CaptureTrigger) => candidate({ tier: "tier-0", attemptId: LATER_WORK, title: "The second copy", html: "<article><p>The page as the reader's browser copied it again.</p></article>", wordCount: 10, captureTrigger });

const SHOWING_THE_COPY: Article = {
	url: URL_SAVED,
	metadata: { title: "The copy", siteName: "Example", excerpt: "Extract of the copy", wordCount: 900, imageUrl: "https://cdn.example.com/copy.jpg", publishedOn: "2026-11-30" },
	freshness: { contentFetchedAt: COPIED_AT, canonicalContentHash: computeCanonicalContentHash(removedCopy.html) },
	estimatedReadTime: 4,
	crawl: { kind: "ready" },
	summary: { kind: "ready", summary: "Summary of the copy", excerpt: "Short summary of the copy", sourceContentHash: computeCanonicalContentHash(removedCopy.html) },
	summaryAutoHeal: { attempts: 0 },
};

type Row = { row: string; published: Article; authoredIds: CandidateId[] };

const ROWS: Row[] = [
	{ row: "a row that names the copy it shows", published: { ...SHOWING_THE_COPY, contentSelection: { revision: 3, candidateId: removedCopy.metadata.id, tier: "tier-0", contentLocation: "s3://content/copy.html" } }, authoredIds: [removedCopy.metadata.id] },
	{ row: "an older row that names no copy", published: { ...SHOWING_THE_COPY, contentSelection: { tier: "tier-0" } }, authoredIds: [] },
];

const FIRST_SAVE_DISPLAY = { ...stubMetadataFor(HOSTNAME), wordCount: 0 };

function sqsEvent(params: { detail: unknown; receiveCount?: number }): SQSEvent {
	return {
		Records: [{
			messageId: "message-0", receiptHandle: "receipt", body: JSON.stringify({ time: REMOVED_AT, detail: params.detail }),
			attributes: { ApproximateReceiveCount: String(params.receiveCount ?? 1), SentTimestamp: "1", SenderId: "sender", ApproximateFirstReceiveTimestamp: "1" },
			messageAttributes: {}, md5OfBody: "", eventSource: "aws:sqs", eventSourceARN: "arn:aws:sqs:ap-southeast-2:123:test", awsRegion: "ap-southeast-2",
		}],
	};
}

function unexpected(name: string) {
	return async () => { throw new Error(`${name} invoked unexpectedly`); };
}

function createWorld(params: { row: Row; remaining?: readonly VerifiedTierSource[]; failedPublishes?: number }) {
	const store = initInMemoryArticleStore();
	store.seed(params.row.published);
	const { transitionAndPersist } = initTransitionAndPersist({ store, dispatchEffect: async () => {}, logCrawlSettled: () => {}, now: () => NOW });
	const { publishEvent, published } = initRecordingPublishEvent();
	let publishesToFail = params.failedPublishes ?? 0;
	const { url } = params.row.published;
	const load = async (): Promise<Article> => {
		const row = await store.load(url);
		assert(row, "the seeded article must still have its row");
		return row;
	};
	const handleRemoval = initRemoveMyContentCommandHandler({
		resolveAuthoredContentKeys: async () => ({ objectKeys: [], manifestKeys: [], candidateIds: params.row.authoredIds, pruneMinuteIds: [] }),
		revokeContentCandidates: async ({ candidateIds }) => {
			if (candidateIds.length === 0) return;
			const row = await load();
			store.seed({ ...row, contentSelection: { ...row.contentSelection, revision: (row.contentSelection?.revision ?? 0) + 1, revokedCandidateIds: candidateIds } });
		},
		loadArticle: store.load,
		saveArticle: store.save,
		deleteContentObjects: async () => {},
		clearSearchWords: async () => {},
		pruneCrawlVersions: async () => {},
		listAvailableTierSources: async () => [...(params.remaining ?? [])],
		countSaversByUrl: async () => 1,
		purgeArticleContent: unexpected("purgeArticleContent"),
		tombstoneArticle: unexpected("tombstoneArticle"),
		publishEvent: async (event, detail) => {
			if (publishesToFail > 0) {
				publishesToFail -= 1;
				throw new Error("the event bus is unavailable");
			}
			await publishEvent(event, detail);
		},
		now: () => NOW,
		logger: noopLogger,
	});
	const deliverRemoval = () => handleRemoval(sqsEvent({ detail: { url, userId: READER, versionMinuteId: "2026-12-01T00:00Z" } }), buildLambdaContext(), () => {});
	const removeCopy = async (): Promise<{ detailType: string; detail: unknown }> => {
		const alreadyPublished = published.length;
		assert.deepEqual(await deliverRemoval(), { batchItemFailures: [] });
		const [asked, ...others] = published.slice(alreadyPublished);
		assert(asked, "a removal must ask for the article again");
		assert.deepEqual(others, []);
		return asked;
	};
	return { store, load, transitionAndPersist, deliverRemoval, removeCopy };
}

type World = ReturnType<typeof createWorld>;

async function recrawl(world: World, params: { asked: { detailType: string; detail: unknown }; crawlAndFinalizeArticle: CrawlAndFinalizeArticle }) {
	assert.equal(params.asked.detailType, RecrawlLinkInitiatedEvent.detailType);
	const handler = initRecrawlLinkInitiatedHandler({
		verifyWrapperSource: async ({ articleUrl, sourceUrl }) => ({ originalUrl: articleUrl, sourceUrl }),
		prepareArticleIdentity: async (url) => ({ status: "resolved", url, originalUrl: url }),
		resolveOriginalUrl: async (url) => url,
		crawlAndFinalizeArticle: params.crawlAndFinalizeArticle,
		emitSimpleCrawlUnsupported: unexpected("emitSimpleCrawlUnsupported"),
		stagePdf: unexpected("stagePdf"),
		putTierSource: unexpected("putTierSource"),
		updateFetchTimestamp: async () => {},
		transitionAndPersist: world.transitionAndPersist,
		markCrawlStage: async () => {},
		adoptCanonicalIdentity: async () => {},
		isSiteRuleUrl: () => false,
		publishEvent: initRecordingPublishEvent().publishEvent,
		now: () => NOW,
		logger: noopLogger,
		logParseError: () => {},
		logCrawlOutcome: () => {},
		readTierSnapshot: async () => ({ tier0Status: "not_attempted", tier1Status: "not_attempted", pickedTier: "none" }),
		findContentSourceUrl: async () => undefined,
	});
	assert.deepEqual(await handler(sqsEvent({ detail: params.asked.detail }), buildLambdaContext(), () => {}), { batchItemFailures: [] });
}

function selectionDependencies(world: World, params: { sources: readonly VerifiedTierSource[]; createChatCompletion: CreateDeepseekChatCompletion }): Parameters<typeof initSelectMostCompleteContentHandler>[0] {
	return {
		readServedBody: async () => undefined,
		coverageRuleModes: ALL_COVERAGE_RULES_OFF,
		listAvailableTierSources: async () => [...params.sources],
		selectMostCompleteContent: initSelectMostCompleteContent({ logger: noopLogger, deepseekCallFailedLog: noopLogger, createChatCompletion: params.createChatCompletion }).selectMostCompleteContent,
		runMeteredLeg: initRunMeteredLeg({ ...initInMemoryMeteredLegLedger({ isMeteredLegsDeferred: () => false, now: () => NOW }), logger: noopLogger, now: () => NOW }),
		writeCanonicalContent: async ({ source }) => ({ contentLocation: "s3://content/next.html", candidateId: source.metadata.id, tier: source.tier }),
		recordCrawlVersion: async () => {},
		readCanonicalContent: async () => undefined,
		loadArticle: world.store.load,
		transitionAndPersist: world.transitionAndPersist,
		resolveOriginalUrl: async () => URL_SAVED,
		verifyWrapperSource: async ({ sourceUrl }) => ({ originalUrl: URL_SAVED, sourceUrl }),
		publishRenderCrawlCommand: async () => { throw new Error("these cases must never hand a save to the render tier"); },
		fetchRedditPostCard: async () => undefined,
		fetchYouTubeVideoCard: async () => undefined,
		putTierSource: async ({ metadata }) => metadata,
		now: () => NOW,
		logger: noopLogger,
		deepseekCallFailedLog: noopLogger,
	};
}

function judgeFindingNothingReadable(sources: readonly VerifiedTierSource[]) {
	return jest.fn<ReturnType<CreateDeepseekChatCompletion>, Parameters<CreateDeepseekChatCompletion>>(async () => ({
		choices: [{ message: { content: JSON.stringify({ kind: "none", reason: "Nothing readable", readability: sources.map((_source, index) => ({ candidate: labelForIndex(index), readable: false })) }) } }],
	}));
}

async function captureAgain(world: World, params: { fresh: readonly VerifiedTierSource[]; createChatCompletion: CreateDeepseekChatCompletion }) {
	const handler = initSelectMostCompleteContentHandler(selectionDependencies(world, { sources: params.fresh, createChatCompletion: params.createChatCompletion }));
	const detail = { url: URL_SAVED, saveAttemptId: LATER_WORK, userId: READER, candidates: params.fresh.map((source) => ({ id: source.metadata.id, tier: source.tier })) };
	assert.deepEqual(await handler(sqsEvent({ detail }), buildLambdaContext(), () => {}), { batchItemFailures: [] });
}

const answersNotFound: CrawlAndFinalizeArticle = async () => ({ status: "not-found", httpStatus: 404 });
const failsToFetch: CrawlAndFinalizeArticle = async () => ({ status: "failed", decision: undefined, reason: "crawl-failed" });
const findsNoSuchHost: CrawlAndFinalizeArticle = async () => ({ status: "failed", decision: undefined, reason: "crawl-failed", failure: { kind: "origin-unreachable", code: "ENOTFOUND" } });

function shownTo(viewer: Viewer, row: Article) {
	const stored = { url: row.url, viewer, ownerUserId: undefined };
	const { imageUrl, publishedOn, ...metadata } = row.metadata;
	const summary = row.summary.kind === "ready"
		? { status: "ready", summary: row.summary.summary, excerpt: row.summary.excerpt } as const
		: row.summary.kind === "failed"
		? { status: "failed", reason: row.summary.reason.kind } as const
		: { status: row.summary.kind } as const;
	return {
		display: articleDisplayMetadata({ ...stored, ...metadata, imageUrl, publishedOn, destinationUrl: articleDestinationUrl({ url: row.url, displayUrl: row.contentSelection?.displayUrl }) }),
		summary: shownSummary({ ...stored, summary, generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST }),
	};
}

describe("a removed copy never leaves an article waiting", () => {
	it.each(ROWS)("a 404 after a removal ends failed with no summary: $row", async (row) => {
		const world = createWorld({ row });

		await recrawl(world, { asked: await world.removeCopy(), crawlAndFinalizeArticle: answersNotFound });

		const { crawl, summary } = await world.load();
		expect({ crawl, summary }).toEqual({
			crawl: { kind: "failed", reason: { kind: "not-found", httpStatus: 404 } },
			summary: { kind: "skipped", reason: "crawl-failed" },
		});
	});

	it.each(ROWS)("a failed fetch after a removal ends failed with no summary: $row", async (row) => {
		const world = createWorld({ row });

		await recrawl(world, { asked: await world.removeCopy(), crawlAndFinalizeArticle: failsToFetch });

		const { crawl, summary } = await world.load();
		expect({ crawl, summary }).toEqual({
			crawl: { kind: "failed", reason: { kind: "fetch-failed" } },
			summary: { kind: "failed", reason: { kind: "crawl-failed" } },
		});
	});

	it.each(ROWS)("exhausted retries after a removal end failed with no summary: $row", async (row) => {
		const world = createWorld({ row });
		const asked = await world.removeCopy();
		const deadLetter = initRecrawlLinkInitiatedDlqHandler({ transitionAndPersist: world.transitionAndPersist, logger: noopLogger });

		await deadLetter(sqsEvent({ detail: asked.detail, receiveCount: 4 }), buildLambdaContext(), () => {});

		const { crawl, summary } = await world.load();
		expect({ crawl, summary }).toEqual({
			crawl: { kind: "failed", reason: { kind: "exhausted-retries", receiveCount: 4 } },
			summary: { kind: "failed", reason: { kind: "crawl-failed" } },
		});
	});

	it.each(ROWS)("an exhausted re-selection after a removal ends failed: $row", async (row) => {
		const world = createWorld({ row, remaining: [survivingPage] });
		const asked = await world.removeCopy();
		assert.equal(asked.detailType, ReselectAfterRemovalEvent.detailType);
		const reselect = initReselectAfterRemovalHandler(selectionDependencies(world, {
			sources: [survivingPage],
			createChatCompletion: async () => { throw Object.assign(new Error("server error"), { status: 500 }); },
		}));

		const result = await reselect(sqsEvent({ detail: asked.detail, receiveCount: SELECT_CONTENT_MAX_RECEIVE_COUNT }), buildLambdaContext(), () => {});

		const { crawl, summary } = await world.load();
		expect({ result, crawl, summary }).toEqual({
			result: { batchItemFailures: [{ itemIdentifier: "message-0" }] },
			crawl: { kind: "failed", reason: { kind: "exhausted-retries", receiveCount: SELECT_CONTENT_MAX_RECEIVE_COUNT } },
			summary: { kind: "failed", reason: { kind: "crawl-failed" } },
		});
	});

	it.each(ROWS)("a page of 1,200 words that comes back is stored without the judge: $row", async (row) => {
		const world = createWorld({ row });
		await world.removeCopy();
		const createChatCompletion = judgeFindingNothingReadable([publicPage]);
		const select = initRecrawlContentExtractedHandler(selectionDependencies(world, { sources: [publicPage], createChatCompletion }));

		const result = await select(sqsEvent({ detail: { url: URL_SAVED, saveAttemptId: LATER_WORK, candidates: [{ id: publicPage.metadata.id, tier: "tier-1" }], extractedAt: NOW.toISOString() } }), buildLambdaContext(), () => {});

		const { crawl, summary, contentSelection, metadata } = await world.load();
		expect(result).toEqual({ batchItemFailures: [] });
		expect(createChatCompletion).toHaveBeenCalledTimes(0);
		expect({ crawl, summary: summary.kind, shown: contentSelection?.candidateId, title: metadata.title }).toEqual({ crawl: { kind: "ready" }, summary: "pending", shown: publicPage.metadata.id, title: "The public page" });
	});

	it.each(ROWS)("a page a refresh stored while the row waits stays readable when the removal's own crawl then fails: $row", async (row) => {
		const world = createWorld({ row });
		const asked = await world.removeCopy();
		const refresh = initRefreshContentExtractedHandler(selectionDependencies(world, { sources: [publicPage], createChatCompletion: judgeFindingNothingReadable([publicPage]) }));

		const result = await refresh(sqsEvent({ detail: { url: URL_SAVED, saveAttemptId: LATER_WORK, candidates: [{ id: publicPage.metadata.id, tier: "tier-1" }], contentFetchedAt: NOW.toISOString(), bodyHash: "hash-of-the-public-page" } }), buildLambdaContext(), () => {});
		const refreshed = await world.load();
		await recrawl(world, { asked, crawlAndFinalizeArticle: answersNotFound });

		const settled = await world.load();
		expect(result).toEqual({ batchItemFailures: [] });
		expect([refreshed, settled].map(({ crawl, contentSelection }) => ({ crawl, shown: contentSelection?.candidateId }))).toEqual([
			{ crawl: { kind: "ready" }, shown: publicPage.metadata.id },
			{ crawl: { kind: "ready" }, shown: publicPage.metadata.id },
		]);
	});

	it.each(ROWS.flatMap((row) => [
		{ ...row, beside: "alone", others: [] },
		{ ...row, beside: "beside a bot check", others: [blockedPage] },
	]))("a capture tapped after a removal is kept when the judge answers none, $beside: $row", async ({ others, ...row }) => {
		const world = createWorld({ row });
		await world.removeCopy();
		const capture = laterCapture("manual");
		const fresh = [capture, ...others];

		await captureAgain(world, { fresh, createChatCompletion: judgeFindingNothingReadable(fresh) });

		const { crawl, contentSelection } = await world.load();
		expect({ crawl, shown: contentSelection?.candidateId }).toEqual({ crawl: { kind: "ready" }, shown: capture.metadata.id });
	});

	it.each(ROWS)("an automatic capture after a removal is still judged: $row", async (row) => {
		const world = createWorld({ row });
		await world.removeCopy();
		const capture = laterCapture("automatic");
		const createChatCompletion = judgeFindingNothingReadable([capture]);

		await captureAgain(world, { fresh: [capture], createChatCompletion });

		const { crawl } = await world.load();
		expect(createChatCompletion).toHaveBeenCalledTimes(1);
		expect(crawl).toEqual({ kind: "failed", reason: { kind: "parse-error", detail: "no readable article candidate: Nothing readable" } });
	});

	it.each(ROWS.flatMap((row) => [
		{ ...row, holder: "the reader who removed the copy", viewer: viewerFor(READER) },
		{ ...row, holder: "another reader who saved the link", viewer: viewerFor(CO_SAVER) },
	]))("reads as a link nobody has fetched yet, then as a failed one, to $holder: $row", async ({ viewer, holder: _holder, ...row }) => {
		const world = createWorld({ row });

		const asked = await world.removeCopy();
		const waiting = await world.load();
		await recrawl(world, { asked, crawlAndFinalizeArticle: answersNotFound });
		const settled = await world.load();

		expect({ waiting: shownTo(viewer, waiting), settled: shownTo(viewer, settled), readTime: settled.estimatedReadTime }).toEqual({
			waiting: { display: FIRST_SAVE_DISPLAY, summary: { status: "pending" } },
			settled: { display: FIRST_SAVE_DISPLAY, summary: { status: "skipped" } },
			readTime: calculateReadTime(0),
		});
	});

	it("an upload whose only version was deleted keeps its name and ends failed", async () => {
		const [shown] = ROWS;
		assert(shown, "there must be a row that names the copy it shows");
		const upload: Row = { ...shown, published: { ...shown.published, url: "https://uploads.readplace.invalid/0123456789abcdef0123456789abcdef", metadata: { ...shown.published.metadata, title: "Dune.epub", siteName: "Book", wordCount: 90_000 } } };
		const world = createWorld({ row: upload });

		await recrawl(world, { asked: await world.removeCopy(), crawlAndFinalizeArticle: findsNoSuchHost });

		const { crawl, metadata } = await world.load();
		expect({ crawl: crawl.kind, metadata }).toEqual({ crawl: "failed", metadata: { title: "Dune.epub", siteName: "Book", excerpt: "", wordCount: 0 } });
	});

	it.each(ROWS)("delivered again after its crawl could not be asked for, asks for it and ends failed: $row", async (row) => {
		const world = createWorld({ row, failedPublishes: 1 });

		const refused = await world.deliverRemoval();
		await recrawl(world, { asked: await world.removeCopy(), crawlAndFinalizeArticle: answersNotFound });

		const { crawl } = await world.load();
		expect({ refused, crawl }).toEqual({
			refused: { batchItemFailures: [{ itemIdentifier: "message-0" }] },
			crawl: { kind: "failed", reason: { kind: "not-found", httpStatus: 404 } },
		});
	});

	it.each(ROWS)("redriven after the crawl failed, asks once more and ends failed again: $row", async (row) => {
		const world = createWorld({ row });
		await recrawl(world, { asked: await world.removeCopy(), crawlAndFinalizeArticle: answersNotFound });

		const askedAgain = await world.removeCopy();
		const whileAsking = await world.load();
		await recrawl(world, { asked: askedAgain, crawlAndFinalizeArticle: answersNotFound });
		const settled = await world.load();

		expect({ whileAsking: whileAsking.crawl, settled: settled.crawl }).toEqual({
			whileAsking: { kind: "pending", pendingSince: NOW.toISOString() },
			settled: { kind: "failed", reason: { kind: "not-found", httpStatus: 404 } },
		});
	});
});
