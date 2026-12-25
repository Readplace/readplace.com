import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import cookieParser from "cookie-parser";
import express from "express";
import { JSDOM } from "jsdom";
import request from "supertest";
import { calculateReadTime } from "@packages/domain/article";
import { createDefaultTestAppFixture, createFakeSummaryProvider, TEST_APP_ORIGIN } from "@packages/test-fixtures";
import { createViewerIdentityMiddleware, EDGE_SECRET_HEADER, VIEWER_COUNTRY_HEADER, VIEWER_HOST_HEADER, VIEWER_IP_HEADER } from "@packages/viewer-identity";
import {
	createClickAttributionMiddleware, createMetaEpubCandidateMiddleware, createVisitorIdMiddleware,
	META_EPUB_GUIDE_PATH, prepareMetaEpubGuide,
} from "@packages/web-analytics";
import { SESSION_COOKIE_NAME } from "@packages/web-session";
import { useLoopbackServer } from "@packages/web-test-harness";
import type { MetaConversion } from "../../../meta-conversions";
import type { MetaEpubEnrollment } from "../../../meta-epub-enrollment";
import { BROWSER_REQUEST_HEADERS, createTestApp, TEST_EDGE_SECRET } from "../../../test-app";

const serve = useLoopbackServer();
const PAGE = "/article-to-epub";
const CLICK = "example-ad-click";
const PAID = `${PAGE}?utm_source=meta&utm_medium=paid_social&utm_campaign=epub_01&utm_content=single_article&fbclid=${CLICK}`;
const PRIVACY = "/privacy";
const MEASUREMENT = "hutch_epub_measurement";
const ARTICLE = "https://example.com/private-reading-topic";
const STATUS = `/view/epub-status?url=${encodeURIComponent(ARTICLE)}&form=hero&poll=1`;
const MINUTE = 60_000;
const WEEK = 7 * 24 * 60 * MINUTE;

const VIEW = "/article-to-epub/pageview";
const AU = {
	...BROWSER_REQUEST_HEADERS,
	[EDGE_SECRET_HEADER]: TEST_EDGE_SECRET,
	[VIEWER_COUNTRY_HEADER]: "AU",
	[VIEWER_HOST_HEADER]: new URL(TEST_APP_ORIGIN).hostname,
	[VIEWER_IP_HEADER]: "192.0.2.5",
	"Sec-Fetch-Site": "none",
};
const POST = { Origin: TEST_APP_ORIGIN, "HX-Request": "true", "Sec-Fetch-Site": "same-origin" };

