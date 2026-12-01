import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import request from "supertest";
import { calculateReadTime } from "@packages/domain/article";
import { TEST_APP_ORIGIN, createDefaultTestAppFixture } from "@packages/test-fixtures";
import { BROWSER_REQUEST_HEADERS, loginAgent, useTestServer } from "../../../test-app";

const ARTICLE_URL = "https://example.com/post";
const VIEW_PATH = "/view/example.com/post";

const useApp = useTestServer();

async function harnessWithArticle() {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	await fixture.articleStore.saveArticleGlobally({
		url: ARTICLE_URL,
		metadata: { title: "Hello World", siteName: "example.com", excerpt: "x", wordCount: 3 },
		estimatedReadTime: calculateReadTime(3),
		savedAt: new Date("2026-09-02T00:00:00.000Z"),
	});
	await fixture.articleStore.writeContent({ url: ARTICLE_URL, content: "<p>Body copy.</p>" });
	return useApp(fixture);
}

async function openView(path: string) {
	const harness = await harnessWithArticle();
	const response = await request(harness.server).get(path).set(BROWSER_REQUEST_HEADERS);
	expect(response.status).toBe(200);
	return new JSDOM(response.text).window.document;
}

async function openViewSignedIn(path: string) {
	const harness = await harnessWithArticle();
	const agent = await loginAgent(harness.server, harness.auth);
	const response = await agent.get(path).set(BROWSER_REQUEST_HEADERS);
	expect(response.status).toBe(200);
	return new JSDOM(response.text).window.document;
}

function sendForms(container: Element) {
	return Array.from(container.querySelectorAll("[data-test-send-epub-form]"), (form) => ({
		destination: form.getAttribute("data-test-send-epub-form"),
		method: form.getAttribute("method"),
		action: form.getAttribute("action"),
		fields: Object.fromEntries(
			Array.from(form.querySelectorAll("input[type=hidden]"), (input) => [input.getAttribute("name"), input.getAttribute("value")]),
		),
		autofocus: form.querySelector("button")?.hasAttribute("autofocus"),
	}));
}

