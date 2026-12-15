import type { ReaderSectionInput } from "../../shared/article-body/reader-slot/section-pages";
import { CRAWL_ESTIMATE_SCRIPT } from "../../shared/crawl-estimate/crawl-estimate.component";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readerScripts } from "../../shared/reader-nav-script";
import type {
	ArticleDestinationUrl,
	Minutes,
	SavedArticle,
	ArticleBody,
} from "@packages/domain/article";
import type { ReaderFailedVariant } from "@packages/article-state-types";
import type { ArticleCrawl } from "@packages/provider-contracts/article-crawl";
import { pickExcerpt, truncateForSeo } from "../../../providers/article-summary/article-summary.helpers";
import type { GeneratedSummary } from "@packages/provider-contracts/article-summary";
import { requireEnv } from "@packages/require-env";
import {
	CLICK_SURFACES,
	CONFIRM_POPOVER_STYLES,
	DISTRACTION_FREE_BODY_CLASS,
	render,
	withClickSurface,
} from "@packages/web-shell";
import type { PageBody } from "@packages/web-shell";

import { renderArticleBody, renderArticleRail } from "../../shared/article-body/article-body.component";
import {
	type DownloadEmphasis,
	WebReader,
	renderReaderDownloadsSlotOob,
} from "../../shared/article-body/reader-actions/reader-actions.component";
import {
	TABLE_OF_CONTENTS_SCRIPT,
	isTableOfContentsVisible,
} from "../../shared/article-body/table-of-contents/table-of-contents.component";
import type { ArticleVersion } from "../../shared/article-reader/article-reader.types";
import { type DOWNLOAD_GUIDE_POPOVER_ID, renderDownloadGuideDialog } from "../../shared/download-guide/download-guide.component";
import type { EpubDownloadGuide } from "../../shared/epub/epub-download-guide";
import { articleEpubHref } from "../../shared/epub/epub-link";
import { renderSendEpubForms, type SendEpubActions } from "../../shared/epub/send-epub-actions.component";
import {
	SHARE_DIALOG_POPOVER_ID,
	SHARE_DIALOG_SCRIPT,
	type ShareInput,
	renderShareDialog,
	renderShareFallbacks,
	renderSharePanelsOob,
} from "../../shared/share-dialog/share-dialog.component";
import { SHARE_DIALOG_STYLES } from "../../shared/share-dialog/share-dialog.styles";
import { railLandmarkFor } from "../../shared/reading-layout/rail-landmark";
import { RAIL_SCROLL_SCRIPT } from "../../shared/reading-layout/rail-scroll-script";
import { READER_TOP_SCRIPT } from "../reader/reader-top-script";
import { viewPathFor } from "./view-path";
import { SAVE_TIP_SCRIPT, type SaveTip } from "../../shared/save-tip/save-tip.component";
import type { SaveTipState } from "../../shared/save-tip/save-tip";
import { VIEW_STYLES } from "./view.styles";
import { renderLocalViewHighlights, VIEW_HIGHLIGHTS_SCRIPTS } from "./view-highlights.component";
import { isPrivateItemUrl } from "@packages/domain/article";
import { displayableArticleReadTime } from "../../shared/displayable-time";
import {
	REPORT_ARTICLE_SCRIPT,
	type ReportArticleDialogInput,
} from "../../shared/report-article/report-article-dialog.component";
import { isReaderViewReady } from "../../shared/article-state/is-reader-view-ready";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchReader } from "@packages/translations/hutch-reader";

const STATIC_BASE_URL = requireEnv("STATIC_BASE_URL");

const DEFAULT_OG_IMAGE = `${STATIC_BASE_URL}/og-image-1200x630.png`;
const FOUNDER_PORTRAIT_URL = `${STATIC_BASE_URL}/fayner-brack.jpg`;
const DEFAULT_TWITTER_IMAGE = `${STATIC_BASE_URL}/twitter-card-1200x600.png`;
const { t } = readerTranslator(hutchReader);

function defaultOgAlt(): string {
	return t("view.seo.defaultImageAlt");
}

/**
 * Both the initial SSR <title> and the OOB <title> swap emitted by view
 * polls have to use the same format — otherwise the browser tab flickers
 * between formats every time the title settles after a crawl completes.
 * Exported so the view route can hand it to initArticleReader.
 */
