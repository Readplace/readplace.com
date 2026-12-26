import { GENERATED_CONTENT_OUTSIDE_A_REQUEST } from "@packages/domain/article";
import assert from "node:assert/strict";
import { strFromU8, unzipSync } from "fflate";
import { JSDOM } from "jsdom";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { MinutesSchema, shownSummary, type Viewer, viewerFor } from "@packages/domain/article";
import { UserIdSchema } from "@packages/domain/user";
import { ReaderReadyEmailSentEvent } from "@packages/infra-components";
import { Logger } from "@packages/logger";
import type { ArticleCrawl } from "@packages/provider-contracts/article-crawl";
import { DigestPageCursorSchema } from "@packages/provider-contracts/article-store";
import type { GeneratedSummary } from "@packages/provider-contracts/article-summary";
import type { UserContact } from "@packages/provider-contracts/auth";
import { EmailRejectedError } from "@packages/provider-contracts/email";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-store";
import { initInMemoryGeneratedSummary } from "@packages/test-fixtures/providers/article-summary";
import { initInMemoryEmail } from "@packages/test-fixtures/providers/email";
import { initInMemoryReaderReadyState } from "@packages/test-fixtures/providers/reader-ready-state";
import { initInMemorySubscriptionProviders } from "@packages/test-fixtures/providers/subscription-providers";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { buildSqsEvent } from "@packages/test-fixtures/sqs";
import { initQueueDigestUnsubscribeToken } from "../domain/email/queue-digest-unsubscribe-token";
import { initEmitQueueDigestEvent, type QueueDigestLogEvent } from "../observability/queue-digest-events";
import { CONSENT_SEED_ARTICLE_URL } from "../web/oauth/consent-seed-save";
import { initReadArticleContentOrThrow } from "@packages/article-store";
import { initBuildQueueDigestBook } from "../web/queue-digest-book";
import { initBuildBookEpub } from "../web/shared/epub/book-epub";
import type { RequestResolutionOnView } from "../domain/resolve-on-view/request-resolution-on-view";
import { initSendQueueDigestHandler, type SendQueueDigestDeps } from "./send-queue-digest-handler";

const USER_ID = UserIdSchema.parse("user-1");
const MESSAGE_ID = "msg-1";
const SEND_INSTANT = new Date("2026-06-10T12:00:00.000Z");
const HOUR_MS = 60 * 60 * 1000;
const COOLDOWN_MS = 5.5 * HOUR_MS;
const REGULAR_DIGEST_MIN_GAP_MS = 47.5 * HOUR_MS;
const MIN_SAVE_AGE_MS = 24 * HOUR_MS;
const MAX_DIGEST_ITEMS = 10;
const MAX_CANDIDATES_READ = 50;
const UNSUBSCRIBE_SECRET = "queue-digest-test-secret";
const TRIAL_ENDS_TEN_DAYS_OUT = "2026-06-20T12:00:00.000Z";
const TRIAL_ENDS_EIGHTY_HOURS_OUT = "2026-06-13T20:00:00.000Z";
const VERIFIED_CONTACT: UserContact = {
	email: "reader@example.com",
	emailVerified: true,
	queueDigestOptOutAt: undefined,
	registeredAt: undefined,
	earlyIntentionalSaves: 0,
};

const hoursBefore = (hours: number, instant: Date = SEND_INSTANT) => new Date(instant.getTime() - hours * HOUR_MS);
const DAY_OLD_SAVE = hoursBefore(30);

interface LogLine {
	level: "info" | "warn" | "error" | "debug";
	message: unknown;
	data: unknown;
}

function createSubject(options: { contact?: UserContact | null; overrides?: Partial<SendQueueDigestDeps> } = {}) {
	const clock = { now: SEND_INSTANT };
	const articleStore = initInMemoryArticleStore();
	const summaries = initInMemoryGeneratedSummary({ findItemOwner: async () => undefined });
	const readerReady = initInMemoryReaderReadyState();
	const subscriptions = initInMemorySubscriptionProviders({ now: () => clock.now });
	const email = initInMemoryEmail();
	const token = initQueueDigestUnsubscribeToken(UNSUBSCRIBE_SECRET);
	const published: Array<{ detailType: string; detail: unknown }> = [];
	const pageReads: Array<{ limit: number; candidates: number }> = [];
	const events: QueueDigestLogEvent[] = [];
	const logs: LogLine[] = [];
	const crawls = new Map<string, ArticleCrawl>();
	const resolutionRequests: Parameters<RequestResolutionOnView>[0][] = [];
	const contact = options.contact === undefined ? VERIFIED_CONTACT : options.contact;
	const deps: SendQueueDigestDeps = {
		enrollStarter: async () => {},
		processStarter: async () => false,
		findUserContactByUserId: async () => contact,
		findSubscriptionByUserId: subscriptions.findByUserId,
		findReaderReadyEmailState: readerReady.findReaderReadyEmailState,
		findUnreadSavesForDigest: async (query) => {
			const page = await articleStore.findUnreadSavesForDigest(query);
			pageReads.push({ limit: query.limit, candidates: page.candidates.length });
			return page;
		},
		findGeneratedSummary: summaries.findGeneratedSummary,
		findArticleCrawlStatus: async (url) => crawls.get(url),
		requestResolutionOnView: async (params) => {
			resolutionRequests.push(params);
			return new Map();
		},
		readArticleContent: initReadArticleContentOrThrow({
			findItemOwner: async () => undefined,
			storageProviderQueryOrder: [articleStore.readContent],
		}),
		buildQueueDigestBook: initBuildQueueDigestBook({
			buildBookEpub: initBuildBookEpub({ readArticleImage: articleStore.readArticleImage, logError: () => {} }),
			maxImageBytes: 1_000_000,
		}),
		claimReaderReadyEmailSlot: readerReady.claimReaderReadyEmailSlot,
		releaseReaderReadyEmailSlot: readerReady.releaseReaderReadyEmailSlot,
		claimPayDigest: subscriptions.claimPayDigest,
		releasePayDigest: subscriptions.releasePayDigest,
		markReaderReadyEmailSent: articleStore.markReaderReadyEmailSent,
		sendEmail: email.sendEmail,
		publishEvent: async (event, detail) => {
			published.push({ detailType: event.detailType, detail });
		},
		emitQueueDigestEvent: initEmitQueueDigestEvent({
			logger: {
				info: (line) => { events.push(line); },
				warn: () => {},
				error: () => {},
				debug: () => {},
			},
			now: () => clock.now,
		}),
		signUnsubscribeToken: token.sign,
		appOrigin: "https://readplace.com",
		cooldownMs: COOLDOWN_MS,
		regularDigestMinGapMs: REGULAR_DIGEST_MIN_GAP_MS,
		minSaveAgeMs: MIN_SAVE_AGE_MS,
		maxDigestItems: MAX_DIGEST_ITEMS,
		maxCandidatesRead: MAX_CANDIDATES_READ,
		now: () => clock.now,
		logger: Logger.from({
			info: (message, data) => { logs.push({ level: "info", message, data }); },
			warn: (message, data) => { logs.push({ level: "warn", message, data }); },
			error: (message, data) => { logs.push({ level: "error", message, data }); },
			debug: (message, data) => { logs.push({ level: "debug", message, data }); },
		}),
		...options.overrides,
	};
	const handler = initSendQueueDigestHandler(deps);
	const runBody = (record: { messageId: string; body: string }) =>
		handler(buildSqsEvent([record]), buildLambdaContext(), () => {});
	const run = (messageId: string = MESSAGE_ID) =>
		runBody({ messageId, body: JSON.stringify({ detail: { userId: USER_ID } }) });
	return {
		run,
		runBody,
		clock,
		articleStore,
		summaries,
		readerReady,
		subscriptions,
		email,
		token,
		published,
		pageReads,
		events,
		logs,
		crawls,
		resolutionRequests,
	};
}

type Subject = ReturnType<typeof createSubject>;

async function saveArticle(subject: Subject, input: { url: string; title: string; savedAt: Date }) {
	await subject.articleStore.saveArticle({
		userId: USER_ID,
		url: input.url,
		metadata: { title: input.title, siteName: "example.com", excerpt: "", wordCount: 400 },
		estimatedReadTime: MinutesSchema.parse(2),
		provenance: { kind: "web" },
		savedAt: input.savedAt,
		saveTrigger: "manual",
	});
}

async function saveReadyArticle(subject: Subject, input: { url: string; title: string; savedAt: Date }) {
	await saveArticle(subject, input);
	await subject.articleStore.setReaderAvailableAt({ url: input.url, at: input.savedAt });
	await subject.articleStore.writeContent({ url: input.url, content: `<p>${input.title} body.</p>` });
	await subject.summaries.markSummaryReady({
		url: input.url,
		summary: `${input.title} summary.`,
		excerpt: `${input.title} teaser.`,
	});
}

async function emailSentAtByUrl(subject: Subject): Promise<Map<string, Date | undefined>> {
	const page = await subject.articleStore.findUnreadSavesForDigest({
		userId: USER_ID,
		savedAtOrBefore: new Date("2030-01-01T00:00:00.000Z"),
		emailFilter: { kind: "any" },
		limit: 100,
		cursor: undefined,
	});
	return new Map(page.candidates.map((candidate) => [candidate.article.url, candidate.emailSentAt]));
}

function onlySentEmail(subject: Subject) {
	const sent = subject.email.getSentEmails();
	assert.equal(sent.length, 1, "expected exactly one email");
	const [message] = sent;
	assert(message);
	return message;
}

function cardTitlesOf(text: string | undefined): string[] {
	assert(text, "the digest carries a text/plain part");
	return text
		.split("\n\n")
		.map((block) => block.split("\n"))
		.filter(([, url]) => url !== undefined && new URL(url).searchParams.get("utm_content") === "article")
		.map(([title]) => title ?? "");
}

