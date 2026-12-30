import assert from "node:assert";
import { composeFeedPage } from "./compose-feed-page";
import { logUnsupportedCrawl, originTransportDiagnostic, publisherDeniesFetch } from "./crawl-diagnostics";
import { documentLandingPageFailure, type RejectDocumentLandingPage } from "./document-landing-page";
import { createHash } from "node:crypto";
import { isAwsWafChallenge } from "./aws-waf-challenge";
import {
	classifyFailedResponse,
	classifyFetchError,
	type FetchFailureClassification,
} from "./classify-fetch-failure";
import type {
	ComprehensiveCrawlProgress,
	CrawlArticle,
	CrawlArticleResult,
	PrefetchedPdf,
} from "./crawl-article.types";
import { deadlineReason } from "./crawl-budget";
import { type CrawlFetch, PROXIED_CRAWL_HEADERS_MILLISECONDS, TWO_UNLOCKER_ATTEMPTS_CRAWL_HEADERS_MILLISECONDS } from "./crawl-fetch";
import { isBufferedFastlyClientChallenge } from "./fastly-client-challenge";
import { decideFetchFailure, type FetchRetryDecision } from "./fetch-retry-decision";
import { http2StreamResetOf } from "./http2-stream-reset-handoff";
import { decodeHtml } from "./decode-html";
import { extractThumbnailCandidates, initFetchThumbnailImage, type LogThumbnailNotDelivered } from "./extract-thumbnail";
import { withResolvedUrl } from "./follow-redirects";
import { headerOrUndefined } from "./header-utils";
import { MAX_FEED_BYTES, MAX_HTML_BYTES } from "./html-body-limit";
import { initLogFetchFailure } from "./log-fetch-failure";
import { classifyMediaType, type SupportedMediaType } from "./media-type";
import { metaRefreshTarget } from "./meta-refresh";
import { isLocationlessRedirect, scriptRedirectTarget } from "./script-redirect";
import { parseImageFromBuffer } from "./parse-image";
import { parsePlainTextFromBuffer } from "./parse-plain-text";
import { MAX_PDF_BYTES } from "./pdf-page-limits";
import { isProxyWorthyResponse } from "./proxied-ladder-fallback";
import { readBodyWithCap } from "./read-capped-body";
import { readFeed } from "./read-feed";
import { type BodyTransfer, describeTransfer, startBodyTransfer, transferSummary } from "./transfer-progress";
import { resolveDocumentUrl } from "./resolve-document-url";
import type { ChargeOcrPages, ExtractPdf, ParsedPdfScope, SavePdfImage } from "./pdf-extract.types";
import { matchingSiteRuleUrl, type SiteCrawlOutcome, type SiteRules } from "@packages/site-rules";

/**
 * Split fetch budgets: time-to-headers and body-materialisation are separate
 * failure modes. A single wall-clock signal over both meant the body read
 * competed with body size — a healthy 14 MB PDF needs ~50 s at observed
 * Lambda-to-origin throughput (~0.3 MB/s), so it could never fit the old
 * 30 s combined budget no matter how fast the origin responded. Headers stay
 * tight so dead or blocking origins still fail fast; the body budget scales
 * to the largest fetchable documents while staying under the tier-1 Lambda's
 * timeout (30 + 180 = 210 s worst case).
 */
const DEFAULT_FETCH_TIMEOUTS = { headersMs: 30000, bodyMs: 180000 } as const;

/**
 * Timeouts for a crawler whose fetch is configured with an egress proxy. Only
 * the header budget differs: it has to seat the direct ladder and the proxied
 * second pass, where the default leaves no room for the latter. Reading the
 * body is unaffected by which egress delivered it.
 *
 * This is what sets the floor under the crawl Lambdas' timeout.
 */
export const PROXIED_FETCH_TIMEOUTS = {
	headersMs: PROXIED_CRAWL_HEADERS_MILLISECONDS,
	bodyMs: DEFAULT_FETCH_TIMEOUTS.bodyMs,
} as const;

export const TWO_UNLOCKER_ATTEMPTS_FETCH_TIMEOUTS = {
	headersMs: TWO_UNLOCKER_ATTEMPTS_CRAWL_HEADERS_MILLISECONDS,
	bodyMs: DEFAULT_FETCH_TIMEOUTS.bodyMs,
} as const;

const MAX_SITE_RULE_REDIRECTS = 3;

type SiteRuleCrawl =
	| Exclude<SiteCrawlOutcome, { kind: "skip" | "redirect" | "declared-document" }>
	| { kind: "redirect" | "declared-document"; url: string; site: { site: SiteRules; url: string } }
	| { kind: "unclaimed" };

function siteRuleContent(html: string): CrawlArticleResult {
	return { status: "fetched", html, bodyHash: createHash("sha256").update(html).digest("hex") };
}

