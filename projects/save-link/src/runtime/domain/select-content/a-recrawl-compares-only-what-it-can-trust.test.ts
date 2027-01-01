import { CandidateIdSchema, SaveAttemptIdSchema, type CandidateId, type SaveAttemptId, ALL_COVERAGE_RULES_OFF } from "@packages/domain/article";
import { type Article, type DispatchEffect, initTransitionAndPersist } from "@packages/domain/article-aggregate";
import { blockedCauseForStatus } from "@packages/article-state-types";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-aggregate";
import { initInMemoryMeteredLegLedger } from "@packages/test-fixtures/providers/metered-leg-ledger";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { noopLogger } from "@packages/logger";
import { KIND_BY_TIER, candidateProvenance, type Tier, type TierSource, type VerifiedTierSource } from "@packages/tier-source";
import type { SQSEvent } from "aws-lambda";
import { initRecrawlContentExtractedHandler } from "./recrawl-content-extracted-handler";
import { initRefreshContentExtractedHandler } from "./refresh-content-extracted-handler";
import { initListAvailableTierSources } from "./list-available-tier-sources";
import type { SelectMostCompleteContent, SelectionAudit } from "./select-content";
import type { ReadTierSource, WriteCanonicalContent } from "./tier-source-access.types";
import type { RecordCrawlVersion } from "./crawl-versions";
import type { LiveAttempt } from "./prepare-content-selection";
import { COMPARISON_COMPLETED } from "./comparison-log";
import { SELECT_CONTENT_MAX_RECEIVE_COUNT } from "./max-receive-count";
import { initRunMeteredLeg } from "../metered-leg/run-metered-leg";
import { computeCanonicalContentHash } from "../generate-summary/compute-canonical-content-hash";

const URL = "https://example.com/article";
const ARCHIVE_URL = `https://web.archive.org/web/20261021120000/${URL}`;
const NOW = new Date("2026-10-22T00:00:00.000Z");
const T0 = "2026-10-19T00:00:00.000Z";
const C2_FETCHED = "2026-10-21T00:00:00.000Z";
const ORIGINAL_FETCHED = "2026-10-21T00:00:05.000Z";
const FRESH_FETCHED = "2026-10-21T12:00:00.000Z";
const EXTRACTED_AT = "2026-10-21T12:00:00.000Z";
const M1_ATTEMPT = SaveAttemptIdSchema.parse("m1-attempt");
const C2_ATTEMPT = SaveAttemptIdSchema.parse("c2-attempt");
const METADATA = { title: "Article", siteName: "example.com", excerpt: "", wordCount: 50, estimatedReadTime: 1 };
const SETTLED_AT = NOW.toISOString();

function candidate(params: { id: string; attemptId: SaveAttemptId; fetchedAt: string; tier?: Tier; httpStatus?: number; words?: number }): VerifiedTierSource {
	const tier = params.tier ?? "tier-1";
	const html = params.words === undefined
		? `<article><p>The body ${params.id} fetched at ${params.fetchedAt}.</p></article>`
		: `<article><p>${Array.from({ length: params.words }, (_, index) => `word${index}`).join(" ")}</p></article>`;
	return {
		tier, html,
		metadata: { ...candidateProvenance({
			metadata: { ...METADATA, wordCount: params.words ?? METADATA.wordCount }, html, evaluationHtml: html, attemptId: params.attemptId, originalUrl: URL,
			sourceUrl: tier === "tier-2" ? ARCHIVE_URL : URL, kind: KIND_BY_TIER[tier], fetchedAt: params.fetchedAt, httpStatus: params.httpStatus ?? 200,
		}), id: CandidateIdSchema.parse(params.id) },
	};
}

