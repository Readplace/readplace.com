import assert from "node:assert/strict";
import type { SQSBatchResponse, SQSEvent } from "aws-lambda";
import { initDynamoDbHeldLinkIdentities, initDynamoDbRemovedLinks } from "@packages/article-store";
import { type ErrorDetails, Logger, noopLogger } from "@packages/logger";
import type { DynamoDBDocumentClient } from "@packages/storage-client";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-store";
import { initInMemoryAuth } from "@packages/test-fixtures/providers/auth";
import { initInMemoryEngagementStarter } from "@packages/test-fixtures/providers/onboarding-signals";
import { initInMemoryHighlights } from "@packages/test-fixtures/providers/highlights";
import { initInMemoryReadingPlaces } from "@packages/test-fixtures/providers/reading-places";
import type { UserId } from "@packages/domain/user";
import { UserDataExportSkippedEvent } from "@packages/infra-components";
import { z } from "zod";
import { USER_DATA_JOBS_MAX_RECEIVE_COUNT } from "../saved-links-job/max-receive-count";
import { initExportUserDataHandler } from "./export-user-data-handler";

type Item = Record<string, unknown>;

const USER_ARTICLES = "user-articles";
const ARTICLES = "articles";
const QUERY_PAGE_SIZE = 2;
const NOW = new Date("2026-12-02T14:34:35.288Z");
const REQUESTED_AT = "2026-12-02T14:30:00.000Z";
const READER_EMAIL = "reader@example.com";
const SENDER = "dan@tldr.tech";
const JOB = "2026-11-20T10:00:00.000Z-job";

const RemovedArticlesSchema = z.object({ removedArticles: z.array(z.looseObject({ url: z.string() })) });

function createFakeDynamoDb(params: { userArticles: Item[]; articles: Item[]; unprocessedOnFirstRead?: string[] }) {
	let unprocessed = params.unprocessedOnFirstRead ?? [];
	const send = async (command: { input: Item }) => {
		const { input } = command;
		if (input.RequestItems !== undefined) {
			const request = Object(input.RequestItems)[ARTICLES];
			const keys: string[] = request.Keys.map((key: Item) => String(key.url));
			assert.equal(new Set(keys).size, keys.length, "BatchGetItem refuses duplicate keys");
			const held = keys.filter((key) => unprocessed.includes(key));
			unprocessed = [];
			return {
				Responses: {
					[ARTICLES]: params.articles.filter((row) => keys.includes(String(row.url)) && !held.includes(String(row.url))),
				},
				...(held.length === 0 ? {} : { UnprocessedKeys: { [ARTICLES]: { Keys: held.map((url) => ({ url })) } } }),
			};
		}
		assert.equal(input.TableName, USER_ARTICLES);
		const partition = Object(input.ExpressionAttributeValues)[":userId"];
		const matching = params.userArticles
			.filter((row) => row.userId === partition)
			.sort((a, b) => String(a.url).localeCompare(String(b.url)));
		const start = input.ExclusiveStartKey === undefined
			? 0
			: matching.findIndex((row) => row.url === Object(input.ExclusiveStartKey).url) + 1;
		const page = matching.slice(start, start + QUERY_PAGE_SIZE);
		const last = page.at(-1);
		return {
			Items: page,
			Count: page.length,
			...(start + QUERY_PAGE_SIZE < matching.length && last ? { LastEvaluatedKey: { userId: last.userId, url: last.url } } : {}),
		};
	};
	return { send } as unknown as DynamoDBDocumentClient;
}

function hold(params: { userId: string; heldKey: string; storedKey: string; expiresAt?: string }): Item {
	return {
		userId: `${params.userId}#removed`,
		url: params.heldKey,
		removedUrl: params.storedKey,
		removedByJobId: JOB,
		removedAt: "2026-11-20T10:00:00.000Z",
		expiresAt: Math.floor(new Date(params.expiresAt ?? "2026-12-20T10:00:00.000Z").getTime() / 1000),
		provenance: { kind: "email", senderEmail: SENDER },
	};
}

const legacyAlias = (url: string, aliasTargetUrl: string): Item => ({
	url,
	rowKind: "alias",
	aliasTargetUrl,
	aliasCreatedAt: "2026-10-01T00:00:00.000Z",
});

const readyArticle = (url: string, originalUrl: string): Item => ({ url, originalUrl, crawlStatus: "ready" });

