import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { initDynamoDbRemovedLinks, initFindHeldLinkIdentities } from "@packages/article-store";
import type { UserId } from "@packages/domain/user";
import { UserDataExportedEvent, UserDataExportSkippedEvent } from "@packages/infra-components";
import { Logger, noopLogger } from "@packages/logger";
import type { DynamoDBDocumentClient } from "@packages/storage-client";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-store";
import { initInMemoryAuth } from "@packages/test-fixtures/providers/auth";
import { initInMemoryEngagementStarter } from "@packages/test-fixtures/providers/onboarding-signals";
import type { SQSBatchResponse, SQSEvent } from "aws-lambda";
import { initExportUserDataHandler } from "./export-user-data-handler";

type Item = Record<string, unknown>;

const USER_ARTICLES = "user-articles";
const ARTICLES = "articles";
const QUERY_PAGE_ROWS = 2;
const NOW = new Date("2026-12-04T00:00:00.000Z");
const REQUESTED_AT = "2026-12-02T14:34:35.288Z";
const READER_EMAIL = "reader@example.com";

function heldRow(params: { userId: string; storedKey: string; removedAt: string; senderEmail: string }): Item {
	const jobId = `${params.removedAt}#job`;
	const removedAt = new Date(params.removedAt);
	return {
		userId: `${params.userId}#removed`,
		url: `readplace:removed/${jobId}/${createHash("sha256").update(params.storedKey).digest("hex")}`,
		removedUrl: params.storedKey,
		removedByJobId: jobId,
		removedAt: params.removedAt,
		expiresAt: Math.floor(removedAt.getTime() / 1000) + 30 * 24 * 60 * 60,
		provenance: { kind: "email", senderEmail: params.senderEmail },
	};
}

function alias(url: string, aliasTargetUrl: string): Item {
	return { url, rowKind: "alias", aliasTargetUrl, aliasCreatedAt: "2026-06-01T00:00:00.000Z" };
}

function createFakeDynamo(seed: { userArticles: Item[]; articles: Item[] }) {
	const send = async (command: { input: Item }) => {
		const { input } = command;
		if (input.RequestItems !== undefined) {
			const request = Object(input.RequestItems)[ARTICLES];
			const keys: string[] = request.Keys.map((key: { url: string }) => key.url);
			assert.equal(new Set(keys).size, keys.length, "BatchGetItem refuses duplicate keys");
			return { Responses: { [ARTICLES]: seed.articles.filter((row) => keys.includes(String(row.url))) } };
		}
		const partition = Object(input.ExpressionAttributeValues)[":userId"];
		const matching = seed.userArticles
			.filter((row) => row.userId === partition)
			.sort((a, b) => String(a.url).localeCompare(String(b.url)));
		const startKey = input.ExclusiveStartKey;
		const startAt = startKey === undefined ? 0 : matching.findIndex((row) => row.url === Object(startKey).url) + 1;
		const page = matching.slice(startAt, startAt + QUERY_PAGE_ROWS);
		const last = page.at(-1);
		return {
			Items: page,
			...(startAt + QUERY_PAGE_ROWS < matching.length && last ? { LastEvaluatedKey: { userId: last.userId, url: last.url } } : {}),
		};
	};
	return { send } as unknown as DynamoDBDocumentClient;
}

