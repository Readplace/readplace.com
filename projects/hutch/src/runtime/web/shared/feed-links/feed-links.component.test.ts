import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { renderFeedLinks } from "./feed-links.component";

describe("renderFeedLinks", () => {
	it("posts an address with a query unchanged", () => {
		const url = "https://example.com/feed?a=1&b=2";
		const { document, FormData } = new JSDOM(renderFeedLinks({ url })).window;
		const form = document.querySelector<HTMLFormElement>("[data-test-feed-links] form");
		assert(form, "the panel must hold the review form");
		expect([...new FormData(form).entries()]).toEqual([["url", url]]);
	});
});