export function formatViewDocumentTitle(articleTitle: string): string {
	return t("view.seo.title", { title: articleTitle });
}

const VIEW_TEMPLATE = readFileSync(
	join(__dirname, "view.template.html"),
	"utf-8",
);

const VIEW_CTA_ACTION_TEMPLATE = readFileSync(
	join(__dirname, "view-cta-action.template.html"),
	"utf-8",
);

const VIEW_END_CTA_TEMPLATE = readFileSync(
	join(__dirname, "view-end-cta.template.html"),
	"utf-8",
);

const VIEW_END_CTA_FORM_TEMPLATE = readFileSync(
	join(__dirname, "view-end-cta-form.template.html"),
	"utf-8",
);

const VIEW_END_CTA_GUIDE_TEMPLATE = readFileSync(
	join(__dirname, "view-end-cta-guide.template.html"),
	"utf-8",
);

interface ViewEndCtaFormAction {
	kind: "form";
	key: "save" | "download-epub";
	label: string;
	href: string;
	variant: "primary" | "secondary";
	hidden: readonly { name: string; value: string }[];
}

interface ViewEndCtaGuideAction {
	kind: "guide";
	key: "download-epub";
	label: string;
	variant: "primary" | "secondary";
	popoverId: typeof DOWNLOAD_GUIDE_POPOVER_ID;
}

interface ViewEndCtaSendAction {
	kind: "send";
	key: "send-epub";
	actions: SendEpubActions;
}

export type ViewEndCtaAction = ViewEndCtaFormAction | ViewEndCtaGuideAction | ViewEndCtaSendAction;

export interface ViewEndCta {
	heading: string;
	signedByFounder: boolean;
	lines: readonly string[];
	actions: readonly ViewEndCtaAction[];
}

export function splitTrackedHref(trackedHref: string): { href: string; hidden: { name: string; value: string }[] } {
	const target = new URL(trackedHref, "https://readplace.invalid");
	return {
		href: target.pathname,
		hidden: [...target.searchParams].map(([name, value]) => ({ name, value })),
	};
}

function renderViewEndCtaAction(action: ViewEndCtaAction): string {
	switch (action.kind) {
		case "form":
			return render(VIEW_END_CTA_FORM_TEMPLATE, action);
		case "guide":
			return render(VIEW_END_CTA_GUIDE_TEMPLATE, action);
		case "send":
			return renderSendEpubForms({ actions: action.actions, placement: "end-cta" });
	}
}

function renderViewEndCta(endCta: ViewEndCta | undefined): string {
	if (endCta === undefined) return "";
	return render(VIEW_END_CTA_TEMPLATE, {
		heading: endCta.heading,
		founderPortraitUrl: endCta.signedByFounder ? FOUNDER_PORTRAIT_URL : undefined,
		lines: endCta.lines,
		actionsHtml: endCta.actions.map(renderViewEndCtaAction),
	});
}

export type ViewActionKey = "save" | "paste-another-link";

export interface ViewAction {
	key: ViewActionKey;
	name: string;
	shortName: string;
	href: string;
	variant: "primary" | "neutral";
	/** Present on the action the save-tip panel holds back, so the client script
	 * can tell it apart from the actions it must leave alone. */
	saveTipState?: SaveTipState;
}

function renderViewCtaAction(action: ViewAction, oob: boolean): string {
	return render(VIEW_CTA_ACTION_TEMPLATE, {
		key: action.key,
		name: action.name,
		shortName: action.shortName,
		href: action.href,
		variant: action.variant,
		saveTipState: action.saveTipState,
		oob,
	});
}

export function renderViewCtaActionOob(action: ViewAction): string {
	return renderViewCtaAction(action, true);
}

export function viewEpubHref(input: { articleUrl: string; utmSource: "view-article" | "view-end-cta" }): string {
	return withClickSurface(
		articleEpubHref({ articleUrl: input.articleUrl, utmSource: input.utmSource, appClient: undefined }),
		CLICK_SURFACES.readerPublic,
	);
}

