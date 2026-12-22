import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { viewerOf, VIEWER_HOST_HEADER, VIEWER_IP_HEADER } from "@packages/viewer-identity";
import type { Request, Response } from "express";
import { z } from "zod";
import { ANALYTICS_EVENTS, baseCookieOptions, isBotUserAgent, isHttpsOrigin, type AnalyticsEvent } from "@packages/web-analytics";
import { SESSION_COOKIE_NAME } from "@packages/web-session";
import type { ConversionEvent } from "@packages/provider-contracts/auth";
import type { MetaConversion } from "../../../meta-conversions";
import { META_EPUB_ENROLLMENT_SECONDS, type MetaEpubEnrollment } from "../../../meta-epub-enrollment";
import { queueMetaDelivery } from "../../../meta-delivery";

const COOKIE = "hutch_epub_measurement";
const OPT_OUT = "hutch_epub_opt_out";
const LANDING = "/article-to-epub";
const landingSchema = z.object({
	id: z.string().uuid(),
	click: z.string().optional(),
	landing: z.number(),
});
type Landing = z.infer<typeof landingSchema>;
type EventName = MetaConversion["eventName"];

export interface MetaMeasurement {
	sendMetaConversion?: (event: MetaConversion) => Promise<void>;
	metaEpubEnrollment?: MetaEpubEnrollment;
}

function conversionName(req: Request, event: AnalyticsEvent | ConversionEvent): EventName | undefined {
	switch (event.event) {
		case ANALYTICS_EVENTS.epubReady:
			return "EpubReady";
		case ANALYTICS_EVENTS.epubDownloaded:
			if (req.query.utm_source === "lp-article-to-epub-hero" || req.query.utm_source === "lp-article-to-epub-close") return "EpubDownloaded";
			return undefined;
		case ANALYTICS_EVENTS.epubBookDownloaded:
			return req.query.utm_source === "epub-book" && req.query.utm_content === "download" ? "EpubDownloaded" : undefined;
		case "user_created":
			return event.landing_path === LANDING ? "CompleteRegistration" : undefined;
		default:
			return undefined;
	}
}

