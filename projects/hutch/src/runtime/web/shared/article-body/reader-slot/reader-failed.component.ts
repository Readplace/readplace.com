import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReaderFailedVariant } from "@packages/article-state-types";
import { type ArticleDestinationUrl, isPrivateItemUrl } from "@packages/domain/article";
import { currentReaderLocale, readerTranslator } from "@packages/translations/reader-locale";
import { hutchReader } from "@packages/translations/hutch-reader";
import { render, renderAlert, renderIllustration, withInternalTracking } from "@packages/web-shell";
import { toAbsoluteDateTime } from "@packages/web-shell/local-time.format";
import { OCR_PAGE_QUOTA_RULE } from "@packages/domain/ocr-page-allowance";
import type { OcrPagesHold } from "../../ocr-pages-hold";
import { fullPageCaptureAlternativesPhrase } from "../../client-surface-phrases";
import type { CapturePollUrls } from "../../article-reader/article-reader.types";
import type { CaptureRescue } from "./failed-crawl-notice";
import type { ReaderHighlightState } from "./mark-highlights";
import type { SectionPage } from "./section-pages";

const TEMPLATE = readFileSync(
	join(__dirname, "reader-failed.template.html"),
	"utf-8",
);

const MARKER_TEMPLATE = readFileSync(
	join(__dirname, "reader-notice-marker.template.html"),
	"utf-8",
);

const { t } = readerTranslator(hutchReader);

export type { ReaderFailedVariant };

export interface ReaderFailedInput {
	url: ArticleDestinationUrl;
	articleId: string | undefined;
	/**
	 * Distinguishes the four states that all surface the same "your link is
	 * saved, open it on the source" page:
	 *   - `unsupported`: terminal — PDFs, images, archives, anything reader view can't render.
	 *   - `failed`: transient — the fetch errored.
	 *   - `blocked`: an origin edge refused our servers.
	 *   - `slow`: pending past the poll cap — worker still might land but the user shouldn't wait.
	 *   - `not-found`: the origin answered 404/410 — nothing can fetch what is gone.
	 */
	variant: ReaderFailedVariant;
	explanation?: string;
	/** Install URL for the browser extension; omit when the user already has it installed. */
	extensionInstallUrl?: string;
	capturePollUrls?: CapturePollUrls;
	captureRescue: CaptureRescue;
	oob?: boolean;
	noticeOob: boolean;
}

export interface ReaderRegions {
	slot: string;
	notice: string;
	states: readonly ReaderHighlightState[];
	page?: SectionPage;
}

function titles(): Record<ReaderFailedVariant, string> {
	return {
		unsupported: t("articleBody.readerFailed.title.linkSaved"),
		failed: t("articleBody.readerFailed.title.linkSaved"),
		blocked: t("articleBody.readerFailed.title.linkSaved"),
		slow: t("articleBody.readerFailed.title.linkSaved"),
		"origin-down": t("articleBody.readerFailed.title.linkSaved"),
		"not-found": t("articleBody.readerFailed.title.notFound"),
		"not-an-article": t("articleBody.readerFailed.title.linkSaved"),
		"capture-unreadable": t("articleBody.readerFailed.title.captureUnreadable"),
		"capture-missing": t("articleBody.readerFailed.title.captureMissing"),
		"processing-failed": t("articleBody.readerFailed.title.processingFailed"),
		"no-speech": t("articleBody.readerFailed.title.audioSaved"),
		"transcript-failed": t("articleBody.readerFailed.title.audioSaved"),
	};
}

