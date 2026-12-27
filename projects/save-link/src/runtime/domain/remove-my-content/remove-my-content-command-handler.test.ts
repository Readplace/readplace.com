import { type CandidateId, CandidateIdSchema, calculateReadTime, stubMetadataFor } from "@packages/domain/article";
import { noopLogger } from "@packages/logger";
import {
	RecrawlLinkInitiatedEvent,
	ReselectAfterRemovalEvent,
} from "@packages/infra-components";
import type { SQSEvent, SQSRecordAttributes } from "aws-lambda";
import type { Article } from "@packages/domain/article-aggregate";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-aggregate";
import type { TierSource } from "@packages/tier-source";
import { initRemoveMyContentCommandHandler } from "./remove-my-content-command-handler";
import { initRecordingPublishEvent } from "@packages/test-fixtures/providers/events";

const cid = (id: string) => CandidateIdSchema.parse(id);

const stubAttributes: SQSRecordAttributes = {
	ApproximateReceiveCount: "1",
	SentTimestamp: "1620000000000",
	SenderId: "TESTID",
	ApproximateFirstReceiveTimestamp: "1620000000001",
};

function createSqsEvent(detail: unknown): SQSEvent {
	return {
		Records: [{
			messageId: "msg-1",
			receiptHandle: "receipt-1",
			body: JSON.stringify({ time: REQUESTED_AT, detail }),
			attributes: stubAttributes,
			messageAttributes: {},
			md5OfBody: "",
			eventSource: "aws:sqs",
			eventSourceARN: "arn:aws:sqs:ap-southeast-2:123456789:remove-my-content-command",
			awsRegion: "ap-southeast-2",
		}],
	};
}

function tierSource(tier: TierSource["tier"], id?: CandidateId): TierSource {
	return {
		tier,
		html: `<p>${tier} html</p>`,
		metadata: {
			title: "Title",
			siteName: "example.com",
			excerpt: "excerpt",
			wordCount: 100,
			estimatedReadTime: 1,
			id,
		},
	};
}

function legacyArticle(tier: TierSource["tier"]): Article {
	return {
		url: URL,
		metadata: { title: "Article", siteName: "example.com", excerpt: "text", wordCount: 100 },
		estimatedReadTime: 1,
		freshness: { contentFetchedAt: FIXED_NOW.toISOString(), canonicalContentHash: "hash-of-the-erased-capture" },
		crawl: { kind: "ready" },
		summary: { kind: "skipped" },
		summaryAutoHeal: { attempts: 0 },
		contentSelection: { tier },
	};
}

const FIXED_NOW = new Date("2026-07-16T10:00:00.000Z");
const REQUESTED_AT = "2026-07-16T09:59:58Z";
const URL = "https://example.com/post";
const AUTHORED_KEY = "content-versions/example.com%2Fpost/2026-07-10T09-41Z/content.html";
const LEGACY_CANONICAL_KEY = "content/example.com%2Fpost/content.html";

function backToWaiting(stored: Article) {
	return {
		article: {
			...stored,
			metadata: { ...stubMetadataFor("example.com"), wordCount: 0 },
			estimatedReadTime: calculateReadTime(0),
			freshness: { contentFetchedAt: FIXED_NOW.toISOString(), canonicalContentHash: undefined },
			crawl: { kind: "pending", pendingSince: FIXED_NOW.toISOString() },
			summary: { kind: "pending", pendingSince: FIXED_NOW.toISOString() },
		},
		writes: ["metadata", "freshness", "crawl", "summary"],
		selectionExpected: { snapshot: stored.contentSelection },
	};
}

type HandlerDeps = Parameters<typeof initRemoveMyContentCommandHandler>[0];