type RefusedTerminal = Exclude<FetchOutcome, { status: "ok" }>;

async function recoverRefusedTerminal(params: {
	fetched: RefusedTerminal;
	redirectingSite: { site: SiteRules; url: string } | undefined;
	logInfo: (message: string) => void;
}): Promise<CrawlArticleResult> {
	const { fetched, redirectingSite, logInfo } = params;
	if (redirectingSite === undefined) return fetched;
	if (fetched.status === "not-modified") return fetched;
	const { site, url } = redirectingSite;
	const recovered = await site.recoverContent({ url });
	if (recovered === undefined) return fetched;
	logInfo(`[CrawlArticle] ${url} recovered from its ${fetched.status} terminal`);
	return {
		status: "fetched",
		html: recovered,
		bodyHash: createHash("sha256").update(recovered).digest("hex"),
		finalUrl: fetched.finalUrl,
	};
}

function reportedResult(input: { result: CrawlArticleResult; declaredDocument: boolean }): CrawlArticleResult {
	if (!input.declaredDocument) return input.result;
	if (!("finalUrl" in input.result)) return input.result;
	return { ...input.result, finalUrl: undefined };
}

type FetchTimeouts = { headersMs: number; bodyMs: number };

function terminalUrl(response: Response): string | undefined {
	return response.url || undefined;
}

/**
 * A log line that quotes edge headers must attribute them to the host that sent
 * them, not to the wrapper that redirected there.
 */
function redirectSuffix(params: { requestedUrl: string; responseUrl: string | undefined }): string {
	const { requestedUrl, responseUrl } = params;
	if (!responseUrl) return "";
	if (responseUrl === requestedUrl) return "";
	return ` → ${responseUrl}`;
}

function describeEdgeHeaders(headers: Headers): string {
	const parts: string[] = [];
	for (const name of ["server", "cf-mitigated", "cf-ray", "retry-after", "x-amzn-waf-action"]) {
		const value = headers.get(name);
		if (value !== null) parts.push(`${name}=${value}`);
	}
	return parts.length === 0 ? "" : ` (${parts.join(", ")})`;
}

/**
 * Browser-like headers required by Fastly/Cloudflare edge sniffers.
 * Medium returns 403 without both User-Agent AND Accept-Language.
 *
 * Kept as the FIRST persona in CRAWL_PERSONAS for back-compat with sources
 * that have always been fetched with this exact header set. New entries
 * should be added to CRAWL_PERSONAS, not here.
 */
export const DEFAULT_CRAWL_HEADERS = {
	"user-agent":
		"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
	accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
	"accept-language": "en-US,en;q=0.9",
} as const;

export const HONEST_BOT_HEADERS = {
	"user-agent":
		"Mozilla/5.0 (compatible; ReadplaceBot/1.0; +https://readplace.com/bot)",
	accept: "*/*",
} as const;

/**
 * Ordered list of personas the fetcher iterates through on a block-class
 * response/error. Each persona is a coherent header set that together looks
 * like a single client to the origin — never partial impersonation, since
 * inconsistent fingerprints are themselves a bot signal (Adobe RSTs Chrome-UA
 * requests that omit Sec-Fetch-* and sec-ch-ua-* headers).
 *
 * Order matters: keep the persona that the existing canary sources have
 * always passed under at index 0 so the status quo is preserved. New
 * personas land at the end; the wrapper tries them only when earlier
 * personas hit a block-class outcome.
 *
 * 1. `default-browser` — same headers existing sources already pass under.
 *    Adds Sec-Fetch-* / sec-ch-ua-* / Upgrade-Insecure-Requests so the
 *    fingerprint is internally consistent (a "real Chrome navigating to a
 *    document"). Coherent fingerprint lets Akamai BotManager (USDA-class)
 *    through; the partial-Chrome shape it replaces was the actual trigger
 *    for Adobe-class RSTs.
 * 2. `honest-bot` — `ReadplaceBot/1.0` UA + an `Accept: *\/*` header. For
 *    origins that explicitly allow disclosed bots and reject any browser-
 *    shaped client they can't fingerprint (verified: Adobe accepts this;
 *    default-curl UA also works but ReadplaceBot is the polite-bot signal).
 */
export const CRAWL_PERSONAS = [
	{
		name: "default-browser",
		headers: {
			...DEFAULT_CRAWL_HEADERS,
			"sec-ch-ua":
				'"Chromium";v="124", "Google Chrome";v="124", "Not-A.Brand";v="99"',
			"sec-ch-ua-mobile": "?0",
			"sec-ch-ua-platform": '"macOS"',
			"sec-fetch-dest": "document",
			"sec-fetch-mode": "navigate",
			"sec-fetch-site": "none",
			"sec-fetch-user": "?1",
			"upgrade-insecure-requests": "1",
		},
	},
	{
		name: "honest-bot",
		headers: HONEST_BOT_HEADERS,
	},
] as const;

