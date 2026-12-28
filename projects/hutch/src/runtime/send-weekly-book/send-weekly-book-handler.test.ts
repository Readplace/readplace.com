import assert from "node:assert/strict";
import { inspect } from "node:util";
import { strFromU8, unzipSync } from "fflate";
import { JSDOM } from "jsdom";
import { initReadArticleContentOrThrow } from "@packages/article-store";
import { MinutesSchema } from "@packages/domain/article";
import { KindleAddressSchema, type UserId, UserIdSchema } from "@packages/domain/user";
import { Logger } from "@packages/logger";
import type { WeeklyBookReader } from "@packages/provider-contracts/auth";
import { EmailKeyReusedError, type EmailMessage, EmailRejectedError } from "@packages/provider-contracts/email";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-store";
import { initInMemoryAuth } from "@packages/test-fixtures/providers/auth";
import { initInMemoryEmail } from "@packages/test-fixtures/providers/email";
import { initInMemorySubscriptionProviders } from "@packages/test-fixtures/providers/subscription-providers";
import { buildSqsEvent } from "@packages/test-fixtures/sqs";
import { initBuildQueueDigestBook } from "../web/queue-digest-book";
import { initBuildBookEpub } from "../web/shared/epub/book-epub";
import { initPickWeeklyBookArticles } from "./pick-weekly-book-articles";
import { initSendWeeklyBookHandler, type SendWeeklyBookDeps } from "./send-weekly-book-handler";

const EMAIL = "reader@example.com";
const KINDLE = KindleAddressSchema.parse("reader@kindle.com");
const DUE = new Date("2026-12-20T00:00:00.000Z");
const DUE_AT = DUE.toISOString();
const NOW = new Date("2026-12-20T00:01:00.000Z");
const NEXT_DUE_AT = "2026-12-26T23:31:00.000Z";
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

async function createSubject(options: { overrides?: Partial<SendWeeklyBookDeps>; readerChange?: Partial<WeeklyBookReader> } = {}) {
	const clock = { now: NOW };
	const auth = initInMemoryAuth({
		hashPassword: async (password) => password,
		verifyPassword: async (password, stored) => password === stored,
		now: () => clock.now,
	});
	const created = await auth.createUser({ email: EMAIL, password: "password123" });
	assert(created.ok, "the reader's account is created");
	const { userId } = created;
	await auth.markEmailVerified(EMAIL);
	await auth.setKindleAddress({ userId, kindleAddress: KINDLE });
	await auth.setWeeklyBook({ userId, on: true, at: DUE });

	const articleStore = initInMemoryArticleStore();
	const subscriptions = initInMemorySubscriptionProviders({ now: () => clock.now });
	const email = initInMemoryEmail();
	const failures: { send: Error[]; mark: Error[] } = { send: [], mark: [] };
	const published: { detailType: string; detail: unknown }[] = [];
	const logs: { level: string; message: unknown; data: unknown }[] = [];
	const readArticleContent = initReadArticleContentOrThrow({
		findItemOwner: async () => undefined,
		storageProviderQueryOrder: [articleStore.readContent],
	});
	const handler = initSendWeeklyBookHandler({
		findWeeklyBookReader: async (id) => {
			const row = await auth.findWeeklyBookReader(id);
			return row && { ...row, ...options.readerChange };
		},
		findSubscriptionByUserId: subscriptions.findByUserId,
		postponeWeeklyBook: auth.postponeWeeklyBook,
		claimWeeklyBook: auth.claimWeeklyBook,
		finishWeeklyBook: auth.finishWeeklyBook,
		pickWeeklyBookArticles: initPickWeeklyBookArticles({
			findUnreadSavesForDigest: articleStore.findUnreadSavesForDigest,
			readArticleContent,
			findArticleCrawlStatus: async () => undefined,
			requestResolutionOnView: async () => new Map(),
		}),
		findArticleByUrl: articleStore.findArticleByUrl,
		readArticleContent,
		buildQueueDigestBook: initBuildQueueDigestBook({
			buildBookEpub: initBuildBookEpub({ readArticleImage: articleStore.readArticleImage, logError: () => {} }),
			maxImageBytes: 1_000_000,
		}),
		sendEmail: async (message) => {
			await email.sendEmail(message);
			const failure = failures.send.shift();
			if (failure) throw failure;
		},
		markSavesInWeeklyBook: async (marked) => {
			const failure = failures.mark.shift();
			if (failure) throw failure;
			await articleStore.markSavesInWeeklyBook(marked);
		},
		publishEvent: async (event, detail) => {
			published.push({ detailType: event.detailType, detail });
		},
		appOrigin: "https://readplace.com",
		now: () => clock.now,
		logger: Logger.from({
			info: (message, data) => { logs.push({ level: "info", message, data }); },
			warn: (message, data) => { logs.push({ level: "warn", message, data }); },
			error: (message, data) => { logs.push({ level: "error", message, data }); },
			debug: (message, data) => { logs.push({ level: "debug", message, data }); },
		}),
		...options.overrides,
	});
	const run = (recipient: UserId = userId) =>
		handler(
			buildSqsEvent([{ messageId: "msg-1", body: JSON.stringify({ detail: { userId: recipient, dueAt: DUE_AT } }) }]),
			buildLambdaContext(),
			() => {},
		);
	const reader = async () => {
		const row = await auth.findWeeklyBookReader(userId);
		assert(row, "the reader keeps a users row");
		return row;
	};
	const notInABook = async () => {
		const page = await articleStore.findUnreadSavesForDigest({
			userId,
			savedAtOrBefore: new Date("2030-01-01T00:00:00.000Z"),
			emailFilter: { kind: "not-in-weekly-book" },
			limit: 100,
			cursor: undefined,
		});
		return page.candidates.map(({ article }) => article.url);
	};
	return { userId, clock, auth, articleStore, subscriptions, failures, published, logs, run, reader, notInABook, sent: email.getSentEmails() };
}