async function createWorker(params: {
	seed: (userId: UserId) => { userArticles: Item[]; articles: Item[]; unprocessedOnFirstRead?: string[] };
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
	const client = createFakeDynamoDb(params.seed(userId));
	const removedLinks = initDynamoDbRemovedLinks({ client, userArticlesTableName: USER_ARTICLES, articlesTableName: ARTICLES });
	const { findHeldLinkIdentities } = initDynamoDbHeldLinkIdentities({ client, articlesTableName: ARTICLES });
	const store = initInMemoryArticleStore();
	const uploads: string[] = [];
	const emails: Array<{ to: string; html: string }> = [];
	const published: Array<{ detailType: string; detail: unknown }> = [];
	const errors: Array<{ message: string; details: ErrorDetails | undefined }> = [];
	const handler = initExportUserDataHandler({
		engagementState: initInMemoryEngagementStarter({ library: store }),
		listReadlistDefinitions: store.listReadlistDefinitions,
		findArticlesAcrossReadlists: store.findArticlesAcrossReadlists,
		listAllUserHighlights: initInMemoryHighlights().listAllUserHighlights,
		loadReadingPlaces: initInMemoryReadingPlaces().loadReadingPlaces,
		readCanonicalSnapshot: store.readCanonicalSnapshot,
		forEachHeldLinkPage: removedLinks.forEachHeldLinkPage,
		findHeldLinkIdentities,
		uploadUserDataExport: async ({ userId: uploadUserId, body }) => {
			uploads.push(body);
			await params.onUpload?.({ auth, userId });
			return { s3Key: `exports/${uploadUserId}/upload-${uploads.length}.json`, downloadUrl: "https://example.com/signed" };
		},
		deleteUserExports: async () => {},
		findExportRecipient: auth.findExportRecipient,
		markExportDelivered: auth.markExportDelivered,
		markExportFailed: auth.markExportFailed,
		sendEmail: async (message) => {
			emails.push({ to: message.to, html: message.html });
		},
		publishEvent: async (event, detail) => {
			published.push({ detailType: event.detailType, detail });
		},
		logger: Logger.from({ ...noopLogger, error: (message, details) => errors.push({ message, details }) }),
		now: () => NOW,
	});
	const run = async (receiveCount = 1): Promise<SQSBatchResponse> => {
		const event: SQSEvent = {
			Records: [{
				messageId: "msg-1",
				receiptHandle: "receipt-1",
				body: JSON.stringify({ detail: { userId, requestedAt: REQUESTED_AT } }),
				attributes: {
					ApproximateReceiveCount: String(receiveCount),
					SentTimestamp: "1620000000000",
					SenderId: "TESTID",
					ApproximateFirstReceiveTimestamp: "1620000000001",
				},
				messageAttributes: {},
				md5OfBody: "",
				eventSource: "aws:sqs",
				eventSourceARN: "arn:aws:sqs:ap-southeast-2:123456789:user-data-jobs-q",
				awsRegion: "ap-southeast-2",
			}],
		};
		const result = await handler(event, buildLambdaContext(), () => {});
		assert(result, "the handler answers a batch response");
		return result;
	};
	return { userId, auth, uploads, emails, published, errors, run };
}

const incidentSeed = (userId: UserId) => ({
	userArticles: [
		hold({ userId, heldKey: "readplace:removed/1", storedKey: "tldr.tech/normal" }),
		hold({ userId, heldKey: "readplace:removed/2", storedKey: "tldr.tech/expired", expiresAt: "2026-12-01T00:00:00.000Z" }),
		hold({ userId, heldKey: "readplace:removed/3", storedKey: "news.example.com/story" }),
		hold({ userId, heldKey: "readplace:removed/4", storedKey: "example.org/story" }),
		hold({ userId: "another-reader", heldKey: "readplace:removed/5", storedKey: "tldr.tech/theirs" }),
	],
	articles: [
		readyArticle("tldr.tech/normal", "https://tldr.tech/normal?utm_source=tldr"),
		readyArticle("tldr.tech/expired", "https://tldr.tech/expired"),
		legacyAlias("news.example.com/story", "https://example.org/story"),
		readyArticle("example.org/story", "https://example.org/story"),
		readyArticle("tldr.tech/theirs", "https://tldr.tech/theirs"),
	],
	unprocessedOnFirstRead: ["example.org/story"],
});

describe("export of links held under legacy aliases", () => {
	it("exports every live hold once, with the alias's canonical and its source identity, and delivers one message", async () => {
		const worker = await createWorker({ seed: incidentSeed });

		const response = await worker.run();

		expect(response).toEqual({ batchItemFailures: [] });
		expect(worker.uploads).toHaveLength(1);
		const { removedArticles } = RemovedArticlesSchema.parse(JSON.parse(worker.uploads[0]));
		const held = { senderEmail: SENDER, removedAt: "2026-11-20T10:00:00.000Z", expiresAt: "2026-12-20T10:00:00.000Z" };
		expect(removedArticles).toEqual([
			{ url: "https://tldr.tech/normal?utm_source=tldr", ...held },
			{ url: "https://example.org/story", ...held, storedKey: "news.example.com/story", urlSource: "canonical-alias" },
			{ url: "https://example.org/story", ...held },
		]);
		expect(Object.keys(removedArticles[0])).toEqual(["url", "senderEmail", "removedAt", "expiresAt"]);
		expect(worker.emails.map((email) => email.to)).toEqual([READER_EMAIL]);
		expect((await worker.auth.findExportRecipient(worker.userId))?.exportDeliveredRequestedAt).toBe(REQUESTED_AT);
	});

	it("a duplicate of the delivered request sends nothing more", async () => {
		const worker = await createWorker({ seed: incidentSeed });

		await worker.run();
		await worker.run();

		expect(worker.uploads).toHaveLength(1);
		expect(worker.emails).toHaveLength(1);
		expect(worker.published.at(-1)).toEqual({
			detailType: UserDataExportSkippedEvent.detailType,
			detail: { userId: worker.userId, requestedAt: REQUESTED_AT, reason: "already-delivered" },
		});
	});

	it("an account revoked after the upload gets no message", async () => {
		const worker = await createWorker({
			seed: incidentSeed,
			onUpload: ({ auth, userId }) => auth.markAccountDeleted({ userId, at: "2026-12-02T14:34:40.000Z" }),
		});

		await worker.run();

		expect(worker.uploads).toHaveLength(1);
		expect(worker.emails).toEqual([]);
		expect(worker.published).toEqual([
			{
				detailType: UserDataExportSkippedEvent.detailType,
				detail: { userId: worker.userId, requestedAt: REQUESTED_AT, reason: "account-deleting" },
			},
		]);
	});

	it("fails the record before upload and names each unresolved hold's gap without its URL", async () => {
		const worker = await createWorker({
			seed: (userId) => ({
				userArticles: [
					hold({ userId, heldKey: "readplace:removed/1", storedKey: "news.example.com/gone" }),
					hold({ userId, heldKey: "readplace:removed/2", storedKey: "news.example.com/loop" }),
					hold({ userId, heldKey: "readplace:removed/3", storedKey: "news.example.com/deep" }),
				],
				articles: [
					legacyAlias("news.example.com/gone", "https://example.org/gone"),
					legacyAlias("news.example.com/loop", "https://news.example.com/loop"),
					legacyAlias("news.example.com/deep", "https://news.example.com/next"),
					legacyAlias("news.example.com/next", "https://news.example.com/third"),
					legacyAlias("news.example.com/third", "https://news.example.com/fourth"),
					legacyAlias("news.example.com/fourth", "https://example.org/story"),
					{ url: "example.org/story", originalUrl: "https://example.org/story" },
				],
			}),
		});

		const response = await worker.run();

		expect(response).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(worker.uploads).toEqual([]);
		expect(worker.emails).toEqual([]);
		expect(worker.errors[0]).toEqual({
			message: "[ExportUserData] held link identity unresolved",
			details: {
				userId: worker.userId,
				unresolvedCount: 3,
				heldLinks: [
					{ gap: "missing-target", jobId: JOB, removedAt: "2026-11-20T10:00:00.000Z" },
					{ gap: "alias-cycle", jobId: JOB, removedAt: "2026-11-20T10:00:00.000Z" },
					{ gap: "alias-depth-exceeded", jobId: JOB, removedAt: "2026-11-20T10:00:00.000Z" },
				],
			},
		});
		expect((await worker.auth.findExportRecipient(worker.userId))?.exportFailedRequestedAt).toBeUndefined();
		expect(await worker.run(USER_DATA_JOBS_MAX_RECEIVE_COUNT)).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect((await worker.auth.findExportRecipient(worker.userId))?.exportFailedRequestedAt).toBe(REQUESTED_AT);
	});
});