const HTML_PARSE_BYTE_CAP = {
	html: MAX_HTML_BYTES,
	"plain-text": MAX_HTML_BYTES,
	feed: MAX_FEED_BYTES,
	pdf: { bytes: Number.POSITIVE_INFINITY, label: "none" },
	image: { bytes: Number.POSITIVE_INFINITY, label: "none" },
} satisfies Record<SupportedMediaType, { bytes: number; label: string }>;

type ConditionalGetParams = {
	url: string;
	etag?: string;
	lastModified?: string;
	retainResponseBody?: boolean;
	retainBlockedResponse?: boolean;
};

type FetchOutcome =
	| { status: "ok"; response: Response; buffer: Buffer }
	| { status: "not-modified" }
	| { status: "failed"; finalUrl?: string; failure?: FetchFailureClassification; cause?: unknown; decision: FetchRetryDecision | undefined }
	| { status: "blocked"; httpStatus: number; finalUrl?: string }
	| { status: "not-found"; httpStatus: 404 | 410; finalUrl?: string };

type ScriptRedirect = { status: "script-redirect"; httpStatus: number; documentUrl: string; target: string };

/**
 * One conditional GET against the origin, with the body materialised into a
 * Buffer so the orchestrator can dispatch on content-type without a second
 * round-trip. Sends `If-None-Match` / `If-Modified-Since` when the caller has
 * cached validators. All failure modes collapse to a discriminated result —
 * the caller never has to catch; failures are already logged.
 */
