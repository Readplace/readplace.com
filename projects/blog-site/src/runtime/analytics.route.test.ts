import assert from "node:assert/strict";
import request from "supertest";
import { JSDOM } from "jsdom";
import { EDGE_SECRET_HEADER, VIEWER_COUNTRY_HEADER, VIEWER_HOST_HEADER, VIEWER_IP_HEADER } from "@packages/viewer-identity";
import { useLoopbackServer } from "@packages/web-test-harness";
import type { Response as SupertestResponse } from "supertest";
import { authenticatedUserIdFrom } from "@packages/domain/user";
import { GlobalNav, HtmxOmitted } from "@packages/web-shell";
import { readCookie, type ResolveLogin } from "@packages/web-session";
import type { Logger } from "@packages/logger";
import type { AnalyticsClick, AnalyticsEvent, AnalyticsPageview } from "@packages/web-analytics";
import { createBlogApp } from "./app";
import { drawFigure } from "./web/pages/blog/blog-figure";
import { labelTableCells } from "./web/pages/blog/blog-table-labels";
import { initBlogPosts } from "./web/pages/blog/blog.posts";

const serve = useLoopbackServer();

const events: AnalyticsEvent[] = [];
const capture: Logger.Typed<AnalyticsEvent> = {
	info: (e) => events.push(e),
	error: (e) => events.push(e),
	warn: (e) => events.push(e),
	debug: (e) => events.push(e),
};

const guestResolver: ResolveLogin = async () => ({ isAuthenticated: false });
const authedResolver: ResolveLogin = async (cookieHeader) =>
	readCookie(cookieHeader, "hutch_sid") === "valid"
		? { isAuthenticated: true, userId: authenticatedUserIdFrom("user-1"), emailVerified: true, ageLocked: false, sessionExpiresAt: 1_800_000_000 }
		: { isAuthenticated: false };

const VISITOR_ID = "00000000-0000-4000-8000-000000000000";
const firstSlug = initBlogPosts({ drawFigure, labelTableCells, ownHost: "readplace.com" }).getAllPosts()[0].slug;

const OWN_HOST = "readplace.test";

function makeApp(resolveLogin: ResolveLogin, metaEpubConversionsEnabled = false) {
	return createBlogApp(
		{ staticBaseUrl: "", liveReload: false, renderNav: GlobalNav, htmx: HtmxOmitted },
		{
			resolveLogin,
			analyticsLogger: capture,
			salt: "test-salt",
			now: () => new Date("2026-07-01T00:00:00.000Z"),
			generateVisitorId: () => VISITOR_ID,
			secureCookies: false,
			ownHost: OWN_HOST,
			edgeSecret: "blog-test-edge",
			metaEpubConversionsEnabled,
			appOrigin: "https://readplace.test",
		},
	);
}

const BROWSER_HEADERS: Record<string, string> = {
	"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36",
	"Accept-Language": "en-US,en;q=0.9",
	"Sec-CH-UA": '"Chromium";v="145", "Google Chrome";v="145", "Not?A_Brand";v="24"',
	"Sec-Fetch-Mode": "navigate",
	"Sec-Fetch-Dest": "document",
};

function browserGet(resolveLogin: ResolveLogin, path: string) {
	return request(serve(makeApp(resolveLogin))).get(path).set(BROWSER_HEADERS);
}

function setCookieHeaders(res: SupertestResponse): string[] {
	const raw = res.headers["set-cookie"];
	if (!raw) return [];
	return Array.isArray(raw) ? raw : [raw];
}

function cookieNames(headers: string[]): string[] {
	return headers.map((h) => h.slice(0, h.indexOf("=")));
}

function rawCookieValue(headers: string[], name: string): string | undefined {
	const prefix = `${name}=`;
	const found = headers.find((h) => h.startsWith(prefix));
	if (!found) return undefined;
	return found.slice(prefix.length).split(";")[0];
}

function parseClickCookie(headers: string[]): Record<string, unknown> {
	const value = rawCookieValue(headers, "hutch_click");
	assert.ok(value, "expected a hutch_click cookie to be set");
	return JSON.parse(decodeURIComponent(value));
}

function pageviews(): AnalyticsPageview[] {
	return events.filter((e): e is AnalyticsPageview => e.event === "pageview");
}

function clicks(): AnalyticsClick[] {
	return events.filter((e): e is AnalyticsClick => e.event === "click");
}

beforeEach(() => {
	events.length = 0;
});