function createHandler({ onPublish, ...overrides }: Partial<HandlerDeps> & { onPublish?: () => void } = {}) {
	const recording = initRecordingPublishEvent();
	const deps: HandlerDeps = {
		loadArticle: jest.fn().mockResolvedValue(legacyArticle("tier-0")),
		saveArticle: jest.fn().mockResolvedValue(undefined),
		revokeContentCandidates: async () => {},
		resolveAuthoredContentKeys: jest.fn().mockResolvedValue({
			objectKeys: ["content-versions/example.com%2Fpost/2026-07-10T09-41Z/content.html"],
			candidateIds: [], manifestKeys: [], pruneMinuteIds: ["2026-07-10T09:41Z"],
		}),
		deleteContentObjects: jest.fn().mockResolvedValue(undefined),
		clearSearchWords: jest.fn().mockResolvedValue(undefined),
		pruneCrawlVersions: jest.fn().mockResolvedValue(undefined),
		listAvailableTierSources: jest.fn().mockResolvedValue([]),
		countSaversByUrl: jest.fn().mockResolvedValue(0),
		purgeArticleContent: jest.fn().mockResolvedValue(undefined),
		tombstoneArticle: jest.fn().mockResolvedValue(undefined),
		publishEvent: async (event, detail) => {
			await recording.publishEvent(event, detail);
			onPublish?.();
		},
		now: () => FIXED_NOW,
		logger: noopLogger,
		...overrides,
	};
	return { handler: initRemoveMyContentCommandHandler(deps), deps, published: recording.published };
}

const MINUTE_ID = "2026-07-10T09:41Z";
const removalOf = (versionMinuteId: string = MINUTE_ID) =>
	createSqsEvent({ url: URL, userId: "user-1", versionMinuteId });

