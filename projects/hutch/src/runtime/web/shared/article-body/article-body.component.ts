import { readFileSync } from "node:fs";
import {
	renderReportArticleDialog,
	type ReportArticleDialogInput,
} from "../report-article/report-article-dialog.component";
import { join } from "node:path";
import type { ReaderFailedVariant } from "@packages/article-state-types";
import type { OcrPagesHold } from "../ocr-pages-hold";
import type { ArticleDestinationUrl, DisplayableReadTime, SiteLabel, ArticleBody } from "@packages/domain/article";
import type { ArticleCrawl } from "@packages/provider-contracts/article-crawl";
import type { GeneratedSummary } from "@packages/provider-contracts/article-summary";
import { render } from "@packages/web-shell";
import { renderArticleHeader, type ReaderReadlistTags } from "./article-header/article-header.component";
import {
	type ArticleHistoryRemoval,
	renderArticleHistory,
	renderOfflineCopyTemplate,
} from "./article-history/article-history.component";
import type { ArticleVersion, CapturePollUrls } from "../article-reader/article-reader.types";
import type { ReaderProvenance } from "./article-header/provenance-label";
import type { LocalTime } from "@packages/web-shell/local-time.format";
import { renderReaderSlot } from "./reader-slot/reader-slot.component";
import { renderSummarySlot } from "./summary-slot/summary-slot.component";
import { renderTableOfContents } from "./table-of-contents/table-of-contents.component";
import type { ReaderHighlightState } from "./reader-slot/mark-highlights";
import type { ScopedReaderHighlights } from "./reader-slot/reader-ready.component";
import type { ReaderSectionInput } from "./reader-slot/section-pages";
import type { ReaderPresentation } from "./reader-slot/reader-presentation";

const ARTICLE_BODY_TEMPLATE = readFileSync(
	join(__dirname, "article-body.template.html"),
	"utf-8",
);

const ARTICLE_RAIL_TEMPLATE = readFileSync(
	join(__dirname, "article-rail.template.html"),
	"utf-8",
);

export interface ArticleBodyInput {
	title: string;
	siteName: SiteLabel;
	readTime: DisplayableReadTime | undefined;
	url: ArticleDestinationUrl;
	articleId: string | undefined;
	content?: ArticleBody;
	crawl?: ArticleCrawl;
	readerPollUrl?: string;
	bookmarkPending?: boolean;
	capturePollUrls?: CapturePollUrls;
	summary?: GeneratedSummary;
	summaryPollUrl?: string;
	/** Tracking URL forwarded to the ready TL;DR `<details>`. Present only on the
	 * internal reader, where summary open/close is recorded; omitted elsewhere. */
	summaryToggleUrl?: string;
	topActionsHtml: string;
	now: Date;
	extensionInstallUrl?: string;
	appOrigin: string;
	/** Where the owner's save came from. Per-user, so only the owner reader
	 * passes it; the public `/view` and the admin recrawl omit it. */
	provenance?: ReaderProvenance;
	saved: LocalTime | undefined;
	publishedOn: string | undefined;
	factsDisclosureFor: string | undefined;
	readlistTags?: ReaderReadlistTags;
	readerNotice?: ReaderFailedVariant;
	ocrPagesHold?: OcrPagesHold;
	issueLinksHtml?: string;
	previouslyReadHtml?: string;
	report?: ReportArticleDialogInput;
	readerSection: ReaderSectionInput;
	presentation: ReaderPresentation;
	highlights?: ScopedReaderHighlights;
}

interface RenderedArticleBody {
	html: string;
	states: readonly ReaderHighlightState[];
}

export interface ArticleRailInput {
	title: string;
	url: ArticleDestinationUrl;
	readerSection: ReaderSectionInput;
	crawl: ArticleCrawl | undefined;
	content: ArticleBody | undefined;
	readerNotice: ReaderFailedVariant | undefined;
	appOrigin: string;
	crawlVersions?: ArticleVersion[];
	/** Owner-only removal controls. Present only on the
	 * authenticated owner reader; omitted on the public `/view` and iOS renders. */
	articleHistoryRemoval?: ArticleHistoryRemoval;
	offlineCopyRow?: boolean;
	/** Pre-rendered "Previously read on this topic" section. Owner-reader only —
	 * the public `/view` and the admin recrawl leave it unset, so reading history
	 * never appears there. */
	previouslyReadHtml?: string;
	highlightsHtml?: string;
}

export function renderArticleRail(input: ArticleRailInput): string {
	return render(ARTICLE_RAIL_TEMPLATE, {
		highlightsHtml: input.highlightsHtml ?? "",
		tableOfContentsHtml: renderTableOfContents({
			crawl: input.crawl,
			content: input.content,
			notice: input.readerNotice,
			appOrigin: input.appOrigin,
			title: input.title,
			url: input.url,
			readerSection: input.readerSection,
			oob: false,
		}),
		articleHistoryHtml: renderArticleHistory({
			versions: input.crawlVersions ?? [],
			removal: input.articleHistoryRemoval,
		}),
		offlineCopyTemplateHtml: input.offlineCopyRow ? renderOfflineCopyTemplate() : "",
		previouslyReadHtml: input.previouslyReadHtml ?? "",
	}).trim();
}

export function renderArticleBody(input: ArticleBodyInput): RenderedArticleBody {
	const readerRegions = renderReaderSlot({
		crawl: input.crawl,
		content: input.content,
		url: input.url,
		articleId: input.articleId,
		readerPollUrl: input.readerPollUrl,
		bookmarkPending: input.bookmarkPending,
		capturePollUrls: input.capturePollUrls,
		extensionInstallUrl: input.extensionInstallUrl,
		notice: input.readerNotice,
		ocrPagesHold: input.ocrPagesHold,
		appOrigin: input.appOrigin,
		noticeOob: false,
		now: input.now,
		readerSection: input.readerSection,
		presentation: input.presentation,
		highlights: input.highlights,
	});

	const summarySlotHtml = renderSummarySlot({
		crawl: input.crawl,
		summary: input.summary,
		summaryPollUrl: input.summaryPollUrl,
		summaryToggleUrl: input.summaryToggleUrl,
		content: input.content,
	});

	const headerHtml = renderArticleHeader({
		title: input.title,
		siteName: input.siteName,
		readTime: input.readTime,
		url: input.url,
		provenance: input.provenance,
		readlistTags: input.readlistTags,
		saved: input.saved,
		publishedOn: input.publishedOn,
		factsDisclosureFor: input.factsDisclosureFor,
	});

	const html = render(ARTICLE_BODY_TEMPLATE, {
		topActionsHtml: input.topActionsHtml,
		headerHtml,
		readerSlotHtml: readerRegions.slot,
		readerNoticeHtml: readerRegions.notice,
		summarySlotHtml,
		previouslyReadHtml: input.previouslyReadHtml ?? "",
		issueLinksHtml: input.issueLinksHtml ?? "",
		reportDialogHtml: input.report === undefined ? undefined : renderReportArticleDialog(input.report),
	});
	return { html, states: readerRegions.states };
}
