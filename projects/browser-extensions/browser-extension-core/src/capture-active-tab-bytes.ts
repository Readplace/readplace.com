import type { Logger } from "@packages/logger";
import type { Timers } from "./reader-rescue/hidden-tab";

const MAX_BYTES = 512 * 1024 * 1024;
const RESPONSE_START_TIMEOUT_MS = 10_000;
const FETCH_TIMEOUT_MS = 300_000;

export type CapturedContent = { bytes: ArrayBuffer; mediaType: string };

export type ResponseStart = "within-10s" | "within-fetch-timeout";

/**
 * Best-effort byte capture from the user's browser context. Fires only
 * when the HTML content-script capture returned empty (the typical signal
 * that the tab isn't a DOM page — e.g. a native PDF viewer). The fetch
 * uses the user's session cookies and real TLS fingerprint via activeTab,
 * so bot-defended origins accept it where a server-side crawl gets
 * rejected. Returns bytes + the observed Content-Type so the server can
 * dispatch by media type. Any failure (network error, missing content-type,
 * oversize) returns undefined and the caller falls back to the URL-only
 * save-article path.
 */
export async function captureActiveTabBytes(deps: {
	tabUrl: string;
	fetchFn: typeof fetch;
	responseStart: ResponseStart;
	timers: Timers;
	logger: Logger;
}): Promise<CapturedContent | undefined> {
	const { tabUrl, fetchFn, responseStart, timers, logger } = deps;
	try {
		if (!tabUrl.startsWith("http://") && !tabUrl.startsWith("https://")) {
			logger.debug("Capture skipped: not an http(s) tab");
			return undefined;
		}
		const controller = new AbortController();
		let responded = false;
		if (responseStart === "within-10s") {
			void timers.after(RESPONSE_START_TIMEOUT_MS).then(() => {
				if (!responded) controller.abort();
			});
		}
		void timers.after(FETCH_TIMEOUT_MS).then(() => controller.abort());
		const response = await fetchFn(tabUrl, {
			credentials: "include",
			signal: controller.signal,
		});
		responded = true;
		if (!response.ok) {
			logger.warn(`Capture failed: origin answered ${response.status}`);
			return undefined;
		}
		const rawContentType = response.headers.get("content-type") ?? "";
		const mediaType = rawContentType.split(";")[0].trim();
		if (!mediaType) {
			logger.warn("Capture failed: response carries no Content-Type");
			return undefined;
		}
		const buffer = await response.arrayBuffer();
		if (buffer.byteLength === 0) {
			logger.warn(`Capture failed: origin returned an empty ${mediaType} body`);
			return undefined;
		}
		if (buffer.byteLength > MAX_BYTES) {
			logger.warn(`Capture failed: ${mediaType} body of ${buffer.byteLength} bytes is too large to buffer`);
			return undefined;
		}
		return { bytes: buffer, mediaType };
	} catch (error) {
		logger.warn(`Capture failed: ${error instanceof Error ? error.message : String(error)}`);
		return undefined;
	}
}
