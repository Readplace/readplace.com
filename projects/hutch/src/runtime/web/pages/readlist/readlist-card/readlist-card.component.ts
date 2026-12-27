import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, renderInFlightDots, withInternalTracking } from "@packages/web-shell";
import type { SearchMatchPiece } from "@packages/domain/article";
import type { DeviceClass } from "@packages/web-analytics";

import {
	type ProvenanceLabel,
	provenanceTitle,
} from "../../../shared/article-body/article-header/provenance-label";
import type { ArticleAction, ReadlistArticleViewModel } from "../readlist.viewmodel";
import { renderSourceEmailPanel } from "../../../shared/source-email-panel/source-email-panel.component";
import { renderCrawlEstimate } from "../../../shared/crawl-estimate/crawl-estimate.component";
import { articleMenuToggleId, articleTitleId, renderDeleteMenuItems } from "./delete-confirm.component";
import { renderMoveMenuItems } from "./move-dialog.component";
import { staleNoticeHtml } from "./stale-notice";

const TEMPLATE = readFileSync(join(__dirname, "readlist-card.template.html"), "utf-8");

interface DesignCardAction extends ArticleAction {
	fallbackClass: string;
	disabled: boolean;
	loaderHtml: string;
	buttonId: string;
}

interface DesignCardTrigger {
	popoverId: string;
	title: string;
	text: string;
	testAction: string;
}

export interface ReadlistCardDisplayModel extends ReadlistArticleViewModel {
	suggestionHiddenClass: string;
	titleLinkUrl: string;
	excerptLinkUrl: string;
	excerptPieces: readonly SearchMatchPiece[];
	excerptClampClass: string;
	isFirst: boolean;
	cardStatus: "pending" | "terminal";
	processingHiddenClass: string;
	crawlEstimateHtml: string;
	metaHiddenClass: string;
	urlEmptyClass: string;
	readTimeLabel: string;
	readTimeEmptyClass: string;
	viaLabel: string;
	viaTitle: string;
	viaSender: ProvenanceLabel["sender"];
	viaEmailUrl: string | undefined;
	viaPanelHtml: string;
	viaPopoverId: string;
	viaEmptyClass: string;
	viaFallbackClass: string;
	statusActions: DesignCardAction[];
	statusTriggers: DesignCardTrigger[];
	moveMenuHtml: string;
	deleteMenuHtml: string;
	titleId: string;
	menuToggleId: string;
	uploadAgainUrl: string;
	staleNoticeHtml: string;
}

const STATUS_LOADER_HTML = renderInFlightDots("readlist-article__action-btn-loader in-flight-dots");

function toDesignAction(
	action: ArticleAction,
	options: { isProcessing: boolean; articleId: string },
): DesignCardAction {
	const isConfirmed = action.confirmPopoverId !== undefined;
	return {
		...action,
		url: withInternalTracking(action.url, {
			source: "queue-card",
			content: action.testAction,
		}),
		testAction: isConfirmed ? `${action.testAction}-fallback` : action.testAction,
		fallbackClass: isConfirmed ? " readlist-article__fallback" : "",
		disabled: options.isProcessing,
		loaderHtml: STATUS_LOADER_HTML,
		buttonId: `readlist-status-${options.articleId}`,
	};
}

type SourceEmailDisplay = Pick<ReadlistCardDisplayModel, "viaEmailUrl" | "viaPanelHtml">;

type ViaDisplay = SourceEmailDisplay &
	Pick<ReadlistCardDisplayModel, "viaLabel" | "viaTitle" | "viaSender" | "viaPopoverId" | "viaEmptyClass" | "viaFallbackClass">;

function toSourceEmailDisplay(input: { id: string; sourceEmail: ProvenanceLabel["sourceEmail"] }): SourceEmailDisplay {
	const { id, sourceEmail } = input;
	if (sourceEmail === undefined) return { viaEmailUrl: undefined, viaPanelHtml: "" };
	const openUrl = withInternalTracking(sourceEmail.href, { source: "queue-card", content: "open-source-email" });
	return { viaEmailUrl: openUrl, viaPanelHtml: renderSourceEmailPanel({ id, sourceEmail, openUrl }) };
}

