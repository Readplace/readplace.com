import { createHmac } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import {
	ANALYTICS_EVENTS, baseCookieOptions, isBotUserAgent, isHttpsOrigin, type AnalyticsEvent,
	META_EPUB_COOKIE as COOKIE, META_EPUB_ENROLLMENT_SECONDS, META_EPUB_GUIDE_PATH,
	metaEpubViewerIp, issueMetaEpubCookie, readMetaEpubLanding, readMetaEpubView, type MetaEpubLanding,
} from "@packages/web-analytics";
import { SESSION_COOKIE_NAME } from "@packages/web-session";
import type { ConversionEvent } from "@packages/provider-contracts/auth";
import type { MetaConversion } from "../../../meta-conversions";
import type { MetaEpubEnrollment } from "../../../meta-epub-enrollment";
import { queueMetaDelivery } from "../../../meta-delivery";
import { signInClientGroupFrom } from "../../auth/oauth-client-id";

const OPT_OUT = "hutch_epub_opt_out";
const LANDING = "/article-to-epub";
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
			return event.landing_path === LANDING || event.landing_path === META_EPUB_GUIDE_PATH ? "CompleteRegistration" : undefined;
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
	const secureCookies = isHttpsOrigin(deps.appOrigin);
	const options = baseCookieOptions(secureCookies);

	const host = new URL(deps.appOrigin).hostname;

	// The viewer location is only present on requests authenticated by our edge.
	// Never use a socket fallback or X-Forwarded-For as the Meta match key.
	function audience(req: Request) {
		const clientIp = metaEpubViewerIp(req, host);
		const agent = req.get("user-agent");
		if (req.userId || req.cookies[SESSION_COOKIE_NAME] !== undefined ||
			!clientIp || !agent || isBotUserAgent(agent) || req.get("sec-gpc") === "1" ||
			req.get("dnt") === "1" || req.cookies[OPT_OUT] !== undefined) return undefined;
		return { clientIp, userAgent: agent };
	}

	const read = (req: Request) => readMetaEpubLanding(req, deps);

	async function report(req: Request, visit: MetaEpubLanding, eventName: EventName, viewId?: string) {
		const match = audience(req);
		if (!match || !sendMetaConversion || !metaEpubEnrollment) return;
		try {
			const timestamp = now();
			const landedAt = Math.floor(visit.landing / 1000);
			const expiresAt = landedAt + META_EPUB_ENROLLMENT_SECONDS;
			const initial = eventName === "PageView" && !viewId;
			if (initial) {
				if (timestamp - landedAt >= 900) return;
				if (!await metaEpubEnrollment.enroll({ id: visit.id, expiresAt })) return;
			} else {
				const claimed = await metaEpubEnrollment.claim(viewId
					? { id: visit.id, eventName: "PageView", now: timestamp, viewId, expiresAt }
					: { id: visit.id, eventName, now: timestamp });
				if (!claimed) return;
			}
			// A return visit may be a private reader URL. Only report the origin.
			let source = LANDING;
			if (viewId) source = "/";
			else if (initial && visit.guide) source = META_EPUB_GUIDE_PATH;
			else if (eventName === "CompleteRegistration") source = "/signup";
			await sendMetaConversion({
				eventName,
				eventId: createHmac("sha256", deps.salt).update(`${visit.id}/${viewId ?? eventName}`).digest("hex"),
				eventTime: initial ? landedAt : timestamp,
				...(visit.click ? { fbc: `fb.1.${visit.landing}.${visit.click}` } : {}),
				...match,
				eventSourceUrl: new URL(source, deps.appOrigin).href,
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
			issueMetaEpubCookie(req, res, { salt: deps.salt, now: deps.now, secureCookies, candidate, guide: false });
			return "first";
		},
		// A browser that cannot return both first-party cookies can look new on
		// every page. Only a qualifying landing's own load request can start reporting.
		async pageview(req: Request, res: Response) {
			res.set("Cache-Control", "private, no-store");
			const visit = read(req);
			if (visit && req.get("HX-Request") === "true" && req.get("Origin") === deps.appOrigin &&
				req.get("Sec-Fetch-Site") === "same-origin") {
				if (req.get("X-Epub-View") === undefined) {
					await report(req, visit, "PageView");
				} else {
					const view = readMetaEpubView(req, visit, deps);
					if (view) await report(req, visit, "PageView", view);
				}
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
		endOnNativeAppSignIn(req: Request, res: Response, next: NextFunction) {
			if (signInClientGroupFrom(req.originalUrl) === "nativeApp") res.clearCookie(COOKIE, options);
			next();
		},
		observe(req: Request, event: AnalyticsEvent | ConversionEvent) {
			const name = conversionName(req, event);
			if (!name) return;
			const current = read(req);
			if (current) queueMetaDelivery(report(req, current, name));
		},
	};
}
