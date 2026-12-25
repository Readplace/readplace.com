import type { Request, Response } from "express";
import { createMetaEpubCandidateMiddleware } from "./meta-epub-candidate.middleware";

const middleware = createMetaEpubCandidateMiddleware({ ownHost: "readplace.com" });
const paid = {
	utm_source: "meta",
	utm_medium: "paid_social",
	utm_campaign: "epub_01",
	utm_content: "weekend_book",
	fbclid: "IwAR1-test_0123456789",
};

type Visit = {
	method?: string;
	path?: string;
	query?: Request["query"];
	headers?: Record<string, string>;
	cookies?: Record<string, string> | null;
	userId?: string;
};

function visit(input: Visit = {}) {
	const headers: Record<string, string> = {
		"user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
		"accept-language": "en-US",
		"sec-fetch-mode": "navigate",
		"sec-fetch-dest": "document",
		...input.headers,
	};
	const req = {
		method: "GET",
		path: "/article-to-epub",
		query: paid,
		cookies: {},
		visitorId: "newly-minted-on-this-request",
		get: (name: string) => headers[name],
		...input,
	} as unknown as Request;
	const next = jest.fn();
	middleware(req, {} as Response, next);
	expect(next).toHaveBeenCalledTimes(1);
	return req.metaEpubCandidate;
}

