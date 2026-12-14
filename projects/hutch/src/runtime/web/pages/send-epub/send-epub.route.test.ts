import assert from "node:assert/strict";
import request from "supertest";
import { calculateReadTime } from "@packages/domain/article";
import { KindleAddressSchema } from "@packages/domain/user";
import type { EpubSentEvent } from "@packages/web-analytics";
import { EmailRejectedError, type SendEmail } from "@packages/provider-contracts/email";
import { TEST_APP_ORIGIN, createDefaultTestAppFixture } from "@packages/test-fixtures";
import { BROWSER_REQUEST_HEADERS, loginAgent, useTestServer } from "../../../test-app";
import { READER_HOME_HREF } from "../readlist/built-in-readlists";

const ARTICLE_URL = "https://example.com/post";
const VIEW_PATH = "/view/example.com/post";
const SEND_PATH = "/send-epub?utm_source=view-article&utm_medium=internal&utm_content=send-to-kindle";

const useApp = useTestServer();

async function seedArticle(fixture: ReturnType<typeof createDefaultTestAppFixture>) {
	await fixture.articleStore.saveArticleGlobally({
		url: ARTICLE_URL,
		metadata: { title: "Hello World", siteName: "example.com", excerpt: "x", wordCount: 3 },
		estimatedReadTime: calculateReadTime(3),
		savedAt: new Date("2026-09-02T00:00:00.000Z"),
	});
	await fixture.articleStore.writeContent({ url: ARTICLE_URL, content: "<p>Body copy.</p>" });
}

async function buildSignedIn(opts: { verified: boolean; kindle: boolean; sendEmail?: SendEmail }) {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	if (opts.sendEmail !== undefined) fixture.email = { ...fixture.email, sendEmail: opts.sendEmail };
	await seedArticle(fixture);
	const harness = useApp(fixture);
	const agent = await loginAgent(harness.server, harness.auth);
	if (opts.verified) await harness.auth.markEmailVerified("test@example.com");
	const user = await harness.auth.findUserByEmail("test@example.com");
	assert(user, "loginAgent creates the reader");
	if (opts.kindle) {
		await harness.auth.setKindleAddress({
			userId: user.userId,
			kindleAddress: KindleAddressSchema.parse("reader@kindle.com"),
		});
	}
	return { harness, agent };
}

function epubSentEvents(harness: { analytics: { events: { event: string }[] } }): EpubSentEvent[] {
	return harness.analytics.events.filter((e): e is EpubSentEvent => e.event === "epub_sent");
}

