import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import request from "supertest";
import { calculateReadTime } from "@packages/domain/article";
import { TEST_APP_ORIGIN, createDefaultTestAppFixture } from "@packages/test-fixtures";
import { BROWSER_REQUEST_HEADERS, useTestServer } from "../../../test-app";

const ARTICLE_URL = "https://example.com/post";
const VIEW_PATH = "/view/example.com/post";

const useApp = useTestServer();

async function openView(path: string) {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	await fixture.articleStore.saveArticleGlobally({
		url: ARTICLE_URL,
		metadata: { title: "Hello World", siteName: "example.com", excerpt: "x", wordCount: 3 },
		estimatedReadTime: calculateReadTime(3),
		savedAt: new Date("2026-09-02T00:00:00.000Z"),
	});
	await fixture.articleStore.writeContent({ url: ARTICLE_URL, content: "<p>Body copy.</p>" });
	const harness = useApp(fixture);
	const response = await request(harness.server).get(path).set(BROWSER_REQUEST_HEADERS);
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
	it("offers both actions beside the toolbar's Download and in the end call to action, each posting the article and this page", async () => {
		const doc = await openView(VIEW_PATH);

		const slot = doc.querySelector("[data-test-downloads-slot]");
		assert(slot, "the downloads slot must render");
		expect(sendForms(slot)).toEqual([
			{
				destination: "kindle",
				method: "POST",
				action: "/send-epub?utm_source=view-article&utm_medium=internal&utm_content=send-to-kindle&utm_term=reader-public",
				fields: { url: ARTICLE_URL, destination: "kindle", return: VIEW_PATH },
				autofocus: false,
			},
			{
				destination: "self",
				method: "POST",
				action: "/send-epub?utm_source=view-article&utm_medium=internal&utm_content=email-epub&utm_term=reader-public",
				fields: { url: ARTICLE_URL, destination: "self", return: VIEW_PATH },
				autofocus: false,
			},
		]);
		const endCta = doc.querySelector("[data-test-view-end-cta]");
		assert(endCta, "a logged-out reader sees the end call to action");
		expect(sendForms(endCta).map(({ destination, action }) => ({ destination, action }))).toEqual([
			{
				destination: "kindle",
				action: "/send-epub?utm_source=view-end-cta&utm_medium=internal&utm_content=send-to-kindle&utm_term=reader-public",
			},
			{
				destination: "self",
				action: "/send-epub?utm_source=view-end-cta&utm_medium=internal&utm_content=email-epub&utm_term=reader-public",
			},
		]);
		const notice = doc.querySelector('[data-test-alert="send-epub"]');
		assert(notice, "the send notice slot must render");
		expect(notice.classList.contains("alert--hidden")).toBe(true);
	});

	it("readies the chosen action after signup, focusing it and marking only that form as sent after signup, without sending", async () => {
		const doc = await openView(`${VIEW_PATH}?send=kindle`);

		const slot = doc.querySelector("[data-test-downloads-slot]");
		assert(slot, "the downloads slot must render");
		expect(sendForms(slot).map(({ destination, fields, autofocus }) => ({ destination, afterSignup: fields.after_signup, autofocus }))).toEqual([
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
