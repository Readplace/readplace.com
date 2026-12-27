import type { ReaderSectionInput } from "../../shared/article-body/reader-slot/section-pages";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readerScripts } from "../../shared/reader-nav-script";
import type { ArticleBody, ArticleStatus, HighlightId, ReadingPlace, SavedArticle } from "@packages/domain/article";
import { nextReadDismissalOf } from "@packages/domain/article";
import type { ReaderFailedVariant } from "@packages/article-state-types";
import type { ArticleCrawl } from "@packages/provider-contracts/article-crawl";
import { pickExcerpt, truncateForSeo } from "../../../providers/article-summary/article-summary.helpers";
import type { GeneratedSummary } from "@packages/provider-contracts/article-summary";
import { contentStateOf } from "../readlist/readlist-card/content-state";
import type {
	PastReads,
	RelatedArticles,
} from "@packages/provider-contracts/related-articles";
import type { ReadlistRef, ReadlistSlug } from "@packages/domain/readlist";
import type { TextSize } from "@packages/domain/user";
import { currentReaderLocale, readerTranslator } from "@packages/translations/reader-locale";
import { hutchReader } from "@packages/translations/hutch-reader";
import { render, renderIllustration, toRelativeOrDate, withInternalTracking } from "@packages/web-shell";
import type { PageBody } from "@packages/web-shell";

import { renderArticleBody, renderArticleRail } from "../../shared/article-body/article-body.component";
import { bookPanelFor } from "../../shared/article-body/book-panel/book-panel.component";
import {
	highlightsRailRowsFromStates,
	storedHighlightsRailRows,
	renderHighlightsRail,
} from "../../shared/article-body/highlights-rail/highlights-rail.component";
import type { HighlightFormScope } from "../../shared/article-body/highlights/highlight-note-dialog.component";
import { renderHighlightCopyStatus } from "../../shared/article-body/highlights-rail/highlight-copy-status.component";
import {
	HIGHLIGHT_TOOLBAR_SCRIPT,
	type HighlightRefusal,
	renderHighlightToolbar,
} from "../../shared/article-body/highlights/highlight-toolbar.component";
import type { ReaderHighlights } from "../../shared/article-body/reader-slot/mark-highlights";
import type { ReaderProvenance } from "../../shared/article-body/article-header/provenance-label";
import {
	type MarkReadAction,
	READLIST_PICKER_SCRIPT,
	type ReaderSharing,
	type RenderReaderActions,
} from "../../shared/article-body/reader-actions/reader-actions.component";
import type { ReaderReadlistFiling } from "../readlist/reader-readlist-filing";
import {
	type ArticleDeletion,
	renderDeletionDecisions,
	renderDeleteMenuItems,
} from "../readlist/readlist-card/delete-confirm.component";
import {
	type MarkStatusConfirmViewModel,
	markStatusConfirmPopoverId,
	renderMarkStatusConfirm,
} from "../readlist/mark-status-confirm.component";
import type { ArticleHistoryRemoval } from "../../shared/article-body/article-history/article-history.component";
import type { ArticleVersion, CapturePollUrls } from "../../shared/article-reader/article-reader.types";
import { CRAWL_ESTIMATE_SCRIPT } from "../../shared/crawl-estimate/crawl-estimate.component";
import { CAPTURE_FAILED_RELAY_SCRIPT } from "../../shared/article-body/reader-slot/reader-slot.component";
import { readerPresentationFor } from "../../shared/article-body/reader-slot/reader-presentation";
import { SUMMARY_TOGGLE_SCRIPT } from "../../shared/article-body/summary-slot/summary-slot.component";
import {
	TABLE_OF_CONTENTS_SCRIPT,
	isTableOfContentsVisible,
} from "../../shared/article-body/table-of-contents/table-of-contents.component";
import { renderDownloadGuideDialog } from "../../shared/download-guide/download-guide.component";
import type { EpubDownloadGuide } from "../../shared/epub/epub-download-guide";
import type { SendEpubActions } from "../../shared/epub/send-epub-actions.component";
import { railLandmarkFor } from "../../shared/reading-layout/rail-landmark";
import { RAIL_SCROLL_SCRIPT } from "../../shared/reading-layout/rail-scroll-script";
import { READER_OPEN_SCRIPT } from "../../shared/reader-open/reader-open-script";
import { renderLockedNextRead, renderNextRead } from "../../shared/next-read/next-read.component";
import {
	type PastReadsSectionInput,
	hasVisiblePastReads,
	renderPastReadsSection,
} from "../../shared/past-reads/past-reads.component";
import { type IssueLinksSectionInput, renderIssueLinksSection } from "../../shared/issue-links/issue-links.component";
import {
	SHARE_DIALOG_POPOVER_ID,
	SHARE_DIALOG_SCRIPT,
	type ShareCampaign,
	type ShareInput,
	renderShareDialog,
	renderShareFallbacks,
	renderSharePanelsOob,
} from "../../shared/share-dialog/share-dialog.component";
import { READING_PLACE_SCRIPT, renderReadingPlace } from "../../shared/article-body/reading-place/reading-place.component";
import { TEXT_SIZE_SCRIPT, renderTextSizeRow } from "../../shared/article-body/reader-actions/text-size-row.component";
import { renderReadlistCreate } from "../readlist/readlist-create.component";
import { READLIST_CLIENT_SCRIPT } from "../readlist/readlist-name-form.component";
import { renderFilingToast } from "../readlist/readlist-mutation-fragments";
import { viewPathFor } from "../view/view-path";
import {
	type ExitConfirmScopes,
	READER_EXIT_CONFIRM_SCRIPT,
	renderExitConfirm,
} from "./reader-exit-confirm.component";
import {
	SHARING_OFF_POPOVER_ID,
	renderSharingOffDialog,
	renderSharingOffNote,
} from "./sharing-off-dialog.component";
import { READER_TOP_SCRIPT } from "./reader-top-script";
import { type ArticleSharing, articleSharingFor } from "./article-sharing";
import type { HighlightShareInput } from "../../shared/article-body/highlight-popover/highlight-popover.component";
import { readerMainClass } from "./reader-main-class.component";
import { READER_STYLES } from "./reader.styles";
import type { EnclosureRead } from "@packages/domain/article";
import { displayableTime } from "../../shared/displayable-time";
import { PLAYER_SCRIPT, renderPlayer } from "../../shared/player/player.component";
import {
	REPORT_ARTICLE_SCRIPT,
} from "../../shared/report-article/report-article-dialog.component";
import { isReaderViewReady } from "../../shared/article-state/is-reader-view-ready";

