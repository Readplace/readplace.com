import { parseHTML } from "linkedom";
import type { CrawlFetch } from "./crawl-fetch";
import { extensionFromContentType } from "./extension-from-content-type";
import type { ThumbnailCascade, ThumbnailImage } from "./crawl-article.types";
import { initLogFetchFailure, type LogFetchFailure } from "./log-fetch-failure";
import { BodyTooLargeError, readBodyWithCap } from "./read-capped-body";
import { describeRejection } from "./describe-rejection";
import { sniffImageContentType } from "./image-formats";
import { isProvenTrackingImageUrl } from "./is-proven-tracking-image-url";

const THUMBNAIL_FETCH_TIMEOUT_MS = 5000;
const MAX_THUMBNAIL_CANDIDATE_FETCHES = 5;
export const MAX_THUMBNAIL_BYTES = 5 * 1024 * 1024;

/**
 * Single source of truth for picking the article's thumbnail URL out of
 * an HTML document. Every entry point that wants the imageUrl metadata
 * (server-side crawl, browser-extension raw-html save, stale-check
 * refresh) MUST go through this function so the cascade stays identical
 * across paths — see CLAUDE.md product constraints on the canonical
 * `og:image` → `twitter:image` → first `<img>` order.
 */
export function extractThumbnailCandidates(params: {
	html: string;
	baseUrl?: string;
}): string[] {
	const { html, baseUrl } = params;
	const { document } = parseHTML(html);
	const seen = new Set<string>();
	const candidates: string[] = [];

	function push(raw: string | null | undefined) {
		const resolved = resolveIfRelative(raw, baseUrl);
		if (resolved && isValidHttpUrl(resolved) && !isProvenTrackingImageUrl(resolved) && !seen.has(resolved)) {
			seen.add(resolved);
			candidates.push(resolved);
		}
	}

	push(document.querySelector('meta[property="og:image"]')?.getAttribute("content"));
	push(document.querySelector('meta[name="twitter:image"]')?.getAttribute("content"));
	for (const img of document.querySelectorAll("img[src]")) {
		push(img.getAttribute("src"));
	}

	return candidates;
}

function resolveIfRelative(
	url: string | null | undefined,
	baseUrl: string | undefined,
): string | undefined {
	if (!url) return undefined;
	if (isValidHttpUrl(url)) return url;
	if (!baseUrl) return url;
	try {
		return new URL(url, baseUrl).href;
	} catch {
		return url;
	}
}

export function isValidHttpUrl(url: string): boolean {
	try {
		const parsed = new URL(url);
		return parsed.protocol === "http:" || parsed.protocol === "https:";
	} catch {
		return false;
	}
}

export type ThumbnailNotDeliveredEvent = {
	message: "[CrawlArticle] thumbnail candidate not delivered";
	url: string;
	name: string;
	reason: string;
} | {
	level: "WARN";
	event: "thumbnail-fallback-used";
	httpStatus: 502;
	url: string;
	fallbackUrl: string;
};
export type LogThumbnailNotDelivered = (event: ThumbnailNotDeliveredEvent) => void;

export type FetchThumbnailImage = (params: {
	candidates: readonly string[];
	referer: string;
}) => Promise<ThumbnailCascade>;

/**
 * Walks the candidate list and returns the first image that downloads cleanly
 * within the timeout / size / content-type bounds. Shared between the HTML
 * crawl path (`parseHtmlFromBuffer`, which prefetches inline) and any caller
 * that already has HTML in hand (raw-html save, comprehensive crawl
 * post-extract) — same algorithm, same bounds, no per-path drift.
 */