function bookOf(message: { attachments?: readonly { filename: string; contentType: string; content: Uint8Array }[] }) {
	assert.equal(message.attachments?.length, 1, "the digest carries exactly one attachment");
	const [book] = message.attachments ?? [];
	assert(book);
	const nav = unzipSync(book.content)["OEBPS/nav.xhtml"];
	assert(nav, "the attachment is an EPUB with a table of contents");
	return {
		filename: book.filename,
		contentType: book.contentType,
		chapterTitles: [...new JSDOM(strFromU8(nav)).window.document.querySelectorAll("nav li")].map(
			(entry) => entry.textContent,
		),
	};
}

function linkUrlsOf(html: string): URL[] {
	return [...new JSDOM(html).window.document.querySelectorAll("a[href]")].map(
		(anchor) => new URL(anchor.getAttribute("href") ?? ""),
	);
}

function campaignsOf(html: string): string[] {
	return [...new Set(linkUrlsOf(html).map((url) => url.searchParams.get("utm_campaign")))].map(String);
}

function skipReasonsOf(subject: Subject): unknown[] {
	return subject.logs
		.filter((line) => line.message === "[SendQueueDigest] skipped")
		.map((line) => line.data);
}

describe("initSendQueueDigestHandler", () => {
	it("sends a due pay digest before offering the starter", async () => {
		let starters = 0;
		const subject = createSubject({
			overrides: {
				processStarter: async () => {
					starters++;
					return true;
				},
			},
		});
		await subject.subscriptions.upsertTrialing({
			userId: USER_ID,
			trialEndsAt: TRIAL_ENDS_EIGHTY_HOURS_OUT,
		});
		await saveReadyArticle(subject, {
			url: "https://example.com/payment",
			title: "Payment pick",
			savedAt: DAY_OLD_SAVE,
		});
		await subject.run();
		expect(starters).toBe(0);
		expect(subject.email.getSentEmails()).toHaveLength(1);
		await subject.run("starter-opportunity");
		expect(starters).toBe(1);
		expect(subject.email.getSentEmails()).toHaveLength(1);
	});
	it.each([
		{ starter: "takes this opportunity", handled: true, campaigns: [] },
		{ starter: "has nothing to send", handled: false, campaigns: [["regular"]] },
	])("sends the regular digest only when the starter $starter", async ({ handled, campaigns }) => {
		const subject = createSubject({ overrides: { processStarter: async () => handled } });
		await subject.subscriptions.upsertActive({ userId: USER_ID, subscriptionId: "sub", customerId: "customer" });
		await saveReadyArticle(subject, { url: "https://example.com/alpha", title: "Alpha", savedAt: DAY_OLD_SAVE });

		await subject.run();

		expect(subject.email.getSentEmails().map((message) => campaignsOf(message.html))).toEqual(campaigns);
	});
	it.each<{ record: string; arrange: (subject: Subject) => Promise<unknown>; calls: Array<[string, string]> }>([
		{
			record: "an ordinary digest record",
			arrange: (subject) =>
				subject.subscriptions.upsertActive({ userId: USER_ID, subscriptionId: "sub", customerId: "customer" }),
			calls: [
				["enrollStarter", USER_ID],
				["processStarter", USER_ID],
			],
		},
		{
			record: "a record due a pay digest",
			arrange: (subject) =>
				subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_EIGHTY_HOURS_OUT }),
			calls: [["enrollStarter", USER_ID]],
		},
		{
			record: "this message's own redrive",
			arrange: async (subject) => {
				await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_TEN_DAYS_OUT });
				await subject.readerReady.claimReaderReadyEmailSlot({
					userId: USER_ID,
					now: new Date(SEND_INSTANT.getTime() - 5 * 60 * 1000),
					cooldownMs: COOLDOWN_MS,
					messageId: MESSAGE_ID,
					urls: ["https://example.com/alpha"],
				});
			},
			calls: [],
		},
	])("enrolls the reader before offering the starter on $record", async ({ arrange, calls }) => {
		const starterCalls: Array<[string, string]> = [];
		const subject = createSubject({
			overrides: {
				enrollStarter: async (userId) => {
					starterCalls.push(["enrollStarter", userId]);
				},
				processStarter: async (userId) => {
					starterCalls.push(["processStarter", userId]);
					return false;
				},
			},
		});
		await arrange(subject);
		await saveReadyArticle(subject, { url: "https://example.com/alpha", title: "Alpha", savedAt: DAY_OLD_SAVE });

		await subject.run();

		expect(starterCalls).toEqual(calls);
	});
	it("writes a due pay digest in the language stored on the reader's account", async () => {
		const subject = createSubject({ contact: { ...VERIFIED_CONTACT, locale: "en-AU" } });
		await subject.subscriptions.upsertTrialing({
			userId: USER_ID,
			trialEndsAt: TRIAL_ENDS_EIGHTY_HOURS_OUT,
		});
		await saveReadyArticle(subject, {
			url: "https://example.com/payment",
			title: "Payment pick",
			savedAt: DAY_OLD_SAVE,
		});

		await subject.run();

		expect(onlySentEmail(subject).html).toContain('<html lang="en-AU">');
	});

	it("writes a due pay digest in the language the reader's browser last asked for when the account follows System Settings", async () => {
		const subject = createSubject({ contact: { ...VERIFIED_CONTACT, systemLocale: "en-AU" } });
		await subject.subscriptions.upsertTrialing({
			userId: USER_ID,
			trialEndsAt: TRIAL_ENDS_EIGHTY_HOURS_OUT,
		});
		await saveReadyArticle(subject, {
			url: "https://example.com/payment",
			title: "Payment pick",
			savedAt: DAY_OLD_SAVE,
		});

		await subject.run();

		expect(onlySentEmail(subject).html).toContain('<html lang="en-AU">');
	});

	it("still sends a due pay digest when the starter insertion fails", async () => {
		const failure = new Error("transaction cancelled");
		const subject = createSubject({
			overrides: {
				enrollStarter: async () => {
					throw failure;
				},
			},
		});
		await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_EIGHTY_HOURS_OUT });
		await saveReadyArticle(subject, {
			url: "https://example.com/payment",
			title: "Payment pick",
			savedAt: DAY_OLD_SAVE,
		});

		const result = await subject.run();

		expect(result).toEqual({ batchItemFailures: [] });
		expect(campaignsOf(onlySentEmail(subject).html)).toEqual(["pay"]);
		expect(subject.logs.filter((line) => line.level === "error")).toEqual([
			{
				level: "error",
				message: "[SendQueueDigest] starter enrollment failed",
				data: { userId: USER_ID, error: failure },
			},
		]);
	});
	it.each([
		"regular",
		"payment",
	])("excludes HN suggestions from %s while keeping ordinary Gmail articles", async (kind) => {
		const subject = createSubject();
		if (kind === "payment")
			await subject.subscriptions.upsertTrialing({
				userId: USER_ID,
				trialEndsAt: TRIAL_ENDS_EIGHTY_HOURS_OUT,
			});
		else
			await subject.subscriptions.upsertActive({
				userId: USER_ID,
				subscriptionId: "sub",
				customerId: "customer",
			});
		for (const [slug, provenance] of [
			[
				"hn",
				{
					kind: "hn-suggestion",
					campaignId: "hn-starter-v1",
					snapshotAt: SEND_INSTANT.toISOString(),
					hnItemId: 1,
					rank: 1,
				},
			],
			["seed", { kind: "founder-seed" }],
			["gmail", { kind: "email", senderEmail: "newsletter@sender.com" }],
		] satisfies Array<[string, import("@packages/domain/article").SaveProvenance]>) {
			const url = `https://example.com/${slug}`;
			await subject.articleStore.saveArticle({
				userId: USER_ID,
				url,
				provenance,
				metadata: { title: slug, siteName: "Site", excerpt: "", wordCount: 200 },
				estimatedReadTime: MinutesSchema.parse(1),
				savedAt: DAY_OLD_SAVE,
				saveTrigger: "manual",
			});
			await subject.articleStore.setReaderAvailableAt({ url, at: DAY_OLD_SAVE });
			await subject.articleStore.writeContent({ url, content: `<p>${slug}</p>` });
			await subject.summaries.markSummaryReady({ url, summary: "Summary" });
		}
		await subject.run();
		expect(cardTitlesOf(onlySentEmail(subject).text)).toEqual(["gmail"]);
	});
	describe("regular digest", () => {
		it("emails the reader's own unread ready saves at least the minimum save age old, stamps them at the send instant, and records one send", async () => {
			const subject = createSubject();
			await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_TEN_DAYS_OUT });
			await saveReadyArticle(subject, { url: "https://example.com/alpha", title: "Alpha", savedAt: hoursBefore(24) });
			await saveReadyArticle(subject, { url: "https://example.com/beta", title: "Beta", savedAt: hoursBefore(48) });
			await saveReadyArticle(subject, {
				url: "https://example.com/too-fresh",
				title: "Too fresh",
				savedAt: new Date(hoursBefore(24).getTime() + 1),
			});

			const result = await subject.run();

			expect(result).toEqual({ batchItemFailures: [] });
			const sent = onlySentEmail(subject);
			expect(sent.from).toBe("Readplace <readplace@readplace.com>");
			expect(sent.to).toBe("reader@example.com");
			expect(sent.replyTo).toBe("fayner@readplace.com");
			expect(sent.subject).toBe("Waiting in your readlist");
			expect(cardTitlesOf(sent.text)).toEqual(["Alpha", "Beta"]);
			expect(sent.html).toContain("Alpha teaser.");
			expect(campaignsOf(sent.html)).toEqual(["regular"]);
			expect(new Set(linkUrlsOf(sent.html).map((url) => url.searchParams.get("utm_term")))).toEqual(
				new Set([MESSAGE_ID]),
			);
			expect(sent.headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
			const oneClick = new URL((sent.headers?.["List-Unsubscribe"] ?? "").replace(/^<|>$/g, ""));
			expect(subject.token.verify(oneClick.searchParams.get("t") ?? "")).toBe(USER_ID);

			expect(await subject.readerReady.findReaderReadyEmailState(USER_ID)).toEqual({
				lastSentAt: SEND_INSTANT,
				lastMessageId: MESSAGE_ID,
			});
			expect(
				await subject.readerReady.claimReaderReadyEmailSlot({
					userId: USER_ID,
					now: SEND_INSTANT,
					cooldownMs: COOLDOWN_MS,
					messageId: MESSAGE_ID,
					urls: [],
				}),
			).toEqual({
				claimed: true,
				redelivery: true,
				claimedAt: SEND_INSTANT,
				urls: ["https://example.com/alpha", "https://example.com/beta"],
			});
			const stamps = await emailSentAtByUrl(subject);
			expect(stamps.get("https://example.com/alpha")).toEqual(SEND_INSTANT);
			expect(stamps.get("https://example.com/beta")).toEqual(SEND_INSTANT);
			expect(stamps.get("https://example.com/too-fresh")).toBeUndefined();
			expect(subject.published).toEqual([
				{
					detailType: ReaderReadyEmailSentEvent.detailType,
					detail: {
						userId: USER_ID,
						urls: ["https://example.com/alpha", "https://example.com/beta"],
						sentAt: SEND_INSTANT.toISOString(),
					},
				},
			]);
			expect(subject.events).toEqual([
				{
					stream: "analytics",
					event: "queue_digest_sent",
					timestamp: SEND_INSTANT.toISOString(),
					user_id: USER_ID,
					send_id: MESSAGE_ID,
					kind: "regular",
					item_count: 2,
					previously_emailed_count: 0,
					tier: "trial",
					trial_day: 5,
				},
			]);
		});

		it("writes the digest in the language stored on the reader's account", async () => {
			const subject = createSubject({ contact: { ...VERIFIED_CONTACT, locale: "en-AU" } });
			await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_TEN_DAYS_OUT });
			await saveReadyArticle(subject, { url: "https://example.com/alpha", title: "Alpha", savedAt: DAY_OLD_SAVE });

			await subject.run();

			expect(onlySentEmail(subject).html).toContain('<html lang="en-AU">');
		});

		it("writes the digest in the language the reader's browser last asked for when the account follows System Settings", async () => {
			const subject = createSubject({ contact: { ...VERIFIED_CONTACT, systemLocale: "en-AU" } });
			await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_TEN_DAYS_OUT });
			await saveReadyArticle(subject, { url: "https://example.com/alpha", title: "Alpha", savedAt: DAY_OLD_SAVE });

			await subject.run();

			expect(onlySentEmail(subject).html).toContain('<html lang="en-AU">');
		});

		it("writes the digest in en-US when the account has no stored language", async () => {
			const subject = createSubject();
			await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_TEN_DAYS_OUT });
			await saveReadyArticle(subject, { url: "https://example.com/alpha", title: "Alpha", savedAt: DAY_OLD_SAVE });

			await subject.run();

			expect(onlySentEmail(subject).html).toContain('<html lang="en-US">');
		});

		it("sends the digest to the reader alone, so no other mailbox holds their one-click unsubscribe", async () => {
			const subject = createSubject();
			await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_TEN_DAYS_OUT });
			await saveReadyArticle(subject, { url: "https://example.com/alpha", title: "Alpha", savedAt: DAY_OLD_SAVE });

			await subject.run();

			const sent = onlySentEmail(subject);
			expect(sent.headers).toHaveProperty("List-Unsubscribe");
			expect(sent).not.toHaveProperty("bcc");
		});

		it("records a paying member's digest with no trial day", async () => {
			const subject = createSubject();
			await subject.subscriptions.upsertActive({ userId: USER_ID, subscriptionId: "sub_1", customerId: "cus_1" });
			await saveReadyArticle(subject, { url: "https://example.com/alpha", title: "Alpha", savedAt: DAY_OLD_SAVE });

			await subject.run();

			expect(campaignsOf(onlySentEmail(subject).html)).toEqual(["regular"]);
			expect(subject.events).toEqual([
				expect.objectContaining({ event: "queue_digest_sent", kind: "regular", tier: "paid", trial_day: null }),
			]);
		});

		it("gives a trialist who pressed cancel a regular digest even inside the pay window", async () => {
			const subject = createSubject();
			await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_EIGHTY_HOURS_OUT });
			await subject.subscriptions.markPendingCancellation({
				userId: USER_ID,
				cancellationEffectiveAt: TRIAL_ENDS_EIGHTY_HOURS_OUT,
			});
			await saveReadyArticle(subject, { url: "https://example.com/alpha", title: "Alpha", savedAt: DAY_OLD_SAVE });

			await subject.run();

			expect(campaignsOf(onlySentEmail(subject).html)).toEqual(["regular"]);
			expect((await subject.subscriptions.findByUserId(USER_ID))?.payDigestEmailSentAt).toBeUndefined();
			expect(subject.events).toEqual([
				expect.objectContaining({ event: "queue_digest_sent", kind: "regular", tier: "trial", trial_day: 11 }),
			]);
		});

		it("records no trial day for a trialist whose trial was extended past fourteen days", async () => {
			const subject = createSubject();
			await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: "2026-07-09T12:00:00.000Z" });
			await saveReadyArticle(subject, { url: "https://example.com/alpha", title: "Alpha", savedAt: DAY_OLD_SAVE });

			await subject.run();

			expect(campaignsOf(onlySentEmail(subject).html)).toEqual(["regular"]);
			expect(subject.events).toEqual([
				expect.objectContaining({ event: "queue_digest_sent", kind: "regular", tier: "trial", trial_day: null }),
			]);
		});

		it.each<[string, number | null, string]>([
			["exactly fourteen days", 1, "2026-06-24T12:00:00.000Z"],
			["fourteen days and a millisecond", null, "2026-06-24T12:00:00.001Z"],
		])("records a trialist with %s left as trial day %p", async (_left, trialDay, trialEndsAt) => {
			const subject = createSubject();
			await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt });
			await saveReadyArticle(subject, { url: "https://example.com/alpha", title: "Alpha", savedAt: DAY_OLD_SAVE });

			await subject.run();

			expect(subject.events).toEqual([
				expect.objectContaining({ event: "queue_digest_sent", kind: "regular", tier: "trial", trial_day: trialDay }),
			]);
		});
	});

	describe("item selection", () => {
		it("lists the ten newest ready saves, newest first, and leaves older ones for a later digest", async () => {
			const subject = createSubject();
			await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_TEN_DAYS_OUT });
			for (let index = 1; index <= 12; index++) {
				await saveReadyArticle(subject, {
					url: `https://example.com/${index}`,
					title: `Article ${index}`,
					savedAt: hoursBefore(100 - index),
				});
			}

			await subject.run();

			expect(cardTitlesOf(onlySentEmail(subject).text)).toEqual([
				"Article 12",
				"Article 11",
				"Article 10",
				"Article 9",
				"Article 8",
				"Article 7",
				"Article 6",
				"Article 5",
				"Article 4",
				"Article 3",
			]);
			const stamps = await emailSentAtByUrl(subject);
			expect(stamps.get("https://example.com/2")).toBeUndefined();
			expect(stamps.get("https://example.com/1")).toBeUndefined();
			expect(stamps.get("https://example.com/3")).toEqual(SEND_INSTANT);
		});

		it("leaves out the welcome article seeded at signup and still fills ten cards from one page", async () => {
			const subject = createSubject();
			await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_TEN_DAYS_OUT });
			for (let index = 1; index <= 10; index++) {
				await saveReadyArticle(subject, {
					url: `https://example.com/${index}`,
					title: `Article ${index}`,
					savedAt: hoursBefore(100 - index),
				});
			}
			await saveReadyArticle(subject, { url: CONSENT_SEED_ARTICLE_URL, title: "Welcome", savedAt: hoursBefore(30) });

			await subject.run();

			const titles = cardTitlesOf(onlySentEmail(subject).text);
			expect(titles).toHaveLength(10);
			expect(titles[0]).toBe("Article 10");
			expect(titles[9]).toBe("Article 1");
			expect(subject.pageReads).toEqual([{ limit: 11, candidates: 11 }]);
			expect((await emailSentAtByUrl(subject)).get(CONSENT_SEED_ARTICLE_URL)).toBeUndefined();
		});

		it("keeps paging past a page with nothing ready yet", async () => {
			const subject = createSubject();
			await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_TEN_DAYS_OUT });
			await saveReadyArticle(subject, { url: "https://example.com/ready", title: "Ready", savedAt: hoursBefore(80) });
			for (let index = 1; index <= 11; index++) {
				await saveArticle(subject, {
					url: `https://example.com/loading-${index}`,
					title: `Loading ${index}`,
					savedAt: hoursBefore(40 - index),
				});
			}

			await subject.run();

			expect(cardTitlesOf(onlySentEmail(subject).text)).toEqual(["Ready"]);
		});

		it("stops reading after fifty candidates when none of them is ready", async () => {
			const subject = createSubject();
			await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_TEN_DAYS_OUT });
			for (let index = 1; index <= 60; index++) {
				await saveArticle(subject, {
					url: `https://example.com/loading-${index}`,
					title: `Loading ${index}`,
					savedAt: hoursBefore(100 - index),
				});
			}

			await subject.run();

			expect(subject.email.getSentEmails()).toEqual([]);
			expect(subject.pageReads.map((read) => read.limit)).toEqual([11, 11, 11, 11, 6]);
			expect(subject.pageReads.reduce((sum, read) => sum + read.candidates, 0)).toBe(MAX_CANDIDATES_READ);
			expect(skipReasonsOf(subject)).toEqual([{ userId: USER_ID, reason: "no-eligible-items" }]);
		});
	});

	describe("read budget", () => {
		it("stops after the fifty-row read budget even when the index keeps handing back pages the filter emptied", async () => {
			const pageLimits: number[] = [];
			const subject = createSubject({
				overrides: {
					findUnreadSavesForDigest: async ({ limit }) => {
						pageLimits.push(limit);
						assert(pageLimits.length <= 20, "the handler must stop paging on its own");
						return { candidates: [], nextCursor: DigestPageCursorSchema.parse(`page-${pageLimits.length}`) };
					},
				},
			});
			await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_TEN_DAYS_OUT });

			const result = await subject.run();

			expect(result).toEqual({ batchItemFailures: [] });
			expect(pageLimits).toEqual([11, 11, 11, 11, 6]);
			expect(skipReasonsOf(subject)).toEqual([{ userId: USER_ID, reason: "no-eligible-items" }]);
		});
	});

	describe("reader-ready gate", () => {
		const NOT_READY_URL = "https://example.com/not-ready";
		const failedSummary: GeneratedSummary = { status: "failed", reason: "model refused" };

		const notReadyCases: Array<[string, (subject: Subject) => Promise<void>, Partial<SendQueueDigestDeps>]> = [
			[
				"its reader view never loaded",
				async (subject) => {
					await subject.summaries.markSummaryReady({ url: NOT_READY_URL, summary: "Summarised." });
				},
				{},
			],
			[
				"its content was purged",
				async (subject) => {
					await subject.articleStore.setReaderAvailableAt({ url: NOT_READY_URL, at: hoursBefore(40) });
					await subject.summaries.markSummaryReady({ url: NOT_READY_URL, summary: "Gone." });
					await subject.articleStore.setPurgedAt({ url: NOT_READY_URL, at: hoursBefore(2) });
				},
				{},
			],
			[
				"its summary has no row yet",
				async (subject) => {
					await subject.articleStore.setReaderAvailableAt({ url: NOT_READY_URL, at: hoursBefore(40) });
				},
				{},
			],
			[
				"its summary is still pending",
				async (subject) => {
					await subject.articleStore.setReaderAvailableAt({ url: NOT_READY_URL, at: hoursBefore(40) });
					await subject.summaries.markSummaryPending({ url: NOT_READY_URL });
				},
				{},
			],
			[
				"its summary was skipped",
				async (subject) => {
					await subject.articleStore.setReaderAvailableAt({ url: NOT_READY_URL, at: hoursBefore(40) });
					await subject.summaries.markSummarySkipped({ url: NOT_READY_URL, reason: "too short" });
				},
				{},
			],
			[
				"its summary failed",
				async (subject) => {
					await subject.articleStore.setReaderAvailableAt({ url: NOT_READY_URL, at: hoursBefore(40) });
				},
				{ findGeneratedSummary: async ({ url, viewer }) => shownSummary({ generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, url, viewer, ownerUserId: undefined, summary: failedSummary })},
			],
		];

		it.each(notReadyCases)("neither lists nor stamps a save when %s", async (_label, arrange, overrides) => {
			const subject = createSubject({ overrides });
			await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_TEN_DAYS_OUT });
			await saveArticle(subject, { url: NOT_READY_URL, title: "Not ready", savedAt: hoursBefore(40) });
			await arrange(subject);

			const result = await subject.run();

			expect(result).toEqual({ batchItemFailures: [] });
			expect(subject.email.getSentEmails()).toEqual([]);
			expect(skipReasonsOf(subject)).toEqual([{ userId: USER_ID, reason: "no-eligible-items" }]);
			expect((await emailSentAtByUrl(subject)).get(NOT_READY_URL)).toBeUndefined();
			expect(await subject.readerReady.findReaderReadyEmailState(USER_ID)).toEqual({
				lastSentAt: undefined,
				lastMessageId: undefined,
			});
		});

		it("lists a save that was still loading at one digest in the next digest once it is ready", async () => {
			const subject = createSubject();
			await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_TEN_DAYS_OUT });
			await saveReadyArticle(subject, { url: "https://example.com/ready", title: "Ready", savedAt: hoursBefore(50) });
			await saveArticle(subject, { url: NOT_READY_URL, title: "Loading", savedAt: hoursBefore(40) });
			await subject.run();
			await subject.articleStore.setReaderAvailableAt({ url: NOT_READY_URL, at: hoursBefore(1) });
			await subject.articleStore.writeContent({ url: NOT_READY_URL, content: "<p>Loaded.</p>" });
			await subject.summaries.markSummaryReady({ url: NOT_READY_URL, summary: "Loaded.", excerpt: "Loaded teaser." });
			const nextTick = new Date(SEND_INSTANT.getTime() + 48 * HOUR_MS);
			subject.clock.now = nextTick;

			await subject.run("msg-2");

			const [first, second] = subject.email.getSentEmails();
			expect(cardTitlesOf(first?.text)).toEqual(["Ready"]);
			expect(cardTitlesOf(second?.text)).toEqual(["Loading"]);
			expect((await emailSentAtByUrl(subject)).get(NOT_READY_URL)).toEqual(nextTick);
		});
	});

	describe("resolution of saves that are not ready", () => {
		const FAILED_CRAWL: ArticleCrawl = { status: "failed", reason: "blocked", outcomeRevision: 1 };

		it("asks to resolve a save whose reader view never loaded and leaves it out of this digest", async () => {
			const subject = createSubject();
			await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_TEN_DAYS_OUT });
			await saveReadyArticle(subject, { url: "https://example.com/ready", title: "Ready", savedAt: hoursBefore(50) });
			await saveArticle(subject, { url: "https://example.com/parked", title: "Parked", savedAt: hoursBefore(40) });
			subject.crawls.set("https://example.com/parked", FAILED_CRAWL);

			await subject.run();

			expect(cardTitlesOf(onlySentEmail(subject).text)).toEqual(["Ready"]);
			expect(subject.resolutionRequests).toEqual([
				{
					surface: "queue-digest",
					viewer: viewerFor(USER_ID),
					generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
					viewerCanCapture: false,
					articles: [{ url: "https://example.com/parked", crawl: FAILED_CRAWL, summary: undefined }],
				},
			]);
			expect((await emailSentAtByUrl(subject)).get("https://example.com/parked")).toBeUndefined();
		});

		it("asks to resolve a loaded save whose summary was skipped, handing over the summary it read", async () => {
			const subject = createSubject();
			await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_TEN_DAYS_OUT });
			await saveArticle(subject, { url: "https://example.com/skipped", title: "Skipped", savedAt: hoursBefore(40) });
			await subject.articleStore.setReaderAvailableAt({ url: "https://example.com/skipped", at: hoursBefore(40) });
			await subject.summaries.markSummarySkipped({ url: "https://example.com/skipped", reason: "awaiting-reader" });
			subject.crawls.set("https://example.com/skipped", { status: "ready" });

			await subject.run();

			expect(subject.email.getSentEmails()).toEqual([]);
			expect(subject.resolutionRequests.map((request) => request.articles)).toEqual([
				[
					{
						url: "https://example.com/skipped",
						crawl: { status: "ready" },
						summary: { status: "skipped", reason: "awaiting-reader" },
					},
				],
			]);
		});

		it("asks to resolve at most ten saves in one run, however many pages it reads", async () => {
			const subject = createSubject();
			await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_TEN_DAYS_OUT });
			for (let index = 1; index <= 30; index++) {
				await saveArticle(subject, {
					url: `https://example.com/loading-${index}`,
					title: `Loading ${index}`,
					savedAt: hoursBefore(100 - index),
				});
			}

			await subject.run();

			expect(subject.pageReads.length).toBeGreaterThan(1);
			expect(subject.resolutionRequests.flatMap((request) => request.articles)).toHaveLength(MAX_DIGEST_ITEMS);
			expect(subject.resolutionRequests.flatMap((request) => request.articles.map((article) => article.url))).toEqual(
				Array.from({ length: MAX_DIGEST_ITEMS }, (_, offset) => `https://example.com/loading-${30 - offset}`),
			);
		});

		it("asks nothing when every listed save is ready", async () => {
			const subject = createSubject();
			await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_TEN_DAYS_OUT });
			await saveReadyArticle(subject, { url: "https://example.com/ready", title: "Ready", savedAt: hoursBefore(50) });

			await subject.run();

			expect(cardTitlesOf(onlySentEmail(subject).text)).toEqual(["Ready"]);
			expect(subject.resolutionRequests).toEqual([]);
		});

		it("asks nothing for a save whose content was purged", async () => {
			const subject = createSubject();
			await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_TEN_DAYS_OUT });
			await saveArticle(subject, { url: "https://example.com/purged", title: "Purged", savedAt: hoursBefore(40) });
			await subject.articleStore.setPurgedAt({ url: "https://example.com/purged", at: hoursBefore(2) });

			await subject.run();

			expect(subject.resolutionRequests).toEqual([]);
		});
	});

	describe("streamed skips", () => {
		it("skips a reader with no contact row as unverified", async () => {
			const subject = createSubject({ contact: null });
			await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_TEN_DAYS_OUT });

			await subject.run();

			expect(subject.email.getSentEmails()).toEqual([]);
			expect(subject.events).toEqual([
				{
					stream: "analytics",
					event: "queue_digest_skipped",
					timestamp: SEND_INSTANT.toISOString(),
					user_id: USER_ID,
					tier: "trial",
					reason: "no-verified-email",
				},
			]);
		});

		it("skips a reader whose email is not verified", async () => {
			const subject = createSubject({ contact: { ...VERIFIED_CONTACT, emailVerified: false } });
			await subject.subscriptions.upsertActive({ userId: USER_ID, subscriptionId: "sub_1", customerId: "cus_1" });

			await subject.run();

			expect(subject.email.getSentEmails()).toEqual([]);
			expect(subject.events).toEqual([
				expect.objectContaining({ event: "queue_digest_skipped", tier: "paid", reason: "no-verified-email" }),
			]);
		});

		it("records a cancelled reader's skip under the free tier", async () => {
			const subject = createSubject({ contact: { ...VERIFIED_CONTACT, emailVerified: false } });
			await subject.subscriptions.upsertActive({ userId: USER_ID, subscriptionId: "sub_1", customerId: "cus_1" });
			await subject.subscriptions.markCancelledByUserId({ userId: USER_ID });

			await subject.run();

			expect(subject.events).toEqual([
				expect.objectContaining({ event: "queue_digest_skipped", tier: "free", reason: "no-verified-email" }),
			]);
		});

		it("skips a reader who unsubscribed from this digest", async () => {
			const subject = createSubject({
				contact: { ...VERIFIED_CONTACT, queueDigestOptOutAt: "2026-06-01T00:00:00.000Z" },
			});
			await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_TEN_DAYS_OUT });
			await saveReadyArticle(subject, { url: "https://example.com/alpha", title: "Alpha", savedAt: DAY_OLD_SAVE });

			await subject.run();

			expect(subject.email.getSentEmails()).toEqual([]);
			expect(subject.events).toEqual([
				expect.objectContaining({ event: "queue_digest_skipped", tier: "trial", reason: "unsubscribed" }),
			]);
		});

		it("skips a reader with no unread save old enough to list", async () => {
			const subject = createSubject();
			await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_TEN_DAYS_OUT });
			await saveReadyArticle(subject, { url: "https://example.com/fresh", title: "Fresh", savedAt: hoursBefore(2) });

			await subject.run();

			expect(subject.email.getSentEmails()).toEqual([]);
			expect(subject.events).toEqual([
				expect.objectContaining({ event: "queue_digest_skipped", tier: "trial", reason: "no-eligible-items" }),
			]);
			expect(await subject.readerReady.findReaderReadyEmailState(USER_ID)).toEqual({
				lastSentAt: undefined,
				lastMessageId: undefined,
			});
		});
	});

	describe("readers without trial or paid access", () => {
		const cases: Array<[string, (subject: Subject) => Promise<void>]> = [
			["a founding member with no subscription row", async () => {}],
			[
				"a trialist whose trial has ended",
				async (subject) => {
					await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: "2026-06-10T11:59:59.999Z" });
				},
			],
			[
				"a cancelled subscriber",
				async (subject) => {
					await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_TEN_DAYS_OUT });
					await subject.subscriptions.markCancelledByUserId({ userId: USER_ID });
				},
			],
			[
				"a cancellation that has taken effect",
				async (subject) => {
					await subject.subscriptions.upsertActive({ userId: USER_ID, subscriptionId: "sub_1", customerId: "cus_1" });
					await subject.subscriptions.markPendingCancellation({
						userId: USER_ID,
						cancellationEffectiveAt: "2026-06-10T12:00:00.000Z",
					});
				},
			],
		];

		it.each(cases)("sends nothing and streams nothing for %s", async (_label, arrange) => {
			const subject = createSubject();
			await arrange(subject);
			await saveReadyArticle(subject, { url: "https://example.com/alpha", title: "Alpha", savedAt: DAY_OLD_SAVE });

			const result = await subject.run();

			expect(result).toEqual({ batchItemFailures: [] });
			expect(subject.email.getSentEmails()).toEqual([]);
			expect(subject.events).toEqual([]);
			expect(skipReasonsOf(subject)).toEqual([{ userId: USER_ID, reason: "not-eligible-tier" }]);
		});
	});

	describe("cadence", () => {
		async function readyTrialist(subject: Subject) {
			await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_TEN_DAYS_OUT });
			await saveReadyArticle(subject, { url: "https://example.com/alpha", title: "Alpha", savedAt: hoursBefore(80) });
		}

		it("waits when another message sent a digest just inside the minimum gap, without claiming", async () => {
			const subject = createSubject();
			await readyTrialist(subject);
			await subject.readerReady.claimReaderReadyEmailSlot({
				userId: USER_ID,
				now: hoursBefore(47),
				cooldownMs: COOLDOWN_MS,
				messageId: "earlier-msg",
				urls: ["https://example.com/earlier"],
			});

			await subject.run();

			expect(subject.email.getSentEmails()).toEqual([]);
			expect(subject.events).toEqual([]);
			expect(skipReasonsOf(subject)).toEqual([{ userId: USER_ID, reason: "cadence" }]);
			expect(await subject.readerReady.findReaderReadyEmailState(USER_ID)).toEqual({
				lastSentAt: hoursBefore(47),
				lastMessageId: "earlier-msg",
			});
		});

		it("sends once the minimum gap has passed since the last digest", async () => {
			const subject = createSubject();
			await readyTrialist(subject);
			await subject.readerReady.claimReaderReadyEmailSlot({
				userId: USER_ID,
				now: hoursBefore(47.5),
				cooldownMs: COOLDOWN_MS,
				messageId: "earlier-msg",
				urls: ["https://example.com/earlier"],
			});

			await subject.run();

			expect(cardTitlesOf(onlySentEmail(subject).text)).toEqual(["Alpha"]);
		});

		it("waits when the pay digest went out 10 hours ago", async () => {
			const subject = createSubject();
			await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_EIGHTY_HOURS_OUT });
			await subject.subscriptions.claimPayDigest({
				userId: USER_ID,
				trialEndsAt: TRIAL_ENDS_EIGHTY_HOURS_OUT,
				messageId: "pay-msg",
				now: hoursBefore(10),
				urls: ["https://example.com/earlier"],
			});
			await saveReadyArticle(subject, { url: "https://example.com/alpha", title: "Alpha", savedAt: hoursBefore(80) });

			await subject.run();

			expect(subject.email.getSentEmails()).toEqual([]);
			expect(skipReasonsOf(subject)).toEqual([{ userId: USER_ID, reason: "cadence" }]);
		});

		it("lets this message's own redrive through, finishing the stamps at the original instant without sending again", async () => {
			const subject = createSubject();
			const claimedAt = new Date(SEND_INSTANT.getTime() - 5 * 60 * 1000);
			await readyTrialist(subject);
			await saveReadyArticle(subject, { url: "https://example.com/beta", title: "Beta", savedAt: hoursBefore(70) });
			await subject.readerReady.claimReaderReadyEmailSlot({
				userId: USER_ID,
				now: claimedAt,
				cooldownMs: COOLDOWN_MS,
				messageId: MESSAGE_ID,
				urls: ["https://example.com/beta", "https://example.com/alpha"],
			});
			await subject.articleStore.markReaderReadyEmailSent({ userId: USER_ID, url: "https://example.com/beta", at: claimedAt });

			const result = await subject.run();

			expect(result).toEqual({ batchItemFailures: [] });
			expect(subject.email.getSentEmails()).toEqual([]);
			expect(subject.events).toEqual([]);
			const stamps = await emailSentAtByUrl(subject);
			expect(stamps.get("https://example.com/alpha")).toEqual(claimedAt);
			expect(stamps.get("https://example.com/beta")).toEqual(claimedAt);
			expect(subject.published).toEqual([
				{
					detailType: ReaderReadyEmailSentEvent.detailType,
					detail: {
						userId: USER_ID,
						urls: ["https://example.com/beta", "https://example.com/alpha"],
						sentAt: claimedAt.toISOString(),
					},
				},
			]);
		});

		it("finishes this message's own redrive even when the first receive already stamped every save it listed", async () => {
			const subject = createSubject();
			const claimedAt = new Date(SEND_INSTANT.getTime() - 5 * 60 * 1000);
			await readyTrialist(subject);
			await subject.readerReady.claimReaderReadyEmailSlot({
				userId: USER_ID,
				now: claimedAt,
				cooldownMs: COOLDOWN_MS,
				messageId: MESSAGE_ID,
				urls: ["https://example.com/alpha"],
			});
			await subject.articleStore.markReaderReadyEmailSent({ userId: USER_ID, url: "https://example.com/alpha", at: claimedAt });

			const result = await subject.run();

			expect(result).toEqual({ batchItemFailures: [] });
			expect(subject.email.getSentEmails()).toEqual([]);
			expect(subject.events).toEqual([]);
			expect(skipReasonsOf(subject)).toEqual([]);
			expect(subject.published).toEqual([
				expect.objectContaining({
					detail: { userId: USER_ID, urls: ["https://example.com/alpha"], sentAt: claimedAt.toISOString() },
				}),
			]);
			expect(subject.logs).toContainEqual({
				level: "info",
				message: "[SendQueueDigest] sent digest",
				data: { userId: USER_ID, kind: "regular", itemCount: 1, redelivery: true },
			});
		});

		it("stamps only the saves the first receive emailed, even when another save turned ready since", async () => {
			const subject = createSubject();
			const claimedAt = new Date(SEND_INSTANT.getTime() - 5 * 60 * 1000);
			await readyTrialist(subject);
			await saveReadyArticle(subject, {
				url: "https://example.com/ready-since",
				title: "Ready since",
				savedAt: hoursBefore(40),
			});
			await subject.readerReady.claimReaderReadyEmailSlot({
				userId: USER_ID,
				now: claimedAt,
				cooldownMs: COOLDOWN_MS,
				messageId: MESSAGE_ID,
				urls: ["https://example.com/alpha"],
			});

			await subject.run();

			const stamps = await emailSentAtByUrl(subject);
			expect(stamps.get("https://example.com/alpha")).toEqual(claimedAt);
			expect(stamps.get("https://example.com/ready-since")).toBeUndefined();
			expect(subject.published).toEqual([
				expect.objectContaining({
					detail: { userId: USER_ID, urls: ["https://example.com/alpha"], sentAt: claimedAt.toISOString() },
				}),
			]);
		});

		it("leaves a concurrent flush's claim alone and warns", async () => {
			const subject = createSubject({
				overrides: { claimReaderReadyEmailSlot: async () => ({ claimed: false }) },
			});
			await readyTrialist(subject);

			const result = await subject.run();

			expect(result).toEqual({ batchItemFailures: [] });
			expect(subject.email.getSentEmails()).toEqual([]);
			expect(subject.logs).toContainEqual({
				level: "warn",
				message: "[SendQueueDigest] rate-limited",
				data: { userId: USER_ID, messageId: MESSAGE_ID },
			});
			expect((await emailSentAtByUrl(subject)).get("https://example.com/alpha")).toBeUndefined();
		});
	});

	describe("send failures", () => {
		async function readyTrialist(subject: Subject) {
			await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_TEN_DAYS_OUT });
			await saveReadyArticle(subject, { url: "https://example.com/alpha", title: "Alpha", savedAt: DAY_OLD_SAVE });
		}

		it("releases the claim when the provider rejects the email, so the redrive sends it", async () => {
			const subject = createSubject({
				overrides: {
					sendEmail: async () => {
						throw new EmailRejectedError({ statusCode: 422, message: "invalid to" });
					},
				},
			});
			await readyTrialist(subject);

			const result = await subject.run();

			expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: MESSAGE_ID }] });
			expect(await subject.readerReady.findReaderReadyEmailState(USER_ID)).toEqual({
				lastSentAt: undefined,
				lastMessageId: undefined,
			});
			expect((await emailSentAtByUrl(subject)).get("https://example.com/alpha")).toBeUndefined();
			expect(subject.events).toEqual([]);
		});

		it("keeps the claim when the send fails ambiguously, so the redrive cannot send a second copy", async () => {
			const subject = createSubject({
				overrides: {
					sendEmail: async () => {
						throw new Error("socket hang up");
					},
				},
			});
			await readyTrialist(subject);

			const result = await subject.run();

			expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: MESSAGE_ID }] });
			expect(await subject.readerReady.findReaderReadyEmailState(USER_ID)).toEqual({
				lastSentAt: SEND_INSTANT,
				lastMessageId: MESSAGE_ID,
			});
			expect((await emailSentAtByUrl(subject)).get("https://example.com/alpha")).toBeUndefined();
		});
	});

	describe("pay digest", () => {
		async function payWindowTrialist(subject: Subject) {
			await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_EIGHTY_HOURS_OUT });
		}

		it("resurfaces every unread ready save, emailed before or saved within the day, with the keep button, and claims the once-per-trial marker", async () => {
			const subject = createSubject();
			await payWindowTrialist(subject);
			const earlierDigest = hoursBefore(60);
			await saveReadyArticle(subject, { url: "https://example.com/emailed", title: "Emailed", savedAt: hoursBefore(90) });
			await subject.articleStore.markReaderReadyEmailSent({
				userId: USER_ID,
				url: "https://example.com/emailed",
				at: earlierDigest,
			});
			await saveReadyArticle(subject, { url: "https://example.com/older", title: "Older", savedAt: hoursBefore(30) });
			await saveReadyArticle(subject, { url: "https://example.com/fresh", title: "Fresh", savedAt: hoursBefore(1) });

			const result = await subject.run();

			expect(result).toEqual({ batchItemFailures: [] });
			const sent = onlySentEmail(subject);
			expect(cardTitlesOf(sent.text)).toEqual(["Fresh", "Older", "Emailed"]);
			expect(campaignsOf(sent.html)).toEqual(["pay"]);
			expect(linkUrlsOf(sent.html).filter((url) => url.pathname === "/account/plans")).toHaveLength(1);
			const row = await subject.subscriptions.findByUserId(USER_ID);
			expect(row?.payDigestEmailSentAt).toBe(SEND_INSTANT.toISOString());
			expect(row?.payDigestMessageId).toBe(MESSAGE_ID);
			expect(
				await subject.subscriptions.claimPayDigest({
					userId: USER_ID,
					trialEndsAt: TRIAL_ENDS_EIGHTY_HOURS_OUT,
					messageId: MESSAGE_ID,
					now: SEND_INSTANT,
					urls: [],
				}),
			).toEqual({
				claimed: true,
				redelivery: true,
				claimedAt: SEND_INSTANT,
				urls: ["https://example.com/fresh", "https://example.com/older", "https://example.com/emailed"],
			});
			expect(await subject.readerReady.findReaderReadyEmailState(USER_ID)).toEqual({
				lastSentAt: undefined,
				lastMessageId: undefined,
			});
			const stamps = await emailSentAtByUrl(subject);
			expect(stamps.get("https://example.com/emailed")).toEqual(earlierDigest);
			expect(stamps.get("https://example.com/older")).toEqual(SEND_INSTANT);
			expect(stamps.get("https://example.com/fresh")).toEqual(SEND_INSTANT);
			expect(subject.published).toEqual([
				expect.objectContaining({
					detail: {
						userId: USER_ID,
						urls: ["https://example.com/fresh", "https://example.com/older", "https://example.com/emailed"],
						sentAt: SEND_INSTANT.toISOString(),
					},
				}),
			]);
			expect(subject.events).toEqual([
				{
					stream: "analytics",
					event: "queue_digest_sent",
					timestamp: SEND_INSTANT.toISOString(),
					user_id: USER_ID,
					send_id: MESSAGE_ID,
					kind: "pay",
					hours_to_trial_end: 80,
					item_count: 3,
					previously_emailed_count: 1,
					tier: "trial",
					trial_day: 11,
				},
			]);
		});

		it("goes out even when a regular digest went out six hours earlier", async () => {
			const subject = createSubject();
			await payWindowTrialist(subject);
			await subject.readerReady.claimReaderReadyEmailSlot({
				userId: USER_ID,
				now: hoursBefore(6),
				cooldownMs: COOLDOWN_MS,
				messageId: "regular-msg",
				urls: ["https://example.com/earlier"],
			});
			await saveReadyArticle(subject, { url: "https://example.com/alpha", title: "Alpha", savedAt: DAY_OLD_SAVE });

			await subject.run();

			expect(campaignsOf(onlySentEmail(subject).html)).toEqual(["pay"]);
			expect(await subject.readerReady.findReaderReadyEmailState(USER_ID)).toEqual({
				lastSentAt: hoursBefore(6),
				lastMessageId: "regular-msg",
			});
		});

		it("finishes this message's own claimed pay digest by stamping what it listed at the claimed instant, without sending again", async () => {
			const subject = createSubject();
			const claimedAt = new Date(SEND_INSTANT.getTime() - 5 * 60 * 1000);
			await payWindowTrialist(subject);
			await subject.subscriptions.claimPayDigest({
				userId: USER_ID,
				trialEndsAt: TRIAL_ENDS_EIGHTY_HOURS_OUT,
				messageId: MESSAGE_ID,
				now: claimedAt,
				urls: ["https://example.com/alpha"],
			});
			await saveReadyArticle(subject, { url: "https://example.com/alpha", title: "Alpha", savedAt: DAY_OLD_SAVE });
			await saveReadyArticle(subject, { url: "https://example.com/ready-since", title: "Ready since", savedAt: hoursBefore(1) });

			const result = await subject.run();

			expect(result).toEqual({ batchItemFailures: [] });
			expect(subject.email.getSentEmails()).toEqual([]);
			expect(subject.events).toEqual([]);
			expect((await emailSentAtByUrl(subject)).get("https://example.com/alpha")).toEqual(claimedAt);
			expect((await emailSentAtByUrl(subject)).get("https://example.com/ready-since")).toBeUndefined();
			expect(subject.published).toEqual([
				expect.objectContaining({
					detail: { userId: USER_ID, urls: ["https://example.com/alpha"], sentAt: claimedAt.toISOString() },
				}),
			]);
		});

		it("sends nothing when another message holds the pay claim, and warns", async () => {
			const subject = createSubject({ overrides: { claimPayDigest: async () => ({ claimed: false }) } });
			await payWindowTrialist(subject);
			await saveReadyArticle(subject, { url: "https://example.com/alpha", title: "Alpha", savedAt: DAY_OLD_SAVE });

			const result = await subject.run();

			expect(result).toEqual({ batchItemFailures: [] });
			expect(subject.email.getSentEmails()).toEqual([]);
			expect(subject.logs).toContainEqual({
				level: "warn",
				message: "[SendQueueDigest] pay-already-claimed",
				data: { userId: USER_ID, messageId: MESSAGE_ID },
			});
		});

		it("releases the pay claim when the provider rejects the email", async () => {
			const subject = createSubject({
				overrides: {
					sendEmail: async () => {
						throw new EmailRejectedError({ statusCode: 422, message: "invalid to" });
					},
				},
			});
			await payWindowTrialist(subject);
			await saveReadyArticle(subject, { url: "https://example.com/alpha", title: "Alpha", savedAt: DAY_OLD_SAVE });

			const result = await subject.run();

			expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: MESSAGE_ID }] });
			const row = await subject.subscriptions.findByUserId(USER_ID);
			expect(row?.payDigestEmailSentAt).toBeUndefined();
			expect(row?.payDigestMessageId).toBeUndefined();
		});

		it("keeps the pay claim when the send fails ambiguously", async () => {
			const subject = createSubject({
				overrides: {
					sendEmail: async () => {
						throw new Error("socket hang up");
					},
				},
			});
			await payWindowTrialist(subject);
			await saveReadyArticle(subject, { url: "https://example.com/alpha", title: "Alpha", savedAt: DAY_OLD_SAVE });

			const result = await subject.run();

			expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: MESSAGE_ID }] });
			expect((await subject.subscriptions.findByUserId(USER_ID))?.payDigestMessageId).toBe(MESSAGE_ID);
		});

		it("skips without claiming when no unread save is ready, so the day-12 reminder still goes out", async () => {
			const subject = createSubject();
			await payWindowTrialist(subject);
			await saveArticle(subject, { url: "https://example.com/loading", title: "Loading", savedAt: DAY_OLD_SAVE });

			await subject.run();

			expect(subject.email.getSentEmails()).toEqual([]);
			expect(subject.events).toEqual([
				expect.objectContaining({ event: "queue_digest_skipped", tier: "trial", reason: "pay-no-ready-saves" }),
			]);
			expect((await subject.subscriptions.findByUserId(USER_ID))?.payDigestEmailSentAt).toBeUndefined();
		});
	});

	describe("a redrive of this message's own send, after the reader's state moved on", () => {
		const claimedAt = new Date(SEND_INSTANT.getTime() - 2 * 60 * 1000);
		const minutesAfter = ({ hours, minutes }: { hours: number; minutes: number }) =>
			new Date(SEND_INSTANT.getTime() + hours * HOUR_MS + minutes * 60 * 1000).toISOString();

		function expectFinishedWithoutSending(subject: Subject, kind: "regular" | "pay") {
			expect(subject.email.getSentEmails()).toEqual([]);
			expect(subject.events).toEqual([]);
			expect(skipReasonsOf(subject)).toEqual([]);
			expect(subject.published).toEqual([
				{
					detailType: ReaderReadyEmailSentEvent.detailType,
					detail: { userId: USER_ID, urls: ["https://example.com/alpha"], sentAt: claimedAt.toISOString() },
				},
			]);
			expect(subject.logs).toContainEqual({
				level: "info",
				message: "[SendQueueDigest] sent digest",
				data: { userId: USER_ID, kind, itemCount: 1, redelivery: true },
			});
		}

		async function claimRegularDigest(subject: Subject) {
			await saveReadyArticle(subject, { url: "https://example.com/alpha", title: "Alpha", savedAt: DAY_OLD_SAVE });
			await subject.readerReady.claimReaderReadyEmailSlot({
				userId: USER_ID,
				now: claimedAt,
				cooldownMs: COOLDOWN_MS,
				messageId: MESSAGE_ID,
				urls: ["https://example.com/alpha"],
			});
		}

		it("finishes a regular digest whose redrive lands after the pay window opened, without sending a pay digest", async () => {
			const subject = createSubject();
			await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: minutesAfter({ hours: 96, minutes: -1 }) });
			await claimRegularDigest(subject);

			const result = await subject.run();

			expect(result).toEqual({ batchItemFailures: [] });
			expectFinishedWithoutSending(subject, "regular");
			expect((await emailSentAtByUrl(subject)).get("https://example.com/alpha")).toEqual(claimedAt);
			const row = await subject.subscriptions.findByUserId(USER_ID);
			assert(row, "the trialist keeps their subscription row");
			expect(row.status).toBe("trialing");
			expect("payDigestEmailSentAt" in row).toBe(false);
		});

		it.each<[string, UserContact, string]>([
			["unsubscribed", { ...VERIFIED_CONTACT, queueDigestOptOutAt: "2026-06-10T11:59:00.000Z" }, TRIAL_ENDS_TEN_DAYS_OUT],
			["lost their verified email", { ...VERIFIED_CONTACT, emailVerified: false }, TRIAL_ENDS_TEN_DAYS_OUT],
			["seen their trial end", VERIFIED_CONTACT, minutesAfter({ hours: 0, minutes: -1 })],
		])("finishes a regular digest whose reader has since %s", async (_change, contact, trialEndsAt) => {
			const subject = createSubject({ contact });
			await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt });
			await claimRegularDigest(subject);

			const result = await subject.run();

			expect(result).toEqual({ batchItemFailures: [] });
			expectFinishedWithoutSending(subject, "regular");
			expect((await emailSentAtByUrl(subject)).get("https://example.com/alpha")).toEqual(claimedAt);
		});

		it("finishes a pay digest whose redrive lands after the pay window closed", async () => {
			const subject = createSubject();
			const trialEndsAt = minutesAfter({ hours: 60, minutes: -1 });
			await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt });
			await saveReadyArticle(subject, { url: "https://example.com/alpha", title: "Alpha", savedAt: DAY_OLD_SAVE });
			await subject.subscriptions.claimPayDigest({
				userId: USER_ID,
				trialEndsAt,
				messageId: MESSAGE_ID,
				now: claimedAt,
				urls: ["https://example.com/alpha"],
			});

			const result = await subject.run();

			expect(result).toEqual({ batchItemFailures: [] });
			expectFinishedWithoutSending(subject, "pay");
			expect((await emailSentAtByUrl(subject)).get("https://example.com/alpha")).toEqual(claimedAt);
		});

		it("finishes a pay digest whose reader chose a plan before the redrive, which ended the trial", async () => {
			const subject = createSubject();
			await saveReadyArticle(subject, { url: "https://example.com/alpha", title: "Alpha", savedAt: DAY_OLD_SAVE });
			subject.subscriptions.seedRow({
				userId: USER_ID,
				provider: "stripe",
				status: "active",
				subscriptionId: "sub_1",
				customerId: "cus_1",
				payDigestEmailSentAt: claimedAt.toISOString(),
				payDigestMessageId: MESSAGE_ID,
				payDigestUrls: ["https://example.com/alpha"],
				createdAt: hoursBefore(300).toISOString(),
				updatedAt: SEND_INSTANT.toISOString(),
			});

			const result = await subject.run();

			expect(result).toEqual({ batchItemFailures: [] });
			expectFinishedWithoutSending(subject, "pay");
			expect((await emailSentAtByUrl(subject)).get("https://example.com/alpha")).toEqual(claimedAt);
		});
	});

	describe("bookkeeping after the send", () => {
		async function readyTrialist(subject: Subject) {
			await subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_TEN_DAYS_OUT });
			await saveReadyArticle(subject, { url: "https://example.com/alpha", title: "Alpha", savedAt: DAY_OLD_SAVE });
		}

		it("records the send as soon as the email is accepted, so a timeout while stamping cannot lose it", async () => {
			const subject = createSubject({
				overrides: { markReaderReadyEmailSent: () => new Promise<void>(() => {}) },
			});
			await readyTrialist(subject);

			void subject.run();
			await new Promise((resolve) => setImmediate(resolve));

			expect(subject.email.getSentEmails()).toHaveLength(1);
			expect(subject.published).toEqual([]);
			expect(subject.events).toEqual([expect.objectContaining({ event: "queue_digest_sent", send_id: MESSAGE_ID })]);
		});

		it("acks and still records the send when stamping a save fails", async () => {
			const stampFailure = new Error("dynamo down");
			const subject = createSubject({
				overrides: {
					markReaderReadyEmailSent: async () => {
						throw stampFailure;
					},
				},
			});
			await readyTrialist(subject);

			const result = await subject.run();

			expect(result).toEqual({ batchItemFailures: [] });
			expect(subject.email.getSentEmails()).toHaveLength(1);
			expect(subject.published).toHaveLength(1);
			expect(subject.events).toEqual([expect.objectContaining({ event: "queue_digest_sent" })]);
			expect(subject.logs).toContainEqual({
				level: "error",
				message: "[SendQueueDigest] mark-email-sent failed",
				data: { userId: USER_ID, url: "https://example.com/alpha", error: stampFailure },
			});
		});

		it("acks and logs when publishing ReaderReadyEmailSent fails", async () => {
			const publishFailure = new Error("bus down");
			const subject = createSubject({
				overrides: {
					publishEvent: async () => {
						throw publishFailure;
					},
				},
			});
			await readyTrialist(subject);

			const result = await subject.run();

			expect(result).toEqual({ batchItemFailures: [] });
			expect(subject.email.getSentEmails()).toHaveLength(1);
			expect(subject.logs).toContainEqual({
				level: "error",
				message: "[SendQueueDigest] event publish failed",
				data: { userId: USER_ID, error: publishFailure },
			});
		});
	});

	describe("envelope validation", () => {
		it("reports a batch item failure for a command without a userId, before reading anything", async () => {
			const findUserContactByUserId = jest.fn();
			const subject = createSubject({ overrides: { findUserContactByUserId } });

			const result = await subject.runBody({ messageId: "msg-bad", body: JSON.stringify({ detail: {} }) });

			expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-bad" }] });
			expect(findUserContactByUserId).not.toHaveBeenCalled();
		});
	});

	describe("EPUB attachment", () => {
		const PLANS = {
			regular: (subject: Subject) =>
				subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_TEN_DAYS_OUT }),
			pay: (subject: Subject) =>
				subject.subscriptions.upsertTrialing({ userId: USER_ID, trialEndsAt: TRIAL_ENDS_EIGHTY_HOURS_OUT }),
		};

		it.each(["regular", "pay"] as const)("attaches one EPUB of a %s digest's articles, in the order the email lists them", async (kind) => {
			const subject = createSubject();
			await PLANS[kind](subject);
			await saveReadyArticle(subject, { url: "https://example.com/older", title: "Older", savedAt: hoursBefore(50) });
			await saveReadyArticle(subject, { url: "https://example.com/newer", title: "Newer", savedAt: hoursBefore(30) });

			await subject.run();

			const sent = onlySentEmail(subject);
			expect(cardTitlesOf(sent.text)).toEqual(["Newer", "Older"]);
			expect(bookOf(sent)).toEqual({
				filename: "readplace-readlist-2026-06-10.epub",
				contentType: "application/epub+zip",
				chapterTitles: ["Newer", "Older"],
			});
		});

		it("leaves an article whose body cannot be read out of both the email and the book", async () => {
			const subject = createSubject();
			await PLANS.regular(subject);
			await saveReadyArticle(subject, { url: "https://example.com/readable", title: "Readable", savedAt: hoursBefore(50) });
			await saveArticle(subject, { url: "https://example.com/bodiless", title: "Bodiless", savedAt: hoursBefore(40) });
			await subject.articleStore.setReaderAvailableAt({ url: "https://example.com/bodiless", at: hoursBefore(40) });
			await subject.summaries.markSummaryReady({ url: "https://example.com/bodiless", summary: "Bodiless summary." });

			await subject.run();

			const sent = onlySentEmail(subject);
			expect(cardTitlesOf(sent.text)).toEqual(["Readable"]);
			expect(bookOf(sent).chapterTitles).toEqual(["Readable"]);
		});

		it("fails the record without sending or claiming when reading a body fails, rather than leaving the article out", async () => {
			const subject = createSubject({
				overrides: {
					readArticleContent: async () => {
						throw new Error("SlowDown");
					},
				},
			});
			await PLANS.regular(subject);
			await saveReadyArticle(subject, { url: "https://example.com/alpha", title: "Alpha", savedAt: DAY_OLD_SAVE });

			const result = await subject.run();

			expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: MESSAGE_ID }] });
			expect(subject.email.getSentEmails()).toEqual([]);
			expect(await subject.readerReady.findReaderReadyEmailState(USER_ID)).toEqual({
				lastSentAt: undefined,
				lastMessageId: undefined,
			});
		});

		it("reads each save's summary and body as the reader the digest is for", async () => {
			const reads: Array<{ port: string; viewer: Viewer }> = [];
			const delegates: Partial<Pick<SendQueueDigestDeps, "findGeneratedSummary" | "readArticleContent">> = {};
			const subject = createSubject({
				overrides: {
					findGeneratedSummary: async (read) => {
						reads.push({ port: "findGeneratedSummary", viewer: read.viewer });
						assert(delegates.findGeneratedSummary);
						return delegates.findGeneratedSummary(read);
					},
					readArticleContent: async (read) => {
						reads.push({ port: "readArticleContent", viewer: read.viewer });
						assert(delegates.readArticleContent);
						return delegates.readArticleContent(read);
					},
				},
			});
			delegates.findGeneratedSummary = subject.summaries.findGeneratedSummary;
			delegates.readArticleContent = initReadArticleContentOrThrow({
				findItemOwner: async () => undefined,
				storageProviderQueryOrder: [subject.articleStore.readContent],
			});
			await PLANS.regular(subject);
			await saveReadyArticle(subject, { url: "https://example.com/alpha", title: "Alpha", savedAt: DAY_OLD_SAVE });

			await subject.run();

			expect(reads).toEqual([
				{ port: "findGeneratedSummary", viewer: viewerFor(USER_ID) },
				{ port: "readArticleContent", viewer: viewerFor(USER_ID) },
			]);
		});

		describe.each(["regular", "pay"] as const)("when the book cannot be built for a %s digest", (kind) => {
			const IMAGE_ARTICLE_URL = "https://example.com/pictured";
			const IMAGE_FILENAME = "abcdef0123456789.png";

			async function arrangePicturedSave(subject: Subject) {
				await PLANS[kind](subject);
				await saveReadyArticle(subject, { url: IMAGE_ARTICLE_URL, title: "Pictured", savedAt: DAY_OLD_SAVE });
				const src = ArticleResourceUniqueId.parse(IMAGE_ARTICLE_URL).toImageCdnUrl({
					baseUrl: "https://cdn.readplace.test",
					filename: IMAGE_FILENAME,
				});
				await subject.articleStore.writeContent({ url: IMAGE_ARTICLE_URL, content: `<p><img src="${src}" /></p>` });
			}

			it("sends the book without an image that is missing from the store", async () => {
				const subject = createSubject();
				await arrangePicturedSave(subject);

				const result = await subject.run();

				expect(result).toEqual({ batchItemFailures: [] });
				expect(bookOf(onlySentEmail(subject)).chapterTitles).toEqual(["Pictured"]);
			});

			it.each([
				[
					"reading an image fails",
					(state: { readFails: boolean }, store: () => Subject["articleStore"]) => ({
						buildQueueDigestBook: initBuildQueueDigestBook({
							buildBookEpub: initBuildBookEpub({
								readArticleImage: async (query) => {
									if (state.readFails) throw new Error("S3 unavailable");
									return store().readArticleImage(query);
								},
								logError: () => {},
							}),
							maxImageBytes: 1_000_000,
						}),
					}),
					async (subject: Subject) => {
						await subject.articleStore.writeImage({
							url: IMAGE_ARTICLE_URL,
							filename: IMAGE_FILENAME,
							body: Buffer.from([1]),
							contentType: "image/png",
						});
					},
				],
			] as const)("fails the record without sending, claiming or stamping anything when %s, and the same message sends once repaired", async (_failure, overridesFor, repair) => {
				const state = { readFails: true };
				const holder: { subject?: Subject } = {};
				const subject = createSubject({
					overrides: overridesFor(state, () => {
						assert(holder.subject);
						return holder.subject.articleStore;
					}),
				});
				holder.subject = subject;
				await arrangePicturedSave(subject);

				const failed = await subject.run();

				expect(failed).toEqual({ batchItemFailures: [{ itemIdentifier: MESSAGE_ID }] });
				expect(subject.email.getSentEmails()).toEqual([]);
				expect(await subject.readerReady.findReaderReadyEmailState(USER_ID)).toEqual({
					lastSentAt: undefined,
					lastMessageId: undefined,
				});
				expect((await subject.subscriptions.findByUserId(USER_ID))?.payDigestMessageId).toBeUndefined();
				expect((await emailSentAtByUrl(subject)).get(IMAGE_ARTICLE_URL)).toBeUndefined();
				expect(subject.published).toEqual([]);

				state.readFails = false;
				await repair(subject);
				const redelivered = await subject.run();

				expect(redelivered).toEqual({ batchItemFailures: [] });
				expect(bookOf(onlySentEmail(subject)).chapterTitles).toEqual(["Pictured"]);
				expect((await emailSentAtByUrl(subject)).get(IMAGE_ARTICLE_URL)).toEqual(SEND_INSTANT);
			});
		});
	});
});