const { t } = readerTranslator(hutchReader);

const READER_SHARE_CAMPAIGN: ShareCampaign = "reader-internal";

const READER_TEMPLATE = readFileSync(join(__dirname, "reader.template.html"), "utf-8");

/**
 * Both the initial SSR <title> and the OOB <title> swap emitted by reader
 * polls have to use the same format — otherwise the browser tab flickers
 * between formats every time the title settles after a crawl completes.
 * Exported so the queue route can hand it to initArticleReader.
 */
export function formatReaderDocumentTitle(articleTitle: string): string {
	return t("reader.seoTitle", { title: articleTitle });
}

function markReadPostUrl({
	articleId,
	utmContent,
}: { articleId: string; utmContent: string }): string {
	return withInternalTracking(`/queue/${articleId}/status`, { source: "reader", content: utmContent });
}

function buildExitConfirmHtml(input: {
	scopes: ExitConfirmScopes;
	isRead: boolean;
	articleId: string;
	title: string;
}): string {
	if (input.isRead) return "";
	return renderExitConfirm({
		title: input.title,
		postUrl: markReadPostUrl({ articleId: input.articleId, utmContent: "mark-read-exit" }),
		scopes: input.scopes,
	});
}

export function readerMarkStatusConfirm(input: {
	article: SavedArticle;
	readlists: readonly ReadlistRef[];
}): MarkStatusConfirmViewModel {
	const articleId = input.article.id.value;
	return {
		articleId,
		popoverId: markStatusConfirmPopoverId(articleId),
		url: `/queue/${articleId}/status`,
		status: input.article.status === "read" ? "unread" : "read",
		readlists: input.readlists,
	};
}