export function initMetaMeasurement(deps: MetaMeasurement & {
	salt: string;
	appOrigin: string;
	now: () => Date;
	logError: (message: string) => void;
}) {
	const { sendMetaConversion, metaEpubEnrollment } = deps;
	const now = () => Math.floor(deps.now().getTime() / 1000);
	const options = baseCookieOptions(isHttpsOrigin(deps.appOrigin));

	const host = new URL(deps.appOrigin).hostname;

	// The viewer location is only present on requests authenticated by our edge.
	// Never use a socket fallback or X-Forwarded-For as the Meta match key.
	function audience(req: Request) {
		const viewer = viewerOf(req);
		const agent = req.get("user-agent");
		if (req.userId || req.cookies[SESSION_COOKIE_NAME] !== undefined ||
			viewer.location?.country !== "AU" || req.get(VIEWER_HOST_HEADER) !== host ||
			!viewer.ip || viewer.ip !== req.get(VIEWER_IP_HEADER) || !isIP(viewer.ip) ||
			!agent || isBotUserAgent(agent) || req.get("sec-gpc") === "1" ||
			req.get("dnt") === "1" || req.cookies[OPT_OUT] !== undefined) return undefined;
		return { clientIp: viewer.ip, userAgent: agent };
	}

	function sign(req: Request, encoded: string) {
		return createHmac("sha256", deps.salt).update(JSON.stringify(["meta-epub-v2", req.visitorId, encoded])).digest("base64url");
	}

	function read(req: Request): Landing | undefined {
		const raw: unknown = req.cookies[COOKIE];
		if (typeof raw !== "string") return undefined;
		const [encoded, signature] = raw.split(".");
		if (!signature || raw !== `${encoded}.${signature}`) return undefined;
		const expected = Buffer.from(sign(req, encoded));
		const received = Buffer.from(signature);
		if (received.length !== expected.length || !timingSafeEqual(received, expected)) return undefined;
		const landing = landingSchema.parse(JSON.parse(Buffer.from(encoded, "base64url").toString()));
		const age = deps.now().getTime() - landing.landing;
		if (age < 0 || age >= META_EPUB_ENROLLMENT_SECONDS * 1000) return undefined;
		return landing;
	}

	async function report(req: Request, visit: Landing, eventName: EventName) {
		const match = audience(req);
		if (!match || !sendMetaConversion || !metaEpubEnrollment) return;
		try {
			const timestamp = now();
			const landedAt = Math.floor(visit.landing / 1000);
			if (eventName === "PageView") {
				if (timestamp - landedAt >= 900) return;
				if (!await metaEpubEnrollment.enroll({ id: visit.id, expiresAt: landedAt + META_EPUB_ENROLLMENT_SECONDS })) return;
			}
			if (!await metaEpubEnrollment.claim({ id: visit.id, eventName, now: timestamp })) return;
			await sendMetaConversion({
				eventName,
				eventId: createHmac("sha256", deps.salt).update(`${visit.id}/${eventName}`).digest("hex"),
				eventTime: eventName === "PageView" ? landedAt : timestamp,
				...(visit.click ? { fbc: `fb.1.${visit.landing}.${visit.click}` } : {}),
				...match,
				eventSourceUrl: new URL(eventName === "CompleteRegistration" ? "/signup" : LANDING, deps.appOrigin).href,
			});
		} catch {
			deps.logError("Could not record EPUB campaign conversion");
		}
	}

	return {
		prepare(req: Request, res: Response): "first" | "returning" | undefined {
			const candidate = req.metaEpubCandidate;
			if (req.path !== LANDING || !metaEpubEnrollment || !sendMetaConversion || !audience(req)) return undefined;
			if (!candidate) {
				if (!read(req)) return undefined;
				res.set("Cache-Control", "private, no-store");
				return "returning";
			}
			const visit: Landing = {
				id: randomUUID(), landing: deps.now().getTime(),
				...(candidate.source === "meta" ? { click: candidate.fbclid } : {}),
			};
			const encoded = Buffer.from(JSON.stringify(visit)).toString("base64url");
			res.set("Cache-Control", "private, no-store");
			res.cookie(COOKIE, `${encoded}.${sign(req, encoded)}`, { ...options, maxAge: META_EPUB_ENROLLMENT_SECONDS * 1000 });
			return "first";
		},
		// A browser that cannot return both first-party cookies can look new on
		// every page. Only the converter's own load request can start reporting.
		async pageview(req: Request, res: Response) {
			res.set("Cache-Control", "private, no-store");
			const visit = read(req);
			if (visit && req.get("HX-Request") === "true" && req.get("Origin") === deps.appOrigin &&
				req.get("Sec-Fetch-Site") === "same-origin") {
				await report(req, visit, "PageView");
			}
			res.status(204).end();
		},
		async reportingStatus(req: Request): Promise<"on" | "off" | "pending" | "paused" | "opted-out"> {
			if (req.cookies[OPT_OUT] !== undefined) return "opted-out";
			const current = read(req);
			if (!current || !metaEpubEnrollment || !sendMetaConversion) return "off";
			// An enrolled reader can still opt out while signed in, before reporting resumes.
			if (!audience(req)) return "paused";
			// An immediate visit to the policy can beat the page-load POST.
			// Always keep the opt-out available, including during a storage outage.
			try {
				const active = await metaEpubEnrollment.active(current.id);
				if (active === undefined) return "pending";
				return active ? "on" : "off";
			} catch {
				deps.logError("Could not check EPUB reporting status");
				return "pending";
			}
		},
		async optOut(req: Request, res: Response) {
			res.set("Cache-Control", "private, no-store");
			if (req.body?.choice !== "revoke") {
				res.status(400).end();
				return;
			}
			const active = read(req);
			res.cookie(OPT_OUT, "1", { ...options, maxAge: 365 * 24 * 60 * 60 * 1000 });
			res.clearCookie(COOKIE, options);
			if (active && metaEpubEnrollment) {
				try {
					await metaEpubEnrollment.revoke(active.id);
				} catch {
					deps.logError("Could not revoke server-side EPUB enrollment");
				}
			}
			res.redirect(303, "/privacy#ad-measurement");
		},
		observe(req: Request, event: AnalyticsEvent | ConversionEvent) {
			const name = conversionName(req, event);
			if (!name) return;
			const current = read(req);
			if (current) queueMetaDelivery(report(req, current, name));
		},
	};
}