async function createHarness(params: {
	seed: (userId: UserId) => { userArticles: Item[]; articles: Item[] };
	onUpload?: (input: { auth: ReturnType<typeof initInMemoryAuth>; userId: UserId }) => Promise<void>;
}) {
	const auth = initInMemoryAuth({
		hashPassword: async (password) => `hashed:${password}`,
		verifyPassword: async (password, stored) => stored === `hashed:${password}`,
		now: () => NOW,
	});
	const created = await auth.createUser({ email: READER_EMAIL, password: "password123" });
	assert(created.ok, "sign-up failed");
	const { userId } = created;
	const client = createFakeDynamo(params.seed(userId));
	const removedLinks = initDynamoDbRemovedLinks({ client, userArticlesTableName: USER_ARTICLES, articlesTableName: ARTICLES });
	const store = initInMemoryArticleStore();
	const uploads: string[] = [];
	const emails: Array<{ to: string; html: string }> = [];
	const published: Array<{ detailType: string; detail: unknown }> = [];
	const handler = initExportUserDataHandler({
		engagementState: initInMemoryEngagementStarter({ library: store }),
		listReadlistDefinitions: store.listReadlistDefinitions,
		findArticlesAcrossReadlists: store.findArticlesAcrossReadlists,
		listAllUserHighlights: async () => [],
		readCanonicalSnapshot: store.readCanonicalSnapshot,
		forEachHeldLinkPage: removedLinks.forEachHeldLinkPage,
		findHeldLinkIdentities: initFindHeldLinkIdentities({ client, articlesTableName: ARTICLES }),
		uploadUserDataExport: async ({ userId: uploadUserId, body }) => {
			uploads.push(body);
			await params.onUpload?.({ auth, userId });
			return { s3Key: `exports/${uploadUserId}/export.json`, downloadUrl: "https://example.com/signed" };
		},
		deleteUserExports: async () => {
			uploads.length = 0;
		},
		findExportRecipient: auth.findExportRecipient,
		markExportDelivered: auth.markExportDelivered,
		sendEmail: async (message) => {
			emails.push({ to: message.to, html: message.html });
		},
		publishEvent: async (event, detail) => {
			published.push({ detailType: event.detailType, detail });
		},
		logger: Logger.from(noopLogger),
		now: () => NOW,
	});
	const invoke = async (): Promise<SQSBatchResponse> => {
		const event: SQSEvent = {
			Records: [
				{
					messageId: "msg-1",
					receiptHandle: "receipt-1",
					body: JSON.stringify({ detail: { userId, requestedAt: REQUESTED_AT } }),
					attributes: {
						ApproximateReceiveCount: "1",
						SentTimestamp: "1620000000000",
						SenderId: "TESTID",
						ApproximateFirstReceiveTimestamp: "1620000000001",
					},
					messageAttributes: {},
					md5OfBody: "",
					eventSource: "aws:sqs",
					eventSourceARN: "arn:aws:sqs:ap-southeast-2:123456789:user-data-jobs",
					awsRegion: "ap-southeast-2",
				},
			],
		};
		const result = await handler(event, buildLambdaContext(), () => {});
		assert(result, "the handler answers with a batch response");
		return result;
	};
	return { auth, userId, uploads, emails, published, invoke };
}

function incidentSeed(userId: UserId) {
	const canonicalUrl = "https://www.publisher.com/story";
	return {
		userArticles: [
			heldRow({ userId, storedKey: "a.com/normal", removedAt: "2026-11-20T00:00:00.000Z", senderEmail: "dan@tldr.tech" }),
			heldRow({ userId, storedKey: "a.com/other", removedAt: "2026-11-21T00:00:00.000Z", senderEmail: "dan@tldr.tech" }),
			heldRow({ userId, storedKey: "b.com/expired", removedAt: "2026-10-01T00:00:00.000Z", senderEmail: "dan@tldr.tech" }),
			heldRow({ userId, storedKey: "www.publisher.com/story", removedAt: "2026-11-22T00:00:00.000Z", senderEmail: "ed@news.com" }),
			heldRow({ userId, storedKey: "news.letter.com/story", removedAt: "2026-11-23T00:00:00.000Z", senderEmail: "ed@news.com" }),
			heldRow({ userId: "someone-else", storedKey: "z.com/private", removedAt: "2026-11-20T00:00:00.000Z", senderEmail: "x@y.com" }),
		],
		articles: [
			{ url: "a.com/normal", originalUrl: "https://a.com/normal?ref=1" },
			{ url: "a.com/other", originalUrl: "https://a.com/other" },
			{ url: "b.com/expired", originalUrl: "https://b.com/expired" },
			{ url: "www.publisher.com/story", originalUrl: canonicalUrl },
			alias("news.letter.com/story", canonicalUrl),
			{ url: "z.com/private", originalUrl: "https://z.com/private" },
		],
	};
}

function removedArticlesOf(upload: string): unknown {
	return JSON.parse(upload).removedArticles;
}