function setup(mode: "enabled" | "disabled" | "failed" | "unavailable" = "enabled") {
	const sent: MetaConversion[] = [];
	const enrollments = new Map<string, number>();
	const claims = new Set<string>();
	const revoked = new Set<string>();
	const enrollment: MetaEpubEnrollment = {
		async active(id) {
			if (mode === "unavailable") throw new Error("Read failed");
			if (revoked.has(id)) return false;
			return enrollments.has(id) ? true : undefined;
		},
		async enroll({ id, expiresAt }) {
			if (enrollments.has(id) || revoked.has(id)) return false;
			enrollments.set(id, expiresAt);
			claims.add(`${id}/PageView`);
			return true;
		},
		async claim({ id, eventName, now, viewId }) {
			if (viewId && !claims.has(`${id}/PageView`)) return false;
			const key = `${id}/${viewId ?? eventName}`;
			if (revoked.has(id) || (enrollments.get(id) ?? 0) <= now || claims.has(key)) return false;
			claims.add(key);
			return true;
		},
		async revoke(id) {
			if (mode === "unavailable") throw new Error("Write failed");
			revoked.add(id);
		},
	};
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const landedAt = Date.now();
	let now = landedAt;
	fixture.shared.now = () => new Date(now);
	const summary = createFakeSummaryProvider({ findItemOwner: async () => undefined });
	const harness = createTestApp({ ...fixture, summary }, {
		metaEpubEnrollment: enrollment,
		sendMetaConversion: mode === "disabled" ? undefined : async (event) => {
			if (mode === "failed") throw new Error("Network failure");
			sent.push(event);
		},
	});
	// The guide lives in a separate deployable on the same host. Exercise
	// its cookie contract through real first-touch middleware on that path.
	const site = express();
	const ownHost = new URL(TEST_APP_ORIGIN).hostname;
	const cookies = { secure: false, isStaticAssetPath: () => false };
	site.get(META_EPUB_GUIDE_PATH,
		createViewerIdentityMiddleware({ edgeSecret: TEST_EDGE_SECRET }),
		cookieParser(),
		createMetaEpubCandidateMiddleware({ ownHost }),
		createVisitorIdMiddleware({ ...cookies, generateVisitorId: randomUUID }),
		createClickAttributionMiddleware({ ...cookies, ownHost, now: fixture.shared.now, canonicalizeLandingPath: (path) => path }),
		(req, res) => {
			prepareMetaEpubGuide(req, res, { ownHost, salt: "test-analytics-salt", now: fixture.shared.now, secureCookies: false });
			res.status(200).end();
		},
	);
	site.use(harness.app);
	const server = serve(site);
	const browser = request.agent(server).set(AU);
	const pageview = () => browser.post(VIEW).set(POST);
	const revoke = () => browser.post(PRIVACY).set("Origin", TEST_APP_ORIGIN).type("form").send({ choice: "revoke" });
	async function seedArticle() {
		await fixture.articleStore.saveArticleGlobally({
			url: ARTICLE,
			metadata: { title: "Private title", siteName: "example.com", excerpt: "Private excerpt", wordCount: 2 },
			estimatedReadTime: calculateReadTime(2),
			savedAt: new Date(landedAt),
		});
		await fixture.articleStore.writeContent({ url: ARTICLE, content: "<p>Body copy.</p>" });
		await fixture.articleCrawl.markCrawlReady({ url: ARTICLE });
		summary.markSummaryReady({ url: ARTICLE, summary: "First point.", excerpt: "Blurb." });
	}
	async function download() {
		const response = await browser.get(STATUS).set("HX-Request", "true").expect(200);
		const href = new JSDOM(response.text).window.document.querySelector('a[data-test-cta="download-epub"]')?.getAttribute("href");
		assert(href);
		await browser.get(href).expect(200).expect("Content-Type", "application/epub+zip");
	}
	return {
		server, browser, pageview, revoke, sent, enrollments, revoked, seedArticle, download, landedAt,
		analytics: harness.analytics.events,
		advance: (ms: number) => { now += ms; },
	};
}

function cookieOf(response: request.Response, name: string): string {
	const cookies = response.headers["set-cookie"];
	assert(Array.isArray(cookies));
	const cookie = cookies.find((line) => line.startsWith(`${name}=`));
	assert(cookie);
	return cookie.split(";")[0];
}