const C2 = candidate({ id: "c2", attemptId: C2_ATTEMPT, fetchedAt: C2_FETCHED });
const FRESH = candidate({ id: "fresh", attemptId: M1_ATTEMPT, fetchedAt: FRESH_FETCHED });
const ARCHIVE = candidate({ id: "archive", attemptId: M1_ATTEMPT, fetchedAt: FRESH_FETCHED, tier: "tier-2" });
const C2_HASH = computeCanonicalContentHash(C2.html);
const SUMMARY_S2 = { kind: "ready", summary: "S2", sourceContentHash: C2_HASH } as const;
const locationOf = (id: CandidateId) => `s3://content/${id}.html`;
const liveFailure = (httpStatus: number) => candidate({ id: `live-${httpStatus}`, attemptId: M1_ATTEMPT, fetchedAt: FRESH_FETCHED, httpStatus });
const PENDING_RECRAWL = { attemptId: M1_ATTEMPT, requestedAt: T0, outcome: { kind: "pending" } } as const;

function committedToC2(overrides: Partial<Article> = {}): Article {
	return {
		url: URL, metadata: METADATA, estimatedReadTime: 1,
		freshness: { contentFetchedAt: ORIGINAL_FETCHED, etag: "E2", canonicalContentHash: C2_HASH },
		crawl: { kind: "ready" }, summary: SUMMARY_S2, summaryAutoHeal: { attempts: 0 },
		contentSelection: { revision: 2, candidateId: C2.metadata.id, tier: "tier-1", contentLocation: locationOf(C2.metadata.id) },
		operatorRecrawl: PENDING_RECRAWL,
		...overrides,
	};
}

function neverCommitted(overrides: Partial<Article> = {}): Article {
	return {
		url: URL, metadata: METADATA, estimatedReadTime: 1, freshness: { contentFetchedAt: T0 },
		crawl: { kind: "pending", pendingSince: T0 }, summary: { kind: "pending", pendingSince: T0 }, summaryAutoHeal: { attempts: 0 },
		operatorRecrawl: PENDING_RECRAWL,
		...overrides,
	};
}

type Verdict = { kind: "winner"; candidateId: CandidateId } | { kind: "none" } | { kind: "throws" };

function sqsEvent(params: { messageId: string; detail: Record<string, unknown>; receiveCount: number; queue: string }): SQSEvent {
	return {
		Records: [{
			messageId: params.messageId, receiptHandle: `receipt-${params.messageId}`,
			body: JSON.stringify({ detail: params.detail }),
			attributes: { ApproximateReceiveCount: String(params.receiveCount), SentTimestamp: "1620000000000", SenderId: "TESTID", ApproximateFirstReceiveTimestamp: "1620000000001" },
			messageAttributes: {}, md5OfBody: "", eventSource: "aws:sqs",
			eventSourceARN: `arn:aws:sqs:ap-southeast-2:123456789:${params.queue}`, awsRegion: "ap-southeast-2",
		}],
	};
}

const refsOf = (fresh: readonly VerifiedTierSource[]) => fresh.map((source) => ({ id: source.metadata.id, tier: source.tier }));

