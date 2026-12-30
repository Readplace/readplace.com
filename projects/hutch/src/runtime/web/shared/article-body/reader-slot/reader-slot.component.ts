import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	type ArticleDestinationUrl,
	type CrawlRemainingEstimate,
	DEFAULT_CRAWL_STAGE,
	crawlProgressPct,
	estimateCrawlRemaining,
	type ArticleBody,
	isPrivateItemUrl,
} from "@packages/domain/article";
import type { ArticleCrawl } from "@packages/provider-contracts/article-crawl";
import { isPDF } from "@packages/crawl-article";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchReader } from "@packages/translations/hutch-reader";
import { render } from "@packages/web-shell";
import { type FailedCrawlNotice, failedCrawlNotice, privateItemFailedNotice } from "./failed-crawl-notice";
import {
	type ReaderFailedVariant,
	type ReaderRegions,
	renderOcrPagesHeld,
	renderReaderFailed,
} from "./reader-failed.component";
import { type OcrPagesHold, shownOcrPagesHold } from "../../ocr-pages-hold";
import { readerPendingDescription, renderReaderPending } from "./reader-pending.component";
import { renderReaderReady, type ScopedReaderHighlights } from "./reader-ready.component";
import type { ReaderPresentation } from "./reader-presentation";
import type { ReaderSectionInput } from "./section-pages";
import type { CapturePollUrls } from "../../article-reader/article-reader.types";

const { t } = readerTranslator(hutchReader);

export const CAPTURE_FAILED_RELAY_SCRIPT = `<script src="/client-dist/capture-failed-relay.client.js" defer></script>`;
export const READER_IMAGE_BOXES_SCRIPT = '<script src="/client-dist/reader-image-boxes.client.js" defer></script>';

export type ReaderSlotCapture =
	| { kind: "none" }
	| { kind: "copying"; pollUrl: string; gaveUpUrl: string }
	| { kind: "missing" };

export interface ReaderSlotInput {
	crawl?: ArticleCrawl;
	content?: ArticleBody;
	url: ArticleDestinationUrl;
	articleId: string | undefined;
	readerPollUrl?: string;
	bookmarkPending?: boolean;
	extensionInstallUrl?: string;
	appOrigin: string;
	capturePollUrls?: CapturePollUrls;
	capture?: ReaderSlotCapture;
	notice?: ReaderFailedVariant;
	ocrPagesHold?: OcrPagesHold;
	/* When true, the rendered slot carries `hx-swap-oob="outerHTML"` so HTMX
	 * splices it into a sibling poll response and replaces the live slot. The
	 * stable `id="article-body-reader-slot"` on every variant gives HTMX a
	 * target across crawl state transitions. */
	oob?: boolean;
	noticeOob: boolean;
	now: Date;
	readerSection: ReaderSectionInput;
	presentation: ReaderPresentation;
	offersFeedLinks: boolean;
	highlights?: ScopedReaderHighlights;
}

const EMPTY_NOTICE_TEMPLATE = readFileSync(
	join(__dirname, "reader-notice-empty.template.html"),
	"utf-8",
);

function withEmptyNotice(slot: string, noticeOob: boolean, gaveUpUrl?: string): ReaderRegions {
	return { slot, notice: render(EMPTY_NOTICE_TEMPLATE, { noticeOob, gaveUpUrl }), states: [] };
}

const CAPTURE_MISSING_NOTICE: FailedCrawlNotice = { variant: "capture-missing", captureRescue: "offered" };

/**
 * Exhaustively dispatches over crawl.status. Adding a new CrawlStatus value
 * (or a new variant of ArticleCrawl) becomes a compile break here — the
 * switch covers every variant explicitly and TypeScript's exhaustiveness
 * check via the discriminated union prevents a forgotten case from compiling.
 *
 * The `crawl === undefined` shape comes from persisted rows that pre-date
 * the state machines and have no `crawlStatus` attribute. We render content
 * if present, otherwise treat it as pending.
 *
 * Pending without a poll URL (the worker is still going but the page has
 * exhausted its budget) routes to the same `Your link is saved`
 * reframe as the failure variants — the URL is recoverable on the source.
 */
/* The message tells readers this pipeline prefers visible OCR artifacts over
 * confidently-wrong rewrites. Pre-fetch we only have the URL, so we pass the
 * pathname signal alone; a false negative just shows the standard pending
 * message. */
function pdfLoadingHint(): string {
	return t("articleBody.readerPending.pdfHint");
}

function resolveLoadingHint(url: string): string | undefined {
	let pathname: string;
	try {
		pathname = new URL(url).pathname;
	} catch {
		return undefined;
	}
	if (isPDF({ pathname })) return pdfLoadingHint();
	return undefined;
}