describe("blog analytics instrumentation", () => {
	it("emits one pageview and mints hutch_vid + hutch_click on a first landing carrying utm_source", async () => {
		const res = await browserGet(guestResolver, "/blog?utm_source=hn");

		expect(res.status).toBe(200);
		expect(pageviews()).toHaveLength(1);
		const [pv] = pageviews();
		expect(pv.path).toBe("/blog");
		expect(pv.utm_source).toBe("hn");
		expect(pv.is_authenticated).toBe(0);
		expect(pv.visitor_id).toBe(VISITOR_ID);
		expect(typeof pv.visitor_hash).toBe("string");

		const headers = setCookieHeaders(res);
		expect(cookieNames(headers)).toEqual(expect.arrayContaining(["hutch_vid", "hutch_click"]));
		const click = parseClickCookie(headers);
		expect(click.landing_path).toBe("/blog");
		expect(click.utm_source).toBe("hn");
	});

	it("reuses the visitor id from the replayed hutch_vid cookie and mints no new hutch_vid", async () => {
		const res = await browserGet(guestResolver, "/blog").set("Cookie", `hutch_vid=${VISITOR_ID}`);

		expect(res.status).toBe(200);
		expect(pageviews()[0].visitor_id).toBe(VISITOR_ID);
		expect(cookieNames(setCookieHeaders(res))).not.toContain("hutch_vid");
	});

	it("records an internal-medium link as a click on the uncacheable 301 to the clean URL, with no pageview for the redirect", async () => {
		const res = await browserGet(
			guestResolver,
			`/blog/${firstSlug}?utm_source=changelog-banner&utm_medium=internal&utm_content=read-more`,
		);

		expect(res.status).toBe(301);
		expect(res.headers.location).toBe(`/blog/${firstSlug}`);
		expect(res.headers["cache-control"]).toBe("no-store");
		expect(cookieNames(setCookieHeaders(res))).toEqual(expect.arrayContaining(["hutch_click"]));
		expect(clicks()).toHaveLength(1);
		expect(clicks()[0]).toMatchObject({
			utm_source: "changelog-banner",
			utm_medium: "internal",
			utm_content: "read-more",
			is_authenticated: 0,
		});
		expect(pageviews()).toHaveLength(0);
	});

	it("marks the click on an internal-medium redirect as authenticated for a signed-in reader", async () => {
		const res = await browserGet(
			authedResolver,
			`/blog/${firstSlug}?utm_source=changelog-banner&utm_medium=internal&utm_content=read-more`,
		).set("Cookie", "hutch_sid=valid");

		expect(res.status).toBe(301);
		expect(clicks()).toHaveLength(1);
		expect(clicks()[0].is_authenticated).toBe(1);
	});

	it("redirects a crawler on an internal-medium link to the clean URL and counts no click", async () => {
		const res = await request(serve(makeApp(guestResolver)))
			.get(`/blog/${firstSlug}?utm_source=changelog-banner&utm_medium=internal&utm_content=read-more`)
			.set("User-Agent", "Googlebot/2.1 (+http://www.google.com/bot.html)");

		expect(res.status).toBe(301);
		expect(res.headers.location).toBe(`/blog/${firstSlug}`);
		expect(events).toHaveLength(0);
	});

	it("emits nothing for a crawler user-agent", async () => {
		const res = await request(serve(makeApp(guestResolver)))
			.get("/blog?utm_source=hn")
			.set("User-Agent", "Googlebot/2.1 (+http://www.google.com/bot.html)");

		expect(res.status).toBe(200);
		expect(events).toHaveLength(0);
	});

	it("serves the real page to a curl-shaped client while counting nothing — dropping a request from the analytics stream must never drop it from the response", async () => {
		const res = await request(serve(makeApp(guestResolver))).get("/blog").set("User-Agent", "curl/8.7.1");

		expect(res.status).toBe(200);
		expect(res.text).toContain("<html lang=");
		expect(events).toHaveLength(0);
	});

	it("serves the real page to the spoofed-desktop-Chrome swarm shape — an otherwise complete desktop Chrome navigation presenting no Sec-CH-UA — while counting nothing", async () => {
		const { "Sec-CH-UA": _clientHints, ...spoofedChrome } = BROWSER_HEADERS;
		const res = await request(serve(makeApp(guestResolver))).get("/blog").set(spoofedChrome);

		expect(res.status).toBe(200);
		expect(res.text).toContain("<html lang=");
		expect(events).toHaveLength(0);
	});

	it("serves the real page while counting nothing when the Referer names our own host — every response sets Referrer-Policy: no-referrer, so a conforming browser navigating our own links cannot send one", async () => {
		const res = await request(serve(makeApp(guestResolver)))
			.get("/blog")
			.set({ ...BROWSER_HEADERS, Referer: `https://${OWN_HOST}/queue` });

		expect(res.status).toBe(200);
		expect(res.text).toContain("<html lang=");
		expect(events).toHaveLength(0);
	});

	it("still counts a genuine inbound referral from another host, whose Referer that host's own policy governs", async () => {
		const res = await request(serve(makeApp(guestResolver)))
			.get("/blog")
			.set({ ...BROWSER_HEADERS, Referer: "https://news.ycombinator.com/item?id=1" });

		expect(res.status).toBe(200);
		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({ referrer_host: "news.ycombinator.com" });
	});

	it("skips the blog sitemap and the changelog-banner endpoint so machine and background requests are not counted", async () => {
		await request(serve(makeApp(guestResolver))).get("/blog/sitemap.xml");
		await request(serve(makeApp(guestResolver))).get("/blog/changelog-banner");

		expect(events).toHaveLength(0);
	});

	it("400s a utm value carrying an apostrophe and records nothing — neither a pageview nor the hutch_click cookie", async () => {
		const res = await request(serve(makeApp(guestResolver))).get("/blog?utm_source='");

		expect(res.status).toBe(400);
		expect(events).toHaveLength(0);
		expect(cookieNames(setCookieHeaders(res))).not.toContain("hutch_click");
	});

	it("captures an external referrer in hutch_click but drops a same-host referrer", async () => {
		const external = await request(serve(makeApp(guestResolver))).get("/blog").set("Referer", "https://www.google.com/");
		expect(parseClickCookie(setCookieHeaders(external)).referrer_host).toBe("www.google.com");

		const sameHost = await request(serve(makeApp(guestResolver))).get("/blog").set("Referer", `https://${OWN_HOST}/x`);
		expect(parseClickCookie(setCookieHeaders(sameHost)).referrer_host).toBeUndefined();
	});

	it("serves /blog and records nothing for a signed-in request that sends no User-Agent — the header-less path the bot gate no longer owns must still resolve inside res.on(\"finish\"), where a throw would escape Express", async () => {
		const res = await request(serve(makeApp(authedResolver))).get("/blog").set("Cookie", "hutch_sid=valid");

		expect(res.status).toBe(200);
		expect(res.text).toContain("<html lang=");
		expect(events).toHaveLength(0);
	});

	it("stamps is_authenticated=1 when the session resolves to a user and 0 for a guest", async () => {
		const authed = await browserGet(authedResolver, "/blog").set("Cookie", "hutch_sid=valid");
		expect(authed.status).toBe(200);
		expect(pageviews()[0].is_authenticated).toBe(1);

		events.length = 0;
		const guest = await browserGet(guestResolver, "/blog");
		expect(guest.status).toBe(200);
		expect(pageviews()[0].is_authenticated).toBe(0);
	});
});