function setup(params: {
	seed: Article;
	loadable: readonly VerifiedTierSource[];
	fresh: readonly VerifiedTierSource[];
	verdict?: Verdict;
	readServedBody?: string;
	liveAttempt?: LiveAttempt;
	receiveCount?: number;
	refresh?: { etag: string; lastModified: string; contentFetchedAt: string; bodyHash: string };
}) {
	const store = initInMemoryArticleStore();
	store.seed(params.seed);
	const entries = new Map<string, TierSource>(params.loadable.map((source) => [`${source.tier}:${source.metadata.id}`, source]));
	const readTierSource = jest.fn<ReturnType<ReadTierSource>, Parameters<ReadTierSource>>(async ({ tier, candidateId }) => candidateId === undefined
		? [...entries.values()].filter((source) => source.tier === tier).at(-1)
		: entries.get(`${tier}:${candidateId}`));
	const verdict = params.verdict;
	const judge = jest.fn<ReturnType<SelectMostCompleteContent>, Parameters<SelectMostCompleteContent>>(async ({ candidates }): ReturnType<SelectMostCompleteContent> => {
		if (verdict?.kind === "throws") throw new Error("the judge is unavailable");
		const readability = candidates.map((sent) => ({ candidateId: sent.id, readable: true }));
		const audit: SelectionAudit = { judgedCandidates: [], promptHash: "prompt", responseStatus: "completed" };
		if (verdict?.kind === "none") return { kind: "none", reason: "nothing reads as the article", readability, audit };
		const [first] = candidates;
		const candidateId = verdict?.kind === "winner" ? verdict.candidateId : first?.id;
		if (candidateId === undefined) throw new Error("the judge was sent no candidates");
		return { kind: "winner", candidateId, reason: "it reads best", readability, audit };
	});
	const readServedBody = jest.fn<Promise<string | undefined>, [string]>(async () => params.readServedBody);
	const recordCrawlVersion = jest.fn<ReturnType<RecordCrawlVersion>, Parameters<RecordCrawlVersion>>(async () => {});
	const dispatchEffect = jest.fn<ReturnType<DispatchEffect>, Parameters<DispatchEffect>>(async () => {});
	const infoLines: string[] = [];
	const writeCanonicalContent: WriteCanonicalContent = async ({ source }) => ({ contentLocation: locationOf(source.metadata.id), candidateId: source.metadata.id, tier: source.tier });
	const { transitionAndPersist } = initTransitionAndPersist({ store, dispatchEffect, logCrawlSettled: () => {}, now: () => NOW });
	const deps = {
		readServedBody,
		coverageRuleModes: ALL_COVERAGE_RULES_OFF,
		...initListAvailableTierSources({ readTierSource }), selectMostCompleteContent: judge,
		runMeteredLeg: initRunMeteredLeg({ ...initInMemoryMeteredLegLedger({ isMeteredLegsDeferred: () => false, now: () => NOW }), logger: noopLogger, now: () => NOW }),
		writeCanonicalContent, recordCrawlVersion, loadArticle: store.load, readCanonicalContent: async () => undefined, transitionAndPersist,
		resolveOriginalUrl: async () => URL,
		verifyWrapperSource: async ({ sourceUrl }: { sourceUrl: string }) => sourceUrl === ARCHIVE_URL ? { originalUrl: URL, sourceUrl } : undefined,
		publishRenderCrawlCommand: async () => { throw new Error("these cases must never hand a save to the render tier"); },
		fetchRedditPostCard: async () => undefined,
		fetchYouTubeVideoCard: async () => undefined, putTierSource: async (put: { metadata: VerifiedTierSource["metadata"] }) => put.metadata,
		now: () => NOW, logger: { ...noopLogger, info: (...args: unknown[]) => { infoLines.push(String(args[0])); } }, deepseekCallFailedLog: noopLogger,
	};
	const refresh = params.refresh;
	const handler = refresh === undefined ? initRecrawlContentExtractedHandler(deps) : initRefreshContentExtractedHandler(deps);
	const detail = refresh === undefined
		? { url: URL, saveAttemptId: M1_ATTEMPT, candidates: refsOf(params.fresh), extractedAt: EXTRACTED_AT, ...(params.liveAttempt === undefined ? {} : { liveAttempt: params.liveAttempt }) }
		: { url: URL, saveAttemptId: M1_ATTEMPT, candidates: refsOf(params.fresh), ...refresh };
	const comparison = () => {
		const line = infoLines.find((logged) => logged.startsWith(COMPARISON_COMPLETED));
		if (line === undefined) throw new Error("no comparison line was logged");
		return JSON.parse(line.slice(COMPARISON_COMPLETED.length + 1));
	};
	return {
		deliver: () => handler(sqsEvent({ messageId: "delivery-1", detail, receiveCount: params.receiveCount ?? 1, queue: refresh === undefined ? "recrawl-content-extracted" : "refresh-content-extracted" }), buildLambdaContext(), () => {}),
		row: () => store.load(URL),
		effects: () => dispatchEffect.mock.calls.map(([effect]) => effect),
		judgedIds: () => judge.mock.calls.map(([call]) => call.candidates.map((sent) => sent.id)),
		store, judge, readServedBody, recordCrawlVersion, comparison,
	};
}

