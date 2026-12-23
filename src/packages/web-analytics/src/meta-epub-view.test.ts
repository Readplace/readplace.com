import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import { createViewerIdentityMiddleware, EDGE_SECRET_HEADER, VIEWER_COUNTRY_HEADER, VIEWER_HOST_HEADER, VIEWER_IP_HEADER } from "@packages/viewer-identity";
import { issueMetaEpubCookie, META_EPUB_COOKIE, readMetaEpubLanding } from "./meta-epub-landing";
import { createMetaEpubViewMiddleware, readMetaEpubView } from "./meta-epub-view";
import { createVisitorIdMiddleware } from "./visitor-id.middleware";

const visitorId = randomUUID();
const start = 1797800000123;
const deps = { salt: "fixture", ownHost: "readplace.com", now: () => new Date(start) };
const gate = createMetaEpubViewMiddleware(deps);
const identify = createVisitorIdMiddleware({ generateVisitorId: randomUUID, secure: true, isStaticAssetPath: () => false });

type Input = {
	method?: string;
	path?: string;
	cookies?: Record<string, string>;
	headers?: Record<string, string>;
};

function browser(input: Input = {}) {
	const headers: Record<string, string> = {
		[EDGE_SECRET_HEADER]: "fixture",
		[VIEWER_COUNTRY_HEADER]: "AU",
		[VIEWER_HOST_HEADER]: deps.ownHost,
		[VIEWER_IP_HEADER]: "192.0.2.10",
		"user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/145.0",
		"sec-ch-ua": "Chromium",
		"accept-language": "en-AU",
		"sec-fetch-mode": "navigate",
		"sec-fetch-dest": "document",
		...input.headers,
	};
	const req = {
		method: input.method ?? "GET", path: input.path ?? "/view/private.example/article",
		cookies: { hutch_vid: visitorId, ...input.cookies },
		headers, get: (name: string) => headers[name.toLowerCase()],
	} as unknown as Request;
	const cookie = jest.fn();
	const set = jest.fn();
	const res = { cookie, set } as unknown as Response;
	const next = jest.fn();
	createViewerIdentityMiddleware({ edgeSecret: "fixture" })(req, res, next);
	identify(req, res, next);
	return { req, res, next, cookie, set, headers };
}

function landingCookie() {
	const { req, res, cookie } = browser();
	issueMetaEpubCookie(req, res, {
		...deps, guide: true, secureCookies: true, candidate: { source: "meta", creative: "seven_tabs", fbclid: "private-click" },
	});
	return String(cookie.mock.calls[0][1]);
}

const signed = landingCookie();

function follow(input: Input = {}) {
	const context = browser({ ...input, cookies: { [META_EPUB_COOKIE]: signed, ...input.cookies } });
	context.next.mockClear();
	gate(context.req, context.res, context.next);
	expect(context.next).toHaveBeenCalledTimes(1);
	return context;
}