function explanations(): Record<ReaderFailedVariant, string> {
	return {
		unsupported: t("articleBody.readerFailed.explanation.unsupported"),
		failed: t("articleBody.readerFailed.explanation.failed", { alternatives: fullPageCaptureAlternativesPhrase() }),
		blocked: t("articleBody.readerFailed.explanation.blocked", { alternatives: fullPageCaptureAlternativesPhrase() }),
		slow: t("articleBody.readerFailed.explanation.slow"),
		"origin-down": t("articleBody.readerFailed.explanation.originDown"),
		"not-found": t("articleBody.readerFailed.explanation.notFound"),
		"not-an-article": t("articleBody.readerFailed.explanation.notAnArticle"),
		"capture-unreadable": t("articleBody.readerFailed.explanation.captureUnreadable"),
		"capture-missing": t("articleBody.readerFailed.explanation.captureMissing"),
		"processing-failed": t("articleBody.readerFailed.explanation.processingFailed"),
		"no-speech": t("articleBody.readerFailed.explanation.noSpeech"),
		"transcript-failed": t("articleBody.readerFailed.explanation.transcriptFailed"),
	};
}

export function readerFailedExplanation(variant: ReaderFailedVariant): string {
	return explanations()[variant];
}

const CAPTURE_RESCUE_CLASS = {
	offered: "article-body__reader-notice-capture--offered",
	withheld: "article-body__reader-notice-capture--withheld",
} satisfies Record<CaptureRescue, string>;

function ctaLabels(): Record<ReaderFailedVariant, string> {
	return {
		unsupported: t("articleBody.readerFailed.cta.readOriginal"),
		failed: t("articleBody.readerFailed.cta.readOriginal"),
		blocked: t("articleBody.readerFailed.cta.readOriginal"),
		slow: t("articleBody.readerFailed.cta.readOriginal"),
		"origin-down": t("articleBody.readerFailed.cta.readOriginal"),
		"not-found": t("articleBody.readerFailed.cta.visitOriginal"),
		"not-an-article": t("articleBody.readerFailed.cta.readOriginal"),
		"capture-unreadable": t("articleBody.readerFailed.cta.readOriginal"),
		"capture-missing": t("articleBody.readerFailed.cta.readOriginal"),
		"processing-failed": t("articleBody.readerFailed.cta.uploadAgain"),
		"no-speech": t("articleBody.readerFailed.cta.uploadAgain"),
		"transcript-failed": t("articleBody.readerFailed.cta.uploadAgain"),
	};
}

/* Every other variant can still be rescued by capturing the page from a client,
 * so the pitch is worth making. A page the origin has deleted cannot — pitching
 * a capture there sells a fix that does not exist. */
const CAPTURE_PITCH_VARIANTS: ReadonlySet<ReaderFailedVariant> = new Set([
	"failed",
	"unsupported",
	"slow",
	"blocked",
]);

const CAPTURE_PITCH_KEY = "reader-capture-pitch";

function capturePitchTitle(): string {
	return t("articleBody.readerFailed.capturePitch.title", { alternatives: fullPageCaptureAlternativesPhrase() });
}

const CAPTURE_PITCH_LINK_TEMPLATE = '<a href="{{href}}" data-test-reader-failed-install>{{t "articleBody.readerFailed.capturePitch.link"}}</a>';

const PITCH_CLASSES = {
	visible: "article-body__reader-notice-pitch article-body__reader-notice-pitch--visible",
	hidden: "article-body__reader-notice-pitch article-body__reader-notice-pitch--hidden",
} as const;

interface CapturePitch {
	pitchClass: (typeof PITCH_CLASSES)[keyof typeof PITCH_CLASSES];
	pitchHtml: string;
}

function withheldPitch(): CapturePitch {
	return {
		pitchClass: PITCH_CLASSES.hidden,
		pitchHtml: renderAlert({ key: CAPTURE_PITCH_KEY, content: undefined }),
	};
}

function renderCapturePitch(input: ReaderFailedInput): CapturePitch {
	if (isPrivateItemUrl(input.url)) return withheldPitch();
	if (!CAPTURE_PITCH_VARIANTS.has(input.variant)) return withheldPitch();
	if (!input.extensionInstallUrl) return withheldPitch();
	const href = withInternalTracking(input.extensionInstallUrl, {
		source: "reader-failed",
		content: `install-${input.variant}`,
	});
	return {
		pitchClass: PITCH_CLASSES.visible,
		pitchHtml: renderAlert({
			key: CAPTURE_PITCH_KEY,
			content: {
				variant: "info",
				title: { text: capturePitchTitle(), element: "p" },
				message: { html: render(CAPTURE_PITCH_LINK_TEMPLATE, { href }) },
			},
		}),
	};
}