function toViaDisplay(article: { id: string; via?: ProvenanceLabel }): ViaDisplay {
	const viaPopoverId = `readlist-via-${article.id}`;
	if (article.via === undefined) {
		return {
			viaLabel: "",
			viaTitle: "",
			viaSender: undefined,
			...toSourceEmailDisplay({ id: viaPopoverId, sourceEmail: undefined }),
			viaPopoverId,
			viaEmptyClass: " readlist-article__via--empty",
			viaFallbackClass: "",
		};
	}
	return {
		viaLabel: article.via.label,
		viaTitle: provenanceTitle(article.via),
		viaSender: article.via.sender,
		...toSourceEmailDisplay({ id: viaPopoverId, sourceEmail: article.via.sourceEmail }),
		viaPopoverId,
		viaEmptyClass: "",
		viaFallbackClass: article.via.sender === undefined ? "" : " sender-popover__fallback",
	};
}

function toTrigger(action: ArticleAction): DesignCardTrigger[] {
	if (action.confirmPopoverId === undefined) return [];
	return [
		{
			popoverId: action.confirmPopoverId,
			title: action.title,
			text: action.text,
			testAction: action.testAction,
		},
	];
}

export function toReadlistCardDisplayModel(
	article: ReadlistArticleViewModel,
	options: { isFirst: boolean; deviceClass: DeviceClass },
): ReadlistCardDisplayModel {
	const isProcessing = Boolean(article.cardPollUrl);
	const openReaderLink = (content: string) =>
		withInternalTracking(article.readerHref, {
			source: "queue-card",
			content,
			term: options.deviceClass,
		});
	const toAction = (action: ArticleAction) => toDesignAction(action, { isProcessing, articleId: article.id });
	const readTimeLabel = article.kindLabel ?? article.readTime?.label ?? "";
	const excerptLine = article.matchLine ?? {
		pieces: article.excerpt ? [{ text: article.excerpt, matched: false }] : [],
		clamped: article.excerptSource === "parsed",
	};
	return {
		...article,
		suggestionHiddenClass:
			article.suggestionLabel === undefined ? " readlist-article__suggestion--hidden" : "",
		titleLinkUrl: openReaderLink("open-article-title"),
		excerptLinkUrl: openReaderLink("open-article-excerpt"),
		excerptPieces: excerptLine.pieces,
		excerptClampClass: excerptLine.clamped ? " readlist-article__excerpt--clamped" : "",
		isFirst: options.isFirst,
		cardStatus: isProcessing ? "pending" : "terminal",
		processingHiddenClass: isProcessing ? "" : " readlist-article__processing--hidden",
		crawlEstimateHtml: renderCrawlEstimate({ key: article.id, estimate: article.crawlEstimate }),
		metaHiddenClass: isProcessing ? " readlist-article__meta--hidden" : "",
		urlEmptyClass: article.siteName ? "" : " readlist-article__site--empty",
		readTimeLabel,
		readTimeEmptyClass: readTimeLabel ? "" : " readlist-article__read-time--empty",
		...toViaDisplay(article),
		statusActions: article.actions.map(toAction),
		statusTriggers: article.actions.flatMap(toTrigger),
		moveMenuHtml: article.move === undefined ? "" : renderMoveMenuItems({ move: article.move }),
		deleteMenuHtml: renderDeleteMenuItems(article.deletion),
		titleId: articleTitleId(article.id),
		menuToggleId: articleMenuToggleId(article.id),
		uploadAgainUrl: withInternalTracking("/upload", { source: "queue-card", content: "failed-card" }),
		staleNoticeHtml: article.isStalePending
			? staleNoticeHtml({
					url: article.url,
					siteName: article.siteName,
					hasOrigin: article.hasOrigin,
					kind: article.kind?.name,
				})
			: "",
	};
}

export function renderReadlistCard(displayModel: ReadlistCardDisplayModel): string {
	return render(TEMPLATE, displayModel);
}