export interface ReaderPageHighlights extends ReaderHighlights {
	scope: HighlightFormScope | undefined;
	openNote: HighlightId | undefined;
	copiedUrl: string;
}

function readerShareInput(input: {
	title: string;
	originalUrl: string;
	sharing: Exclude<ArticleSharing, { kind: "quote-only" }>;
}): ShareInput {
	return {
		title: input.title,
		campaign: READER_SHARE_CAMPAIGN,
		originalUrl: input.originalUrl,
		readerViewUrl: input.sharing.kind === "view" ? input.sharing.url : undefined,
	};
}

const READER_SHARE_PANELS = ["dialog", "toolbar", "menu"] as const;

type ShareState = { content: ArticleBody | undefined; crawl: ArticleCrawl | undefined };

function readerArticleSharing(input: {
	article: Pick<SavedArticle, "url" | "destinationUrl" | "bookmark">;
	appOrigin: string;
	state: ShareState;
}): ArticleSharing {
	if (input.article.bookmark !== undefined) return { kind: "quote-only", reason: "bookmark" };
	return articleSharingFor({
		articleUrl: input.article.url,
		originalUrl: input.article.destinationUrl,
		appOrigin: input.appOrigin,
		readerViewShareable: isReaderViewReady(input.state),
	});
}

export function renderReaderShareUpgradeOob(input: {
	article: Pick<SavedArticle, "url" | "destinationUrl" | "metadata">;
	appOrigin: string;
	state: ShareState;
}): string {
	const sharing = readerArticleSharing(input);
	if (sharing.kind !== "view") return "";
	return renderSharePanelsOob(
		readerShareInput({ title: input.article.metadata.title, originalUrl: input.article.destinationUrl, sharing }),
		READER_SHARE_PANELS,
	);
}

export function readerHighlightShareFor(input: {
	article: Pick<SavedArticle, "url" | "destinationUrl" | "metadata">;
	appOrigin: string;
	state: ShareState;
}): HighlightShareInput {
	return {
		title: input.article.metadata.title,
		sharing: readerArticleSharing(input),
		campaign: READER_SHARE_CAMPAIGN,
	};
}

function readerSharingFor(input: {
	articleUrl: string;
	originalUrl: string;
	title: string;
	appOrigin: string;
	sharing: ArticleSharing;
	epubDownloadHref: string | undefined;
	epubDownloadGuide: EpubDownloadGuide | undefined;
	epubSend: SendEpubActions | undefined;
}): { reportViewUrl: string | undefined; sharing: ReaderSharing; shareDialogHtml: string } {
	const sharing = input.sharing;
	if (sharing.kind !== "quote-only") {
		const share = readerShareInput({ title: input.title, originalUrl: input.originalUrl, sharing });
		return {
			reportViewUrl: `${input.appOrigin}${viewPathFor(input.articleUrl)}`,
			sharing: {
				share: { popoverId: SHARE_DIALOG_POPOVER_ID, fallbackHtml: renderShareFallbacks(share) },
				epubDownloadHref: input.epubDownloadHref,
				epubDownloadGuide: input.epubDownloadGuide,
				epubSend: input.epubSend,
			},
			shareDialogHtml: renderShareDialog(share),
		};
	}
	const off = { popoverId: SHARING_OFF_POPOVER_ID, fallbackHtml: renderSharingOffNote(sharing.reason) };
	return {
		reportViewUrl: undefined,
		sharing:
			sharing.reason === "email-issue"
				? { withheld: off }
				: {
						shareWithheld: off,
						epubDownloadHref: input.epubDownloadHref,
						epubDownloadGuide: input.epubDownloadGuide,
						epubSend: input.epubSend,
					},
		shareDialogHtml: renderSharingOffDialog(sharing.reason),
	};
}