function initConditionalGet(deps: {
	crawlFetch: CrawlFetch;
	rejectDocumentLandingPage: RejectDocumentLandingPage;
	logError: (message: string, error?: Error) => void;
	logInfo: (message: string) => void;
	logWarn: (message: string) => void;
	fetchTimeouts: FetchTimeouts;
	now: () => number;
}): (params: ConditionalGetParams) => Promise<FetchOutcome | ScriptRedirect> {
	const { crawlFetch, logError, logInfo, logWarn, fetchTimeouts, rejectDocumentLandingPage, now } = deps;
	const logFetchFailure = initLogFetchFailure({ logError, logInfo });
	return async (params) => {
		/* One AbortController spans both phases because undici ties the request
		 * signal to the response body stream — aborting it is the only way to
		 * cancel an in-flight body read. AbortSignal.timeout() can't express
		 * this: it fires at a fixed wall-clock point regardless of which phase
		 * the fetch is in, which is exactly the coupling being removed. */
		const controller = new AbortController();
		let lastRedirectHop: string | undefined;
		let budgetTimer: ReturnType<typeof setTimeout> | undefined;
		let bodyTransfer: BodyTransfer | undefined;
		try {
			const headers: Record<string, string> = {};
			if (params.etag) headers["if-none-match"] = params.etag;
			if (params.lastModified) headers["if-modified-since"] = params.lastModified;
			const response = await crawlFetch(params.url, {
				signal: controller.signal,
				budgetMs: fetchTimeouts.headersMs,
				headers,
				onRedirect: (hop) => {
					lastRedirectHop = hop.toUrl;
				},
			});
			if (response.status === 304) {
				return { status: "not-modified" };
			}
			const finalUrl = terminalUrl(response);
			const suffix = redirectSuffix({ requestedUrl: params.url, responseUrl: finalUrl });
			const logHttpFailure = () => {
				const httpStatus = response.status;
				const url = params.url;
				const message = `[CrawlArticle] HTTP ${httpStatus} for ${url}${suffix}${describeEdgeHeaders(response.headers)}`;
				const denied = publisherDeniesFetch(resolveDocumentUrl({ requestedUrl: url, finalUrl }), httpStatus);
				if (denied || httpStatus === 400 || httpStatus === 401 || httpStatus === 429 || (httpStatus >= 500 && httpStatus < 600)) {
					const event = denied ? "publisher-crawl-denied" : "crawl-fetch-failed";
					logWarn(JSON.stringify({ level: "WARN", event, stage: "fetch", url, finalUrl, httpStatus, message }));
				} else {
					logFetchFailure({ status: httpStatus, message });
				}
			};
			if (isAwsWafChallenge(response)) {
				logInfo(`[CrawlArticle] HTTP ${response.status} for ${params.url}${suffix}${describeEdgeHeaders(response.headers)}`);
				return { status: "blocked", httpStatus: response.status, finalUrl };
			}
			if (!params.retainResponseBody && (response.status === 404 || response.status === 410)) {
				logHttpFailure();
				return { status: "not-found", httpStatus: response.status, finalUrl };
			}
			if (isProxyWorthyResponse(response) && !params.retainBlockedResponse) {
				logHttpFailure();
				return { status: "blocked", httpStatus: response.status, finalUrl };
			}
			if (!response.ok && !params.retainResponseBody) {
				if (isLocationlessRedirect(response)) {
					const documentUrl = resolveDocumentUrl({ requestedUrl: params.url, finalUrl });
					budgetTimer = setTimeout(() => {
						controller.abort(deadlineReason(`body not fully read within ${fetchTimeouts.bodyMs}ms`));
					}, fetchTimeouts.bodyMs);
					const buffer = await readBodyWithCap(response, MAX_HTML_BYTES.bytes).catch(() => undefined);
					clearTimeout(budgetTimer);
					const target = buffer && scriptRedirectTarget({ response, buffer, documentUrl });
					if (target) return { status: "script-redirect", httpStatus: response.status, documentUrl, target };
				}
				logHttpFailure();
				return { status: "failed", finalUrl, failure: classifyFailedResponse({ httpStatus: response.status }), decision: undefined };
			}
			budgetTimer = setTimeout(() => {
				controller.abort(deadlineReason(`body not fully read within ${fetchTimeouts.bodyMs}ms`));
			}, fetchTimeouts.bodyMs);
			const transfer = startBodyTransfer({ response, now });
			bodyTransfer = transfer;
			const buffer = await readBodyWithCap(response, MAX_PDF_BYTES.bytes, (bytesReceived) => {
				transfer.bytesReceived = bytesReceived;
			});
			await rejectDocumentLandingPage(params.url, response, buffer);
			/* c8 ignore next -- V8 async continuation phantom on the await above, see bcoe/c8#319 */
			clearTimeout(budgetTimer);
			if (isBufferedFastlyClientChallenge({ response, buffer })) {
				logInfo(`[CrawlArticle] Fastly client challenge for ${params.url}${suffix}${describeEdgeHeaders(response.headers)}`);
				return { status: "blocked", httpStatus: response.status, finalUrl };
			}
			return { status: "ok", response, buffer };
		} catch (error) {
			clearTimeout(budgetTimer);
			const mismatch = documentLandingPageFailure(error);
			let failureUrl = lastRedirectHop;
			if (mismatch !== undefined && (lastRedirectHop === undefined || lastRedirectHop === mismatch.landingPageUrl)) {
				failureUrl = mismatch.requestedUrl;
			}
			const suffix = redirectSuffix({ requestedUrl: params.url, responseUrl: lastRedirectHop });
			const transfer = mismatch === undefined ? describeTransfer({ body: bodyTransfer, now }) : undefined;
			const description = transfer === undefined ? "Document response mismatch" : "Network error";
			const message = `[CrawlArticle] ${description} for ${params.url}${suffix}${transfer === undefined ? "" : transferSummary(transfer)}`;
			const streamReset = http2StreamResetOf(error);
			const diagnostic = transfer === undefined ? undefined : originTransportDiagnostic(error);
			if (streamReset) {
				logWarn(JSON.stringify({ level: "WARN", event: "crawl-fetch-failed", stage: "fetch", url: params.url, finalUrl: lastRedirectHop, message, reason: "http2-stream-reset", legs: streamReset.legs, ...transfer }));
			} else if (diagnostic) {
				logWarn(JSON.stringify({ level: "WARN", event: "crawl-fetch-failed", stage: "fetch", url: params.url, finalUrl: lastRedirectHop, message, ...diagnostic, ...transfer }));
			} else {
				logError(message, error instanceof Error ? error : undefined);
			}
			return {
				status: "failed",
				finalUrl: failureUrl,
				failure: { ...classifyFetchError(error), phase: transfer?.phase },
				cause: error,
				decision: decideFetchFailure({ error, parentSignal: controller.signal }),
			};
		}
	};
}

function withRedirectStubHop(deps: {
	conditionalGet: ReturnType<typeof initConditionalGet>;
	logInfo: (message: string) => void;
}): (params: ConditionalGetParams) => Promise<FetchOutcome> {
	const { conditionalGet, logInfo } = deps;
	const follow = async (hop: {
		params: ConditionalGetParams;
		kind: "meta refresh" | "script redirect";
		documentUrl: string;
		target: string;
	}): Promise<FetchOutcome> => {
		const { params, kind, documentUrl, target } = hop;
		logInfo(`[CrawlArticle] Following ${kind} from ${documentUrl} to ${target}`);
		const followed = await conditionalGet({ ...params, url: target });
		if (followed.status === "ok") return followed;
		if (followed.status === "not-modified") return followed;
		if (followed.status === "script-redirect") {
			return { status: "failed", finalUrl: target, failure: classifyFailedResponse({ httpStatus: followed.httpStatus }), decision: undefined };
		}
		return { ...followed, finalUrl: followed.finalUrl ?? target };
	};
	return async (params) => {
		const fetched = await conditionalGet(params);
		if (fetched.status === "script-redirect") {
			return follow({ params, kind: "script redirect", documentUrl: fetched.documentUrl, target: fetched.target });
		}
		if (fetched.status !== "ok") return fetched;
		const documentUrl = resolveDocumentUrl({ requestedUrl: params.url, finalUrl: terminalUrl(fetched.response) });
		const target = metaRefreshTarget({ response: fetched.response, buffer: fetched.buffer, documentUrl });
		if (target === undefined) return fetched;
		return follow({ params, kind: "meta refresh", documentUrl, target });
	};
}