type Subject = Awaited<ReturnType<typeof createSubject>>;

async function saveReadable(subject: Subject, input: { title: string; minutesOld: number }): Promise<string> {
	const url = `https://example.com/${input.title.toLowerCase()}`;
	const savedAt = new Date(NOW.getTime() - input.minutesOld * MINUTE_MS);
	await subject.articleStore.saveArticle({
		userId: subject.userId,
		url,
		metadata: { title: input.title, siteName: "example.com", excerpt: "", wordCount: 400 },
		estimatedReadTime: MinutesSchema.parse(2),
		provenance: { kind: "web" },
		savedAt,
		saveTrigger: "manual",
	});
	await subject.articleStore.setReaderAvailableAt({ url, at: savedAt });
	await subject.articleStore.writeContent({ url, content: `<p>${input.title} body.</p>` });
	return url;
}

async function withTwoSaves(options: Parameters<typeof createSubject>[0] = {}) {
	const subject = await createSubject(options);
	const older = await saveReadable(subject, { title: "Older", minutesOld: 20 });
	const newer = await saveReadable(subject, { title: "Newer", minutesOld: 10 });
	return { ...subject, older, newer };
}

function bookOf(message: EmailMessage | undefined) {
	const [book] = message?.attachments ?? [];
	assert(book, "the email carries the book");
	return book;
}

function chapterTitlesOf(message: EmailMessage | undefined): (string | null)[] {
	const nav = unzipSync(bookOf(message).content)["OEBPS/nav.xhtml"];
	assert(nav, "the book has a table of contents");
	return [...new JSDOM(strFromU8(nav)).window.document.querySelectorAll("nav li")].map((entry) => entry.textContent);
}

const SUCCEEDED = { batchItemFailures: [] };
const FAILED = { batchItemFailures: [{ itemIdentifier: "msg-1" }] };