export function ReaderPage(
	article: SavedArticle,
	options: {
		appOrigin: string;
		content: ArticleBody | undefined;
		readerSection: ReaderSectionInput;
		offersFeedLinks: boolean;
		summary?: GeneratedSummary;
		summaryPollUrl?: string;
		crawl?: ArticleCrawl;
		readerPollUrl?: string;
		capturePollUrls?: CapturePollUrls;
		related?: RelatedArticles;
		relatedPollUrl?: string;
		previouslyRead?: PastReads;
		previouslyReadPollUrl?: string;
		previouslyReadComputeUrl?: string;
		nextReadLocks?: readonly string[];
		readerPathForReadlist: (
			articleId: string,
			readlist?: ReadlistSlug,
		) => string;
		currentPath: string;
		now: Date;
		extensionInstallUrl?: string;
		backLink: { topHref: string; label: string };
		renderActions: RenderReaderActions;
		readlistFiling: ReaderReadlistFiling;
		crawlVersions?: ArticleVersion[];
		articleHistoryRemoval?: ArticleHistoryRemoval;
		offlineCopyRow?: boolean;
		highlights: ReaderPageHighlights;
		highlightRefusal?: HighlightRefusal;
		exitConfirmScopes: ExitConfirmScopes;
		readerPathFor: (articleId: string) => string;
		markStatusConfirmReadlists?: readonly ReadlistRef[];
		readerNotice?: ReaderFailedVariant;
		epubDownloadHref?: string;
		epubDownloadGuide?: EpubDownloadGuide;
		epubSend?: SendEpubActions;
		sendNoticeHtml?: string;
		provenance: ReaderProvenance | undefined;
		issueLinks?: IssueLinksSectionInput;
		deletion: ArticleDeletion;
		enclosure: EnclosureRead;
		offersListen?: boolean;
		textSize: TextSize | undefined;
		textSizeAction: string;
		readingPlace: ReadingPlace | undefined;
		readingPlaceAction: string;
	},
): PageBody {
	const articleId = article.id.value;
	const isRead = article.status === "read";
	const markReadLabel = isRead ? t("reader.markRead.unread") : t("reader.markRead.read");
	const markReadIcon = isRead ? "inbox" : "check";
	const markReadStatus: ArticleStatus = isRead ? "unread" : "read";
	const markStatusConfirm =
		options.markStatusConfirmReadlists === undefined
			? undefined
			: readerMarkStatusConfirm({ article, readlists: options.markStatusConfirmReadlists });
	const markReadActions: MarkReadAction[] = [
		{
			position: "top",
			postUrl: markReadPostUrl({ articleId, utmContent: isRead ? "mark-unread-top" : "mark-read-top" }),
			label: markReadLabel,
			iconName: markReadIcon,
			testAction: `mark-${markReadStatus}`,
			fields: [{ name: "status", value: markReadStatus }],
			...(markStatusConfirm === undefined
				? {}
				: { confirmPopoverId: markStatusConfirm.popoverId }),
		},
	];
	const shareState = { content: options.content, crawl: options.crawl };
	const { reportViewUrl, sharing, shareDialogHtml } = readerSharingFor({
		articleUrl: article.url,
		originalUrl: article.destinationUrl,
		title: article.metadata.title,
		appOrigin: options.appOrigin,
		sharing: readerArticleSharing({ article, appOrigin: options.appOrigin, state: shareState }),
		epubDownloadHref: options.epubDownloadHref,
		epubDownloadGuide: options.epubDownloadGuide,
		epubSend: options.epubSend,
	});
	const picker = options.readlistFiling.picker;
	const bookPanel = bookPanelFor({
		wordCount: article.metadata.wordCount,
		reportOffered: reportViewUrl !== undefined,
	});
	const actions = options.renderActions({
		actionBtns: {
			backLink: options.backLink,
			markReadActions,
			readlistPicker: picker,
			...sharing,
			menu: {
				listen: options.offersListen ? { articleId } : undefined,
				textSizeHtml: renderTextSizeRow({ action: options.textSizeAction, selected: options.textSize ?? "default" }),
				deleteItemsHtml: renderDeleteMenuItems(options.deletion),
			},
			bookPanel,
		},
	});
	const pastReadsInput: PastReadsSectionInput = {
		pastReads: options.previouslyRead,
		sourceArticleId: articleId,
		now: options.now,
		readerPathForReadlist: options.readerPathForReadlist,
	};
	const { html: articleBodyHtml, states: highlightStates, page } = renderArticleBody({
		highlights: {
			...options.highlights,
			share: readerHighlightShareFor({ article, appOrigin: options.appOrigin, state: shareState }),
		},
		readerSection: options.readerSection,
		presentation: readerPresentationFor(article.url),
		offersFeedLinks: options.offersFeedLinks,
		now: options.now,
		title: article.metadata.title,
		siteName: article.metadata.siteName,
		readTime: displayableTime({ article, enclosure: options.enclosure }),
		url: article.destinationUrl,
		articleId,
		provenance: options.provenance,
		saved: toRelativeOrDate({ iso: article.savedAt.toISOString(), now: options.now, locale: currentReaderLocale() }),
		publishedOn: article.metadata.publishedOn,
		factsDisclosureFor: article.url,
		readlistTags: options.readlistFiling.tags,
		content: options.content,
		crawl: options.crawl,
		ocrPagesHold: article.ocrPagesHold,
		bookmarkPending: article.bookmark?.status === "pending",
		readerPollUrl: options.readerPollUrl,
		capturePollUrls: options.capturePollUrls,
		summary: options.summary,
		summaryPollUrl: options.summaryPollUrl,
		summaryToggleUrl: `/queue/${articleId}/summary-toggle`,
		appOrigin: options.appOrigin,
		topActionsHtml: actions.top.to("text/html").body + (options.sendNoticeHtml ?? ""),
		extensionInstallUrl: options.extensionInstallUrl,
		readerNotice: options.readerNotice,
		issueLinksHtml: renderIssueLinksSection(options.issueLinks),
		report:
			reportViewUrl === undefined
				? undefined
				: { viewUrl: reportViewUrl, title: article.metadata.title, surface: "reader", asksForEmail: false },
		previouslyReadHtml: renderPastReadsSection({
			...pastReadsInput,
			placement: { kind: "inline", oob: false, computeUrl: options.previouslyReadComputeUrl },
		}),
	});
	const highlights = options.highlights;
	const openNote = highlights.rows.some((row) => row.highlightId === highlights.openNote)
		? highlights.openNote
		: undefined;
	const highlightsRail = renderHighlightsRail({
		rows:
			highlightStates.length === 0
				? storedHighlightsRailRows(highlights)
				: highlightsRailRowsFromStates(highlightStates),
		scope: highlights.scope,
		openNote,
		oob: false,
	});
	const articleHtml = articleBodyHtml + renderReadingPlace({ action: options.readingPlaceAction, place: options.readingPlace });
	const innerContent =
		highlights.scope === undefined
			? articleHtml
			: articleHtml +
				renderHighlightToolbar({
					scope: highlights.scope,
					rowNoteOpen: openNote !== undefined,
					section: options.readerSection.requested,
					refusal: options.highlightRefusal,
				});
	const railLandmark = railLandmarkFor({
		hasCard:
			highlightsRail.hasRows ||
			(options.crawlVersions ?? []).length > 0 ||
			hasVisiblePastReads(pastReadsInput) ||
			isTableOfContentsVisible({
				crawl: options.crawl,
				content: options.content,
				notice: options.readerNotice,
			}),
	});
	const railHtml = renderArticleRail({
		page,
		readerPath: options.readerSection.readerPath,
		title: article.metadata.title,
		crawlVersions: options.crawlVersions,
		articleHistoryRemoval: options.articleHistoryRemoval,
		offlineCopyRow: options.offlineCopyRow,
		highlightsHtml: highlightsRail.html,
		previouslyReadHtml: renderPastReadsSection({
			...pastReadsInput,
			placement: {
				kind: "rail",
				pollUrl: options.previouslyReadPollUrl,
				computeUrl: options.previouslyReadComputeUrl,
			},
		}),
	});
	const downloadGuideHtml =
		sharing.epubDownloadGuide === undefined ? "" : renderDownloadGuideDialog(sharing.epubDownloadGuide);
	const readlistCreateHtml =
		picker?.create === undefined
			? ""
			: renderReadlistCreate({
					popoverId: picker.create.popoverId,
					key: "readlist-create",
					action: picker.create.createUrl,
					hiddenFields: [{ name: "returnTo", value: picker.returnTo }],
				});
	const filingToast = options.readlistFiling.toast;
	const statusToastHtml = filingToast === undefined ? "" : renderFilingToast(filingToast);
	const nextRead = options.nextReadLocks !== undefined ? renderLockedNextRead({ locks: options.nextReadLocks }) : renderNextRead({
		related: options.related
			? {
					articles: options.related,
					sourceArticleId: articleId,
					now: options.now,
					dismissal: nextReadDismissalOf(article),
				}
			: undefined,
		pollUrl: options.relatedPollUrl,
		returnTo: options.currentPath,
		readerPathFor: options.readerPathFor,
	});
	const exitConfirmHtml = buildExitConfirmHtml({
		scopes: options.exitConfirmScopes,
		isRead,
		articleId,
		title: article.metadata.title,
	});
	const markStatusConfirmHtml =
		markStatusConfirm === undefined
			? ""
			: renderMarkStatusConfirm({ confirm: markStatusConfirm, source: "reader" });
	const deleteConfirmHtml = renderDeletionDecisions({
		deletion: options.deletion,
		title: article.metadata.title,
		illustrationHtml: renderIllustration("trash-can"),
	});
	const content = render(READER_TEMPLATE, {
		mainClass: readerMainClass(options.textSize),
		contentState: contentStateOf({ url: article.url, bookmark: article.bookmark, crawl: options.crawl, summary: options.summary }),
		playerHtml: renderPlayer({ articleId, enclosure: options.enclosure }),
		innerContent,
		railLandmark,
		railHtml,
		bookPanel,
		nextRead,
		exitConfirmHtml,
		markStatusConfirmHtml,
		deleteConfirmHtml,
		shareDialogHtml,
		downloadGuideHtml,
		readlistCreateHtml,
		statusToastHtml,
		highlightCopyStatusHtml: renderHighlightCopyStatus({ copiedUrl: highlights.copiedUrl }),
	});

	return {
		seo: {
			title: formatReaderDocumentTitle(article.metadata.title),
			description: truncateForSeo(pickExcerpt(options.summary, article.metadata.excerpt).text),
			canonicalUrl: `/queue/${articleId}/view`,
			robots: "noindex, nofollow",
		},
		styles: READER_STYLES,
		bodyClass: actions.bodyClass,
		content: { html: content },
		scripts: readerScripts(
			SHARE_DIALOG_SCRIPT +
			SUMMARY_TOGGLE_SCRIPT +
			REPORT_ARTICLE_SCRIPT +
			CAPTURE_FAILED_RELAY_SCRIPT +
			CRAWL_ESTIMATE_SCRIPT +
			READLIST_PICKER_SCRIPT +
			TEXT_SIZE_SCRIPT +
			READLIST_CLIENT_SCRIPT +
			READER_EXIT_CONFIRM_SCRIPT +
			(options.enclosure.kind === "absent" ? "" : PLAYER_SCRIPT) +
			READER_OPEN_SCRIPT +
			RAIL_SCROLL_SCRIPT +
			READER_TOP_SCRIPT +
			TABLE_OF_CONTENTS_SCRIPT +
			READING_PLACE_SCRIPT +
			HIGHLIGHT_TOOLBAR_SCRIPT,
		),
	};
}