describe("EPUB follow-on page confirmation", () => {
	it("uses the original visitor and the same whole-second deadline as enrollment", () => {
		const { req } = follow();
		const end = Math.floor(start / 1000) * 1000 + 604800000;
		for (const at of [start - 1, end]) {
			expect(readMetaEpubLanding(req, { ...deps, now: () => new Date(at) })).toBeUndefined();
		}
		expect(readMetaEpubLanding(req, { ...deps, now: () => new Date(end - 1) })).toMatchObject({ landing: start, guide: true });
		delete req.visitorId;
		expect(readMetaEpubLanding(req, deps)).toBeUndefined();
	});

	it.each<Input>([
		{ headers: { referer: "https://readplace.com/", "sec-fetch-site": "same-origin" } },
		{ path: "/blog/other", headers: { referer: "https://other.example/", "sec-fetch-site": "cross-site" } },
		{ headers: { "hx-request": "true", "hx-boosted": "true", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" } },
	])("accepts a fresh navigation without exposing the path, visitor or click %#", (input) => {
		const { req, headers, set } = follow(input);
		const visit = readMetaEpubLanding(req, deps);
		assert(visit && req.metaEpubView);
		expect(set).toHaveBeenCalledWith("Cache-Control", "private, no-store");
		expect(req.metaEpubView).not.toEqual(follow(input).req.metaEpubView);
		expect(req.metaEpubView).toMatch(/^[0-9a-f-]{36}\.\d+\.[\w-]{43}$/);
		for (const secret of [visitorId, visit.id, req.path, visit.click]) expect(req.metaEpubView).not.toContain(secret);
		headers["x-epub-view"] = req.metaEpubView;
		expect(readMetaEpubView(req, visit, deps)).toEqual(req.metaEpubView.split(".")[0]);
	});

	it("rejects missing, modified, cross-visit, cross-browser, premature and expired confirmations", () => {
		const { req, headers } = follow();
		const visit = readMetaEpubLanding(req, deps);
		assert(visit && req.metaEpubView);
		expect(readMetaEpubView(req, visit, deps)).toBeUndefined();
		for (const invalid of ["bad", `${req.metaEpubView}.extra`, `${req.metaEpubView}x`, req.metaEpubView.slice(0, -1), randomUUID() + req.metaEpubView.slice(36)]) {
			headers["x-epub-view"] = invalid;
			expect(readMetaEpubView(req, visit, deps)).toBeUndefined();
		}
		headers["x-epub-view"] = req.metaEpubView;
		expect(readMetaEpubView(req, { ...visit, id: randomUUID() }, deps)).toBeUndefined();
		const other = browser({ cookies: { hutch_vid: randomUUID() }, headers: { "x-epub-view": req.metaEpubView } });
		expect(readMetaEpubView(other.req, visit, deps)).toBeUndefined();
		for (const at of [start - 1, start + 300000]) {
			expect(readMetaEpubView(req, visit, { ...deps, now: () => new Date(at) })).toBeUndefined();
		}
		delete req.visitorId;
		expect(readMetaEpubView(req, visit, deps)).toBeUndefined();
	});

	it.each<Input>([
		{ method: "POST" }, { path: "/privacy" }, { path: "/Privacy/" }, { path: "/blog/changelog-banner" },
		{ cookies: { hutch_sid: "" } }, { cookies: { hutch_epub_opt_out: "1" } },
		{ cookies: { hutch_vid: randomUUID() } }, { cookies: { [META_EPUB_COOKIE]: `${signed}.extra` } },
		{ cookies: { [META_EPUB_COOKIE]: "invalid" } }, { cookies: { [META_EPUB_COOKIE]: `${signed}x` } },
		{ headers: { "sec-gpc": "1" } }, { headers: { dnt: "1" } },
		{ headers: { "user-agent": "Googlebot/2.1" } }, { headers: { "sec-fetch-dest": "iframe" } },
		{ headers: { "sec-purpose": "prefetch" } }, { headers: { purpose: "prefetch" } },
		{ headers: { "hx-request": "true" } }, { headers: { "hx-history-restore-request": "true" } },
		{ headers: { "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" } },
		{ headers: { [VIEWER_COUNTRY_HEADER]: "US" } },
	])("skips ineligible and background requests %#", (input) => {
		const { req, set } = follow(input);
		expect(req.metaEpubView).toBeUndefined();
		expect(set).not.toHaveBeenCalled();
	});

	it("never starts reporting from a follow-up request", () => {
		const { req, res, next } = browser();
		gate(req, res, next);
		expect(req.metaEpubView).toBeUndefined();
		const returning = browser({ cookies: { [META_EPUB_COOKIE]: signed } });
		Object.assign(returning.req, { userId: "signed-in" });
		gate(returning.req, returning.res, next);
		expect(returning.req.metaEpubView).toBeUndefined();
	});
});