describe("a recrawl compares only what it can trust", () => {
	describe("a fresh live fetch that answered an HTTP error never competes with a readable canonical", () => {
		it.each([404, 410])("keeps the canonical without the judge when the only fresh body answered %i", async (httpStatus) => {
			const failed = liveFailure(httpStatus);
			const harness = setup({ seed: committedToC2(), loadable: [C2, failed], fresh: [failed] });

			expect(await harness.deliver()).toEqual({ batchItemFailures: [] });

			const row = await harness.row();
			expect(harness.judge).toHaveBeenCalledTimes(0);
			expect(row?.crawl).toEqual({ kind: "ready" });
			expect(row?.contentSelection).toMatchObject({ candidateId: C2.metadata.id, contentLocation: locationOf(C2.metadata.id) });
			expect(row?.freshness.canonicalContentHash).toBe(C2_HASH);
			expect(row?.summary).toEqual(SUMMARY_S2);
			expect(row?.operatorRecrawl?.outcome).toEqual({ kind: "failed", reason: { kind: "not-found", httpStatus }, settledAt: SETTLED_AT });
			expect(harness.effects()).toEqual([{ kind: "publish-recrawl-completed", url: URL }]);
			expect(harness.recordCrawlVersion).toHaveBeenCalledTimes(0);
			expect(harness.comparison().selectionRule).toBe("live-error-retained");
			expect(harness.comparison().liveErrorExcludedIds).toEqual([failed.metadata.id]);
		});

		it.each([
			{ httpStatus: 503, reason: { kind: "fetch-failed", httpStatus: 503 } },
			{ httpStatus: 403, reason: { kind: "blocked", cause: blockedCauseForStatus(403) } },
		])("records the operator's attempt as $reason.kind when the fresh body answered $httpStatus", async ({ httpStatus, reason }) => {
			const failed = liveFailure(httpStatus);
			const harness = setup({ seed: committedToC2(), loadable: [C2, failed], fresh: [failed] });

			expect(await harness.deliver()).toEqual({ batchItemFailures: [] });

			const row = await harness.row();
			expect(harness.judge).toHaveBeenCalledTimes(0);
			expect(row?.crawl).toEqual({ kind: "ready" });
			expect(row?.contentSelection?.candidateId).toBe(C2.metadata.id);
			expect(row?.summary).toEqual(SUMMARY_S2);
			expect(row?.operatorRecrawl?.outcome).toEqual({ kind: "failed", reason, settledAt: SETTLED_AT });
			expect(harness.comparison().selectionRule).toBe("live-error-retained");
		});
	});

	describe("a valid archive beside a failed live fetch still competes", () => {
		const failed = liveFailure(404);

		it("commits the archive the judge prefers, never sending it the failed live body", async () => {
			const harness = setup({ seed: committedToC2(), loadable: [C2, failed, ARCHIVE], fresh: [failed, ARCHIVE], verdict: { kind: "winner", candidateId: ARCHIVE.metadata.id } });

			expect(await harness.deliver()).toEqual({ batchItemFailures: [] });

			const row = await harness.row();
			expect(harness.judgedIds()).toEqual([[ARCHIVE.metadata.id, C2.metadata.id]]);
			expect(row?.contentSelection?.candidateId).toBe(ARCHIVE.metadata.id);
			expect(row?.summary.kind).toBe("pending");
			expect(row?.operatorRecrawl?.outcome).toEqual({ kind: "replaced", settledAt: SETTLED_AT });
		});

		it("keeps the canonical the judge prefers and records the live fetch's failure", async () => {
			const harness = setup({ seed: committedToC2(), loadable: [C2, failed, ARCHIVE], fresh: [failed, ARCHIVE], verdict: { kind: "winner", candidateId: C2.metadata.id } });

			expect(await harness.deliver()).toEqual({ batchItemFailures: [] });

			const row = await harness.row();
			expect(harness.judgedIds()).toEqual([[ARCHIVE.metadata.id, C2.metadata.id]]);
			expect(row?.contentSelection?.candidateId).toBe(C2.metadata.id);
			expect(row?.freshness.canonicalContentHash).toBe(C2_HASH);
			expect(row?.summary).toEqual(SUMMARY_S2);
			expect(row?.operatorRecrawl?.outcome).toEqual({ kind: "failed", reason: { kind: "not-found", httpStatus: 404 }, settledAt: SETTLED_AT });
		});
	});

	it("keeps a comparable canonical as compared when the judge finds nothing readable", async () => {
		const harness = setup({ seed: committedToC2(), loadable: [C2, FRESH], fresh: [FRESH], verdict: { kind: "none" } });

		expect(await harness.deliver()).toEqual({ batchItemFailures: [] });

		const row = await harness.row();
		expect(harness.judge).toHaveBeenCalledTimes(1);
		expect(row?.contentSelection?.candidateId).toBe(C2.metadata.id);
		expect(row?.freshness.canonicalContentHash).toBe(C2_HASH);
		expect(row?.summary).toEqual(SUMMARY_S2);
		expect(row?.operatorRecrawl?.outcome).toEqual({ kind: "kept", comparison: "compared", settledAt: SETTLED_AT });
	});

	describe("a canonical whose candidate cannot be loaded is kept while its body is served", () => {
		it("keeps a modern canonical without the judge", async () => {
			const seed = committedToC2();
			const harness = setup({ seed, loadable: [FRESH], fresh: [FRESH], readServedBody: C2.html });

			expect(await harness.deliver()).toEqual({ batchItemFailures: [] });

			const row = await harness.row();
			expect(harness.judge).toHaveBeenCalledTimes(0);
			expect(harness.readServedBody.mock.calls).toEqual([[URL]]);
			expect(row?.crawl).toEqual(seed.crawl);
			expect(row?.contentSelection).toEqual(seed.contentSelection);
			expect(row?.freshness).toEqual(seed.freshness);
			expect(row?.summary).toEqual(seed.summary);
			expect(row?.operatorRecrawl?.outcome).toEqual({ kind: "kept", comparison: "uncomparable", settledAt: SETTLED_AT });
			expect(harness.effects()).toEqual([{ kind: "publish-recrawl-completed", url: URL }]);
			expect(harness.comparison().selectionRule).toBe("uncomparable-canonical-retained");
		});

		it("heals a row the incident marked failed, leaving its summary and canonical as they were", async () => {
			const seed = committedToC2({ crawl: { kind: "failed", reason: { kind: "not-found", httpStatus: 404 } }, summary: { kind: "skipped", reason: "crawl-failed" } });
			const harness = setup({ seed, loadable: [FRESH], fresh: [FRESH], readServedBody: C2.html });

			expect(await harness.deliver()).toEqual({ batchItemFailures: [] });

			const row = await harness.row();
			expect(harness.judge).toHaveBeenCalledTimes(0);
			expect(row?.crawl).toEqual({ kind: "ready" });
			expect(row?.summary).toEqual({ kind: "skipped", reason: "crawl-failed" });
			expect(row?.contentSelection).toEqual(seed.contentSelection);
			expect(row?.freshness).toEqual(seed.freshness);
			expect(row?.operatorRecrawl?.outcome).toEqual({ kind: "kept", comparison: "uncomparable", settledAt: SETTLED_AT });
		});

		it("keeps a legacy canonical that has no content selection and no content hash", async () => {
			const seed = committedToC2({ contentSelection: undefined, freshness: { contentFetchedAt: ORIGINAL_FETCHED, etag: "E2" } });
			const harness = setup({ seed, loadable: [FRESH], fresh: [FRESH], readServedBody: C2.html });

			expect(await harness.deliver()).toEqual({ batchItemFailures: [] });

			const row = await harness.row();
			expect(harness.judge).toHaveBeenCalledTimes(0);
			expect(row?.crawl).toEqual({ kind: "ready" });
			expect(row?.summary).toEqual(seed.summary);
			expect(row?.freshness).toEqual(seed.freshness);
			expect(row?.operatorRecrawl?.outcome).toEqual({ kind: "kept", comparison: "uncomparable", settledAt: SETTLED_AT });
		});

		it("looks for the served body when only the canonical location says one was committed", async () => {
			const harness = setup({
				seed: neverCommitted({ contentSelection: { contentLocation: "s3://content/legacy.html" } }),
				loadable: [FRESH], fresh: [FRESH], readServedBody: C2.html,
			});

			expect(await harness.deliver()).toEqual({ batchItemFailures: [] });

			const row = await harness.row();
			expect(harness.readServedBody.mock.calls).toEqual([[URL]]);
			expect(row?.crawl).toEqual({ kind: "ready" });
			expect(row?.operatorRecrawl?.outcome).toEqual({ kind: "kept", comparison: "uncomparable", settledAt: SETTLED_AT });
		});

		it("looks for the served body when only the content hash says one was committed", async () => {
			const harness = setup({
				seed: neverCommitted({ crawl: { kind: "failed", reason: { kind: "not-found", httpStatus: 404 } }, freshness: { contentFetchedAt: T0, canonicalContentHash: C2_HASH } }),
				loadable: [FRESH], fresh: [FRESH], readServedBody: C2.html,
			});

			expect(await harness.deliver()).toEqual({ batchItemFailures: [] });

			const row = await harness.row();
			expect(harness.readServedBody.mock.calls).toEqual([[URL]]);
			expect(row?.crawl).toEqual({ kind: "ready" });
			expect(row?.operatorRecrawl?.outcome).toEqual({ kind: "kept", comparison: "uncomparable", settledAt: SETTLED_AT });
		});

		it("refreshes the validators of an uncomparable canonical and keeps its body", async () => {
			const seed = committedToC2({ operatorRecrawl: undefined });
			const refresh = { etag: "E3", lastModified: "Wed, 21 Oct 2026 12:00:00 GMT", contentFetchedAt: FRESH_FETCHED, bodyHash: "H3" };
			const harness = setup({ seed, loadable: [FRESH], fresh: [FRESH], readServedBody: C2.html, refresh });

			expect(await harness.deliver()).toEqual({ batchItemFailures: [] });

			const row = await harness.row();
			expect(harness.judge).toHaveBeenCalledTimes(0);
			expect(row?.crawl).toEqual({ kind: "ready" });
			expect(row?.freshness).toEqual({ ...refresh, canonicalContentHash: C2_HASH });
			expect(row?.contentSelection).toEqual(seed.contentSelection);
			expect(row?.summary).toEqual(seed.summary);
			expect(harness.effects()).toEqual([]);
		});
	});

	it("still withholds a revoked canonical, failing the recrawl when nothing else reads", async () => {
		const failed = liveFailure(404);
		const harness = setup({
			seed: committedToC2({ contentSelection: { revision: 2, candidateId: C2.metadata.id, tier: "tier-1", contentLocation: locationOf(C2.metadata.id), revokedCandidateIds: [C2.metadata.id] } }),
			loadable: [C2, failed], fresh: [failed], verdict: { kind: "none" },
		});

		expect(await harness.deliver()).toEqual({ batchItemFailures: [] });

		const row = await harness.row();
		expect(row?.crawl).toEqual({ kind: "failed", reason: { kind: "not-found", httpStatus: 404 } });
		expect(row?.summary).toEqual({ kind: "skipped", reason: "crawl-failed" });
		expect(row?.operatorRecrawl?.outcome).toEqual({ kind: "failed", reason: { kind: "not-found", httpStatus: 404 }, settledAt: SETTLED_AT });
	});

	it("treats an empty committed body as no content and commits a long fresh body without the judge", async () => {
		const long = candidate({ id: "long", attemptId: M1_ATTEMPT, fetchedAt: FRESH_FETCHED, words: 120 });
		const harness = setup({
			seed: committedToC2({ contentSelection: undefined, metadata: { ...METADATA, wordCount: 0 }, freshness: { contentFetchedAt: ORIGINAL_FETCHED, canonicalContentHash: computeCanonicalContentHash("") } }),
			loadable: [long], fresh: [long], readServedBody: "<p></p>",
		});

		expect(await harness.deliver()).toEqual({ batchItemFailures: [] });

		const row = await harness.row();
		expect(harness.readServedBody).toHaveBeenCalledTimes(1);
		expect(harness.judge).toHaveBeenCalledTimes(0);
		expect(row?.contentSelection?.candidateId).toBe(long.metadata.id);
		expect(row?.operatorRecrawl?.outcome).toEqual({ kind: "replaced", settledAt: SETTLED_AT });
	});

	it("never reads the served body on a first save", async () => {
		const harness = setup({ seed: neverCommitted(), loadable: [FRESH], fresh: [FRESH] });

		expect(await harness.deliver()).toEqual({ batchItemFailures: [] });

		expect(harness.readServedBody).toHaveBeenCalledTimes(0);
		expect((await harness.row())?.contentSelection?.candidateId).toBe(FRESH.metadata.id);
	});

	it("records an exhausted recrawl on the operator's attempt and leaves the published row as it was", async () => {
		const seed = committedToC2();
		const harness = setup({ seed, loadable: [C2, FRESH], fresh: [FRESH], verdict: { kind: "throws" }, receiveCount: SELECT_CONTENT_MAX_RECEIVE_COUNT });

		expect(await harness.deliver()).toEqual({ batchItemFailures: [{ itemIdentifier: "delivery-1" }] });

		const row = await harness.row();
		expect(harness.judge).toHaveBeenCalledTimes(1);
		expect(row?.crawl).toEqual(seed.crawl);
		expect(row?.contentSelection).toEqual(seed.contentSelection);
		expect(row?.freshness).toEqual(seed.freshness);
		expect(row?.summary).toEqual(seed.summary);
		expect(row?.operatorRecrawl?.outcome).toEqual({ kind: "failed", reason: { kind: "exhausted-retries", receiveCount: SELECT_CONTENT_MAX_RECEIVE_COUNT }, settledAt: SETTLED_AT });
		expect(harness.effects()).toEqual([]);
	});

	describe("a live leg that returned no body fails the operator's attempt while the canonical is kept", () => {
		it("records the live leg's own failure reason", async () => {
			const harness = setup({
				seed: committedToC2(), loadable: [C2, ARCHIVE], fresh: [ARCHIVE], verdict: { kind: "winner", candidateId: C2.metadata.id },
				liveAttempt: { outcome: "no-body", failureReason: { kind: "blocked", cause: "edge-block" } },
			});

			expect(await harness.deliver()).toEqual({ batchItemFailures: [] });

			const row = await harness.row();
			expect(row?.contentSelection?.candidateId).toBe(C2.metadata.id);
			expect(row?.operatorRecrawl?.outcome).toEqual({ kind: "failed", reason: { kind: "blocked", cause: "edge-block" }, settledAt: SETTLED_AT });
		});

		it("records a fetch failure when the live leg gave no reason", async () => {
			const harness = setup({
				seed: committedToC2(), loadable: [C2, ARCHIVE], fresh: [ARCHIVE], verdict: { kind: "winner", candidateId: C2.metadata.id },
				liveAttempt: { outcome: "no-body" },
			});

			expect(await harness.deliver()).toEqual({ batchItemFailures: [] });

			const row = await harness.row();
			expect(row?.contentSelection?.candidateId).toBe(C2.metadata.id);
			expect(row?.operatorRecrawl?.outcome).toEqual({ kind: "failed", reason: { kind: "fetch-failed", detail: "the live crawl returned no body" }, settledAt: SETTLED_AT });
		});

		it("records a comparison, not a missing body, when a deferred leg replays the live body it recorded", async () => {
			const harness = setup({
				seed: committedToC2(), loadable: [C2, FRESH], fresh: [FRESH], verdict: { kind: "none" },
				liveAttempt: { outcome: "no-body" },
			});

			expect(await harness.deliver()).toEqual({ batchItemFailures: [] });

			const row = await harness.row();
			expect(row?.contentSelection?.candidateId).toBe(C2.metadata.id);
			expect(row?.operatorRecrawl?.outcome).toEqual({ kind: "kept", comparison: "compared", settledAt: SETTLED_AT });
		});
	});
});
