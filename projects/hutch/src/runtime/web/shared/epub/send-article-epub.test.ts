import assert from "node:assert/strict";
import { strFromU8, unzipSync } from "fflate";
import { JSDOM } from "jsdom";
import {
	GENERATED_CONTENT_OUTSIDE_A_REQUEST,
	calculateReadTime,
	generatedContentAccessFor,
} from "@packages/domain/article";
import { emailIssueArticleUrl } from "@packages/domain/inbox";
import { KindleAddressSchema, type UserId } from "@packages/domain/user";
import { EmailKeyReusedError, EmailRejectedError, type EmailMessage } from "@packages/provider-contracts/email";
import { TEST_APP_ORIGIN, createDefaultTestAppFixture, createFakeSummaryProvider } from "@packages/test-fixtures";
import { type BuildArticleEpub, initBuildArticleEpub } from "./article-epub";
import { initSendArticleEpub } from "./send-article-epub";

const ARTICLE_URL = "https://example.com/post";
const NOW = new Date("2026-11-29T10:15:42.000Z");

async function buildHarness(opts: { sendEmail?: (message: EmailMessage) => Promise<void> } = {}) {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const summary = createFakeSummaryProvider({ findItemOwner: async () => undefined });
	const sent: EmailMessage[] = [];
	const built: Parameters<BuildArticleEpub>[0][] = [];
	const errors: string[] = [];
	const buildArticleEpub = initBuildArticleEpub({
		readArticleImage: fixture.articleStore.readArticleImage,
		logError: () => {},
		now: () => NOW,
	});
	const sendArticleEpub = initSendArticleEpub({
		appOrigin: TEST_APP_ORIGIN,
		findUserById: fixture.auth.findUserById,
		findArticleByUrl: fixture.articleStore.findArticleByUrl,
		readArticleContent: fixture.articleStore.readArticleContent,
		findGeneratedSummary: summary.findGeneratedSummary,
		listArticleHighlights: fixture.highlights.listArticleHighlights,
		readCanonicalSnapshot: fixture.articleStore.readCanonicalSnapshot,
		buildArticleEpub: async (params) => {
			built.push(params);
			return buildArticleEpub(params);
		},
		sendEmail:
			opts.sendEmail ??
			(async (message) => {
				sent.push(message);
			}),
		logError: (message) => errors.push(message),
		now: () => NOW,
	});
	const created = await fixture.auth.createUser({ email: "reader@example.com", password: "password123" });
	assert(created.ok, "user creation failed");
	return { fixture, summary, sent, built, errors, sendArticleEpub, userId: created.userId };
}

async function seedArticle(fixture: ReturnType<typeof createDefaultTestAppFixture>, url = ARTICLE_URL) {
	await fixture.articleStore.saveArticleGlobally({
		url,
		metadata: { title: "Hello World", siteName: "example.com", excerpt: "x", wordCount: 3 },
		estimatedReadTime: calculateReadTime(3),
		savedAt: new Date("2026-09-02T00:00:00.000Z"),
	});
	await fixture.articleStore.writeContent({ url, content: "<p>Body copy.</p>" });
}

async function verify(harness: { fixture: ReturnType<typeof createDefaultTestAppFixture> }) {
	await harness.fixture.auth.markEmailVerified("reader@example.com");
}

async function storeKindleAddress(harness: { fixture: ReturnType<typeof createDefaultTestAppFixture>; userId: UserId }) {
	await harness.fixture.auth.setKindleAddress({
		userId: harness.userId,
		kindleAddress: KindleAddressSchema.parse("reader@kindle.com"),
	});
}