describe("initSendWeeklyBookHandler", () => {
	it("sends one book, marks its saves and moves due on a week", async () => {
		const subject = await withTwoSaves();

		expect(await subject.run()).toEqual(SUCCEEDED);

		expect(subject.sent).toHaveLength(1);
		const [message] = subject.sent;
		expect(message).toMatchObject({
			from: "Readplace <readplace@readplace.com>",
			to: KINDLE,
			subject: "Your EPUB of “Readplace weekly book”",
			idempotencyKey: `weekly-book/${subject.userId}/${DUE_AT}`,
		});
		expect(message?.text).toContain("because you turned on the weekly book.");
		expect(bookOf(message)).toMatchObject({
			filename: "readplace-readlist-2026-12-20.epub",
			contentType: "application/epub+zip",
		});
		const packageDocument = unzipSync(bookOf(message).content)["OEBPS/content.opf"];
		assert(packageDocument, "the book has a package document");
		expect(strFromU8(packageDocument)).toContain("Readplace weekly book — Dec 20, 2026");
		expect(chapterTitlesOf(message)).toEqual(["Newer", "Older"]);
		expect(subject.published).toEqual([
			{ detailType: "WeeklyBookSent", detail: { userId: subject.userId, articleCount: 2, sentAt: NOW.toISOString() } },
		]);
		expect(await subject.reader()).toMatchObject({ dueAt: NEXT_DUE_AT, sentAt: NOW.toISOString(), issue: undefined });
		expect(await subject.notInABook()).toEqual([]);
		expect(subject.logs).toEqual([
			{ level: "info", message: "[SendWeeklyBook] sent", data: { userId: subject.userId, articleCount: 2 } },
		]);
	});

	it("an empty week sends nothing and moves due on a week", async () => {
		const subject = await createSubject();

		expect(await subject.run()).toEqual(SUCCEEDED);

		expect(subject.sent).toEqual([]);
		expect(await subject.reader()).toMatchObject({ on: true, dueAt: NEXT_DUE_AT, sentAt: undefined, issue: undefined });
	});

	it.each<{ gate: string; readerChange: Partial<WeeklyBookReader> }>([
		{ gate: "there is no address", readerChange: { kindleAddress: undefined } },
		{ gate: "the email is not verified", readerChange: { emailVerified: false } },
		{ gate: "the account is being deleted", readerChange: { deletedAt: DUE_AT } },
		{ gate: "the account is locked for age", readerChange: { ageLockedAt: DUE_AT } },
	])("sends nothing when $gate, and moves due on a week", async ({ readerChange }) => {
		const subject = await withTwoSaves({ readerChange });

		expect(await subject.run()).toEqual(SUCCEEDED);

		expect(subject.sent).toEqual([]);
		expect((await subject.auth.findWeeklyBookReader(subject.userId))?.dueAt).toBe(NEXT_DUE_AT);
		expect(await subject.notInABook()).toEqual([subject.newer, subject.older]);
	});

	it("sends nothing when the reader is on the free plan, and moves due on a week", async () => {
		const subject = await withTwoSaves();
		await subject.subscriptions.upsertTrialing({ userId: subject.userId, trialEndsAt: "2026-12-01T00:00:00.000Z" });

		expect(await subject.run()).toEqual(SUCCEEDED);

		expect(subject.sent).toEqual([]);
		expect((await subject.reader()).dueAt).toBe(NEXT_DUE_AT);
	});

	it("sends nothing when the reader turned the book off, and leaves the due time", async () => {
		const subject = await withTwoSaves();
		await subject.auth.setWeeklyBook({ userId: subject.userId, on: false, at: NOW });

		expect(await subject.run()).toEqual(SUCCEEDED);

		expect(subject.sent).toEqual([]);
		expect((await subject.reader()).dueAt).toBe(DUE_AT);
	});

	it("sends nothing when the reader has no account", async () => {
		const subject = await withTwoSaves();

		expect(await subject.run(UserIdSchema.parse("nobody"))).toEqual(SUCCEEDED);

		expect(subject.sent).toEqual([]);
	});

	it("sends nothing when the claim is lost", async () => {
		const subject = await withTwoSaves({ overrides: { claimWeeklyBook: async () => "lost" } });

		expect(await subject.run()).toEqual(SUCCEEDED);

		expect(subject.sent).toEqual([]);
		expect(subject.published).toEqual([]);
		expect(await subject.notInABook()).toEqual([subject.newer, subject.older]);
	});

	it.each([
		{ when: "at once", later: 0 },
		{ when: "a day later", later: 24 * HOUR_MS },
	])("a second message for a sent book does nothing $when", async ({ later }) => {
		const subject = await withTwoSaves();
		await subject.run();
		const afterFirst = await subject.reader();
		await saveReadable(subject, { title: "Fresh", minutesOld: 5 });
		subject.clock.now = new Date(NOW.getTime() + later);

		expect(await subject.run()).toEqual(SUCCEEDED);

		expect(subject.sent).toHaveLength(1);
		expect(subject.published).toHaveLength(1);
		expect(await subject.reader()).toEqual(afterFirst);
	});

	it.each(["send", "mark"] as const)("a retry after a failed %s repeats the key and bytes", async (step) => {
		const subject = await withTwoSaves();
		subject.failures[step].push(new Error("unavailable"));

		expect(await subject.run()).toEqual(FAILED);
		expect((await subject.reader()).issue?.urls).toEqual([subject.newer, subject.older]);
		await saveReadable(subject, { title: "Fresh", minutesOld: 5 });
		subject.clock.now = new Date(NOW.getTime() + 2 * MINUTE_MS);
		expect(await subject.run()).toEqual(SUCCEEDED);

		expect(subject.sent).toHaveLength(2);
		expect(subject.sent[1]).toEqual(subject.sent[0]);
		expect(await subject.notInABook()).toEqual(["https://example.com/fresh"]);
		expect(subject.published).toHaveLength(1);
		expect(await subject.reader()).toMatchObject({ dueAt: NEXT_DUE_AT, sentAt: NOW.toISOString(), issue: undefined });
	});

	it("a retry leaves out an article purged since", async () => {
		const subject = await withTwoSaves();
		subject.failures.send.push(new Error("unavailable"));
		await subject.run();
		await subject.articleStore.setPurgedAt({ url: subject.newer, at: NOW });

		expect(await subject.run()).toEqual(SUCCEEDED);

		expect(subject.sent.map(chapterTitlesOf)).toEqual([["Newer", "Older"], ["Older"]]);
	});

	it("a retry with every article purged since sends nothing", async () => {
		const subject = await withTwoSaves();
		subject.failures.send.push(new Error("unavailable"));
		await subject.run();
		await subject.articleStore.setPurgedAt({ url: subject.newer, at: NOW });
		await subject.articleStore.setPurgedAt({ url: subject.older, at: NOW });

		expect(await subject.run()).toEqual(SUCCEEDED);

		expect(subject.sent).toHaveLength(1);
		expect(subject.published).toEqual([]);
	});

	it("a retry past the window sends nothing", async () => {
		const subject = await withTwoSaves();
		subject.failures.send.push(new Error("unavailable"));
		await subject.run();
		subject.clock.now = new Date(NOW.getTime() + 24 * HOUR_MS - 5 * MINUTE_MS);

		expect(await subject.run()).toEqual(SUCCEEDED);

		expect(subject.sent).toHaveLength(1);
		expect(subject.published).toEqual([]);
	});

	it("a reused key counts as sent", async () => {
		const subject = await withTwoSaves();
		subject.failures.send.push(new EmailKeyReusedError({ statusCode: 409, message: "key used" }));

		expect(await subject.run()).toEqual(SUCCEEDED);

		expect(subject.published).toHaveLength(1);
		expect(await subject.notInABook()).toEqual([]);
		expect((await subject.reader()).sentAt).toBe(NOW.toISOString());
	});

	it.each([
		{
			error: new EmailRejectedError({ statusCode: 422, message: `Invalid to: ${KINDLE}` }),
			logged: { errorName: "EmailRejectedError", statusCode: 422 },
		},
		{
			error: new Error(`could not reach the provider for ${KINDLE}`),
			logged: { errorName: "Error", statusCode: undefined },
		},
	])("never logs the address when the provider throws $error.name", async ({ error, logged }) => {
		const subject = await withTwoSaves();
		subject.failures.send.push(error);

		expect(await subject.run()).toEqual(FAILED);

		expect(subject.logs[0]).toEqual({
			level: "error",
			message: "[SendWeeklyBook] email provider failed",
			data: { userId: subject.userId, ...logged },
		});
		expect(subject.logs[1]?.message).toBe("[SendWeeklyBook] record failed");
		const everything = inspect(subject.logs, { depth: null });
		expect([KINDLE, EMAIL].filter((address) => everything.includes(address))).toEqual([]);
	});
});
