import { SaveAttemptIdSchema } from "@packages/article-state-types";
import { CandidateIdSchema } from "@packages/domain/article";
import { type Article, ArticleChangedSinceLoadError, SelectionSnapshotChangedError } from "@packages/domain/article-aggregate";
import { ConditionalCheckFailedException, type DynamoDBDocumentClient } from "@packages/storage-client";
import { z } from "zod";
import { initDynamoDbArticleStore } from "./dynamodb-article-store";

/**
 * 1. The DocumentClient `send` is a heavily-overloaded generic the test fake
 *    cannot structurally satisfy; the single contained cast is the isolated
 *    SDK-wrapper exception in CLAUDE.md "Avoid TypeScript Type Assertions".
 */
function createFakeClient(impl: (input: unknown) => unknown): DynamoDBDocumentClient {
	const send = async (input: unknown) => impl(input);
	return { send } as unknown as DynamoDBDocumentClient /* 1 */;
}

const Update = z.object({
	input: z.object({
		UpdateExpression: z.string(),
		ConditionExpression: z.string(),
		ExpressionAttributeValues: z.record(z.string(), z.unknown()),
	}),
});

const TABLE = "test-articles";
const URL = "https://example.com/article";
const ATTEMPT = SaveAttemptIdSchema.parse("00000000-0000-4000-8000-000000000001");
const NOT_FOUND = { kind: "not-found", httpStatus: 404 } as const;
const COMMITTED = { revision: 3, candidateId: CandidateIdSchema.parse("committed"), contentLocation: "s3://content/committed.html", tier: "tier-1" as const };

function failedArticle(overrides: Partial<Article> = {}): Article {
	return {
		url: URL,
		metadata: { title: "Title", siteName: "Example", excerpt: "Excerpt", wordCount: 1236 },
		freshness: { contentFetchedAt: "2026-11-01T00:00:00.000Z" },
		estimatedReadTime: 6,
		crawl: { kind: "failed", reason: NOT_FOUND },
		summary: { kind: "skipped", reason: "crawl-failed" },
		summaryAutoHeal: { attempts: 0 },
		operatorRecrawl: { attemptId: ATTEMPT, requestedAt: "2026-11-30T00:00:00.000Z", outcome: { kind: "failed", reason: NOT_FOUND, settledAt: "2026-11-30T00:01:00.000Z" } },
		...overrides,
	};
}

type RefusedItem = ConstructorParameters<typeof ConditionalCheckFailedException>[0]["Item"];

function refusedWith(item: RefusedItem): DynamoDBDocumentClient {
	return createFakeClient(() => {
		throw new ConditionalCheckFailedException({ $metadata: {}, message: "The conditional request failed", Item: item });
	});
}