/**
 * HTML body → article result. Extracts thumbnail candidates, and — when `fetchThumbnail`
 * is set — prefetches the first candidate that downloads cleanly so callers
 * never fire a second image request. `etag` / `last-modified` ride through from
 * the response so the caller can persist conditional validators.
 */
export async function parseHtmlFromBuffer(input: {
	buffer: Buffer;
	bodyHash: string;
	response: Response;
	documentUrl: string;
	fetchThumbnail?: boolean;
	crawlFetch: CrawlFetch;
	logError: (message: string, error?: Error) => void;
	logInfo: (message: string) => void;
	logThumbnailNotDelivered: LogThumbnailNotDelivered;
}): Promise<CrawlArticleResult> {
	const { buffer, bodyHash, response, documentUrl, fetchThumbnail, crawlFetch, logError, logInfo, logThumbnailNotDelivered } = input;
	const html = decodeHtml({ buffer, contentType: response.headers.get("content-type") ?? "" });
	const candidates = extractThumbnailCandidates({ html, baseUrl: documentUrl });
	const thumbnailUrl = candidates[0];
	const fetchThumbnailImage = initFetchThumbnailImage({ crawlFetch, logError, logInfo, logThumbnailNotDelivered });
	const thumbnail = fetchThumbnail
		? await fetchThumbnailImage({ candidates, referer: documentUrl })
		: undefined;
	const result: CrawlArticleResult & { status: "fetched" } = {
		status: "fetched",
		html,
		etag: headerOrUndefined(response.headers, "etag"),
		lastModified: headerOrUndefined(response.headers, "last-modified"),
		bodyHash,
	};
	if (thumbnailUrl) result.thumbnailUrl = thumbnailUrl;
	if (thumbnail) result.thumbnail = thumbnail;
	return result;
}

/**
 * PDF body → article result. Enforces the byte-size cap before handing the
 * buffer to the extractor (each extraction can hold a worker for as long as
 * pdfjs needs to walk the document). Extraction failure and oversize bodies
 * both surface as `unsupported` so the caller can flip the row terminal.
 *
 * `response` is optional so callers handling client-uploaded PDF bytes (no
 * HTTP fetch round-trip, e.g. the save-link-raw-pdf Lambda) can pass
 * `undefined` — the resulting `etag` / `last-modified` validators are simply
 * dropped from the result.
 */
export async function parsePdfFromBuffer(input: {
	buffer: Buffer;
	bodyHash: string;
	response: Response | undefined;
	url: string;
	maxPdfBytes: number;
	extractPdf: ExtractPdf;
	scope: ParsedPdfScope;
	chargeOcrPages: ChargeOcrPages;
	savePdfImage?: SavePdfImage;
	onProgress?: ComprehensiveCrawlProgress;
	logError: (message: string, error?: Error) => void;
	logWarn: (message: string) => void;
	logInfo: (message: string) => void;
}): Promise<CrawlArticleResult> {
	const finalUrl = input.response && terminalUrl(input.response);
	const suffix = redirectSuffix({ requestedUrl: input.url, responseUrl: finalUrl });
	if (input.buffer.length > input.maxPdfBytes) {
		input.logError(`[CrawlArticle] PDF body too large (${input.buffer.length} bytes) for ${input.url}${suffix}`);
		return { status: "unsupported", reason: `pdf body too large: ${input.buffer.length} bytes` };
	}
	const extracted = await input.extractPdf({
		buffer: input.buffer,
		url: resolveDocumentUrl({ requestedUrl: input.url, finalUrl }),
		scope: input.scope,
		chargeOcrPages: input.chargeOcrPages,
		savePdfImage: input.savePdfImage,
		onProgress: input.onProgress,
	});
	if (extracted.kind === "failed") {
		const reason = `pdf extraction failed: ${extracted.reason}`;
		logUnsupportedCrawl(input, { url: input.url, reason, message: `[CrawlArticle] PDF extraction failed for ${input.url}${suffix}: ${extracted.reason}` });
		return { status: "unsupported", reason };
	}
	if (extracted.kind === "over-ocr-quota") {
		return {
			status: "over-ocr-quota",
			pages: extracted.pages,
			pagesLeft: extracted.pagesLeft,
			retryAt: extracted.retryAt,
		};
	}
	const result: CrawlArticleResult & { status: "fetched" } = {
		status: "fetched",
		html: extracted.html,
		etag: input.response ? headerOrUndefined(input.response.headers, "etag") : undefined,
		lastModified: input.response
			? headerOrUndefined(input.response.headers, "last-modified")
			: undefined,
		bodyHash: input.bodyHash,
	};
	return result;
}