describe("initSendArticleEpub", () => {
	it("emails the EPUB to the stored Send to Kindle address from the digest's sender", async () => {
		const harness = await buildHarness();
		await verify(harness);
		await storeKindleAddress(harness);
		await seedArticle(harness.fixture);

		const outcome = await harness.sendArticleEpub({
			userId: harness.userId,
			articleUrl: ARTICLE_URL,
			destination: "kindle",
			generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
		});

		expect(outcome).toEqual({ kind: "sent" });
		const [message] = harness.sent;
		expect(message.to).toBe("reader@kindle.com");
		expect(message.from).toBe("Readplace <readplace@readplace.com>");
		expect(message.subject).toBe("Your EPUB of “Hello World”");
		assert(message.attachments, "the EPUB must be attached");
		const [attachment] = message.attachments;
		expect(attachment.filename).toBe("hello-world.epub");
		expect(attachment.contentType).toBe("application/epub+zip");
		expect(strFromU8(unzipSync(attachment.content).mimetype)).toBe("application/epub+zip");
		expect(message.text).toContain("pressed Send to Kindle");
	});

	it("emails the EPUB to the reader's own verified address, with the Kobo steps", async () => {
		const harness = await buildHarness();
		await verify(harness);
		await seedArticle(harness.fixture);

		const outcome = await harness.sendArticleEpub({
			userId: harness.userId,
			articleUrl: ARTICLE_URL,
			destination: "self",
			generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
		});

		expect(outcome).toEqual({ kind: "sent" });
		const [message] = harness.sent;
		expect(message.to).toBe("reader@example.com");
		expect(message.text).toContain("Getting it onto a Kobo");
		expect(message.text).toContain(`${TEST_APP_ORIGIN}/blog/read-your-saved-articles-on-a-kindle-or-kobo`);
		const doc = new JSDOM(message.html).window.document;
		expect(doc.documentElement.getAttribute("lang")).toBe("en-US");
		const guide = doc.querySelector(`a[href="${TEST_APP_ORIGIN}/blog/read-your-saved-articles-on-a-kindle-or-kobo"]`)?.parentElement;
		expect(guide?.textContent).toBe("Other e-readers take the same file: read your saved articles on a Kindle or Kobo.");
	});

	it("keys the send by reader, article, destination and minute, so a double press within the minute sends once", async () => {
		const harness = await buildHarness();
		await verify(harness);
		await seedArticle(harness.fixture);

		await harness.sendArticleEpub({
			userId: harness.userId,
			articleUrl: ARTICLE_URL,
			destination: "self",
			generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
		});

		expect(harness.sent[0].idempotencyKey).toBe(`send-epub/${harness.userId}/example.com/post/self/2026-11-29T10:15`);
	});

	it("passes the summary the request may see, and none for a China mainland reader", async () => {
		const harness = await buildHarness();
		await verify(harness);
		await seedArticle(harness.fixture);
		harness.summary.markSummaryReady({ url: ARTICLE_URL, summary: "A model-written summary.", excerpt: "x" });

		await harness.sendArticleEpub({
			userId: harness.userId,
			articleUrl: ARTICLE_URL,
			destination: "self",
			generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
		});
		await harness.sendArticleEpub({
			userId: harness.userId,
			articleUrl: ARTICLE_URL,
			destination: "self",
			generatedContent: generatedContentAccessFor({ viewerCountry: "CN", storefront: undefined }),
		});

		expect(harness.built.map((params) => params.summary?.status)).toEqual(["ready", "skipped"]);
	});

	it("refuses an unverified reader before reading the article", async () => {
		const harness = await buildHarness();
		await seedArticle(harness.fixture);

		const outcome = await harness.sendArticleEpub({
			userId: harness.userId,
			articleUrl: ARTICLE_URL,
			destination: "self",
			generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
		});

		expect(outcome).toEqual({ kind: "verify-email" });
		expect(harness.sent).toEqual([]);
	});

	it("refuses Send to Kindle when no address is stored", async () => {
		const harness = await buildHarness();
		await verify(harness);
		await seedArticle(harness.fixture);

		const outcome = await harness.sendArticleEpub({
			userId: harness.userId,
			articleUrl: ARTICLE_URL,
			destination: "kindle",
			generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
		});

		expect(outcome).toEqual({ kind: "no-kindle-address" });
		expect(harness.sent).toEqual([]);
	});

	it("sends nothing for a webmail URL, an email issue, an unknown URL or an article that is not a book", async () => {
		const harness = await buildHarness();
		await verify(harness);
		const webmailUrl = "https://mail.google.com/mail/u/0/";
		await seedArticle(harness.fixture, webmailUrl);
		const issueUrl = emailIssueArticleUrl({ userId: harness.userId, receivedAtMessageId: "2026-11-01#m1" });
		await seedArticle(harness.fixture, issueUrl);
		const podcastUrl = "https://example.com/episode";
		await harness.fixture.articleStore.savePrivateItem({
			url: podcastUrl,
			ownerUserId: harness.userId,
			media: { kind: "audio", fileName: "episode.mp3" },
			savedAt: new Date("2026-09-02T00:00:00.000Z"),
		});

		const outcomes = [];
		for (const articleUrl of [webmailUrl, issueUrl, podcastUrl, "https://example.com/never-saved"]) {
			outcomes.push(
				await harness.sendArticleEpub({
					userId: harness.userId,
					articleUrl,
					destination: "self",
					generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
				}),
			);
		}

		expect(outcomes).toEqual([
			{ kind: "not-an-article" },
			{ kind: "not-an-article" },
			{ kind: "not-an-article" },
			{ kind: "not-an-article" },
		]);
		expect(harness.sent).toEqual([]);
	});

	it("maps a refused message to rejected, a reused key to sent and any other failure to provider-failed, writing nothing to the users row", async () => {
		const failures = [
			new EmailRejectedError({ statusCode: 422, message: "invalid to" }),
			new EmailKeyReusedError({ statusCode: 409, message: "invalid_idempotent_request" }),
			new Error("Resend 503"),
		];
		const outcomes = [];
		for (const failure of failures) {
			const harness = await buildHarness({
				sendEmail: async () => {
					throw failure;
				},
			});
			await verify(harness);
			await storeKindleAddress(harness);
			await seedArticle(harness.fixture);
			const before = await harness.fixture.auth.findUserById(harness.userId);

			outcomes.push(
				await harness.sendArticleEpub({
					userId: harness.userId,
					articleUrl: ARTICLE_URL,
					destination: "kindle",
					generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
				}),
			);

			expect(await harness.fixture.auth.findUserById(harness.userId)).toEqual(before);
			expect(harness.errors).toEqual(failure.constructor === Error ? ["[SendArticleEpub] email provider failed"] : []);
		}

		expect(outcomes).toEqual([{ kind: "rejected" }, { kind: "sent" }, { kind: "provider-failed" }]);
	});
});