describe("the article store and an operator recrawl attempt", () => {
	it("loads the latest attempt with the aggregate", async () => {
		const client = createFakeClient(() => ({
			Item: { crawlStatus: "ready", operatorRecrawlAttemptId: ATTEMPT, operatorRecrawlRequestedAt: "2026-11-30T00:00:00.000Z", operatorRecrawlOutcome: "pending" },
		}));
		const { store } = initDynamoDbArticleStore({ client, tableName: TABLE });

		expect((await store.load(URL))?.operatorRecrawl).toEqual({ attemptId: ATTEMPT, requestedAt: "2026-11-30T00:00:00.000Z", outcome: { kind: "pending" } });
	});

	it("writes the settled outcome under the attempt the row must still hold, in the same update as the crawl failure", async () => {
		let received: unknown;
		const client = createFakeClient((input) => {
			received = input;
			return {};
		});
		const { store } = initDynamoDbArticleStore({ client, tableName: TABLE });

		await store.save({ article: failedArticle(), writes: ["crawl", "summary", "operatorRecrawl"], unpublishedExpected: { snapshot: undefined }, operatorRecrawlExpected: ATTEMPT });

		const { input } = Update.parse(received);
		expect(input.UpdateExpression).toContain("crawlStatus = :crawlStatus");
		expect(input.UpdateExpression).toContain("operatorRecrawlOutcome = :operatorRecrawlOutcome");
		expect(input.UpdateExpression).toContain("operatorRecrawlFailureReason = :operatorRecrawlFailureReason");
		expect(input.UpdateExpression).toContain("operatorRecrawlComparison");
		expect(input.ExpressionAttributeValues).toMatchObject({
			":operatorRecrawlOutcome": "failed",
			":operatorRecrawlSettledAt": "2026-11-30T00:01:00.000Z",
			":operatorRecrawlFailureReason": '{"kind":"not-found","httpStatus":404}',
			":publishedCrawlStatus": "ready",
			":expectedOperatorRecrawlAttemptId": ATTEMPT,
		});
		expect(input.ConditionExpression).toBe(
			"attribute_not_exists(purgedAt) AND (attribute_not_exists(crawlStatus) OR crawlStatus <> :publishedCrawlStatus) AND attribute_not_exists(canonicalCandidateId) AND attribute_not_exists(contentLocation) AND operatorRecrawlAttemptId = :expectedOperatorRecrawlAttemptId",
		);
	});

	it("refuses to write an attempt that is still pending", async () => {
		const { store } = initDynamoDbArticleStore({ client: createFakeClient(() => ({})), tableName: TABLE });
		const pending = failedArticle({ operatorRecrawl: { attemptId: ATTEMPT, requestedAt: "2026-11-30T00:00:00.000Z", outcome: { kind: "pending" } } });

		await expect(store.save({ article: pending, writes: ["operatorRecrawl"] })).rejects.toThrow("operatorRecrawl write requires a settled attempt");
	});

	it("reports a failure write that lost to a commit, so the caller decides again instead of hiding the newer body", async () => {
		const { store } = initDynamoDbArticleStore({ client: refusedWith({ crawlStatus: { S: "ready" }, canonicalCandidateId: { S: "newer" }, contentLocation: { S: "s3://content/newer.html" } }), tableName: TABLE });

		await expect(store.save({ article: failedArticle(), writes: ["crawl", "summary"], unpublishedExpected: { snapshot: undefined } })).rejects.toBeInstanceOf(ArticleChangedSinceLoadError);
	});

	it("reports a settlement that lost to a newer request", async () => {
		const { store } = initDynamoDbArticleStore({ client: refusedWith({ operatorRecrawlAttemptId: { S: "00000000-0000-4000-8000-000000000002" } }), tableName: TABLE });

		await expect(store.save({ article: failedArticle(), writes: ["operatorRecrawl"], operatorRecrawlExpected: ATTEMPT })).rejects.toBeInstanceOf(ArticleChangedSinceLoadError);
	});

	it("still leaves a tombstoned row alone when a guarded failure write reaches it", async () => {
		const { store } = initDynamoDbArticleStore({ client: refusedWith({ purgedAt: { S: "2026-11-30T00:00:00.000Z" }, crawlStatus: { S: "ready" } }), tableName: TABLE });

		await expect(store.save({ article: failedArticle(), writes: ["crawl", "summary"], unpublishedExpected: { snapshot: undefined } })).resolves.toBeUndefined();
	});

	it("rethrows a refused guarded write that returned no row to classify", async () => {
		const { store } = initDynamoDbArticleStore({ client: refusedWith(undefined), tableName: TABLE });

		await expect(store.save({ article: failedArticle(), writes: ["crawl"], unpublishedExpected: { snapshot: undefined } })).rejects.toBeInstanceOf(ConditionalCheckFailedException);
	});

	it("reports the selection snapshot, not the guards, when the refused row still satisfies both guards", async () => {
		const { store } = initDynamoDbArticleStore({
			client: refusedWith({ crawlStatus: { S: "ready" }, canonicalCandidateId: { S: "committed" }, contentLocation: { S: "s3://content/committed.html" }, operatorRecrawlAttemptId: { S: ATTEMPT } }),
			tableName: TABLE,
		});

		await expect(
			store.save({ article: failedArticle({ contentSelection: COMMITTED }), writes: ["crawl", "summary", "operatorRecrawl"], selectionExpected: { snapshot: COMMITTED }, operatorRecrawlExpected: ATTEMPT }),
		).rejects.toBeInstanceOf(SelectionSnapshotChangedError);
	});
});