describe("export of held links whose source is a legacy alias", () => {
	it("exports every live hold once, the alias by its canonical destination and source identity, and delivers one mail", async () => {
		const harness = await createHarness({ seed: incidentSeed });

		const response = await harness.invoke();

		expect(response).toEqual({ batchItemFailures: [] });
		expect(harness.uploads).toHaveLength(1);
		expect(removedArticlesOf(harness.uploads[0])).toEqual([
			{ url: "https://a.com/normal?ref=1", senderEmail: "dan@tldr.tech", removedAt: "2026-11-20T00:00:00.000Z", expiresAt: "2026-12-20T00:00:00.000Z" },
			{ url: "https://a.com/other", senderEmail: "dan@tldr.tech", removedAt: "2026-11-21T00:00:00.000Z", expiresAt: "2026-12-21T00:00:00.000Z" },
			{ url: "https://www.publisher.com/story", senderEmail: "ed@news.com", removedAt: "2026-11-22T00:00:00.000Z", expiresAt: "2026-12-22T00:00:00.000Z" },
			{
				url: "https://www.publisher.com/story",
				storedKey: "news.letter.com/story",
				urlSource: "canonical-alias",
				senderEmail: "ed@news.com",
				removedAt: "2026-11-23T00:00:00.000Z",
				expiresAt: "2026-12-23T00:00:00.000Z",
			},
		]);
		expect(harness.emails.map((email) => email.to)).toEqual([READER_EMAIL]);
		expect(harness.published.map((event) => event.detailType)).toEqual([UserDataExportedEvent.detailType]);
		expect(await harness.auth.findExportRecipient(harness.userId)).toMatchObject({ exportDeliveredRequestedAt: REQUESTED_AT });
	});

	it("exports each of two holds of the same source in one page", async () => {
		const harness = await createHarness({
			seed: (userId) => ({
				userArticles: [
					heldRow({ userId, storedKey: "news.letter.com/story", removedAt: "2026-11-23T00:00:00.000Z", senderEmail: "ed@news.com" }),
					heldRow({ userId, storedKey: "news.letter.com/story", removedAt: "2026-11-24T00:00:00.000Z", senderEmail: "ed@news.com" }),
				],
				articles: [
					alias("news.letter.com/story", "https://www.publisher.com/story"),
					{ url: "www.publisher.com/story", originalUrl: "https://www.publisher.com/story" },
				],
			}),
		});

		await harness.invoke();

		expect(removedArticlesOf(harness.uploads[0])).toEqual([
			expect.objectContaining({ storedKey: "news.letter.com/story", removedAt: "2026-11-23T00:00:00.000Z" }),
			expect.objectContaining({ storedKey: "news.letter.com/story", removedAt: "2026-11-24T00:00:00.000Z" }),
		]);
	});

	it("fails the record before upload or mail when held aliases' targets are missing", async () => {
		const harness = await createHarness({
			seed: (userId) => ({
				userArticles: [
					heldRow({ userId, storedKey: "news.letter.com/story", removedAt: "2026-11-23T00:00:00.000Z", senderEmail: "ed@news.com" }),
					heldRow({ userId, storedKey: "news.letter.com/other", removedAt: "2026-11-24T00:00:00.000Z", senderEmail: "ed@news.com" }),
				],
				articles: [
					alias("news.letter.com/story", "https://www.publisher.com/gone"),
					alias("news.letter.com/other", "https://www.publisher.com/also-gone"),
				],
			}),
		});

		const response = await harness.invoke();

		expect(response).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(harness.uploads).toEqual([]);
		expect(harness.emails).toEqual([]);
	});

	it("does not mail again once the original request is marked delivered", async () => {
		const harness = await createHarness({ seed: incidentSeed });

		await harness.invoke();
		await harness.invoke();

		expect(harness.emails.map((email) => email.to)).toEqual([READER_EMAIL]);
		expect(harness.published.map((event) => event.detailType)).toEqual([
			UserDataExportedEvent.detailType,
			UserDataExportSkippedEvent.detailType,
		]);
	});

	it("sends nothing and removes the upload when the account is revoked before the send", async () => {
		const harness = await createHarness({
			seed: incidentSeed,
			onUpload: async ({ auth, userId }) => {
				await auth.markAccountDeleted({ userId, at: "2026-12-04T00:00:00.000Z" });
			},
		});

		const response = await harness.invoke();

		expect(response).toEqual({ batchItemFailures: [] });
		expect(harness.emails).toEqual([]);
		expect(harness.uploads).toEqual([]);
		expect(harness.published).toEqual([
			{ detailType: UserDataExportSkippedEvent.detailType, detail: { userId: harness.userId, requestedAt: REQUESTED_AT, reason: "account-deleting" } },
		]);
	});
});
