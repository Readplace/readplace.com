import { CandidateIdSchema, SaveAttemptIdSchema, ALL_COVERAGE_RULES_OFF } from "@packages/domain/article";
import { type ArticleStore, type CanonicalCommit, initTransitionAndPersist } from "@packages/domain/article-aggregate";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-aggregate";
import { initInMemoryMeteredLegLedger } from "@packages/test-fixtures/providers/metered-leg-ledger";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { noopLogger } from "@packages/logger";
import { candidateProvenance, type VerifiedTierSource } from "@packages/tier-source";
import { initRecrawlContentExtractedHandler } from "./recrawl-content-extracted-handler";
import { initListAvailableTierSources } from "./list-available-tier-sources";
import { initRunMeteredLeg } from "../metered-leg/run-metered-leg";

const SAVED_LINK = "https://short.example/s";
const ARCHIVED = "https://news.example/story";
const CAPTURE = `https://web.archive.org/web/20250925144454/${ARCHIVED}`;
const NOW = new Date("2026-12-24T00:00:00.000Z");
const REQUESTED_AT = "2026-12-23T00:00:00.000Z";
const ATTEMPT = SaveAttemptIdSchema.parse("recrawl-attempt");
const CANDIDATE_ID = CandidateIdSchema.parse("followed");
const METADATA = { title: "Story", siteName: "news.example", excerpt: "", wordCount: 50, estimatedReadTime: 1 };
const HTML = "<article><p>The archived story.</p></article>";

const followed: VerifiedTierSource = {
	tier: "tier-1", html: HTML,
	metadata: {
		...candidateProvenance({ metadata: METADATA, html: HTML, evaluationHtml: HTML, attemptId: ATTEMPT, originalUrl: SAVED_LINK, sourceUrl: CAPTURE, kind: "live", fetchedAt: REQUESTED_AT, httpStatus: 200 }),
		id: CANDIDATE_ID,
	},
};

describe("a saved link may show the Wayback copy it leads to", () => {
	it("finishes a failed link's recrawl ready under the link's own key and original", async () => {
		const memory = initInMemoryArticleStore();
		memory.seed({
			url: SAVED_LINK, metadata: METADATA, estimatedReadTime: 1, freshness: { contentFetchedAt: REQUESTED_AT },
			crawl: { kind: "failed", reason: { kind: "not-found", httpStatus: 404 } }, summary: { kind: "skipped" }, summaryAutoHeal: { attempts: 0 },
			operatorRecrawl: { attemptId: ATTEMPT, requestedAt: REQUESTED_AT, outcome: { kind: "pending" } },
		});
		const commits: (CanonicalCommit | undefined)[] = [];
		const store: ArticleStore = { ...memory, save: async (params) => { commits.push(params.canonicalCommit); return memory.save(params); } };
		const { transitionAndPersist } = initTransitionAndPersist({ store, dispatchEffect: async () => {}, logCrawlSettled: () => {}, now: () => NOW });
		const handler = initRecrawlContentExtractedHandler({
			readServedBody: async () => undefined,
			coverageRuleModes: ALL_COVERAGE_RULES_OFF,
			...initListAvailableTierSources({ readTierSource: async ({ tier }) => tier === "tier-1" ? followed : undefined }),
			selectMostCompleteContent: async ({ candidates }) => ({
				kind: "winner", candidateId: CANDIDATE_ID, reason: "The archived story",
				readability: candidates.map(({ id }) => ({ candidateId: id, readable: true })),
				audit: { judgedCandidates: [], promptHash: "prompt", responseStatus: "completed" },
			}),
			runMeteredLeg: initRunMeteredLeg({ ...initInMemoryMeteredLegLedger({ isMeteredLegsDeferred: () => false, now: () => NOW }), logger: noopLogger, now: () => NOW }),
			writeCanonicalContent: async ({ source }) => ({ contentLocation: "s3://content/followed.html", candidateId: source.metadata.id, tier: source.tier }),
			recordCrawlVersion: async () => {},
			loadArticle: store.load,
			readCanonicalContent: async () => undefined,
			transitionAndPersist,
			resolveOriginalUrl: async (url) => url,
			verifyWrapperSource: async () => undefined,
			publishRenderCrawlCommand: async () => { throw new Error("these cases must never hand a save to the render tier"); },
			fetchRedditPostCard: async () => undefined,
			fetchYouTubeVideoCard: async () => undefined,
			putTierSource: async ({ metadata }) => metadata,
			now: () => NOW,
			logger: noopLogger,
			deepseekCallFailedLog: noopLogger,
		});

		const response = await handler({
			Records: [{
				messageId: "delivery-1", receiptHandle: "receipt-1",
				body: JSON.stringify({ detail: { url: SAVED_LINK, saveAttemptId: ATTEMPT, candidates: [{ id: CANDIDATE_ID, tier: "tier-1" }], extractedAt: REQUESTED_AT } }),
				attributes: { ApproximateReceiveCount: "1", SentTimestamp: "1620000000000", SenderId: "TESTID", ApproximateFirstReceiveTimestamp: "1620000000001" },
				messageAttributes: {}, md5OfBody: "", eventSource: "aws:sqs",
				eventSourceARN: "arn:aws:sqs:ap-southeast-2:123456789:recrawl-content-extracted", awsRegion: "ap-southeast-2",
			}],
		}, buildLambdaContext(), () => {});

		expect(response).toEqual({ batchItemFailures: [] });
		const row = await store.load(SAVED_LINK);
		expect(row).toMatchObject({ url: SAVED_LINK, crawl: { kind: "ready" }, contentSelection: { candidateId: CANDIDATE_ID, tier: "tier-1" } });
		expect(commits.map((commit) => commit?.originalUrl)).toEqual([SAVED_LINK]);
		expect(await store.load(ARCHIVED)).toBeUndefined();
	});
});