function noticeOrCapture(
	input: ReaderSlotInput,
	notice: FailedCrawlNotice,
	oob: boolean,
): ReaderRegions {
	if (input.capture?.kind === "copying") {
		return withEmptyNotice(
			renderReaderPending({
				kind: "capture",
				pollUrl: input.capture.pollUrl,
				oob,
			}),
			input.noticeOob,
			input.capture.gaveUpUrl,
		);
	}
	const shown = input.capture?.kind === "missing" ? CAPTURE_MISSING_NOTICE : notice;
	return renderReaderFailed({
		url: input.url,
		articleId: input.articleId,
		variant: shown.variant,
		explanation: shown.explanation,
		extensionInstallUrl: input.extensionInstallUrl,
		capturePollUrls: input.capturePollUrls,
		captureRescue: shown.captureRescue,
		oob,
		noticeOob: input.noticeOob,
	});
}

function pendingDescriptions(url: string): readonly string[] {
	const hint = resolveLoadingHint(url);
	return hint === undefined ? [readerPendingDescription()] : [readerPendingDescription(), hint];
}

function pollOrSlow(
	input: ReaderSlotInput,
	oob: boolean,
	progress: { pct: number; estimate: CrawlRemainingEstimate | undefined },
): ReaderRegions {
	return input.readerPollUrl
		? withEmptyNotice(
				renderReaderPending({
					kind: "crawl",
					pollUrl: input.readerPollUrl,
					pct: progress.pct,
					estimate: progress.estimate,
					descriptions: pendingDescriptions(input.url),
					oob,
				}),
				input.noticeOob,
			)
		: renderReaderFailed({
				url: input.url,
				articleId: input.articleId,
				variant: "slow",
				extensionInstallUrl: input.extensionInstallUrl,
				captureRescue: "withheld",
				oob,
				noticeOob: input.noticeOob,
			});
}

function ready(input: ReaderSlotInput, content: ArticleBody, oob: boolean): ReaderRegions {
	const rendered = renderReaderReady({
		content,
		oob,
		appOrigin: input.appOrigin,
		url: input.url,
		readerSection: input.readerSection,
		presentation: input.presentation,
		offersFeedLinks: input.offersFeedLinks,
		highlights: input.highlights,
	});
	return { ...withEmptyNotice(rendered.html, input.noticeOob), states: rendered.states, page: rendered.page };
}

export function renderReaderSlot(input: ReaderSlotInput): ReaderRegions {
	const oob = input.oob === true;
	if (input.bookmarkPending && input.readerPollUrl !== undefined) {
		return withEmptyNotice(
			renderReaderPending({ kind: "bookmark", pollUrl: input.readerPollUrl, url: input.url, oob }),
			input.noticeOob,
		);
	}
	if (input.notice !== undefined) {
		return renderReaderFailed({
			url: input.url,
			articleId: input.articleId,
			variant: input.notice,
			captureRescue: "withheld",
			oob,
			noticeOob: input.noticeOob,
		});
	}
	const hold = shownOcrPagesHold({ hold: input.ocrPagesHold, crawl: input.crawl });
	if (hold !== undefined) {
		return renderOcrPagesHeld({ url: input.url, hold, oob, noticeOob: input.noticeOob });
	}
	if (input.crawl === undefined) {
		if (input.content) return ready(input, input.content, oob);
		return pollOrSlow(input, oob, { pct: crawlProgressPct({ stage: DEFAULT_CRAWL_STAGE }), estimate: undefined });
	}

	switch (input.crawl.status) {
		case "ready":
			/* Worker-bug catch-all: a ready row with no content is a writer
			 * inconsistency picked up by stuck-articles-canary; render pending
			 * so the slot retries instead of erroring. */
			if (input.content) return ready(input, input.content, oob);
			return pollOrSlow(input, oob, { pct: crawlProgressPct({ stage: "crawl-content-uploaded" }), estimate: undefined });
		case "pending": {
			const pct = crawlProgressPct({
				stage: input.crawl.stage ?? DEFAULT_CRAWL_STAGE,
				parts: input.crawl.parts,
			});
			return pollOrSlow(input, oob, {
				pct,
				estimate: estimateCrawlRemaining({ startedAt: input.crawl.startedAt, now: input.now, pct }),
			});
		}
		case "failed":
			return noticeOrCapture(
				input,
				isPrivateItemUrl(input.url) ? privateItemFailedNotice(input.crawl.reason) : failedCrawlNotice(input.crawl.reason),
				oob,
			);
		case "unsupported":
			return noticeOrCapture(input, { variant: "unsupported", captureRescue: "withheld" }, oob);
	}
}