export function renderViewDownloadsOob(params: {
	articleUrl: string;
	guide: EpubDownloadGuide | undefined;
	emphasis: DownloadEmphasis;
}): string {
	return renderReaderDownloadsSlotOob({
		downloadHref: viewEpubHref({ articleUrl: params.articleUrl, utmSource: "view-article" }),
		guide: params.guide,
		emphasis: params.emphasis,
		send: undefined,
		placements: ["toolbar"],
	});
}

function viewShareInput(input: {
	shareableViewUrl: string;
	originalUrl: string;
	title: string;
	readerViewShareable: boolean;
}): ShareInput {
	return {
		title: input.title,
		campaign: "reader-public",
		originalUrl: input.originalUrl,
		readerViewUrl: input.readerViewShareable ? input.shareableViewUrl : undefined,
	};
}

const VIEW_SHARE_PANELS = ["dialog", "toolbar"] as const;

export function renderViewShareUpgradeOob(input: {
	articleUrl: string;
	destinationUrl: ArticleDestinationUrl;
	title: string;
	appOrigin: string;
	state: { content: ArticleBody | undefined; crawl: ArticleCrawl | undefined };
}): string {
	if (isPrivateItemUrl(input.articleUrl) || !isReaderViewReady(input.state)) return "";
	return renderSharePanelsOob(
		viewShareInput({
			shareableViewUrl: `${input.appOrigin}${viewPathFor(input.articleUrl)}`,
			originalUrl: input.destinationUrl,
			title: input.title,
			readerViewShareable: true,
		}),
		VIEW_SHARE_PANELS,
	);
}

export interface ViewPageInput {
	readerSection: ReaderSectionInput;
	/** Identity: drives the /view share path, the save action, and SEO. */
	articleUrl: string;
	destinationUrl: ArticleDestinationUrl;
	appOrigin: string;
	metadata: SavedArticle["metadata"];
	estimatedReadTime: Minutes;
	content?: ArticleBody;
	crawl?: ArticleCrawl;
	readerPollUrl?: string;
	summary?: GeneratedSummary;
	summaryPollUrl?: string;
	actions: ViewAction[];
	epubDownloadHref?: string;
	epubDownloadGuide?: EpubDownloadGuide;
	epubDownloadEmphasis: DownloadEmphasis;
	sendNoticeHtml: string;
	saveTip: SaveTip;
	extensionInstallUrl?: string;
	crawlVersions?: ArticleVersion[];
	readerNotice?: ReaderFailedVariant;
	backLink: { topHref: string; label: string } | undefined;
	endCta: ViewEndCta | undefined;
	offersLocalHighlights: boolean;
	now: Date;
	signedIn: boolean;
}

function reportFor({ input, viewUrl }: { input: ViewPageInput; viewUrl: string }): ReportArticleDialogInput {
	return { viewUrl, title: input.metadata.title, surface: CLICK_SURFACES.readerPublic, asksForEmail: !input.signedIn };
}

