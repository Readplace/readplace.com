import type { CrawlUnsupportedReason } from "@packages/article-state-types";
import type { FetchFailureClassification } from "./classify-fetch-failure";
import type { FetchRetryDecision } from "./fetch-retry-decision";
import type { ChargeOcrPages, PdfExtractStage, SavePdfImage } from "./pdf-extract.types";

export type ThumbnailImage = {
	body: Buffer;
	contentType: string;
	url: string;
	extension: string;
};

export type ThumbnailCascade = {
	image: ThumbnailImage | undefined;
	provenUnusable: readonly string[];
	readonly fetched: readonly string[];
};

export type CrawlArticleResult =
	| ({
			status: "fetched";
			html: string;
			evaluationHtml?: string;
			thumbnailUrl?: string;
			thumbnail?: ThumbnailCascade;
			etag?: string;
			lastModified?: string;
			/* SHA-256 of the raw response body. Always populated on `fetched`.
			 * Callers persist this on the freshness row so a subsequent refresh
			 * can pass it back as `previousBodyHash` and short-circuit when the
			 * origin returns the same bytes under a 200 OK. */
			bodyHash: string;
			/* Post-redirect URL so a 3xx redirect resolves the article's canonical
			 * identity. Absent only for the site-rule/oembed path, which never
			 * issues an HTTP fetch. */
			finalUrl?: string;
			httpStatus?: number;
		} & (
			| {
					/* Set only when the fetched body was itself an image. Signals the
					 * finalizer to synthesise an `<img>` body from `thumbnail.image`
					 * instead of running Readability (which extracts no text from an
					 * image and would persist an empty content body). */
					mediaType?: "image";
				}
			| { mediaType: "plain-text"; plainText: string }
		))
	| { status: "not-modified" }
	/* A failure carries the terminal too: the redirect chain's own `Location` is
	 * the strongest available evidence of where a link lands, so a destination
	 * that blocks or never answers can still claim its identity. */
	| {
			status: "failed";
			finalUrl?: string;
			failure?: FetchFailureClassification;
			cause?: unknown;
			decision: FetchRetryDecision | undefined;
		}
	| { status: "blocked"; httpStatus: number; finalUrl?: string }
	| { status: "not-found"; httpStatus: 404 | 410; finalUrl?: string }
	| {
			status: "unsupported";
			reason: string;
			unsupportedReason?: CrawlUnsupportedReason;
			finalUrl?: string;
			deferredPdf?: DeferredPdf;
		}
	| { status: "over-ocr-quota"; pages: number; pagesLeft: number; retryAt: Date }
	| { status: "pdf-awaiting-saver" };

export type DeferredPdf = { buffer: Buffer; httpStatus: number; etag?: string; lastModified?: string };

export type PrefetchedPdf = DeferredPdf & { finalUrl?: string };

/**
 * Provider-shaped progress callback the orchestrator passes through to a PDF
 * extraction. The provider decides what counts as a "part" — the PDF path
 * counts completed OCR chunks; future providers (audio transcription, video
 * frame extraction) count whatever discrete units of work they fan out into.
 * The callback is synchronous-fire-and-forget from the crawler's perspective
 * and any errors it surfaces are swallowed by the crawler.
 */
export type ComprehensiveCrawlProgress = (params: {
	partIndex: number;
	partCount: number;
	stage?: PdfExtractStage;
}) => void;

/**
 * The single crawl entry point. Materialises the
 * body once, and dispatches to a content-type-specific parser. `fetchThumbnail`
 * opts the HTML path into prefetching the article thumbnail; `onProgress` is
 * forwarded to the PDF extractor (the expensive path that can hold a Lambda
 * concurrency slot for tens of seconds while pdfjs walks every page).
 */
export type CrawlArticle = (params: {
	url: string;
	etag?: string;
	lastModified?: string;
	/* Hash of the body bytes from the previous successful fetch. When the
	 * conditional GET returns 200 OK (origin doesn't honour etag /
	 * last-modified), the crawler hashes the new body and compares: an exact
	 * match short-circuits to `not-modified` without invoking the parser
	 * (mupdf is the expensive path this gate protects). */
	previousBodyHash?: string;
	fetchThumbnail?: boolean;
	onProgress?: ComprehensiveCrawlProgress;
	retainResponseBody?: boolean;
	retainBlockedResponse?: boolean;
	skipFetchPin?: boolean;
	chargeOcrPages: ChargeOcrPages | undefined;
	savePdfImage?: SavePdfImage;
	prefetchedPdf?: PrefetchedPdf;
}) => Promise<CrawlArticleResult>;