export function initFetchThumbnailImage(deps: {
	crawlFetch: CrawlFetch;
	logError: (message: string, error?: Error) => void;
	logInfo: (message: string) => void;
	logThumbnailNotDelivered: LogThumbnailNotDelivered;
}): FetchThumbnailImage {
	const { crawlFetch, logError, logInfo, logThumbnailNotDelivered } = deps;
	const logFetchFailure = initLogFetchFailure({ logError, logInfo });
	return async ({ candidates, referer }) => {
		const provenUnusable: string[] = [];
		const fetched: string[] = [];
		const badGatewayUrls: string[] = [];
		let image: ThumbnailImage | undefined;
		for (const candidateUrl of candidates) {
			if (isProvenTrackingImageUrl(candidateUrl)) {
				provenUnusable.push(candidateUrl);
				continue;
			}
			if (fetched.length === MAX_THUMBNAIL_CANDIDATE_FETCHES) {
				logInfo(JSON.stringify({ level: "INFO", event: "thumbnail-candidate-cap", referer, fetched: fetched.length, candidates: candidates.length }));
				break;
			}
			fetched.push(candidateUrl);
			const outcome = await tryFetchImage({
				crawlFetch,
				logInfo,
				logFetchFailure,
				logThumbnailNotDelivered,
				url: candidateUrl,
				referer,
			});
			if (outcome.verdict === "image") {
				image = outcome.image;
				break;
			}
			if (outcome.verdict === "bad-gateway") badGatewayUrls.push(candidateUrl);
			if (outcome.verdict === "proven-unusable") provenUnusable.push(candidateUrl);
		}
		for (const url of badGatewayUrls) {
			if (image && image.url !== url) {
				logThumbnailNotDelivered({ level: "WARN", event: "thumbnail-fallback-used", httpStatus: 502, url, fallbackUrl: image.url });
			} else {
				logError(`[CrawlArticle] Thumbnail HTTP 502 for ${url}`);
			}
		}
		return { image, provenUnusable, fetched };
	};
}

type CandidateOutcome =
	| { verdict: "image"; image: ThumbnailImage }
	| { verdict: "bad-gateway" }
	| { verdict: "proven-unusable" }
	| { verdict: "unproven" };

const PROVEN_UNUSABLE: CandidateOutcome = { verdict: "proven-unusable" };
const UNPROVEN: CandidateOutcome = { verdict: "unproven" };
const RESOURCE_ABSENT_STATUSES: ReadonlySet<number> = new Set([404, 410]);

function outcomeForAbsentStatus(status: number): CandidateOutcome {
	if (RESOURCE_ABSENT_STATUSES.has(status)) return PROVEN_UNUSABLE;
	return UNPROVEN;
}

function resolveThumbnailContentType(params: { headerContentType: string; body: Buffer }): string | undefined {
	if (params.headerContentType.startsWith("image/")) return params.headerContentType;
	return sniffImageContentType(params.body);
}

async function tryFetchImage(args: {
	crawlFetch: CrawlFetch;
	logInfo: (message: string) => void;
	logFetchFailure: LogFetchFailure;
	logThumbnailNotDelivered: LogThumbnailNotDelivered;
	url: string;
	referer: string;
}): Promise<CandidateOutcome> {
	const { crawlFetch, logInfo, logFetchFailure, logThumbnailNotDelivered, url, referer } = args;
	try {
		const response = await crawlFetch(url, {
			budgetMs: THUMBNAIL_FETCH_TIMEOUT_MS,
			headers: { accept: "image/*,*/*;q=0.8" },
			referer,
		});
		if (!response.ok) {
			if (response.status === 502) return { verdict: "bad-gateway" };
			/* c8 ignore next 4 -- V8 block-coverage phantom: the tail of this block's `return` gets a spurious zero-count sub-range that spills onto the closing brace even though the non-ok-response tests exercise it; the status branch itself stays enforced inside `outcomeForAbsentStatus`. See bcoe/c8#319 and https://v8.dev/blog/javascript-code-coverage */
			const message = `[CrawlArticle] Thumbnail HTTP ${response.status} for ${url}`;
			logFetchFailure({ status: response.status, message });
			return outcomeForAbsentStatus(response.status);
		}
		const contentLength = response.headers.get("content-length");
		if (contentLength && Number.parseInt(contentLength, 10) > MAX_THUMBNAIL_BYTES) {
			logInfo(JSON.stringify({ level: "INFO", event: "thumbnail-too-large", url, contentLength }));
			return PROVEN_UNUSABLE;
		}
		const body = await readBodyWithCap(response, MAX_THUMBNAIL_BYTES);
		const headerContentType = response.headers.get("content-type") ?? "";
		const contentType = resolveThumbnailContentType({ headerContentType, body });
		if (contentType === undefined) {
			logInfo(JSON.stringify({ level: "INFO", event: "thumbnail-unsupported-content-type", url, contentType: headerContentType }));
			return PROVEN_UNUSABLE;
		}
		return {
			verdict: "image",
			image: { body, contentType, url, extension: extensionFromContentType({ contentType, url }) },
		};
	} catch (error) {
		if (error instanceof BodyTooLargeError) {
			logInfo(JSON.stringify({ level: "INFO", event: "thumbnail-too-large", url }));
			return PROVEN_UNUSABLE;
		}
		logThumbnailNotDelivered({ message: "[CrawlArticle] thumbnail candidate not delivered", url, ...describeRejection(error) });
		return UNPROVEN;
	}
}
