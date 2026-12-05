import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { initPreparePick } from "./prepare-pick.client";

function setup(fetch: typeof globalThis.fetch) {
	const dom = new JSDOM(`<div popover><details><form><input name="url" value="first"><input name="pickGesture" data-prepare-pick="/queue/prepare-pick"><button>Save</button></form></details></div>`, {
		url: "https://readplace.test/queue",
	});
	const { document } = dom.window;
	const form = document.forms[0];
	const article = form.querySelector<HTMLInputElement>('input[name="url"]');
	assert(article);
	dom.window.fetch = fetch;
	initPreparePick(document);
	const submissions: string[] = [];
	form.addEventListener("submit", event => {
		event.preventDefault();
		submissions.push(String(new dom.window.FormData(form).get("pickGesture")));
	});
	return { form, article, submissions, document, view: dom.window };
}

const settle = () => new Promise<void>(resolve => setImmediate(resolve));

describe("a link form observes one Hand Picked decision per submitted URL", () => {
	it("shares one lookup across simultaneous submissions and reuses it on retry", async () => {
		const lookup = jest.fn(async () => new Response(null, { headers: { "X-Readplace-Pick-Gesture": "gesture" } }));
		const page = setup(lookup);
		const save = page.form.querySelector("button");
		page.form.requestSubmit(save);
		page.form.requestSubmit(save);
		await settle();
		page.form.requestSubmit(save);
		expect(lookup).toHaveBeenCalledTimes(1);
		expect(lookup).toHaveBeenCalledWith(new URL("https://readplace.test/queue/prepare-pick?url=first"), { headers: { Accept: "text/plain" } });
		expect(page.submissions).toEqual(["gesture", "gesture"]);
	});

	it("lets a failed lookup or a server without the field save conservatively", async () => {
		const lookup = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
			.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(new Response(null));
		const page = setup(lookup);
		page.form.requestSubmit();
		await settle();
		page.form.requestSubmit();
		page.article.value = "second";
		page.form.requestSubmit();
		await settle();
		expect(lookup).toHaveBeenCalledTimes(2);
		expect(page.submissions).toEqual(["", "", ""]);
	});

	it("discards a superseded lookup and never submits a link edited before the response", async () => {
		const page = setup(async () => new Response(null, { headers: { "X-Readplace-Pick-Gesture": "gesture" } }));
		page.form.requestSubmit();
		page.article.value = "second";
		page.form.requestSubmit();
		page.article.value = "third";
		await settle();
		expect(page.submissions).toEqual([]);
		page.form.requestSubmit();
		page.form.remove();
		await settle();
		expect(page.submissions).toEqual([]);
	});

	it.each(["edit", "reset", "popover", "fallback", "mode", "restore"])("a %s cancels the lookup and starts a new gesture even for the same link", async cancel => {
		let requests = 0;
		const page = setup(async () => new Response(null, { headers: { "X-Readplace-Pick-Gesture": String(++requests) } }));
		page.form.requestSubmit();
		switch (cancel) {
			case "edit":
				page.article.value = "edited";
				page.article.dispatchEvent(new page.view.Event("input", { bubbles: true }));
				page.article.value = "first";
				break;
			case "restore":
				page.view.dispatchEvent(new page.view.PageTransitionEvent("pageshow", { persisted: true }));
				break;
			case "reset":
				page.form.reset();
				break;
			case "popover": {
				const close = Object.assign(new page.view.Event("beforetoggle"), { newState: "closed" });
				page.form.closest("[popover]")?.dispatchEvent(close);
				break;
			}
			case "fallback":
				page.form.closest("details")?.dispatchEvent(new page.view.Event("toggle"));
				break;
			case "mode": {
				const mode = page.document.createElement("input");
				mode.name = "add-article-mode";
				mode.value = "file";
				page.form.closest("[popover]")?.appendChild(mode);
				mode.dispatchEvent(new page.view.Event("input", { bubbles: true }));
				break;
			}
		}
		await settle();
		expect(page.submissions).toEqual([]);
		page.form.requestSubmit();
		await settle();
		expect(page.submissions).toEqual(["2"]);
	});

	it.each(["prior gesture", ""])("uses the same observation on a server-rendered retry until the URL is edited", async gesture => {
		const lookup = jest.fn(async () => new Response(null, { headers: { "X-Readplace-Pick-Gesture": "fresh" } }));
		const page = setup(lookup);
		const field = page.form.querySelector<HTMLInputElement>("[data-prepare-pick]");
		assert(field);
		field.dataset.pickRetryUrl = page.article.value;
		field.value = gesture;
		page.form.requestSubmit();
		expect(page.submissions).toEqual([gesture]);
		expect(lookup).not.toHaveBeenCalled();
		page.article.dispatchEvent(new page.view.Event("input", { bubbles: true }));
		page.form.requestSubmit();
		await settle();
		expect(page.submissions).toEqual([gesture, "fresh"]);
	});

	it("leaves an unrelated form and a submit event on another element alone", () => {
		const page = setup(jest.fn());
		page.form.querySelector("[data-prepare-pick]")?.remove();
		page.form.requestSubmit();
		const view = page.document.defaultView;
		assert(view);
		const event = new view.Event("submit", { bubbles: true, cancelable: true });
		page.document.body.dispatchEvent(event);
		expect(event.defaultPrevented).toBe(false);
		expect(page.submissions).toEqual(["null"]);
	});
});
