import type { Request, RequestHandler } from "express";
import { z } from "zod";
import { META_EPUB_GUIDE_PATH } from "./meta-epub-landing";
import { isCountableBrowserRequest, isTopLevelNavigation } from "./countable-request";

export const MetaEpubCreativeSchema = z.enum(["weekend_book", "single_article", "kindle", "seven_tabs"]);

const organicGoogle = z.strictObject({
	utm_source: z.literal("google"),
	utm_medium: z.literal("organic"),
});

const paidEpubLanding = z.object({
	utm_source: z.literal("meta"),
	utm_medium: z.literal("paid_social"),
	utm_campaign: z.literal("epub_01"),
	utm_content: MetaEpubCreativeSchema,
	fbclid: z.string().max(512).regex(/^[A-Za-z0-9_-]+$/),
});

export type MetaEpubCandidate =
	| { source: "google" | "direct" }
	| { source: "meta"; creative: z.infer<typeof MetaEpubCreativeSchema>; fbclid: string };

const googleSearchOrigins = new Set([
	"https://google.com", "https://www.google.com", "https://google.com.au", "https://www.google.com.au",
]);
const facebookAndroidInAppBrowserOrigin = "http://m.facebook.com";
const metaOrigins = new Set([
	"https://facebook.com", "https://www.facebook.com", "https://m.facebook.com", "https://l.facebook.com",
	"https://lm.facebook.com", "https://instagram.com", "https://www.instagram.com", "https://l.instagram.com",
	facebookAndroidInAppBrowserOrigin,
]);

function firstLanding(req: Request): MetaEpubCandidate | undefined {
	const site = req.get("sec-fetch-site");
	if (site === "same-origin" || site === "same-site") return undefined;
	const referer = req.get("referer");
	const query = req.query;
	const clean = Object.keys(query).length === 0;
	if (clean && site === "none" && referer === undefined) return { source: "direct" };
	if (clean || organicGoogle.safeParse(query).success) {
		if (site !== "cross-site" || !referer) return undefined;
		const url = URL.parse(referer);
		if (!url || !googleSearchOrigins.has(url.origin)) return undefined;
		if (url.pathname !== "/" && url.pathname !== "/search") return undefined;
		return { source: "google" };
	}
	const landing = paidEpubLanding.safeParse(query);
	if (!landing.success) return undefined;
	// A pasted campaign link can carry somebody else's click identifier.
	// Only an explicit direct navigation qualifies without a referring site.
	if (referer === undefined) return site === "none" ? { source: "direct" } : undefined;
	if (referer !== "android-app://com.facebook.katana/" && referer !== "android-app://com.instagram.android/") {
		const url = URL.parse(referer);
		if (!url || !metaOrigins.has(url.origin)) return undefined;
	}
	return { source: "meta", creative: landing.data.utm_content, fbclid: landing.data.fbclid };
}

declare global {
	namespace Express {
		interface Request {
			metaEpubCandidate?: MetaEpubCandidate;
		}
	}
}

export function createMetaEpubCandidateMiddleware(deps: {
	ownHost: string;
}): RequestHandler {
	return (req, _res, next) => {
		if (
			req.method === "GET" &&
			(req.path === "/article-to-epub" || req.path === META_EPUB_GUIDE_PATH) &&
			!req.userId &&
			// Any incoming cookie can be evidence of an earlier Readplace visit,
			// even if the visitor and attribution cookies have expired.
			req.cookies && Object.keys(req.cookies).length === 0 &&
			req.get("sec-gpc") !== "1" &&
			req.get("dnt") !== "1" &&
			!req.get("hx-request") &&
			!req.get("purpose") &&
			!req.get("sec-purpose") &&
			isTopLevelNavigation(req) &&
			isCountableBrowserRequest({ req, ownHost: deps.ownHost })
		) {
			req.metaEpubCandidate = firstLanding(req);
		}
		next();
	};
}