describe("Meta EPUB first observed landing", () => {
	it.each(["weekend_book", "single_article", "kindle", "seven_tabs"])("recognises the paid creative %s on this request alone", (creative) => {
		const headers = { "sec-fetch-site": "cross-site", referer: "https://l.facebook.com/" };
		expect(visit({ headers, query: { ...paid, utm_content: creative } })).toEqual({ source: "meta", creative, fbclid: paid.fbclid });
		expect(visit({ headers, query: { ...paid, utm_content: creative }, cookies: { hutch_vid: "returning" } })).toBeUndefined();
	});

	it("counts a pasted campaign link as direct without the original ad click", () => {
		expect(visit({ headers: { "sec-fetch-site": "none" } })).toEqual({ source: "direct" });
	});

	it("excludes tagged cross-site visits when the referring site is unknown", () => {
		expect(visit({ headers: { "sec-fetch-site": "cross-site" } })).toBeUndefined();
		expect(visit()).toBeUndefined();
	});

	it("accepts a clean direct navigation without attaching identifiers", () => {
		expect(visit({ query: {}, headers: { "sec-fetch-site": "none" } })).toEqual({ source: "direct" });
	});

	it.each(["https://www.google.com/", "https://google.com/search?q=topic", "https://www.google.com.au/search?q=topic", "https://google.com.au/"])("admits Google Search without retaining the referrer or query %s", (referer) => {
		expect(visit({ query: {}, headers: { "sec-fetch-site": "cross-site", referer } })).toEqual({ source: "google" });
	});

	it.each(["/article-to-epub", "/blog/turn-a-web-page-into-an-epub"])("admits organic tags on %s only with a Google Search referrer", (path) => {
		const headers = { "sec-fetch-site": "cross-site", referer: "https://www.google.com.au/search?q=epub" };
		const query = { utm_source: "google", utm_medium: "organic" };
		expect(visit({ path, headers, query })).toEqual({ source: "google" });
		expect(visit({ path, headers, query: { ...query, gclid: "paid" } })).toBeUndefined();
		expect(visit({ path, headers, query: { ...query, fbclid: paid.fbclid } })).toBeUndefined();
		expect(visit({ path, headers: { "sec-fetch-site": "none" }, query })).toBeUndefined();
	});

	it.each(["https://l.facebook.com/", "https://www.instagram.com/", "https://m.facebook.com/", "http://m.facebook.com/", "http://m.facebook.com", "android-app://com.facebook.katana/", "android-app://com.instagram.android/"])("requires paid tags for %s", (referer) => {
		const headers = { "sec-fetch-site": "cross-site", referer };
		expect(visit({ headers })).toEqual({ source: "meta", creative: paid.utm_content, fbclid: paid.fbclid });
		expect(visit({ headers, query: {} })).toBeUndefined();
	});

	it.each<Visit>([
		{ headers: { "sec-fetch-site": "cross-site" } },
		{ headers: { "sec-fetch-site": "same-origin" } },
		{ headers: { "sec-fetch-site": "same-site" } },
		{ headers: { "sec-fetch-site": "none", referer: "https://other.example/" } },
		{ headers: { "sec-fetch-site": "cross-site", referer: "https://www.google.com.evil.example/" } },
		{ headers: { "sec-fetch-site": "cross-site", referer: "https://mail.google.com/" } },
		{ headers: { "sec-fetch-site": "cross-site", referer: "https://www.google.com/maps" } },
		{ headers: { "sec-fetch-site": "cross-site", referer: "https://blog.readplace.com/" } },
		{ headers: { "sec-fetch-site": "cross-site", referer: "invalid" } },
		{ headers: { "sec-fetch-site": "none" }, query: { utm_campaign: "other" } },
		{ headers: { "sec-fetch-site": "cross-site", referer: "https://www.google.com/" }, query: { gclid: "paid" } },
		{ headers: { "sec-fetch-site": "cross-site", referer: "https://www.google.com/" }, query: { utm_source: "google" } },
		{ headers: { "sec-fetch-site": "none" }, cookies: { hutch_vid: "earlier-blog-visit" } },
		{ headers: { "sec-fetch-site": "cross-site", referer: "https://www.google.com/", "sec-gpc": "1" } },
	])("excludes ambiguous or ineligible visits without paid tags %#", (input) => {
		expect(visit({ query: {}, ...input })).toBeUndefined();
	});

	it.each<Visit>([
		{ method: "POST" },
		{ method: "HEAD" },
		{ path: "/" },
		{ path: "/article-to-epub/" },
		{ cookies: null },
		{ cookies: { hutch_vid: "" } },
		{ cookies: { hutch_lastauth: "google" } },
		{ cookies: { hutch_exp: "home" } },
		{ cookies: { readplace_locale: "en-US" } },
		{ cookies: { rp_changelog_dismissed: "1" } },
		{ cookies: { hutch_click: "broken-cookie" } },
		{ cookies: { hutch_sid: "unresolved-session" } },
		{ cookies: { hutch_epub_opt_out: "1" } },
		{ cookies: { hutch_epub_measurement: "" } },
		{ headers: { "sec-gpc": "1" } },
		{ headers: { dnt: "1" } },
		{ headers: { "sec-fetch-site": "same-site" } },
		{ headers: { "sec-fetch-site": "same-origin" } },
		{ headers: { referer: "https://news.example/" } },
		{ headers: { referer: "https://www.google.com/" } },
		{ headers: { referer: "https://facebook.com.evil.example/" } },
		{ headers: { referer: "invalid" } },
		{ headers: { referer: "android-app://com.facebook.katana.example/" } },
		{ headers: { referer: "http://facebook.com/" } },
		{ headers: { referer: "http://www.facebook.com/" } },
		{ headers: { referer: "http://l.facebook.com/" } },
		{ headers: { referer: "http://lm.facebook.com/" } },
		{ headers: { referer: "http://www.instagram.com/" } },
		{ headers: { referer: "http://m.facebook.com:8080/" } },
		{ headers: { referer: "http://m.facebook.com.evil.example/" } },
		{ headers: { referer: "android-app://m.facebook.com/" } },
		{ headers: { referer: "http://m.facebook.com/" }, cookies: { hutch_vid: "returning" } },
		{ userId: "signed-in" },
		{ headers: { "hx-request": "true" } },
		{ headers: { "sec-purpose": "prefetch;prerender" } },
		{ headers: { purpose: "prefetch" } },
		{ headers: { "sec-fetch-mode": "cors" } },
		{ headers: { "sec-fetch-dest": "iframe" } },
		{ headers: { "user-agent": "facebookexternalhit/1.1" } },
		{ headers: { referer: "https://readplace.com/" } },
	])("ignores known visitors and non-landings %j", (input) => {
		expect(visit(input)).toBeUndefined();
	});

	it.each<Request["query"]>([
		{},
		{ fbclid: paid.fbclid },
		{ ...paid, utm_source: "google" },
		{ ...paid, utm_medium: "organic" },
		{ ...paid, utm_campaign: "epub_02" },
		{ ...paid, utm_content: "unknown" },
		{ ...paid, utm_source: ["meta", "meta"] },
		{ ...paid, fbclid: undefined },
		{ ...paid, fbclid: "" },
		{ ...paid, fbclid: "a".repeat(513) },
		{ ...paid, fbclid: "https://example.org/" },
		{ ...paid, fbclid: "reader@example.org" },
		{ ...paid, fbclid: "https%3A%2F%2Fexample.org" },
		{ ...paid, fbclid: [paid.fbclid, paid.fbclid] },
	])("excludes incomplete or ambiguous campaign traffic %#", (query) => {
		expect(visit({ query, headers: { "sec-fetch-site": "cross-site", referer: "https://l.facebook.com/" } })).toBeUndefined();
	});
});