describe("GET /view/<url> Send to Kindle and Email me the EPUB", () => {
	it("offers both actions in the end call to action, each posting the article and this page, and keeps them off the toolbar", async () => {
		const doc = await openView(VIEW_PATH);

		const slot = doc.querySelector("[data-test-downloads-slot]");
		assert(slot, "the downloads slot must render");
		expect(sendForms(slot)).toEqual([]);
		const endCta = doc.querySelector("[data-test-view-end-cta]");
		assert(endCta, "a logged-out reader sees the end call to action");
		expect(sendForms(endCta)).toEqual([
			{
				destination: "kindle",
				method: "POST",
				action: "/send-epub?utm_source=view-end-cta&utm_medium=internal&utm_content=send-to-kindle&utm_term=reader-public",
				fields: { url: ARTICLE_URL, destination: "kindle", return: VIEW_PATH },
				autofocus: false,
			},
			{
				destination: "self",
				method: "POST",
				action: "/send-epub?utm_source=view-end-cta&utm_medium=internal&utm_content=email-epub&utm_term=reader-public",
				fields: { url: ARTICLE_URL, destination: "self", return: VIEW_PATH },
				autofocus: false,
			},
		]);
		const notice = doc.querySelector('[data-test-alert="send-epub"]');
		assert(notice, "the send notice slot must render");
		expect(notice.classList.contains("alert--hidden")).toBe(true);
	});

	it("readies the chosen action after signup, focusing it and marking only that form as sent after signup, without sending", async () => {
		const doc = await openView(`${VIEW_PATH}?send=kindle`);

		const endCta = doc.querySelector("[data-test-view-end-cta]");
		assert(endCta, "a logged-out reader sees the end call to action");
		expect(sendForms(endCta).map(({ destination, fields, autofocus }) => ({ destination, afterSignup: fields.after_signup, autofocus }))).toEqual([
			{ destination: "kindle", afterSignup: "1", autofocus: true },
			{ destination: "self", afterSignup: undefined, autofocus: false },
		]);
		const notice = doc.querySelector('[data-test-alert="send-epub"]');
		assert(notice, "the send notice must render");
		expect([notice.getAttribute("data-test-alert-variant"), notice.querySelector("[data-test-alert-title]")?.textContent]).toEqual([
			"info",
			"Ready to send",
		]);
	});

	it("gives a reader back from signup, now signed in, the focused Kindle form marked as sent after signup at the end of the page", async () => {
		const doc = await openViewSignedIn(`${VIEW_PATH}?send=kindle`);

		const endCta = doc.querySelector("[data-test-view-end-cta]");
		assert(endCta, "a signed-in reader in the send flow sees the send actions at the end of the page");
		expect(endCta.querySelector("#view-end-cta-heading")?.textContent).toBe("Send this article");
		expect(sendForms(endCta).map(({ destination, fields, autofocus }) => ({ destination, afterSignup: fields.after_signup, autofocus }))).toEqual([
			{ destination: "kindle", afterSignup: "1", autofocus: true },
			{ destination: "self", afterSignup: undefined, autofocus: false },
		]);
		expect(endCta.querySelector('a[href^="/save"], form[action^="/save"]')).toBeNull();
	});

	it("keeps the send actions at the end of the page for a signed-in reader returning with a send status, so a failed send can be retried", async () => {
		const doc = await openViewSignedIn(`${VIEW_PATH}?send-status=failed&send-to=kindle`);

		const endCta = doc.querySelector("[data-test-view-end-cta]");
		assert(endCta, "a signed-in reader returning from a send sees the send actions");
		expect(sendForms(endCta).map(({ destination }) => destination)).toEqual(["kindle", "self"]);
	});

	it("offers a signed-in reader who did not arrive from a send no end section", async () => {
		const doc = await openViewSignedIn(VIEW_PATH);

		expect(doc.querySelector("[data-test-view-end-cta]")).toBeNull();
	});

	it("tells a reader whose Kindle send left Readplace to check Amazon's approved list, linking to the Account section", async () => {
		const doc = await openView(`${VIEW_PATH}?send-status=sent&send-to=kindle`);

		const notice = doc.querySelector('[data-test-alert="send-epub"]');
		assert(notice, "the send notice must render");
		expect(notice.getAttribute("data-test-alert-variant")).toBe("success");
		expect(notice.textContent).toContain("readplace@readplace.com");
		expect(notice.querySelector("a")?.getAttribute("href")).toBe(
			"/account?utm_source=send-epub-notice&utm_medium=internal&utm_content=kindle-settings#account-section-kindle",
		);
	});

	it.each([
		["sent", "self", "success", "EPUB sent"],
		["rejected", "kindle", "error", "Couldn't send the EPUB"],
		["rejected", "self", "error", "Couldn't send the EPUB"],
		["failed", "self", "error", "Couldn't send the EPUB"],
		["verify-email", "kindle", "warning", "Verify your email first"],
	])("renders send-status=%s for %s as a %s alert", async (status, destination, variant, title) => {
		const doc = await openView(`${VIEW_PATH}?send-status=${status}&send-to=${destination}`);

		const notice = doc.querySelector('[data-test-alert="send-epub"]');
		assert(notice, "the send notice must render");
		expect([notice.getAttribute("data-test-alert-variant"), notice.querySelector("[data-test-alert-title]")?.textContent]).toEqual([
			variant,
			title,
		]);
	});

	it("ignores a status it does not know", async () => {
		const doc = await openView(`${VIEW_PATH}?send-status=bogus&send-to=kindle&send=nobody`);

		const notice = doc.querySelector('[data-test-alert="send-epub"]');
		assert(notice, "the send notice slot must render");
		expect(notice.classList.contains("alert--hidden")).toBe(true);
	});
});