describe("EPUB guide first visits", () => {
	const guide = "/blog/turn-a-web-page-into-an-epub";
	const headers = {
		...BROWSER_HEADERS,
		[EDGE_SECRET_HEADER]: "blog-test-edge",
		[VIEWER_COUNTRY_HEADER]: "AU",
		[VIEWER_HOST_HEADER]: OWN_HOST,
		[VIEWER_IP_HEADER]: "192.0.2.5",
		"Sec-Fetch-Site": "none",
	};
	const measurement = "hutch_epub_measurement";
	const endpoint = "/article-to-epub/pageview";

	it.each([
		{ source: "direct", path: guide, extra: {} },
		{ source: "Google", path: guide, extra: { "Sec-Fetch-Site": "cross-site", Referer: "https://www.google.com.au/" } },
		{
			source: "Meta",
			path: `${guide}?utm_source=meta&utm_medium=paid_social&utm_campaign=epub_01&utm_content=weekend_book&fbclid=test-click`,
			extra: { "Sec-Fetch-Site": "cross-site", Referer: "https://l.facebook.com/" },
		},
	])("requests one same-origin pageview on a first $source landing", async ({ path, extra }) => {
		const response = await request(serve(makeApp(guestResolver, true))).get(path).set({ ...headers, ...extra }).expect(200);
		expect(response.headers["cache-control"]).toContain("no-store");
		expect(cookieNames(setCookieHeaders(response))).toEqual(expect.arrayContaining(["hutch_vid", measurement]));
		const doc = new JSDOM(response.text).window.document;
		expect(doc.querySelectorAll('script[src="/client-dist/htmx.client.js"]')).toHaveLength(1);
		const triggers = doc.querySelectorAll(`[hx-post="${endpoint}"]`);
		expect(triggers).toHaveLength(1);
		const trigger = triggers.item(0);
		expect(trigger.getAttribute("hx-trigger")).toBe("load");
		expect(trigger.getAttribute("hx-params")).toBe("none");
		expect(trigger.getAttribute("hx-swap")).toBe("none");
		expect(trigger.hasAttribute("data-background-request")).toBe(true);
		expect(trigger.hasAttribute("hx-headers")).toBe(false);
		expect(trigger.textContent).toContain("We share this visit and certain actions with Meta to measure and show Readplace ads.");
		const link = trigger.querySelector("a");
		assert.ok(link);
		expect(link.textContent).toBe("Details and opt-out");
		const url = new URL(link.href, "https://readplace.test");
		expect(url.pathname + url.hash).toBe("/privacy#ad-measurement");
		expect(url.searchParams.get("utm_content")).toBe("epub-opt-out");
		expect(trigger.outerHTML).not.toContain("test-click");
	});

	it.each([
		{ reason: "disabled", path: guide, enabled: false, extra: {} },
		{ reason: "other post", path: "/blog/introducing-offline-mode", enabled: true, extra: {} },
		{ reason: "returning browser", path: guide, enabled: true, extra: { Cookie: `hutch_vid=${VISITOR_ID}` } },
		{ reason: "signed in", path: guide, enabled: true, extra: { Cookie: "hutch_sid=valid" } },
		{ reason: "other country", path: guide, enabled: true, extra: { [VIEWER_COUNTRY_HEADER]: "GB" } },
		{ reason: "privacy signal", path: guide, enabled: true, extra: { "Sec-GPC": "1" } },
		{ reason: "Markdown", path: guide, enabled: true, extra: { Accept: "text/markdown" } },
	])("leaves the blog free of reporting for $reason", async ({ path, enabled, extra }) => {
		const response = await request(serve(makeApp(authedResolver, enabled))).get(path).set({ ...headers, ...extra }).expect(200);
		expect(cookieNames(setCookieHeaders(response))).not.toContain(measurement);
		expect(response.text).not.toContain(endpoint);
		expect(response.text).not.toContain("Details and opt-out");
		expect(response.text).not.toContain("/client-dist/htmx.client.js");
	});

	it("confirms subsequent index and post views from other referrers without repeating the landing", async () => {
		const browser = request.agent(serve(makeApp(guestResolver, true)));
		await browser.get(guide).set(headers).expect(200);
		for (const path of ["/blog", "/blog/introducing-offline-mode", guide]) {
			const response = await browser.get(path).set({ ...headers, "Sec-Fetch-Site": "cross-site", Referer: "https://example.org/" }).expect(200);
			expect(response.headers["cache-control"]).toContain("no-store");
			expect(cookieNames(setCookieHeaders(response))).not.toContain(measurement);
			const doc = new JSDOM(response.text).window.document;
			expect(doc.querySelectorAll('script[src="/client-dist/htmx.client.js"]')).toHaveLength(1);
			expect(doc.querySelectorAll(`[hx-post="${endpoint}"]`)).toHaveLength(1);
			const trigger = doc.querySelector("main [hidden][hx-headers]");
			assert.ok(trigger);
			expect(trigger.getAttribute("hx-headers")).toContain("X-Epub-View");
		}
	});

	it("omits return confirmations from Markdown, redirects, missing posts and authenticated responses", async () => {
		const browser = request.agent(serve(makeApp(authedResolver, true)));
		await browser.get(guide).set(headers).expect(200);
		const responses = [
			await browser.get(guide).set(headers).set("Accept", "text/markdown").expect(200),
			await browser.get("/blog/hutch-vs-readwise-reader").set(headers).expect(301),
			await browser.get("/blog/no-such-post").set(headers).expect(404),
			await browser.get("/blog").set(headers).set("Cookie", "hutch_sid=valid").expect(200),
		];
		for (const response of responses) {
			expect(response.text).not.toContain(endpoint);
			expect(response.text).not.toContain("/client-dist/htmx.client.js");
		}
	});
});