const UPLOAD_AGAIN_HREF = withInternalTracking("/upload", { source: "reader-failed", content: "upload-again" });

function primaryHrefFor(input: ReaderFailedInput): string | undefined {
	if (input.variant === "processing-failed" || input.variant === "transcript-failed") return UPLOAD_AGAIN_HREF;
	if (isPrivateItemUrl(input.url)) return undefined;
	return input.url;
}

function rescueFor(input: ReaderFailedInput): { url: ArticleDestinationUrl; articleId: string } | undefined {
	if (input.captureRescue !== "offered") return undefined;
	if (input.capturePollUrls === undefined) return undefined;
	if (input.articleId === undefined) return undefined;
	return { url: input.url, articleId: input.articleId };
}

export function renderReaderFailed(input: ReaderFailedInput): ReaderRegions {
	return {
		states: [],
		slot: render(MARKER_TEMPLATE, {
			variant: input.variant,
			oob: input.oob === true,
		}),
		notice: render(TEMPLATE, {
			primaryHref: primaryHrefFor(input),
			variant: input.variant,
			noticeOob: input.noticeOob,
			illustrationHtml: renderIllustration("book-lightbulb"),
			title: titles()[input.variant],
			explanation: input.explanation ?? readerFailedExplanation(input.variant),
			ctaLabel: ctaLabels()[input.variant],
			captureClass: CAPTURE_RESCUE_CLASS[input.captureRescue],
			capturePollUrls: input.capturePollUrls,
			rescue: rescueFor(input),
			...renderCapturePitch(input),
		}),
	};
}

interface OcrPagesHeldInput {
	url: ArticleDestinationUrl;
	hold: OcrPagesHold;
	oob?: boolean;
	noticeOob: boolean;
}

const OCR_PAGES_HELD_VARIANT = "ocr-pages-held";

function ocrPagesHeldExplanation(hold: OcrPagesHold) {
	if (hold.pages > OCR_PAGE_QUOTA_RULE.limit) {
		return { explanation: t("articleBody.readerFailed.explanation.ocrPagesHeld.overDailyLimit", { pages: hold.pages }), retryAt: undefined, afterRetryAt: undefined };
	}
	return {
		explanation: t("articleBody.readerFailed.explanation.ocrPagesHeld.beforeRetryAt", { pages: hold.pages }),
		retryAt: toAbsoluteDateTime({ iso: hold.retryAt.toISOString(), locale: currentReaderLocale() }),
		afterRetryAt: t("articleBody.readerFailed.explanation.ocrPagesHeld.afterRetryAt"),
	};
}

export function renderOcrPagesHeld(input: OcrPagesHeldInput): ReaderRegions {
	const privateUpload = isPrivateItemUrl(input.url);
	return {
		states: [],
		slot: render(MARKER_TEMPLATE, {
			variant: OCR_PAGES_HELD_VARIANT,
			oob: input.oob === true,
		}),
		notice: render(TEMPLATE, {
			primaryHref: privateUpload ? UPLOAD_AGAIN_HREF : input.url,
			variant: OCR_PAGES_HELD_VARIANT,
			noticeOob: input.noticeOob,
			illustrationHtml: renderIllustration("book-lightbulb"),
			title: t("articleBody.readerFailed.title.ocrPagesHeld"),
			...ocrPagesHeldExplanation(input.hold),
			ctaLabel: privateUpload ? t("articleBody.readerFailed.cta.uploadAgain") : t("articleBody.readerFailed.cta.readOriginal"),
			captureClass: CAPTURE_RESCUE_CLASS.withheld,
			capturePollUrls: undefined,
			rescue: undefined,
			...withheldPitch(),
		}),
	};
}
