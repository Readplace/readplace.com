import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { Request, RequestHandler } from "express";
import { isCountableBrowserClient, isTopLevelNavigation } from "./countable-request";
import { type MetaEpubLanding, metaEpubViewerIp, readMetaEpubLanding } from "./meta-epub-landing";
import { isSkippedPath } from "./skip-paths";

declare global {
	namespace Express {
		interface Request {
			metaEpubView?: string;
		}
	}
}

type Settings = { salt: string; now: () => Date };
const VIEW_LIFETIME_MS = 5 * 60 * 1000;

function signature(req: Request, input: { visit: MetaEpubLanding; payload: string; salt: string }) {
	return createHmac("sha256", input.salt)
		.update(JSON.stringify(["meta-epub-view-v1", req.visitorId, input.visit.id, input.payload]))
		.digest("base64url");
}

export function readMetaEpubView(req: Request, visit: MetaEpubLanding, deps: Settings): string | undefined {
	const raw = req.get("X-Epub-View");
	if (!raw || !req.visitorId) return undefined;
	const [id, issued, mac] = raw.split(".");
	const payload = `${id}.${issued}`;
	if (!mac || raw !== `${payload}.${mac}`) return undefined;
	const received = Buffer.from(mac);
	const expected = Buffer.from(signature(req, { visit, payload, salt: deps.salt }));
	if (received.length !== expected.length || !timingSafeEqual(received, expected)) return undefined;
	const age = deps.now().getTime() - Number(issued);
	if (age < 0 || age >= VIEW_LIFETIME_MS) return undefined;
	return id;
}

function isNavigation(req: Request) {
	if (req.get("hx-request")) return req.get("hx-boosted") === "true";
	return isTopLevelNavigation(req);
}

export function createMetaEpubViewMiddleware(deps: Settings & { ownHost: string }): RequestHandler {
	return (req, res, next) => {
		if (req.method === "GET" && !req.userId && req.cookies.hutch_sid === undefined &&
			req.cookies.hutch_epub_opt_out === undefined && !/^\/privacy\/?$/i.test(req.path) &&
			!isSkippedPath(req.path) && req.get("sec-gpc") !== "1" && req.get("dnt") !== "1" &&
			!req.get("purpose") && !req.get("sec-purpose") && !req.get("hx-history-restore-request") &&
			isNavigation(req)) {
			const visit = readMetaEpubLanding(req, deps);
			if (visit && isCountableBrowserClient(req) && metaEpubViewerIp(req, deps.ownHost)) {
				const payload = `${randomUUID()}.${deps.now().getTime()}`;
				req.metaEpubView = `${payload}.${signature(req, { visit, payload, salt: deps.salt })}`;
				res.set("Cache-Control", "private, no-store");
			}
		}
		next();
	};
}
