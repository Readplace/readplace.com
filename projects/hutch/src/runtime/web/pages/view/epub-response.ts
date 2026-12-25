import assert from "node:assert";
import type { Request, Response } from "express";
import { type ANALYTICS_EVENTS, type EpubBookDownloadedEvent, isCountableBrowserRequest, STREAMS } from "@packages/web-analytics";
import { isPrefetchRequest } from "../../shared/prefetch-request";
import type { ViewDependencies } from "./view.page";

type EpubResponse =
	| {
		event:
			| typeof ANALYTICS_EVENTS.epubReady
			| typeof ANALYTICS_EVENTS.epubRefused
			| typeof ANALYTICS_EVENTS.epubFailed
			| typeof ANALYTICS_EVENTS.epubDownloaded;
	}
	| Omit<EpubBookDownloadedEvent, "stream" | "timestamp" | "visitor_id" | "is_authenticated">;

// Express can turn a successful build into a bodyless 304 during send. A
// finished 200 measures delivery by the server, not a file opened on the device.
export function recordEpubResponse(
	deps: Pick<ViewDependencies, "ownHost" | "now" | "recordAnalyticsEvent">,
	req: Request,
	res: Response,
	response: EpubResponse,
): void {
	if (req.method !== "GET" || isPrefetchRequest(req) || !isCountableBrowserRequest({ req, ownHost: deps.ownHost })) return;
	const visitorId = req.visitorId;
	assert(visitorId, "visitor-id middleware must run before the /view router");
	res.once("finish", () => {
		if (res.statusCode !== 200) return;
		deps.recordAnalyticsEvent(req, {
			...response,
			stream: STREAMS.analytics,
			timestamp: deps.now().toISOString(),
			visitor_id: visitorId,
			is_authenticated: req.userId ? 1 : 0,
		});
	});
}
