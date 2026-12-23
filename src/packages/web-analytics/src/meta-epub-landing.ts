import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { isIP } from "node:net";
import type { Request, Response } from "express";
import { viewerOf, VIEWER_HOST_HEADER, VIEWER_IP_HEADER } from "@packages/viewer-identity";
import { baseCookieOptions } from "./cookie-options";
import type { MetaEpubCandidate } from "./meta-epub-candidate.middleware";

export const META_EPUB_GUIDE_PATH = "/blog/turn-a-web-page-into-an-epub";
export const META_EPUB_ENROLLMENT_SECONDS = 7 * 24 * 60 * 60;
export const META_EPUB_COOKIE = "hutch_epub_measurement";

type CookieSettings = { salt: string; now: () => Date; secureCookies: boolean };

export function metaEpubViewerIp(req: Request, ownHost: string) {
	const viewer = viewerOf(req);
	if (viewer.location?.country !== "AU" || req.get(VIEWER_HOST_HEADER) !== ownHost ||
		!viewer.ip || viewer.ip !== req.get(VIEWER_IP_HEADER) || !isIP(viewer.ip)) return undefined;
	return viewer.ip;
}

function signMetaEpubLanding(req: Request, input: { salt: string; encoded: string }) {
	return createHmac("sha256", input.salt).update(JSON.stringify(["meta-epub-v2", req.visitorId, input.encoded])).digest("base64url");
}

const landingSchema = z.object({
	id: z.string().uuid(),
	click: z.string().optional(),
	landing: z.number(),
	guide: z.literal(true).optional(),
});

export type MetaEpubLanding = z.infer<typeof landingSchema>;

export function readMetaEpubLanding(req: Request, deps: { salt: string; now: () => Date }): MetaEpubLanding | undefined {
	const raw: unknown = req.cookies[META_EPUB_COOKIE];
	if (typeof raw !== "string" || !req.visitorId) return undefined;
	const [encoded, signature] = raw.split(".");
	if (!signature || raw !== `${encoded}.${signature}`) return undefined;
	const expected = Buffer.from(signMetaEpubLanding(req, { salt: deps.salt, encoded }));
	const received = Buffer.from(signature);
	if (received.length !== expected.length || !timingSafeEqual(received, expected)) return undefined;
	const landing = landingSchema.parse(JSON.parse(Buffer.from(encoded, "base64url").toString()));
	const expiresAt = Math.floor(landing.landing / 1000) + META_EPUB_ENROLLMENT_SECONDS;
	const current = deps.now().getTime();
	if (current < landing.landing || current >= expiresAt * 1000) return undefined;
	return landing;
}

export function issueMetaEpubCookie(req: Request, res: Response, input: CookieSettings & {
	candidate: MetaEpubCandidate;
	guide: boolean;
}) {
	const visit = {
		id: randomUUID(),
		landing: input.now().getTime(),
		...(input.candidate.source === "meta" ? { click: input.candidate.fbclid } : {}),
		...(input.guide ? { guide: true } : {}),
	};
	const encoded = Buffer.from(JSON.stringify(visit)).toString("base64url");
	const signature = signMetaEpubLanding(req, { salt: input.salt, encoded });
	res.set("Cache-Control", "private, no-store");
	res.cookie(META_EPUB_COOKIE, `${encoded}.${signature}`, {
		...baseCookieOptions(input.secureCookies),
		maxAge: META_EPUB_ENROLLMENT_SECONDS * 1000,
	});
}

export function prepareMetaEpubGuide(req: Request, res: Response, deps: CookieSettings & { ownHost: string }): boolean {
	const candidate = req.metaEpubCandidate;
	if (!candidate || req.baseUrl + req.path !== META_EPUB_GUIDE_PATH || req.userId ||
		!req.visitorId || !metaEpubViewerIp(req, deps.ownHost)) return false;
	issueMetaEpubCookie(req, res, { ...deps, guide: true, candidate });
	return true;
}