/**
 * The single crawl orchestrator. The body
 * is materialised once, `classifyMediaType` (the single source of truth for
 * supported media types) maps it to a `SupportedMediaType`, and the exhaustive
 * switch below dispatches to a parser:
 *
 *   - X/Twitter URLs bypass the article fetch entirely (oembed has the text);
 *     an apple.news URL restarts the crawl at the story URL its shell opens.
 *   - HTML → `parseHtmlFromBuffer`.
 *   - PDF (content-type or magic-byte sniff) → `parsePdfFromBuffer`, but only
 *     when an `extractPdf` was supplied. Lambdas that defer PDF extraction
 *     construct this without `extractPdf`, so a PDF body returns `unsupported`
 *     and the save-link orchestrator hands the URL to the comprehensive Lambda.
 *   - Plain text → `parsePlainTextFromBuffer` (wrapped as minimal HTML).
 *   - Image → `parseImageFromBuffer` (bytes carried for the finalizer to host;
 *     tagged `mediaType:"image"` so the finalizer skips Readability).
 *   - Unrecognised content type → `unsupported`.
 *
 * Adding a media type is a one-line edit to `MEDIA_TYPE_MATCHERS`; the new
 * member then fails to compile in the switch until it is handled here.
 */
export function initCrawlArticle(deps: {
	crawlFetch: CrawlFetch;
	rejectDocumentLandingPage: RejectDocumentLandingPage;
	siteRules: readonly SiteRules[];
	extractPdf?: ExtractPdf;
	logError: (message: string, error?: Error) => void;
	logInfo: (message: string) => void;
	logWarn: (message: string) => void;
	logThumbnailNotDelivered: LogThumbnailNotDelivered;
	/** Omitted, an unproxied crawler's budget applies. A composition root that
	 * configures an egress proxy passes PROXIED_FETCH_TIMEOUTS, whose header
	 * budget seats the proxied second pass; tests inject millisecond-scale
	 * budgets so the timer-abort paths run for real. */
	fetchTimeouts?: FetchTimeouts;
	now: () => number;
}): CrawlArticle {
	const { crawlFetch, siteRules, extractPdf, logError, logInfo, logWarn, logThumbnailNotDelivered, rejectDocumentLandingPage, now } = deps;
	const fetchTimeouts = deps.fetchTimeouts ?? DEFAULT_FETCH_TIMEOUTS;
	const conditionalGet = withRedirectStubHop({
		conditionalGet: initConditionalGet({ crawlFetch, logError, logInfo, logWarn, fetchTimeouts, rejectDocumentLandingPage, now }),
		logInfo,
	});
	const crawlBySiteRule = async (url: string): Promise<SiteRuleCrawl> => {
		for (const site of siteRules) {
			let claimedUrl: string | undefined;
			try {
				claimedUrl = matchingSiteRuleUrl({ site, url });
			} catch (error) {
				logError(`[CrawlArticle] Site matches threw for ${url}`, error instanceof Error ? error : undefined);
				continue;
			}
			if (claimedUrl === undefined) continue;
			let outcome: SiteCrawlOutcome;
			try {
				outcome = await site.onCrawl({ url: claimedUrl });
			} catch (error) {
				logError(`[CrawlArticle] Site onCrawl threw for ${url}`, error instanceof Error ? error : undefined);
				return { kind: "failed" };
			}
			if (outcome.kind === "skip") continue;
			if (outcome.kind === "redirect" || outcome.kind === "declared-document") return { ...outcome, site: { site, url: claimedUrl } };
			return outcome;
		}
		return { kind: "unclaimed" };
	};
	const claimRedirectTerminal = async (input: { requestedUrl: string; response: Response }): Promise<SiteRuleCrawl> => {
		const terminal = terminalUrl(input.response);
		if (terminal === undefined || terminal === input.requestedUrl) return { kind: "unclaimed" };
		return crawlBySiteRule(terminal);
	};
	return async (params) => {
		let currentUrl = params.url;
		let redirectingSite: { site: SiteRules; url: string } | undefined;
		let declaredDocument = false;
		for (let siteRedirects = 0; siteRedirects <= MAX_SITE_RULE_REDIRECTS; siteRedirects++) {
			if (!URL.canParse(currentUrl)) {
				logError(`[CrawlArticle] Invalid URL ${currentUrl}`);
				return { status: "failed", decision: undefined };
			}
			/* Site-specific crawl override: the first matching site whose `onCrawl`
			 * returns content (e.g. X/Twitter oembed), redirects the crawl (e.g. the
			 * apple.news shell), or fails closed wins; `skip` falls through to the
			 * normal fetch cascade below. */
			const claimed = await crawlBySiteRule(currentUrl);
			if (claimed.kind === "failed") return { status: "failed", decision: undefined };
			if (claimed.kind === "content") return siteRuleContent(claimed.html);
			if (claimed.kind === "redirect" || claimed.kind === "declared-document") {
				if (claimed.kind === "declared-document") declaredDocument = true;
				redirectingSite = claimed.site;
				currentUrl = claimed.url;
				continue;
			}
			const fetched = params.prefetchedPdf
				? prefetchedPdfOutcome({ prefetchedPdf: params.prefetchedPdf, currentUrl })
				: await conditionalGet({ ...params, url: currentUrl });
			if (fetched.status !== "ok") return reportedResult({ result: await recoverRefusedTerminal({ fetched, redirectingSite, logInfo }), declaredDocument });
			/* c8 ignore next 2 -- V8 block-coverage phantom: the early-return continuation gets a spurious zero-count sub-range even though the ok and non-ok statuses both have tests; restructuring only relocates it. See bcoe/c8#319 and https://v8.dev/blog/javascript-code-coverage */
			const terminalClaim = await claimRedirectTerminal({ requestedUrl: currentUrl, response: fetched.response });
			if (terminalClaim.kind === "content") return siteRuleContent(terminalClaim.html);
			if (terminalClaim.kind === "redirect" || terminalClaim.kind === "declared-document") {
				if (terminalClaim.kind === "declared-document") declaredDocument = true;
				redirectingSite = terminalClaim.site;
				currentUrl = terminalClaim.url;
				continue;
			}
			return reportedResult({ result: await parseFetched({ params, currentUrl, fetched }), declaredDocument });
		}
		logError(`[CrawlArticle] Too many site-rule redirects (>${MAX_SITE_RULE_REDIRECTS}) for ${params.url}`);
		return { status: "failed", decision: undefined };
	};
	async function parseFetched(input: {
		params: Parameters<CrawlArticle>[0];
		currentUrl: string;
		fetched: Extract<FetchOutcome, { status: "ok" }>;
	}): Promise<CrawlArticleResult> {
		const { params, currentUrl } = input;
		const { response, buffer } = input.fetched;
		/* Pre-parse byte gate: many origins ignore conditional headers and
		 * return 200 OK even when the body is byte-identical to the previous
		 * fetch (static-file hosts, asset CDNs that strip validators,
		 * dynamic-print services). Hashing the body before dispatch lets the
		 * caller short-circuit without paying the parse cost — for PDFs that
		 * means saving tens of seconds of mupdf walking the document. */
		const bodyHash = createHash("sha256").update(buffer).digest("hex");
		if (!params.retainResponseBody && params.previousBodyHash && params.previousBodyHash === bodyHash) {
			return { status: "not-modified" };
		}
		const contentType = response.headers.get("content-type") ?? "";
		const mediaType = classifyMediaType({ contentType, buffer });
		const effectiveMediaType = mediaType ?? (params.retainResponseBody ? "html" : undefined);
		if (effectiveMediaType === undefined) {
			const suffix = redirectSuffix({ requestedUrl: currentUrl, responseUrl: terminalUrl(response) });
			const reason = `unsupported content type: ${contentType}`;
			logUnsupportedCrawl(deps, { url: currentUrl, reason, message: `[CrawlArticle] Unsupported content-type "${contentType}" for ${currentUrl}${suffix}` });
			return { status: "unsupported", reason, finalUrl: terminalUrl(response) };
		}
		const cap = HTML_PARSE_BYTE_CAP[effectiveMediaType];
		if (buffer.byteLength > cap.bytes) {
			const suffix = redirectSuffix({ requestedUrl: currentUrl, responseUrl: terminalUrl(response) });
			logError(
				`[CrawlArticle] Body too large (${buffer.byteLength} bytes, cap ${cap.label}) for ${currentUrl}${suffix}`,
			);
			return {
				status: "unsupported",
				reason: `content body too large: ${buffer.byteLength} bytes (cap ${cap.bytes} bytes)`,
				unsupportedReason: { kind: "content-too-large", bytes: buffer.byteLength },
				finalUrl: terminalUrl(response),
			};
		}
		const result = await dispatchSupportedMedia({
			mediaType: effectiveMediaType,
			buffer,
			bodyHash,
			response,
			contentType,
			url: currentUrl,
			documentUrl: resolveDocumentUrl({ requestedUrl: currentUrl, finalUrl: terminalUrl(response) }),
			fetchThumbnail: params.fetchThumbnail,
			onProgress: params.onProgress,
			extractPdf,
			chargeOcrPages: params.chargeOcrPages,
			savePdfImage: params.savePdfImage,
			crawlFetch,
			logError,
			logInfo,
			logWarn,
			logThumbnailNotDelivered,
		});
		/* One dispatch point rather than one per parser, so a 3xx resolves the
		 * article's identity uniformly across HTML/PDF/text/image. */
		if (result.status === "unsupported") result.finalUrl = terminalUrl(response);
		if (result.status === "fetched") {
			result.finalUrl = terminalUrl(response);
			if (result.mediaType === "plain-text") result.evaluationHtml = result.plainText;
			if (params.retainResponseBody) {
				result.httpStatus = response.status;
			}
		}
		return result;
	}
}