describe("China mainland readers get no AI-written text: the digest", () => {
	const MARKED_CONTACT: UserContact = { ...VERIFIED_CONTACT, mainlandChinaSeenAt: "2026-06-01T00:00:00.000Z" };
	const ALPHA = "https://example.com/alpha";
	const GENERATED_TEXT = ["Alpha summary.", "Alpha teaser."];

	async function digestFor(contact: UserContact) {
		const subject = createSubject({ contact });
		await subject.subscriptions.upsertActive({ userId: USER_ID, subscriptionId: "sub", customerId: "customer" });
		await saveReadyArticle(subject, { url: ALPHA, title: "Alpha", savedAt: DAY_OLD_SAVE });
		return subject;
	}

	function generatedTextIn(message: ReturnType<typeof onlySentEmail>) {
		const [book] = message.attachments ?? [];
		assert(book, "the digest carries its book");
		const parts = {
			html: message.html,
			text: message.text ?? "",
			book: Object.values(unzipSync(book.content)).map((entry) => strFromU8(entry)).join("\n"),
		};
		return Object.fromEntries(
			Object.entries(parts).map(([part, content]) => [part, GENERATED_TEXT.filter((sentence) => content.includes(sentence))]),
		);
	}

	it("sends a marked reader the email and its book with no summary and no model-written excerpt", async () => {
		const subject = await digestFor(MARKED_CONTACT);

		await subject.run();

		const message = onlySentEmail(subject);
		expect(cardTitlesOf(message.text)).toEqual(["Alpha"]);
		expect(bookOf(message).chapterTitles).toEqual(["Alpha"]);
		expect(generatedTextIn(message)).toEqual({ html: [], text: [], book: [] });
	});

	it("keeps the summary in an unmarked reader's email and book", async () => {
		const subject = await digestFor(VERIFIED_CONTACT);

		await subject.run();

		expect(generatedTextIn(onlySentEmail(subject))).toEqual({
			html: ["Alpha teaser."],
			text: [],
			book: GENERATED_TEXT,
		});
	});

	it.each([
		{ reader: "a marked reader", contact: MARKED_CONTACT, titles: ["Beta", "Alpha"] },
		{ reader: "an unmarked reader", contact: VERIFIED_CONTACT, titles: ["Alpha"] },
	])("lists $titles for $reader while Beta's summary is still pending", async ({ contact, titles }) => {
		const subject = await digestFor(contact);
		const beta = "https://example.com/beta";
		await saveArticle(subject, { url: beta, title: "Beta", savedAt: hoursBefore(29) });
		await subject.articleStore.setReaderAvailableAt({ url: beta, at: hoursBefore(29) });
		await subject.articleStore.writeContent({ url: beta, content: "<p>Beta body.</p>" });
		await subject.summaries.markSummaryPending({ url: beta });

		await subject.run();

		expect(cardTitlesOf(onlySentEmail(subject).text).sort()).toEqual([...titles].sort());
	});

	it.each([
		{ reader: "a marked reader", contact: MARKED_CONTACT, access: "withheld" },
		{ reader: "an unmarked reader", contact: VERIFIED_CONTACT, access: "shown" },
	])("asks for an unreadable save to be resolved as $access for $reader", async ({ contact, access }) => {
		const subject = await digestFor(contact);
		await saveArticle(subject, { url: "https://example.com/gamma", title: "Gamma", savedAt: DAY_OLD_SAVE });

		await subject.run();

		expect(subject.resolutionRequests.map((asked) => [asked.generatedContent, asked.articles.map(({ url }) => url)])).toEqual([
			[access, ["https://example.com/gamma"]],
		]);
	});
});