describe("the article store and an ignored private resolution-on-view claim", () => {
	const PRIVATE_URL = "http://localhost:3000/queue";
	const CLAIMED_AT = "2026-11-09T22:00:00.000Z";
	const PRIVATE_DESTINATION = { kind: "fetch-failed", detail: "private-destination" } as const;
	const settled = failedArticle({ url: PRIVATE_URL, crawl: { kind: "failed", reason: PRIVATE_DESTINATION }, summary: { kind: "failed", reason: { kind: "crawl-failed" } }, operatorRecrawl: undefined });

	it("loads the claim instant with the aggregate", async () => {
		const client = createFakeClient(() => ({
			Item: { crawlStatus: "pending", crawlPendingSince: CLAIMED_AT, summaryStatus: "pending", summaryPendingSince: CLAIMED_AT, resolutionOnViewClaimedAt: CLAIMED_AT },
		}));
		const { store } = initDynamoDbArticleStore({ client, tableName: TABLE });

		expect((await store.load(PRIVATE_URL))?.resolutionOnViewClaimedAt).toBe(CLAIMED_AT);
	});

	it("settles both axes in one update conditioned on the exact claim and the absent canonical", async () => {
		let received: unknown;
		const client = createFakeClient((input) => {
			received = input;
			return {};
		});
		const { store } = initDynamoDbArticleStore({ client, tableName: TABLE });

		await store.save({ article: settled, writes: ["crawl", "summary"], unpublishedExpected: { snapshot: undefined }, resolutionClaimExpected: CLAIMED_AT });

		const { input } = Update.parse(received);
		expect(input.UpdateExpression).toContain("crawlPendingSince");
		expect(input.UpdateExpression).toContain("summaryPendingSince");
		expect(input.ExpressionAttributeValues).toMatchObject({
			":crawlFailureReason": '{"kind":"fetch-failed","detail":"private-destination"}',
			":expectedResolutionClaimedAt": CLAIMED_AT,
			":claimPendingStatus": "pending",
		});
		expect(input.ConditionExpression).toBe(
			"attribute_not_exists(purgedAt) AND (attribute_not_exists(crawlStatus) OR crawlStatus <> :publishedCrawlStatus) AND attribute_not_exists(canonicalCandidateId) AND attribute_not_exists(contentLocation) AND crawlStatus = :claimPendingStatus AND summaryStatus = :claimPendingStatus AND resolutionOnViewClaimedAt = :expectedResolutionClaimedAt AND crawlPendingSince = :expectedResolutionClaimedAt AND summaryPendingSince = :expectedResolutionClaimedAt",
		);
	});

	it("reports a repair that lost to a newer claim, so the caller decides again", async () => {
		const { store } = initDynamoDbArticleStore({
			client: refusedWith({ crawlStatus: { S: "pending" }, summaryStatus: { S: "pending" }, resolutionOnViewClaimedAt: { S: "2026-11-10T00:00:00.000Z" }, crawlPendingSince: { S: "2026-11-10T00:00:00.000Z" }, summaryPendingSince: { S: "2026-11-10T00:00:00.000Z" } }),
			tableName: TABLE,
		});

		await expect(store.save({ article: settled, writes: ["crawl", "summary"], resolutionClaimExpected: CLAIMED_AT })).rejects.toBeInstanceOf(ArticleChangedSinceLoadError);
	});
});
