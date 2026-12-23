import { createHmac } from "node:crypto";
import type { Request, Response } from "express";
import { createViewerIdentityMiddleware, EDGE_SECRET_HEADER, VIEWER_COUNTRY_HEADER, VIEWER_HOST_HEADER, VIEWER_IP_HEADER } from "@packages/viewer-identity";
import { createMetaEpubCandidateMiddleware } from "./meta-epub-candidate.middleware";
import { issueMetaEpubCookie, META_EPUB_GUIDE_PATH, prepareMetaEpubGuide } from "./meta-epub-landing";

const guide = "/blog/turn-a-web-page-into-an-epub";
const visitorId = "6b11e9fd-69d2-4031-8962-572d2f3069d8";
const deps = { ownHost: "readplace.com", salt: "fixture", now: () => new Date(1797800000123), secureCookies: true };
const headers = {
	[EDGE_SECRET_HEADER]: "trusted",
	[VIEWER_COUNTRY_HEADER]: "AU",
	[VIEWER_HOST_HEADER]: deps.ownHost,
	[VIEWER_IP_HEADER]: "192.0.2.10",
	"user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
	"accept-language": "en-AU",
	"sec-fetch-mode": "navigate",
	"sec-fetch-dest": "document",
	"sec-fetch-site": "none",
};

function visit(input: {
	path?: string;
	headers?: Record<string, string>;
	query?: Request["query"];
	cookies?: Record<string, string>;
} = {}) {
	const incoming: Record<string, string> = { ...headers, ...input.headers };
	const req = {
		method: "GET", path: input.path ?? guide, cookies: input.cookies ?? {}, query: input.query ?? {},
		visitorId, headers: incoming, get: (name: string) => incoming[name],
	} as unknown as Request;
	const cookie = jest.fn();
	const set = jest.fn();
	const res = { cookie, set } as unknown as Response;
	createViewerIdentityMiddleware({ edgeSecret: "trusted" })(req, res, jest.fn());
	createMetaEpubCandidateMiddleware(deps)(req, res, jest.fn());
	if (req.path.startsWith("/blog/")) Object.assign(req, { baseUrl: "/blog", path: req.path.slice("/blog".length) });
	else Object.assign(req, { baseUrl: "" });
	return { req, res, cookie, set };
}

function decode(value: string) {
	const [encoded, signature] = value.split(".");
	const expected = createHmac("sha256", deps.salt).update(JSON.stringify(["meta-epub-v2", visitorId, encoded])).digest("base64url");
	expect(signature).toEqual(expected);
	return JSON.parse(Buffer.from(encoded, "base64url").toString());
}

describe("EPUB measurement at the blog guide", () => {
	it("issues a signed host-only cookie for a first visit to the nested guide", () => {
		expect(META_EPUB_GUIDE_PATH).toBe(guide);
		const { req, res, cookie, set } = visit();
		expect(prepareMetaEpubGuide(req, res, deps)).toBe(true);
		expect(set).toHaveBeenCalledWith("Cache-Control", "private, no-store");
		expect(cookie).toHaveBeenCalledWith("hutch_epub_measurement", expect.any(String), {
			secure: true, httpOnly: true, sameSite: "lax", path: "/", maxAge: 604800000,
		});
		expect(decode(cookie.mock.calls[0][1])).toEqual({ id: expect.any(String), landing: deps.now().getTime(), guide: true });
	});

	it("retains only a recognized ad click on the guide", () => {
		const { req, res, cookie } = visit({
			headers: { referer: "https://l.instagram.com/", "sec-fetch-site": "cross-site" },
			query: { utm_source: "meta", utm_medium: "paid_social", utm_campaign: "epub_01", utm_content: "kindle", fbclid: "ad-click" },
		});
		expect(prepareMetaEpubGuide(req, res, deps)).toBe(true);
		expect(decode(cookie.mock.calls[0][1])).toEqual({ id: expect.any(String), landing: deps.now().getTime(), guide: true, click: "ad-click" });
	});

	it("preserves the converter's existing signed format and never labels it as the guide", () => {
		const { req, res, cookie } = visit({ path: "/article-to-epub" });
		expect(prepareMetaEpubGuide(req, res, deps)).toBe(false);
		issueMetaEpubCookie(req, res, { ...deps, guide: false, candidate: { source: "direct" } });
		expect(decode(cookie.mock.calls[0][1])).toEqual({ id: expect.any(String), landing: deps.now().getTime() });
	});

	it.each<Parameters<typeof visit>[0]>([
		{ path: `${guide}/` }, { path: "/blog/another-page" },
		{ cookies: { hutch_epub_opt_out: "1" } }, { cookies: { hutch_vid: visitorId } },
		{ headers: { [EDGE_SECRET_HEADER]: "wrong" } }, { headers: { [VIEWER_COUNTRY_HEADER]: "GB" } },
		{ headers: { [VIEWER_HOST_HEADER]: "other.example" } }, { headers: { [VIEWER_IP_HEADER]: "" } },
		{ headers: { [VIEWER_IP_HEADER]: "invalid" } }, { headers: { "sec-gpc": "1" } },
	])("excludes ineligible guide requests %#", (input) => {
		const { req, res, cookie } = visit(input);
		expect(prepareMetaEpubGuide(req, res, deps)).toBe(false);
		expect(cookie).not.toHaveBeenCalled();
	});

	it("excludes a socket fallback even if it contains a valid address", () => {
		const { req, res, cookie } = visit({ headers: { [VIEWER_IP_HEADER]: "" } });
		Object.assign(req, { ip: "192.0.2.11" });
		createViewerIdentityMiddleware({ edgeSecret: "trusted" })(req, res, jest.fn());
		expect(prepareMetaEpubGuide(req, res, deps)).toBe(false);
		expect(cookie).not.toHaveBeenCalled();
	});

	it("requires an issued browser identity and no signed-in reader at render time", () => {
		const { req, res, cookie } = visit();
		Object.assign(req, { userId: "authenticated" });
		expect(prepareMetaEpubGuide(req, res, deps)).toBe(false);
		delete req.userId;
		delete req.visitorId;
		expect(prepareMetaEpubGuide(req, res, deps)).toBe(false);
		expect(cookie).not.toHaveBeenCalled();
	});
});