describe("POST /send-epub", () => {
	it("sends a logged-out reader to signup and back to the same page with the action ready", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		const response = await request(harness.server)
			.post(SEND_PATH)
			.set(BROWSER_REQUEST_HEADERS)
			.type("form")
			.send({ url: ARTICLE_URL, destination: "kindle", return: `${VIEW_PATH}?utm_source=x` });

		expect(response.status).toBe(303);
		expect(response.headers.location).toBe(
			`/signup?return=${encodeURIComponent(`${VIEW_PATH}?utm_source=x&send=kindle`)}`,
		);
		expect(epubSentEvents(harness).map(({ destination, outcome, after_signup, is_authenticated }) => ({ destination, outcome, after_signup, is_authenticated }))).toEqual([
			{ destination: "kindle", outcome: "signup-required", after_signup: 0, is_authenticated: 0 },
		]);
		expect(harness.email.getSentEmails()).toEqual([]);
	});

	it("keeps the return path on this origin", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		const response = await request(harness.server)
			.post(SEND_PATH)
			.type("form")
			.send({ url: ARTICLE_URL, destination: "self", return: "https://evil.example/phish" });

		expect(response.headers.location).toBe(`/signup?return=${encodeURIComponent(`${READER_HOME_HREF}&send=self`)}`);
	});

	it("refuses a body that names no known destination", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		const response = await request(harness.server)
			.post(SEND_PATH)
			.type("form")
			.send({ url: ARTICLE_URL, destination: "someone@example.com", return: VIEW_PATH });

		expect({ status: response.status, sent: harness.email.getSentEmails().length }).toEqual({ status: 400, sent: 0 });
	});

	it("sends a signed-in reader with no Kindle address to the Account page's Send to Kindle section", async () => {
		const { agent, harness } = await buildSignedIn({ verified: true, kindle: false });

		const response = await agent.post(SEND_PATH).type("form").send({ url: ARTICLE_URL, destination: "kindle", return: VIEW_PATH });

		expect(response.status).toBe(303);
		expect(response.headers.location).toBe("/account#account-section-kindle");
		expect(harness.email.getSentEmails()).toEqual([]);
	});

	it.each([
		{ markers: "platform=ios" },
		{ markers: "platform=android&shell=app" },
	])("keeps the app marker on both answers to a Send to Kindle from the app: $markers", async ({ markers }) => {
		const withAddress = await buildSignedIn({ verified: true, kindle: true });
		const withoutAddress = await buildSignedIn({ verified: true, kindle: false });
		const returnPath = `/queue/abc/view?${markers}`;

		const sent = await withAddress.agent.post(`${SEND_PATH}&${markers}`).type("form").send({ url: ARTICLE_URL, destination: "kindle", return: returnPath });
		const noAddress = await withoutAddress.agent.post(`${SEND_PATH}&${markers}`).type("form").send({ url: ARTICLE_URL, destination: "kindle", return: returnPath });

		expect(sent.headers.location).toBe(`${returnPath}&send-status=sent&send-to=kindle`);
		expect(noAddress.headers.location).toBe(`/account?${markers}#account-section-kindle`);
	});

	it("asks an unverified reader to verify their email first", async () => {
		const { agent, harness } = await buildSignedIn({ verified: false, kindle: true });

		const response = await agent.post(SEND_PATH).type("form").send({ url: ARTICLE_URL, destination: "kindle", return: VIEW_PATH });

		expect(response.headers.location).toBe(`${VIEW_PATH}?send-status=verify-email&send-to=kindle`);
		expect(harness.email.getSentEmails()).toEqual([]);
	});

	it("sends the EPUB to the stored Kindle address and returns with sent, recording a press made after signup", async () => {
		const { agent, harness } = await buildSignedIn({ verified: true, kindle: true });

		const response = await agent
			.post(SEND_PATH)
			.type("form")
			.send({ url: ARTICLE_URL, destination: "kindle", return: VIEW_PATH, after_signup: "1" });

		expect(response.headers.location).toBe(`${VIEW_PATH}?send-status=sent&send-to=kindle`);
		expect(harness.email.getSentEmails().map(({ to }) => to)).toEqual(["reader@kindle.com"]);
		expect(epubSentEvents(harness).map(({ outcome, after_signup, article_host }) => ({ outcome, after_signup, article_host }))).toEqual([
			{ outcome: "sent", after_signup: 1, article_host: "example.com" },
		]);
	});

	it("emails the reader's own address for Email me the EPUB", async () => {
		const { agent, harness } = await buildSignedIn({ verified: true, kindle: false });

		const response = await agent.post(SEND_PATH).type("form").send({ url: ARTICLE_URL, destination: "self", return: VIEW_PATH });

		expect(response.headers.location).toBe(`${VIEW_PATH}?send-status=sent&send-to=self`);
		expect(harness.email.getSentEmails().map(({ to }) => to)).toEqual(["test@example.com"]);
	});

	it("returns with rejected when the email provider refuses the message, and failed when it cannot be reached", async () => {
		const rejected = await buildSignedIn({
			verified: true,
			kindle: true,
			sendEmail: async () => {
				throw new EmailRejectedError({ statusCode: 422, message: "invalid to" });
			},
		});
		const failed = await buildSignedIn({
			verified: true,
			kindle: true,
			sendEmail: async () => {
				throw new Error("Resend 503");
			},
		});

		const responses = [
			await rejected.agent.post(SEND_PATH).type("form").send({ url: ARTICLE_URL, destination: "kindle", return: VIEW_PATH }),
			await failed.agent.post(SEND_PATH).type("form").send({ url: ARTICLE_URL, destination: "kindle", return: VIEW_PATH }),
		];

		expect(responses.map((response) => response.headers.location)).toEqual([
			`${VIEW_PATH}?send-status=rejected&send-to=kindle`,
			`${VIEW_PATH}?send-status=failed&send-to=kindle`,
		]);
	});

	it("returns with failed for a URL that has no article to send", async () => {
		const { agent, harness } = await buildSignedIn({ verified: true, kindle: true });

		const response = await agent
			.post(SEND_PATH)
			.type("form")
			.send({ url: "https://example.com/never-saved", destination: "kindle", return: VIEW_PATH });

		expect(response.headers.location).toBe(`${VIEW_PATH}?send-status=failed&send-to=kindle`);
		expect(epubSentEvents(harness).map(({ outcome }) => outcome)).toEqual(["not-an-article"]);
	});
});