function hasAutomaticReport(response: request.Response) {
	const document = new JSDOM(response.text).window.document;
	expect(document.querySelector('input[name="offer"],[value="allow"],[value="decline"]')).toBeNull();
	expect(response.text).not.toMatch(/connect\.facebook\.net|facebook\.com\/tr|fbq\(/);
	return !!document.querySelector(`[hx-trigger="load"][hx-post="${VIEW}"][hx-swap="none"]`);
}

describe("first observed visit to Readplace at the EPUB converter", () => {
	const sources = [
		{ source: "direct", url: PAGE, headers: AU },
		{ source: "Google", url: PAGE, headers: { ...AU, "Sec-Fetch-Site": "cross-site", Referer: "https://www.google.com/search?q=private-topic" } },
		{ source: "Meta", url: PAID, headers: { ...AU, "Sec-Fetch-Site": "cross-site", Referer: "https://l.facebook.com/" } },
	];
	it.each(sources)("automatically reports the $source landing and each milestone once", async ({ source, url, headers }) => {
		const { browser, pageview, sent, seedArticle, download, analytics, landedAt, enrollments } = setup();
		await seedArticle();
		const landing = await browser.get(url).set(headers).expect(200);
		expect(landing.headers["cache-control"]).toContain("no-store");
		expect(hasAutomaticReport(landing)).toBe(true);
		const disclosure = new JSDOM(landing.text).window.document.querySelector("a[href$='#ad-measurement']");
		expect(disclosure?.textContent).toBe("Details and opt-out");
		expect(disclosure?.getAttribute("href")).toMatch(/^\/privacy[?#]/);
		expect(analytics).toContainEqual(expect.objectContaining({ event: "pageview", meta_epub_candidate: 1 }));
		expect(sent).toEqual([]);
		await pageview().expect(204);
		await pageview().expect(204);
		expect([...enrollments.values()]).toEqual([Math.floor((landedAt + WEEK) / 1000)]);
		const repeat = await browser.get(PAID).expect(200);
		expect(hasAutomaticReport(repeat)).toBe(true);
		expect(repeat.text).toContain("Details and opt-out");
		expect((await browser.get("/free-read-it-later-app").expect(200)).text).not.toContain("Details and opt-out");
		await download();
		await download();
		await browser.post("/signup").type("form").send({
			email: "reader@example.com", password: "password123", loadedAt: String(landedAt - 5000),
		}).expect(303);
		expect((await browser.get(PAGE).expect(200)).text).not.toContain("Details and opt-out");
		const signedIn = await browser.get(PRIVACY).expect(200);
		expect(signedIn.text).not.toContain("Reporting is on");
		expect(signedIn.text).toContain("Turn off reporting to Meta");
		expect(sent.map((event) => event.eventName)).toEqual(["PageView", "EpubReady", "EpubDownloaded", "CompleteRegistration"]);
		expect(new Set(sent.map((event) => event.eventId)).size).toBe(4);
		for (const event of sent) {
			expect(event.eventSourceUrl).toBe(`${TEST_APP_ORIGIN}${event.eventName === "CompleteRegistration" ? "/signup" : PAGE}`);
			expect(event.fbc).toBe(source === "Meta" ? `fb.1.${landedAt}.${CLICK}` : undefined);
			expect(event.clientIp).toBe(AU[VIEWER_IP_HEADER]);
			expect(event.userAgent).toBe(BROWSER_REQUEST_HEADERS["User-Agent"]);
		}
		expect(JSON.stringify(sent)).not.toMatch(/private-topic|private-reading-topic|Private title|Private excerpt|example\.com|google\.com/);
	});

	it("counts each later navigation once regardless of referrer and never sends its URL", async () => {
		const { browser, pageview, sent, advance, enrollments } = setup();
		await browser.get(PAGE).expect(200);
		await pageview().expect(204);
		advance(60 * MINUTE);
		for (const referer of ["https://other.example/path", `${TEST_APP_ORIGIN}/blog`]) {
			const later = await browser.get("/free-read-it-later-app?search=private-topic").set({
				Referer: referer, "Sec-Fetch-Site": referer.startsWith(TEST_APP_ORIGIN) ? "same-origin" : "cross-site",
			}).expect(200);
			expect(later.headers["cache-control"]).toContain("no-store");
			const doc = new JSDOM(later.text).window.document;
			const triggers = doc.querySelectorAll(`main [hx-post="${VIEW}"][hx-headers]`);
			expect(triggers).toHaveLength(1);
			const header = triggers[0].getAttribute("hx-headers");
			assert(header);
			const token = JSON.parse(header)["X-Epub-View"];
			await pageview().set("X-Epub-View", `${token}x`).expect(204);
			await pageview().set("X-Epub-View", token).set("Sec-GPC", "1").expect(204);
			await pageview().set("X-Epub-View", token).expect(204);
			await pageview().set("X-Epub-View", token).expect(204);
			advance(MINUTE);
		}
		expect(enrollments.size).toBe(1);
		expect(sent.map((event) => event.eventSourceUrl)).toEqual([TEST_APP_ORIGIN + PAGE, `${TEST_APP_ORIGIN}/`, `${TEST_APP_ORIGIN}/`]);
		expect(new Set(sent.map((event) => event.eventId)).size).toBe(3);
		expect(sent[1].eventTime - sent[0].eventTime).toBe(3600);
		expect(JSON.stringify(sent)).not.toMatch(/free-read|other\.example|private-topic/);
	});

	it("cannot enroll from a returning view token or replay it after opt-out", async () => {
		const { browser, pageview, sent, enrollments, revoke } = setup();
		await browser.get(PAGE).expect(200);
		const later = await browser.get(PAGE).expect(200);
		const doc = new JSDOM(later.text).window.document;
		const header = doc.querySelector("[hx-headers][hx-post]")?.getAttribute("hx-headers");
		assert(header);
		const token = JSON.parse(header)["X-Epub-View"];
		await pageview().set("X-Epub-View", token).expect(204);
		expect(enrollments.size).toBe(0);
		await pageview().expect(204);
		await revoke().expect(303);
		await pageview().set("X-Epub-View", token).expect(204);
		expect(sent).toHaveLength(1);
	});

	it("keeps a guide first visit through the converter and signup without sending later page URLs", async () => {
		const { browser, pageview, sent, seedArticle, download, landedAt } = setup();
		await seedArticle();
		const guide = await browser.get(META_EPUB_GUIDE_PATH).set({
			"Sec-Fetch-Site": "cross-site", Referer: "https://www.google.com/search?q=private-topic",
		}).expect(200);
		expect(cookieOf(guide, MEASUREMENT)).toBeTruthy();
		await pageview().expect(204);
		await browser.get("/free-read-it-later-app").expect(200);
		const converter = await browser.get(PAID).expect(200);
		expect(hasAutomaticReport(converter)).toBe(true);
		const header = new JSDOM(converter.text).window.document.querySelector(`main [hx-post="${VIEW}"]`)?.getAttribute("hx-headers");
		assert(header);
		await pageview().set("X-Epub-View", JSON.parse(header)["X-Epub-View"]).expect(204);
		await download();
		await browser.post("/signup").type("form").send({
			email: "reader@example.com", password: "password123", loadedAt: String(landedAt - 5000),
		}).expect(303);
		expect(sent.map(({ eventName, eventSourceUrl }) => [eventName, eventSourceUrl])).toEqual([
			["PageView", TEST_APP_ORIGIN + META_EPUB_GUIDE_PATH],
			["PageView", `${TEST_APP_ORIGIN}/`],
			["EpubReady", TEST_APP_ORIGIN + PAGE],
			["EpubDownloaded", TEST_APP_ORIGIN + PAGE],
			["CompleteRegistration", `${TEST_APP_ORIGIN}/signup`],
		]);
		expect(sent.every((event) => event.fbc === undefined)).toBe(true);
		expect(JSON.stringify(sent)).not.toMatch(/private-topic|private-reading-topic|example\.com|google\.com/);
	});

	it("rejects the original guide cookies if the reader opted out before the load request arrived", async () => {
		const { browser, server, revoke, sent, enrollments } = setup();
		const guide = await browser.get(META_EPUB_GUIDE_PATH).expect(200);
		const saved = [cookieOf(guide, "hutch_vid"), cookieOf(guide, MEASUREMENT)].join("; ");
		await revoke().expect(303);
		await request(server).post(VIEW).set(AU).set(POST).set("Cookie", saved).expect(204);
		expect(enrollments.size).toBe(0);
		expect(sent).toEqual([]);
	});

	it("expires the guide cookie at the same whole second as its stored enrollment", async () => {
		const { browser, pageview, advance, landedAt } = setup();
		advance(900 - landedAt % 1000);
		await browser.get(META_EPUB_GUIDE_PATH).expect(200);
		await pageview().expect(204);
		advance(WEEK - 901);
		await browser.get(PRIVACY).expect(200).expect(/Reporting is on in this browser/);
		advance(1);
		await browser.get(PRIVACY).expect(200).expect((res) => {
			expect(res.text).not.toContain("Reporting is on in this browser");
		});
	});

	it("cannot enroll via the guide after the first visit was elsewhere", async () => {
		const { browser, pageview, sent } = setup();
		await browser.get("/").expect(200);
		const guide = await browser.get(META_EPUB_GUIDE_PATH).expect(200);
		expect(guide.headers["set-cookie"] ?? []).not.toContainEqual(expect.stringContaining(MEASUREMENT));
		await pageview().expect(204);
		expect(sent).toEqual([]);
	});

	const otherPages = ["/", "/login", "/privacy", "/free-read-it-later-app", "/blog/first-visit", `${PAGE}?utm_source=other`];
	it.each(otherPages.flatMap((first) => sources.map((source) => ({ first, ...source }))))(
		"excludes a first visit to $first followed by $source", async ({ first, url, headers }) => {
			const { browser, sent, pageview } = setup();
			const original = await browser.get(first);
			expect(cookieOf(original, "hutch_vid")).toBeTruthy();
			const repeat = await browser.get(url).set(headers).expect(200);
			expect(hasAutomaticReport(repeat)).toBe(false);
			expect(repeat.headers["set-cookie"] ?? []).not.toContainEqual(expect.stringContaining(MEASUREMENT));
			await pageview().expect(204);
			expect(sent).toEqual([]);
		},
	);

	it("reports signup without requiring a download", async () => {
		const { browser, pageview, landedAt, sent } = setup();
		await browser.get(PAGE).set({ "Sec-Fetch-Site": "cross-site", Referer: "https://www.google.com.au/" }).expect(200);
		await pageview().expect(204);
		await browser.post("/signup").type("form").send({
			email: "reader@example.com", password: "password123", loadedAt: String(landedAt - 5000),
		}).expect(303);
		expect(sent.map((event) => event.eventName)).toEqual(["PageView", "CompleteRegistration"]);
	});

	const signupStartedBy = [
		{ client: "iPhone app", client_id: "ios-app", redirect_uri: "readplace://oauth-callback", reported: ["PageView"] },
		{ client: "Android app", client_id: "android-app", redirect_uri: "readplace://oauth-callback/android", reported: ["PageView"] },
		{ client: "Chrome extension", client_id: "hutch-chrome-extension", redirect_uri: "http://127.0.0.1:3000/oauth/callback", reported: ["PageView", "PageView", "CompleteRegistration"] },
	];
	it.each(signupStartedBy)("reports $reported once an enrolled browser signs up from the $client", async ({ client_id, redirect_uri, reported }) => {
		const { browser, pageview, landedAt, sent } = setup();
		await browser.get(PAGE).expect(200);
		await pageview().expect(204);
		const signIn = await browser.get("/oauth/authorize").query({
			client_id, redirect_uri, response_type: "code", code_challenge: "a".repeat(43), code_challenge_method: "S256", state: "state", screen_hint: "signup",
		}).expect(303);
		const signupUrl = signIn.headers.location;
		expect(signupUrl).toMatch(/^\/signup\?return=/);
		const form = await browser.get(signupUrl).expect(200);
		const header = new JSDOM(form.text).window.document.querySelector(`[hx-post="${VIEW}"]`)?.getAttribute("hx-headers");
		await pageview().set(header ? JSON.parse(header) : {}).expect(204);
		await browser.post(signupUrl).type("form").send({
			email: "reader@example.com", password: "password123", loadedAt: String(landedAt - 5000),
		}).expect(303);
		expect(sent.map((event) => event.eventName)).toEqual(reported);
	});

	it.each([
		{ [VIEWER_COUNTRY_HEADER]: "GB" }, { [VIEWER_COUNTRY_HEADER]: "" }, { [EDGE_SECRET_HEADER]: "wrong" },
		{ [VIEWER_HOST_HEADER]: "" }, { [VIEWER_HOST_HEADER]: "other.example" }, { [VIEWER_IP_HEADER]: "" }, { [VIEWER_IP_HEADER]: "bad-ip" },
		{ "Sec-GPC": "1" }, { DNT: "1" }, { Cookie: "hutch_epub_opt_out=1" }, { Cookie: `${SESSION_COOKIE_NAME}=old` },
	])("suppresses the landing and a pageview with excluded headers %j", async (headers) => {
		const { browser, pageview, sent, server } = setup();
		const excluded = await request(server).get(PAGE).set(AU).set(headers).expect(200);
		expect(hasAutomaticReport(excluded)).toBe(false);
		expect(excluded.headers["set-cookie"]).not.toContainEqual(expect.stringContaining(MEASUREMENT));
		await browser.get(PAGE).expect(200);
		await pageview().set(headers).expect(204);
		expect(sent).toEqual([]);
	});

	it("requires the original browser cookies on a same-origin page load and rejects late or altered requests", async () => {
		const { server, browser, pageview, advance, sent } = setup();
		const landing = await browser.get(PAID).expect(200);
		const other = await request(server).get("/").set(AU).expect(200);
		const visitor = cookieOf(landing, "hutch_vid");
		const cookie = cookieOf(landing, MEASUREMENT);
		for (const header of [
			cookie, `${cookieOf(other, "hutch_vid")}; ${cookie}`, `${visitor}; ${cookie}x`,
			`${visitor}; ${MEASUREMENT}=invalid`, `${visitor}; ${cookie}.extra`, `${visitor}; ${cookie}; ${SESSION_COOKIE_NAME}=expired`,
		]) {
			await request(server).post(VIEW).set(AU).set(POST).set("Cookie", header).expect(204);
		}
		await browser.post(VIEW).set("Origin", TEST_APP_ORIGIN).expect(204);
		await pageview().set("Origin", "https://unrelated.example").expect(204);
		await pageview().set("User-Agent", "Googlebot/2.1 (+http://www.google.com/bot.html)").expect(204);
		await pageview().set("User-Agent", "").expect(204);
		advance(-MINUTE);
		await pageview().expect(204);
		advance(16 * MINUTE);
		await pageview().expect(204);
		expect(sent).toEqual([]);
	});

	it("stops future reports after opt-out even with a restored cookie", async () => {
		const { browser, pageview, revoke, sent, seedArticle, server, revoked, landedAt } = setup();
		await seedArticle();
		const landing = await browser.get(PAGE).expect(200);
		const saved = `${cookieOf(landing, "hutch_vid")}; ${cookieOf(landing, "hutch_click")}; ${cookieOf(landing, MEASUREMENT)}`;
		await pageview().expect(204);
		const policy = await browser.get(PRIVACY).expect(200).expect(/Reporting is on/);
		expect(policy.headers["cache-control"]).toContain("private");
		const form = new JSDOM(policy.text).window.document.querySelector("#ad-measurement form[method='post'][hx-boost='false']");
		assert(form);
		const action = form.getAttribute("action");
		assert(action);
		expect(new URL(action, TEST_APP_ORIGIN).pathname).toBe("/privacy");
		expect(form.querySelector('button[name="choice"][value="revoke"]')?.textContent).toBe("Turn off reporting to Meta");
		const result = await revoke().expect(303).expect("Location", "/privacy#ad-measurement");
		expect(cookieOf(result, "hutch_epub_opt_out")).toBe("hutch_epub_opt_out=1");
		const after = await browser.get(PRIVACY).expect(200).expect(/You’ve opted out of Meta reporting in this browser/);
		expect(new JSDOM(after.text).window.document.querySelector("#ad-measurement form")).toBeNull();
		await revoke().expect(303);
		expect(revoked.size).toBe(1);
		const restored = await request(server).get(PRIVACY).set(AU).set("Cookie", saved).expect(200);
		expect(new JSDOM(restored.text).window.document.querySelector("#ad-measurement form")).toBeNull();
		await request(server).get(STATUS).set(AU).set("Cookie", saved).expect(200);
		await request(server).get("/view/example.com/private-reading-topic?format=epub&utm_source=lp-article-to-epub-hero")
			.set(AU).set("Cookie", saved).expect(200).expect("Content-Type", "application/epub+zip");
		await request(server).post("/signup").set(AU).set("Cookie", saved).type("form").send({
			email: "revoked@example.com", password: "password123", loadedAt: String(landedAt - 5000),
		}).expect(303);
		expect(sent.map((event) => event.eventName)).toEqual(["PageView"]);
	});

	it("keeps the converter usable when opting out before pageview delivery", async () => {
		const { browser, pageview, sent, revoke, download, seedArticle } = setup();
		await seedArticle();
		await browser.get(PAGE).expect(200);
		await browser.get(PRIVACY).expect(200).expect(/Reporting may be on/).expect(/Turn off reporting to Meta/);
		await browser.post(PRIVACY).set("Origin", TEST_APP_ORIGIN).type("form").send({ choice: "allow" }).expect(400);
		await revoke().expect(303);
		await pageview().expect(204);
		await download();
		expect(sent).toEqual([]);
	});

	it("respects a changed privacy signal and the seven-day deadline on later events", async () => {
		const { browser, pageview, advance, sent, seedArticle, download } = setup();
		await seedArticle();
		await browser.get(PAGE).expect(200);
		await pageview().expect(204);
		await browser.get(STATUS).set("Sec-GPC", "1").expect(200);
		await browser.get(STATUS).set("DNT", "1").expect(200);
		await browser.get(STATUS).set("Cookie", `${SESSION_COOKIE_NAME}=expired`).expect(200);
		await browser.get(STATUS).set(VIEWER_COUNTRY_HEADER, "FR").expect(200);
		advance(WEEK);
		await download();
		expect(sent.map((event) => event.eventName)).toEqual(["PageView"]);
	});

	it("reports an EPUB book, never an unrelated reader download", async () => {
		const { browser, pageview, sent, seedArticle } = setup();
		await seedArticle();
		await browser.get(PAID).expect(200);
		await pageview().expect(204);
		await browser.get("/view/example.com/private-reading-topic?format=epub&utm_source=view-article").expect(200);
		expect(sent.map((event) => event.eventName)).toEqual(["PageView"]);
		const book = `/view/book?format=epub&url=${encodeURIComponent(ARTICLE)}&url=https%3A%2F%2Fexample.org%2Fsecond`;
		await browser.get(book).expect(200);
		expect(sent.map((event) => event.eventName)).toEqual(["PageView"]);
		await browser.get(`${book}&utm_source=epub-book&utm_medium=internal&utm_content=download`)
			.expect(200).expect("Content-Type", "application/epub+zip");
		expect(sent.map((event) => event.eventName)).toEqual(["PageView", "EpubDownloaded"]);
	});

	it("does not add any tracking when disabled", async () => {
		const { browser, sent, pageview } = setup("disabled");
		const response = await browser.get(PAGE).expect(200);
		expect(hasAutomaticReport(response)).toBe(false);
		expect(response.headers["set-cookie"]).not.toContainEqual(expect.stringContaining(MEASUREMENT));
		await pageview().expect(204);
		expect(sent).toEqual([]);
	});

	it("keeps the opt-out accessible if the enrollment store is unavailable", async () => {
		const { browser, pageview, sent, revoke, seedArticle, download } = setup("unavailable");
		await seedArticle();
		await browser.get(PAGE).expect(200);
		await pageview().expect(204);
		await browser.get(PRIVACY).expect(200).expect(/Reporting may be on/).expect(/Turn off reporting to Meta/);
		await revoke().expect(303);
		await browser.get(PRIVACY).expect(200).expect(/You’ve opted out of Meta reporting in this browser/);
		await download();
		expect(sent.map((event) => event.eventName)).toEqual(["PageView"]);
	});

	it("keeps the converter available if delivery fails", async () => {
		const { browser, pageview, seedArticle, download } = setup("failed");
		await seedArticle();
		await browser.get(PAID).expect(200);
		await pageview().expect(204);
		await download();
	});
});