function prefetchedPdfOutcome(input: {
	prefetchedPdf: PrefetchedPdf;
	currentUrl: string;
}): Extract<FetchOutcome, { status: "ok" }> {
	const { prefetchedPdf } = input;
	const headers = new Headers({ "content-type": "application/pdf" });
	if (prefetchedPdf.etag !== undefined) headers.set("etag", prefetchedPdf.etag);
	if (prefetchedPdf.lastModified !== undefined) headers.set("last-modified", prefetchedPdf.lastModified);
	const response = withResolvedUrl(
		new Response(null, { status: prefetchedPdf.httpStatus, headers }),
		prefetchedPdf.finalUrl ?? input.currentUrl,
	);
	return { status: "ok", response, buffer: prefetchedPdf.buffer };
}

/**
 * Content-type dispatch for a successfully fetched body. Kept as one exhaustive
 * switch so adding a `MEDIA_TYPE_MATCHERS` member fails to compile until handled
 * here; the caller stamps `finalUrl` onto the returned `fetched` result.
 */
async function dispatchSupportedMedia(input: {
	mediaType: SupportedMediaType;
	buffer: Buffer;
	bodyHash: string;
	response: Response;
	contentType: string;
	url: string;
	documentUrl: string;
	fetchThumbnail?: boolean;
	onProgress?: ComprehensiveCrawlProgress;
	extractPdf?: ExtractPdf;
	chargeOcrPages: ChargeOcrPages | undefined;
	savePdfImage?: SavePdfImage;
	crawlFetch: CrawlFetch;
	logError: (message: string, error?: Error) => void;
	logInfo: (message: string) => void;
	logWarn: (message: string) => void;
	logThumbnailNotDelivered: LogThumbnailNotDelivered;
}): Promise<CrawlArticleResult> {
	const { mediaType, buffer, bodyHash, response, contentType, url, documentUrl, crawlFetch, logError, logInfo, logWarn, logThumbnailNotDelivered } = input;
	switch (mediaType) {
		case "html":
			return parseHtmlFromBuffer({
				buffer,
				bodyHash,
				response,
				documentUrl,
				fetchThumbnail: input.fetchThumbnail,
				crawlFetch,
				logError,
				logInfo,
				logThumbnailNotDelivered,
			});
		case "pdf":
			if (!input.extractPdf) {
				const suffix = redirectSuffix({ requestedUrl: url, responseUrl: terminalUrl(response) });
				logInfo(`[CrawlArticle] PDF deferred to comprehensive crawl (no extractPdf in this runtime) for ${url}${suffix}`);
				if (!response.ok) return { status: "unsupported", reason: `unsupported content type: ${contentType}` };
				return {
					status: "unsupported",
					reason: `unsupported content type: ${contentType}`,
					deferredPdf: {
						buffer,
						httpStatus: response.status,
						etag: headerOrUndefined(response.headers, "etag"),
						lastModified: headerOrUndefined(response.headers, "last-modified"),
					},
				};
			}
			if (!input.chargeOcrPages) {
				const suffix = redirectSuffix({ requestedUrl: url, responseUrl: terminalUrl(response) });
				logInfo(`[CrawlArticle] PDF awaits a saver before OCR for ${url}${suffix}`);
				return { status: "pdf-awaiting-saver" };
			}
			return parsePdfFromBuffer({
				buffer,
				bodyHash,
				response,
				url,
				maxPdfBytes: MAX_PDF_BYTES.bytes,
				extractPdf: input.extractPdf,
				scope: { kind: "none" },
				chargeOcrPages: input.chargeOcrPages,
				savePdfImage: input.savePdfImage,
				onProgress: input.onProgress,
				logError,
				logInfo,
				logWarn,
			});
		case "plain-text":
			return parsePlainTextFromBuffer({ buffer, bodyHash, response, documentUrl });
		case "feed": {
			const feed = readFeed({ buffer, contentType, baseUrl: documentUrl });
			assert(feed, "a body classified as a feed must read as one");
			return {
				status: "fetched",
				mediaType: "feed",
				html: composeFeedPage(feed),
				etag: headerOrUndefined(response.headers, "etag"),
				lastModified: headerOrUndefined(response.headers, "last-modified"),
				bodyHash,
			};
		}
		case "image":
			return parseImageFromBuffer({
				buffer,
				bodyHash,
				response,
				url,
				documentUrl,
				contentType,
				logError,
			});
	}
}