describe("initRemoveMyContentCommandHandler", () => {
	it("deletes the authored snapshot and prunes the log", async () => {
		const { handler, deps } = createHandler({
			loadArticle: jest.fn().mockResolvedValue(legacyArticle("tier-1")),
			listAvailableTierSources: jest.fn().mockResolvedValue([tierSource("tier-1")]),
		});

		const result = await handler(removalOf(), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(deps.resolveAuthoredContentKeys).toHaveBeenCalledWith({
			url: URL,
			userId: "user-1",
			versionMinuteId: MINUTE_ID,
			requestedAt: REQUESTED_AT,
		});
		expect(deps.deleteContentObjects).toHaveBeenCalledWith([
			"content-versions/example.com%2Fpost/2026-07-10T09-41Z/content.html",
		]);
		expect(deps.pruneCrawlVersions).toHaveBeenCalledWith({
			url: URL,
			minuteIds: [MINUTE_ID],
		});
	});

	it("leaves a canonical whose own source survived the removal untouched", async () => {
		const { handler, deps, published } = createHandler({
			loadArticle: jest.fn().mockResolvedValue(legacyArticle("tier-1")),
			listAvailableTierSources: jest.fn().mockResolvedValue([tierSource("tier-1")]),
		});

		await handler(removalOf(), buildLambdaContext(), () => {});

		expect(deps.countSaversByUrl).not.toHaveBeenCalled();
		expect(deps.purgeArticleContent).not.toHaveBeenCalled();
		expect(deps.tombstoneArticle).not.toHaveBeenCalled();
		expect(published).toEqual([]);
	});

	it("keeps the legacy canonical copy while the tier source it was copied from is still served", async () => {
		const deleted: string[][] = [];
		const { handler } = createHandler({
			loadArticle: jest.fn().mockResolvedValue(legacyArticle("tier-1")),
			listAvailableTierSources: jest.fn().mockResolvedValue([tierSource("tier-1")]),
			deleteContentObjects: async (keys) => { deleted.push(keys); },
		});

		await handler(removalOf(), buildLambdaContext(), () => {});

		expect(deleted).toEqual([[AUTHORED_KEY], []]);
	});

	it("erases the legacy canonical copy once the hash of the erased capture is forgotten", async () => {
		const steps: string[] = [];
		const { handler } = createHandler({
			listAvailableTierSources: jest.fn().mockResolvedValue([tierSource("tier-1", cid("surviving-crawl"))]),
			saveArticle: jest.fn(async () => { steps.push("hash cleared"); }),
			deleteContentObjects: async (keys) => { steps.push(`deleted ${keys.join(",")}`); },
			onPublish: () => { steps.push("published"); },
		});

		await handler(removalOf(), buildLambdaContext(), () => {});

		expect(steps).toEqual([`deleted ${AUTHORED_KEY}`, "deleted ", "hash cleared", `deleted ${LEGACY_CANONICAL_KEY}`, "published"]);
	});

	it.each([
		{ row: "no article row", stored: undefined },
		{ row: "a row that never selected a tier", stored: { ...legacyArticle("tier-0"), contentSelection: undefined } },
	])("skips the repair entirely for a URL that has no canonical yet: $row", async ({ stored }) => {
		const { handler, deps, published } = createHandler({
			loadArticle: jest.fn().mockResolvedValue(stored),
		});

		await handler(removalOf(), buildLambdaContext(), () => {});

		expect(deps.listAvailableTierSources).not.toHaveBeenCalled();
		expect(published).toEqual([]);
		expect(deps.purgeArticleContent).not.toHaveBeenCalled();
	});

	it("re-selects the canonical when its source is gone but a judgeable candidate remains", async () => {
		const steps: string[] = [];
		const { handler, deps, published } = createHandler({
			listAvailableTierSources: jest.fn().mockResolvedValue([tierSource("tier-1", cid("surviving-crawl"))]),
			saveArticle: jest.fn(async () => { steps.push("hash cleared"); }),
			onPublish: () => { steps.push("published"); },
		});

		await handler(removalOf(), buildLambdaContext(), () => {});

		expect(steps).toEqual(["hash cleared", "published"]);
		expect(published).toContainEqual({ detailType: ReselectAfterRemovalEvent.detailType, detail: { url: URL } });
		expect(deps.countSaversByUrl).not.toHaveBeenCalled();
		expect(deps.purgeArticleContent).not.toHaveBeenCalled();
		expect(deps.tombstoneArticle).not.toHaveBeenCalled();
	});

	it("erases a legacy tier-0 copy once a co-saver's candidate has replaced the sidecar it was copied from", async () => {
		const steps: string[] = [];
		const stored = legacyArticle("tier-0");
		const { handler, deps, published } = createHandler({
			loadArticle: jest.fn().mockResolvedValue(stored),
			listAvailableTierSources: jest.fn().mockResolvedValue([tierSource("tier-0", cid("co-saver-capture"))]),
			saveArticle: jest.fn(async () => { steps.push("hash cleared"); }),
			deleteContentObjects: async (keys) => { steps.push(`deleted ${keys.join(",")}`); },
			onPublish: () => { steps.push("published"); },
		});

		await handler(removalOf(), buildLambdaContext(), () => {});

		expect(steps).toEqual([`deleted ${AUTHORED_KEY}`, "deleted ", "hash cleared", `deleted ${LEGACY_CANONICAL_KEY}`, "published"]);
		expect(deps.saveArticle).toHaveBeenCalledWith(backToWaiting(stored));
		expect(published).toContainEqual({ detailType: ReselectAfterRemovalEvent.detailType, detail: { url: URL } });
	});

	it("forgets the erased legacy capture's hash, then re-crawls when only an unjudgeable legacy source remains", async () => {
		const steps: string[] = [];
		const stored = legacyArticle("tier-0");
		const { handler, deps, published } = createHandler({
			loadArticle: jest.fn().mockResolvedValue(stored),
			listAvailableTierSources: jest.fn().mockResolvedValue([tierSource("tier-1")]),
			countSaversByUrl: jest.fn().mockResolvedValue(1),
			saveArticle: jest.fn(async () => { steps.push("hash cleared"); }),
			onPublish: () => { steps.push("published"); },
		});

		await handler(removalOf(), buildLambdaContext(), () => {});
		await handler(removalOf(), buildLambdaContext(), () => {});

		expect(steps).toEqual(["hash cleared", "published", "hash cleared", "published"]);
		expect(deps.saveArticle).toHaveBeenCalledWith(backToWaiting(stored));
		expect(published).toHaveLength(2);
		expect(published).toContainEqual({ detailType: RecrawlLinkInitiatedEvent.detailType, detail: { url: URL, saveAttemptId: expect.any(String), requester: { kind: "reader", userId: "user-1" } } });
		expect(deps.purgeArticleContent).not.toHaveBeenCalled();
	});

	it("re-crawls rather than purging while anyone still holds the URL — the remover included", async () => {
		const { handler, deps, published } = createHandler({
			listAvailableTierSources: jest.fn().mockResolvedValue([]),
			countSaversByUrl: jest.fn().mockResolvedValue(1),
		});

		await handler(removalOf(), buildLambdaContext(), () => {});

		expect(deps.countSaversByUrl).toHaveBeenCalledWith(URL);
		expect(published).toContainEqual({ detailType: RecrawlLinkInitiatedEvent.detailType, detail: { url: URL, saveAttemptId: expect.any(String), requester: { kind: "reader", userId: "user-1" } } });
		expect(deps.purgeArticleContent).not.toHaveBeenCalled();
		expect(deps.tombstoneArticle).not.toHaveBeenCalled();
	});

	it("purges every object and tombstones the row once nothing and nobody remains", async () => {
		const { handler, deps, published } = createHandler({
			listAvailableTierSources: jest.fn().mockResolvedValue([]),
			countSaversByUrl: jest.fn().mockResolvedValue(0),
		});

		await handler(removalOf(), buildLambdaContext(), () => {});

		expect(deps.purgeArticleContent).toHaveBeenCalledWith(URL);
		expect(deps.tombstoneArticle).toHaveBeenCalledWith({ url: URL, at: FIXED_NOW });
		expect(published).toEqual([]);
	});

	it("still repairs on redelivery after the objects were already erased", async () => {
		const { handler, deps, published } = createHandler({
			resolveAuthoredContentKeys: jest.fn().mockResolvedValue({
				objectKeys: [],
				candidateIds: [], manifestKeys: [], pruneMinuteIds: [],
			}),
			listAvailableTierSources: jest.fn().mockResolvedValue([tierSource("tier-1", cid("surviving-crawl"))]),
		});

		const result = await handler(removalOf(), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(deps.deleteContentObjects).toHaveBeenCalledWith([]);
		expect(published).toContainEqual({ detailType: ReselectAfterRemovalEvent.detailType, detail: { url: URL } });
	});

	it("converges on redelivery once the repair has landed", async () => {
		const { handler, deps, published } = createHandler({
			resolveAuthoredContentKeys: jest.fn().mockResolvedValue({
				objectKeys: [],
				candidateIds: [], manifestKeys: [], pruneMinuteIds: [],
			}),
			loadArticle: jest.fn().mockResolvedValue(legacyArticle("tier-1")),
			listAvailableTierSources: jest.fn().mockResolvedValue([tierSource("tier-1")]),
		});

		await handler(removalOf(), buildLambdaContext(), () => {});

		expect(published).toEqual([]);
		expect(deps.purgeArticleContent).not.toHaveBeenCalled();
		expect(deps.tombstoneArticle).not.toHaveBeenCalled();
	});

	it("reports the record as a batch failure on invalid detail so it redelivers", async () => {
		const { handler, deps } = createHandler();

		const result = await handler(createSqsEvent({ wrong: "shape" }), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(deps.deleteContentObjects).not.toHaveBeenCalled();
	});

	it("reports the record as a batch failure when a step throws (e.g. the prune's compare-and-swap lost a race)", async () => {
		const { handler } = createHandler({
			pruneCrawlVersions: jest.fn().mockRejectedValue(new Error("conditional check failed")),
		});

		const result = await handler(removalOf(), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
	});

});

const article = (revoked: readonly CandidateId[] | undefined) => ({ url: URL, metadata: { title: "Article", siteName: "example.com", excerpt: "text", wordCount: 100 }, estimatedReadTime: 1, freshness: { contentFetchedAt: FIXED_NOW.toISOString() }, crawl: { kind: "ready" as const }, summary: { kind: "skipped" as const }, summaryAutoHeal: { attempts: 0 }, contentSelection: { candidateId: cid("removed"), tier: "tier-0" as const, revokedCandidateIds: revoked } });

describe("a removal that leaves no shown copy", () => {
	it("puts a row whose shown copy was removed back to waiting before it asks for a crawl", async () => {
		const steps: string[] = [];
		const stored = article([cid("removed")]);
		const { handler, deps, published } = createHandler({
			loadArticle: async () => stored,
			countSaversByUrl: jest.fn().mockResolvedValue(1),
			saveArticle: jest.fn(async () => { steps.push("back to waiting"); }),
			onPublish: () => { steps.push("published"); },
		});

		await handler(removalOf(), buildLambdaContext(), () => {});

		expect(steps).toEqual(["back to waiting", "published"]);
		expect(deps.saveArticle).toHaveBeenCalledWith(backToWaiting(stored));
		expect(published).toEqual([{ detailType: RecrawlLinkInitiatedEvent.detailType, detail: { url: URL, saveAttemptId: expect.any(String), requester: { kind: "reader", userId: "user-1" } } }]);
	});

	it("puts an older row back to waiting and drops its summary, title and extract", async () => {
		const store = initInMemoryArticleStore();
		const legacy = legacyArticle("tier-0");
		store.seed({
			...legacy,
			metadata: { ...legacy.metadata, imageUrl: "https://cdn.example.com/erased.jpg", publishedOn: "2026-07-01" },
			summary: { kind: "ready", summary: "Summary of the erased capture", excerpt: "Short summary", sourceContentHash: "hash-of-the-erased-capture" },
		});
		const { handler } = createHandler({
			loadArticle: store.load,
			saveArticle: store.save,
			countSaversByUrl: jest.fn().mockResolvedValue(1),
		});

		await handler(removalOf(), buildLambdaContext(), () => {});

		expect(await store.load(URL)).toEqual(backToWaiting(legacy).article);
	});

	it.each([
		{ row: "a row that names the copy it showed", stored: article([cid("removed")]) },
		{ row: "an older row that names no copy", stored: legacyArticle("tier-0") },
	])("puts the row back to waiting before it re-selects: $row", async ({ stored }) => {
		const steps: string[] = [];
		const { handler, deps, published } = createHandler({
			loadArticle: async () => stored,
			listAvailableTierSources: async () => [tierSource("tier-1", cid("surviving-crawl"))],
			saveArticle: jest.fn(async () => { steps.push("back to waiting"); }),
			onPublish: () => { steps.push("published"); },
		});

		await handler(removalOf(), buildLambdaContext(), () => {});

		expect(steps).toEqual(["back to waiting", "published"]);
		expect(deps.saveArticle).toHaveBeenCalledWith(backToWaiting(stored));
		expect(published).toEqual([{ detailType: ReselectAfterRemovalEvent.detailType, detail: { url: URL } }]);
	});

	it.each([
		{
			row: "a row that names the copy it showed",
			stored: article([cid("removed")]),
			steps: [`deleted ${AUTHORED_KEY}`, "deleted ", `deleted ${LEGACY_CANONICAL_KEY}`, "back to waiting", `words cleared of ${URL}`, "published"],
		},
		{
			row: "an older row that names no copy",
			stored: legacyArticle("tier-0"),
			steps: [`deleted ${AUTHORED_KEY}`, "deleted ", "back to waiting", `deleted ${LEGACY_CANONICAL_KEY}`, `words cleared of ${URL}`, "published"],
		},
	])("clears the words after the last delete, before the next event: $row", async ({ stored, steps }) => {
		const taken: string[] = [];
		const { handler } = createHandler({
			loadArticle: async () => stored,
			countSaversByUrl: jest.fn().mockResolvedValue(1),
			deleteContentObjects: async (keys) => { taken.push(`deleted ${keys.join(",")}`); },
			saveArticle: async () => { taken.push("back to waiting"); },
			clearSearchWords: async (url) => { taken.push(`words cleared of ${url}`); },
			onPublish: () => { taken.push("published"); },
		});

		await handler(removalOf(), buildLambdaContext(), () => {});

		expect(taken).toEqual(steps);
	});

	it.each([
		{ row: "a row that shows another copy", stored: article([cid("another-copy")]) },
		{ row: "an older row whose source is still served", stored: legacyArticle("tier-1") },
	])("keeps the words of a copy that is still shown: $row", async ({ stored }) => {
		const cleared: string[] = [];
		const { handler } = createHandler({
			loadArticle: async () => stored,
			listAvailableTierSources: async () => [tierSource("tier-1")],
			clearSearchWords: async (url) => { cleared.push(url); },
		});

		const result = await handler(removalOf(), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [] });
		expect(cleared).toEqual([]);
	});

	it.each([
		{ row: "a row that names the copy it showed", stored: article([cid("removed")]) },
		{ row: "an older row that names no copy", stored: legacyArticle("tier-0") },
	])("fails the record and writes nothing when a new body was stored after the load: $row", async ({ stored }) => {
		const store = initInMemoryArticleStore();
		store.seed(stored);
		const withNewBody: Article = { ...stored, contentSelection: { ...stored.contentSelection, revision: 8, candidateId: cid("new-body"), contentLocation: "s3://content/new-body.html" } };
		const { handler, published } = createHandler({
			loadArticle: async (url) => {
				const loaded = await store.load(url);
				store.seed(withNewBody);
				return loaded;
			},
			saveArticle: store.save,
			countSaversByUrl: jest.fn().mockResolvedValue(1),
		});

		const result = await handler(removalOf(), buildLambdaContext(), () => {});

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(await store.load(URL)).toEqual(withNewBody);
		expect(published).toEqual([]);
	});
});

describe("immutable authored candidate removal", () => {
	it("revokes before deletion and reselects even when another candidate occupies the same tier", async () => {
		const order: string[] = [];
		const { handler, published } = createHandler({ resolveAuthoredContentKeys: async () => ({ objectKeys: ["owned"], pruneMinuteIds: [], candidateIds: [cid("removed")], manifestKeys: [] }), revokeContentCandidates: async ({ candidateIds }) => { expect(candidateIds).toEqual(["removed"]); order.push("revoked"); }, deleteContentObjects: async () => { order.push("deleted"); }, loadArticle: async () => article([cid("removed")]), listAvailableTierSources: async () => [tierSource("tier-0", cid("other"))] });
		await handler(removalOf(), buildLambdaContext(), () => {});
		expect(order).toEqual(["revoked", "deleted", "deleted", "deleted"]);
		expect(published).toContainEqual({ detailType: ReselectAfterRemovalEvent.detailType, detail: { url: URL } });
	});
	it("re-crawls when only an unjudgeable legacy source survives the revoked canonical candidate", async () => {
		const { handler, published } = createHandler({
			loadArticle: async () => article([cid("removed")]),
			listAvailableTierSources: async () => [tierSource("tier-1")],
			countSaversByUrl: jest.fn().mockResolvedValue(1),
		});
		await handler(removalOf(), buildLambdaContext(), () => {});
		expect(published).toHaveLength(1);
		expect(published).toContainEqual({ detailType: RecrawlLinkInitiatedEvent.detailType, detail: { url: URL, saveAttemptId: expect.any(String), requester: { kind: "reader", userId: "user-1" } } });
	});
	it("re-crawls rather than re-selecting when only a failed live response survives the revoked canonical candidate", async () => {
		const failedLive = tierSource("tier-1", cid("live-403"));
		const { handler, published } = createHandler({
			loadArticle: async () => article([cid("removed")]),
			listAvailableTierSources: async () => [{ ...failedLive, metadata: { ...failedLive.metadata, kind: "live", httpStatus: 403 } }],
			countSaversByUrl: jest.fn().mockResolvedValue(1),
		});
		await handler(removalOf(), buildLambdaContext(), () => {});
		expect(published).toHaveLength(1);
		expect(published).toContainEqual({ detailType: RecrawlLinkInitiatedEvent.detailType, detail: { url: URL, saveAttemptId: expect.any(String), requester: { kind: "reader", userId: "user-1" } } });
		expect(published).not.toContainEqual(expect.objectContaining({ detailType: ReselectAfterRemovalEvent.detailType }));
	});
	it("re-selects when a successful live response survives the revoked canonical candidate", async () => {
		const live = tierSource("tier-1", cid("live-200"));
		const { handler, published } = createHandler({
			loadArticle: async () => article([cid("removed")]),
			listAvailableTierSources: async () => [{ ...live, metadata: { ...live.metadata, kind: "live", httpStatus: 200 } }],
		});
		await handler(removalOf(), buildLambdaContext(), () => {});
		expect(published).toContainEqual({ detailType: ReselectAfterRemovalEvent.detailType, detail: { url: URL } });
	});
	it("keeps a canonical immutable candidate that was not revoked", async () => {
		const { handler, deps, published } = createHandler({ loadArticle: async () => article(undefined), listAvailableTierSources: jest.fn().mockResolvedValue([tierSource("tier-0")]) });
		expect(await handler(removalOf(), buildLambdaContext(), () => {})).toEqual({ batchItemFailures: [] });
		expect(deps.listAvailableTierSources).toHaveBeenCalledWith(URL);
		expect(published).toEqual([]);
	});
	it("erases the unreferenced legacy canonical copy once an immutable candidate is committed, revoked or not", async () => {
		const { handler, deps, published } = createHandler({ loadArticle: async () => article(undefined), listAvailableTierSources: async () => [tierSource("tier-0")] });
		await handler(removalOf(), buildLambdaContext(), () => {});
		expect(deps.deleteContentObjects).toHaveBeenLastCalledWith([LEGACY_CANONICAL_KEY]);
		expect(published).toEqual([]);
	});
});

it("retains the deletion manifest when body deletion fails, then completes on redelivery", async () => {
	const calls: string[] = [];
	let failBody = true;
	const { handler } = createHandler({
		resolveAuthoredContentKeys: async () => ({ objectKeys: ["private.html"], manifestKeys: ["metadata.json"], candidateIds: [cid("owned")], pruneMinuteIds: [] }),
		revokeContentCandidates: async () => { calls.push("revoke"); },
		deleteContentObjects: async (keys) => { calls.push(keys.join(",")); if (keys.includes("private.html") && failBody) throw new Error("partial S3 deletion"); },
		pruneCrawlVersions: async () => { calls.push("prune"); },
		loadArticle: async () => undefined,
	});
	expect(await handler(removalOf(), buildLambdaContext(), () => {})).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
	expect(calls).toEqual(["revoke", "private.html"]);
	failBody = false; calls.length = 0;
	expect(await handler(removalOf(), buildLambdaContext(), () => {})).toEqual({ batchItemFailures: [] });
	expect(calls).toEqual(["revoke", "private.html", "metadata.json", "prune"]);
});