export function ViewPage(input: ViewPageInput): PageBody {
	const viewPath = viewPathFor(input.articleUrl);
	const shareableViewUrl = `${input.appOrigin}${viewPath}`;
	const share = isPrivateItemUrl(input.articleUrl)
		? undefined
		: viewShareInput({
				shareableViewUrl,
				originalUrl: input.destinationUrl,
				title: input.metadata.title,
				readerViewShareable: isReaderViewReady({ content: input.content, crawl: input.crawl }),
			});
	const actions = WebReader({
		actionBtns: {
			backLink: input.backLink,
			readlistPicker: undefined,
			markReadActions: undefined,
			share:
				share === undefined
					? undefined
					: { popoverId: SHARE_DIALOG_POPOVER_ID, fallbackHtml: renderShareFallbacks(share) },
			epubDownloadHref: input.epubDownloadHref,
			epubDownloadGuide: input.epubDownloadGuide,
			epubDownloadEmphasis: input.epubDownloadEmphasis,
		},
	});
	const localHighlights = input.offersLocalHighlights
		? renderLocalViewHighlights({ articleUrl: input.articleUrl })
		: undefined;
	const { html: articleBodyHtml } = renderArticleBody({
		readerSection: input.readerSection,
		presentation: "article",
		now: input.now,
		title: input.metadata.title,
		siteName: input.metadata.siteName,
		readTime: displayableArticleReadTime({ ...input, url: input.articleUrl }),
		// Header only; the share path, save action and SEO
		// keep `articleUrl` (the identity).
		url: input.destinationUrl,
		articleId: undefined,
		saved: undefined,
		publishedOn: input.metadata.publishedOn,
		factsDisclosureFor: undefined,
		content: input.content,
		crawl: input.crawl,
		readerPollUrl: input.readerPollUrl,
		summary: input.summary,
		summaryPollUrl: input.summaryPollUrl,
		extensionInstallUrl: input.extensionInstallUrl,
		appOrigin: input.appOrigin,
		topActionsHtml: actions.top.to("text/html").body + input.sendNoticeHtml,
		readerNotice: input.readerNotice,
		report: share === undefined ? undefined : reportFor({ input, viewUrl: shareableViewUrl }),
	});
	const innerContent = articleBodyHtml + (localHighlights?.toolbarHtml ?? "");
	const crawlVersions = input.crawlVersions ?? [];
	const railLandmark = railLandmarkFor({
		hasCard:
			crawlVersions.length > 0 ||
			isTableOfContentsVisible({
				crawl: input.crawl,
				content: input.content,
				notice: input.readerNotice,
			}),
	});
	const railHtml = renderArticleRail({
		url: input.destinationUrl,
		readerSection: input.readerSection,
		title: input.metadata.title,
		crawl: input.crawl,
		content: input.content,
		readerNotice: input.readerNotice,
		appOrigin: input.appOrigin,
		crawlVersions,
		highlightsHtml: localHighlights?.cardHtml,
	});

	const ctaItems = input.actions.map((action) => ({
		html: `<div class="view__cta-item">${renderViewCtaAction(action, false)}</div>`,
	}));

	const content = render(VIEW_TEMPLATE, {
		innerContent,
		railLandmark,
		railHtml,
		ctaItems,
		endCtaHtml: renderViewEndCta(input.endCta),
		saveTipHtml: input.saveTip.html,
		shareDialogHtml: share === undefined ? "" : renderShareDialog(share),
		downloadGuideHtml: input.epubDownloadGuide === undefined ? "" : renderDownloadGuideDialog(input.epubDownloadGuide),
		localHighlightsDialogHtml: localHighlights?.dialogHtml ?? "",
		highlightCopyStatusHtml: localHighlights?.copyStatusHtml ?? "",
	});

	const ogImage = input.metadata.imageUrl ?? DEFAULT_OG_IMAGE;
	const twitterImage = input.metadata.imageUrl ?? DEFAULT_TWITTER_IMAGE;
	const ogImageAlt = input.metadata.imageUrl
		? input.metadata.title
		: defaultOgAlt();
	const description = truncateForSeo(
		pickExcerpt(input.summary, input.metadata.excerpt).text || t("view.seo.descriptionFallback"),
	);

	const structuredData: Record<string, unknown> = {
		"@context": "https://schema.org",
		"@type": "Article",
		headline: input.metadata.title,
		description: description,
		url: input.articleUrl,
	};
	if (input.metadata.imageUrl) {
		structuredData.image = input.metadata.imageUrl;
	}

	return {
		seo: {
			title: formatViewDocumentTitle(input.metadata.title),
			description,
			canonicalUrl: input.articleUrl,
			canonicalIsExternal: true,
			robots: "noindex, follow",
			ogUrl: shareableViewUrl,
			ogType: "article",
			ogImage,
			ogImageAlt,
			twitterImage,
			structuredData: input.readerNotice === undefined ? [structuredData] : [],
		},
		styles: `${VIEW_STYLES}\n${CONFIRM_POPOVER_STYLES}\n${SHARE_DIALOG_STYLES}`,
		bodyClass: `page-view ${DISTRACTION_FREE_BODY_CLASS}`,
		clickSurface: CLICK_SURFACES.readerPublic,
		followsSystemTheme: true,
		content: { html: content },
		scripts: readerScripts(
			SHARE_DIALOG_SCRIPT +
			REPORT_ARTICLE_SCRIPT +
			CRAWL_ESTIMATE_SCRIPT +
			SAVE_TIP_SCRIPT +
			TABLE_OF_CONTENTS_SCRIPT +
			READER_TOP_SCRIPT +
			RAIL_SCROLL_SCRIPT +
			(localHighlights === undefined ? "" : VIEW_HIGHLIGHTS_SCRIPTS),
		),
	};
}
