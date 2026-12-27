import { isNativeSurface, surfaceQuery, surfaceOf } from "@packages/web-shell";
import { HAND_PICKED_SCOPE } from "./built-in-readlists";
import { renderSendEpubNotice, sendEpubRequestState } from "../../shared/epub/send-epub-actions.component";

import { generatedContentOf } from "../../generated-content-of";
import assert from "node:assert";
import type { Request, Response, Router } from "express";
import express from "express";
import {
	parseEmailIssueArticleUrl,
} from "@packages/domain/inbox";
import type {
	ResolveReaderProvenance,
} from "../../shared/article-body/article-header/resolve-reader-provenance";
import type { UserId } from "@packages/domain/user";
import { appClientOf, } from "../../shared/save-client";
import { FILED_READLIST_PARAM } from "../../shared/filing-flash";
import { OPEN_NOTE_PARAM } from "../../shared/open-note-flash";
import { calculateReadTime, hostStubMetadata, offersEpubDownload, } from "@packages/domain/article";
import { ABSENT_ENCLOSURE, HighlightIdSchema, ReaderArticleHashIdSchema, mayReadItem, ownedEnclosure, viewerFor } from "@packages/domain/article";
import { MediaImageFileSchema, PrivateItemUrlSchema, uploadIdOfPrivateItemUrl } from "@packages/media-contracts";
import { readerContentUnavailable, readerNoticeOf, transcriptNoticeOf } from "../../shared/article-reader/reader-view";
import type {
	PastReads,
	RelatedArticles,
} from "@packages/provider-contracts/related-articles";
import { Base, ChromelessPage } from "../../base.component";
import {
	FETCH_CHANGELOG_BANNER_IN_BROWSER,
	NotFoundPage,
	requireCspNonce,
	sendComponent,
	withInternalTracking,
} from "@packages/web-shell";
import type { Component, CspNonce } from "@packages/web-shell";
import { noindexMiddleware } from "../../middleware/noindex.middleware";
import { RedirectComponent, type Redirect } from "../../redirect.component";
import { FreshForComponent } from "../../conditional-get";
import { initReaderPermalink } from "./reader-permalink";
import { renderDailySaveNotice, takeDailySaveNotice } from "./daily-save-notice";
import { initOwnerArticleMarkdown, isDeliberateReaderRequest } from "./reader-markdown";
import { initOwnerArticleEpub } from "./reader-epub";
import type { BuildArticleEpub } from "../../shared/epub/article-epub";
import {
	parseReadlistUrl,
	READLIST_PATH,
	readlistReturnQuery,
} from "./readlist.url";
import { pickGestureFields } from "./pick-gesture";
import { type ArticleDeletion, buildArticleDeletion } from "./readlist-card/delete-confirm.component";
import type { ReadlistSlug } from "@packages/domain/readlist";
import type {
	ReaderReadlistFiling,
} from "./reader-readlist-filing";
import { computeArticleContentVersion, withHighlightsVersion, withIssueLinksVersion } from "../../shared/article-content-version";
import { appSectionAddress, opensOnSmallSection } from "./book-section-rule";
import { viewBackLink } from "./reader-skeleton/reader-skeleton.component";
import type { PageBody } from "@packages/web-shell";
import { ReaderPage, type ReaderPageHighlights } from "../reader/reader.component";
import { hasPaidFeatures } from "@packages/subscription-access";
import { isPrefetchRequest } from "../../shared/prefetch-request";
import { isBotUserAgent } from "@packages/web-analytics";
import { requestCanCapture } from "../../onboarding/capture-capable-request";
import { OFFLINE_READER_SCRIPT } from "../../shared/offline-reader/offline-reader-script";
import { BOOK_MINIMUM_WORDS } from "../../../providers/reader-book/reader-book";
import { renderBookContinuation } from "../../shared/article-body/reader-slot/reader-ready.component";
import { bookSectionHighlights } from "../../shared/article-body/reader-slot/section-highlights";
import { readerPresentationFor } from "../../shared/article-body/reader-slot/reader-presentation";
import { prepareReaderContent } from "../../shared/article-body/reader-slot/reader-content";
import { pageOfPlace, type ReaderSectionInput, requestedReaderSection } from "../../shared/article-body/reader-slot/section-pages";
import { ARTICLE_VERSION_HEADER, OFFLINE_REQUEST_HEADER, READER_SECTION_HEADER } from "../../shared/offline-reader/offline-cache";
import { offlineCopyRowScript } from "../../shared/article-body/article-history/offline-copy-row-script";
import type { HighlightRefusal } from "../../shared/article-body/highlights/highlight-toolbar.component";
import { offlineContentBannerScript } from "../../shared/offline-reader/offline-content-banner-script";
import {
	extensionInstallUrlIfMissing,
	canOfferExtensionInstall,
	isExtensionInstalled,
} from "../../onboarding/extension-install";
import { EXIT_CONFIRM_SCOPE } from "../reader/reader-exit-confirm.component";
import { MARKED_READ_EVENT } from "../reader/reader-exit-confirm.client";
import { LISTEN_MESSAGE_EVENT } from "../../shared/article-body/listen/reader-listen.client";
import { READER_LISTEN_SCRIPT } from "../../shared/article-body/listen/reader-listen-script";
import { appBackLink } from "../../shared/native-app-links";
import type { Highlight, ReadingPlace, SavedArticle } from "@packages/domain/article";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import type { ReadlistDependencies } from "./readlist-dependencies.types";
import { highlightActionUrl, JUMP_HIGHLIGHT_PARAM } from "./highlight-surface";
import { isAccountLocked } from "../../middleware/require-not-locked.middleware";
import { highlightFormScopeFor, initReaderHighlightOptions } from "./reader-highlight-options";
import { type ReadlistShared, joinedSurfaceQuery, relatedPollUrlFor, loadRelatedArticles, pastReadsPollUrlFor, loadPastReads, pastReadsPresentation, nextReadLocksFor, NO_PAST_READS, readerReadlistFilingFrom, readerEpubHrefFor } from "./readlist-shared";
import { ReadlistSlugsSchema } from "./readlist-slugs";
import { bookmarkReaderState } from "./bookmark-reader";

const CONTINUE_BOOK_HEADER = "X-Readplace-Continue";

const pastReadsComputeUrlFor = (params: {
	articleId: string;
	surfaceQuery: string;
}): string => {
	const surface = joinedSurfaceQuery(params.surfaceQuery);
	return `${READLIST_PATH}/${params.articleId}/topic-reads${surface === "" ? "" : `?${params.surfaceQuery}`}`;
};

/** Resolves the one way this page can reach whichever native web view is hosting
 * it, or null in an ordinary browser. Each platform's bridge is shaped by its own
 * SDK and cannot be normalised away: WKWebView takes a structured object, while an
 * Android `addJavascriptInterface` method takes a string. The iOS arm is checked
 * first and left byte-identical, so builds already on phones keep the exact call
 * they shipped against. */
const readerBridgePostFn = `
	var post = (function () {
		var handlers = window.webkit && window.webkit.messageHandlers;
		if (handlers && handlers.readplaceReader) {
			return function (message) { handlers.readplaceReader.postMessage(message); };
		}
		var androidBridge = window.ReadplaceReader;
		if (androidBridge && typeof androidBridge.postMessage === "function") {
			return function (message) { androidBridge.postMessage(JSON.stringify(message)); };
		}
		return null;
	})();
	if (!post) { return; }`;

/** Server-authored bridge for an app's in-app reader: when the reader's mark-read
 * htmx request completes, tell the host web view so the native app closes the sheet
 * and reconciles its list. Guarded on the bridge being present, so it is inert
 * in a normal browser that renders this same reader. Keeping the htmx detail here —
 * rather than injected by the app — keeps the htmx coupling on the server that owns
 * htmx; the app only registers the `readplaceReader` bridge and reacts to the
 * `markedRead` message, with no knowledge of the front-end's event shape. */
const readerMarkReadBridgeScript = (cspNonce: CspNonce) => `<script nonce="${cspNonce}">
(function () {${readerBridgePostFn}
	function hasStatusField(params) {
		if (!params) { return false; }
		if (typeof params.has === "function") { return params.has("status"); }
		if (typeof params.get === "function") { return params.get("status") != null; }
		return Object.prototype.hasOwnProperty.call(params, "status");
	}
	function isStatusChange(detail) {
		var cfg = (detail && detail.requestConfig) || {};
		var verb = (cfg.verb || "").toString().toUpperCase();
		var xhr = (detail && detail.xhr) || {};
		return verb === "POST" && hasStatusField(cfg.parameters) && xhr.status >= 200 && xhr.status < 400;
	}
	document.body.addEventListener("htmx:beforeSwap", function (event) {
		if (!isStatusChange(event.detail)) { return; }
		event.detail.shouldSwap = false;
		post({ type: "markedRead" });
	});
})();
</script>`;

const readerStatusChangedBridgeScript = (cspNonce: CspNonce) => `<script nonce="${cspNonce}">
(function () {${readerBridgePostFn}
	document.addEventListener("${MARKED_READ_EVENT}", function () {
		post({ type: "statusChanged" });
	});
})();
</script>`;

const readerListenBridgeScript = (cspNonce: CspNonce) => `<script nonce="${cspNonce}">
(function () {${readerBridgePostFn}
	document.addEventListener("${LISTEN_MESSAGE_EVENT}", function (event) {
		post(event.detail);
	});
})();
</script>`;

const readerBookPanelBridgeScript = (cspNonce: CspNonce) => `<script nonce="${cspNonce}">
(function () {${readerBridgePostFn}
	var shown = false;
	function report(open) {
		if (open === shown) { return; }
		shown = open;
		post({ type: open ? "bookPanelOpened" : "bookPanelClosed" });
	}
	document.addEventListener("toggle", function (event) {
		if (event.target.matches("[data-book-panel]")) { report(event.newState === "open"); }
	}, true);
	document.addEventListener("htmx:afterSettle", function () {
		if (shown) { report(document.querySelector("[data-book-panel]:popover-open") !== null); }
	});
	document.addEventListener("readplace-book-panel-back", function () {
		var open = Array.prototype.slice.call(document.querySelectorAll(":popover-open"));
		var above = open.filter(function (popover) { return !popover.matches("[data-book-panel]"); });
		(above.pop() || open.pop()).hidePopover();
	});
})();
</script>`;

const readerCaptureBridgeScript = (cspNonce: CspNonce) => `<script nonce="${cspNonce}">
(function () {${readerBridgePostFn}
	var offered = false;
	function offerCapture() {
		if (offered) { return; }
		if (!document.querySelector("[data-reader-capture].article-body__reader-notice-capture--offered")) { return; }
		offered = true;
		post({ type: "captureAvailable" });
	}
	function run() {
		document.documentElement.setAttribute("data-reader-capture-host", "");
		offerCapture();
		document.body.addEventListener("htmx:afterSettle", offerCapture);
	}
	document.body.addEventListener("click", function (event) {
		var target = event.target;
		var button = target && target.closest ? target.closest("[data-reader-capture]") : null;
		if (!button) { return; }
		post({ type: "captureBlocked" });
	});
	if (window.htmx) { run(); return; }
	document.body.addEventListener("htmx:load", run, { once: true });
})();
</script>`;

export type RenderOwnerReader = (
	req: Request<{ id: string }>,
	res: Response,
	options: {
		statusCode: 200 | 422;
		highlightRefusal: HighlightRefusal | undefined;
		markViewed: boolean;
	},
) => Promise<void>;


function withStatusCode(component: Component, statusCode: number): Component {
	return { to: (mediaType) => ({ ...component.to(mediaType), statusCode }) };
}

function withOfflineReading(page: PageBody, cspNonce: CspNonce): PageBody {
	assert(page.scripts, "the reader page always sets its scripts");
	return { ...page, scripts: page.scripts + OFFLINE_READER_SCRIPT + offlineCopyRowScript(cspNonce) + offlineContentBannerScript(cspNonce) };
}


function untrackedLocation(input: { href: string; appOrigin: string }): string {
	const url = new URL(input.href, input.appOrigin);
	for (const name of [...url.searchParams.keys()].filter((key) => key.startsWith("utm_"))) url.searchParams.delete(name);
	return `${url.pathname}${url.search}${url.hash}`;
}

function addressNamesTarget(req: Request): boolean {
	return req.query.note !== undefined || req.query.t !== undefined;
}

export function initReaderPageRoutes(deps: Pick<
		ReadlistDependencies,
		"findArticleUrlById" | "findArticleByUrl" | "findItemOwner" | "presignMediaImage" | "listUserSavesForUrl" | "appOrigin" | "listIssueLinks" | "findIssueLinkSaveStates" | "dualAuth" | "listReadlistDefinitions" | "getOnboardingSignals" | "now" | "findRelatedArticles" | "logError" | "findPastReads" | "resolveReaderProvenance" | "markdownBearerAuth" | "buildBannerState" | "recordEngagementActivity" | "findUserById" | "chromelessReader" | "webReader" | "resolveOwnedArticle" | "findArticleCrawlStatus" | "findGeneratedSummary" | "readBookSection" | "readArticleContent" | "requestResolutionOnView" | "requestIssueLinksOnView" | "findIssueLinkSweep" | "listArticleHighlights" | "findReadingPlace" | "readCanonicalSnapshot" | "presignEnclosure" | "findArticleById" | "getEffectiveAccess"
	> & { buildArticleEpub: BuildArticleEpub }, shared: ReadlistShared): { router: Router; renderOwnerReader: RenderOwnerReader } {
	const router = express.Router();
	const readerHighlightOptions = initReaderHighlightOptions(deps);
	const { requestReadlistContext, storeFor, reader, pollUrlBuilderFor, ownerReaderSection, readOwnerBookSection, readerPathForReadlist, readerReturnPath, epubGuideFor, issueLinksPanelFor, epubSendFor } = shared;

	const resolveReaderPermalinkIn = (readlist: ReadlistSlug) =>
		initReaderPermalink({
			readlist,
			findArticleById: storeFor(readlist).findArticleById,
			findArticleUrlById: deps.findArticleUrlById,
			findArticleByUrl: deps.findArticleByUrl,
			listUserSavesForUrl: deps.listUserSavesForUrl,
		});

	const withoutOneShotParams = (path: string): string => {
		const current = new URL(path, deps.appOrigin);
		if (!current.searchParams.has(FILED_READLIST_PARAM) && !current.searchParams.has(OPEN_NOTE_PARAM)) return path;
		current.searchParams.delete(FILED_READLIST_PARAM);
		current.searchParams.delete(OPEN_NOTE_PARAM);
		return `${current.pathname}${current.search}`;
	};

	const epubHrefFor = (req: Request, article: SavedArticle, content: string | undefined): string | undefined =>
		content === undefined || parseEmailIssueArticleUrl(article.url) !== undefined || !offersEpubDownload(article)
			? undefined
			: readerEpubHrefFor(req, { article, appClient: appClientOf(req) });

	/** Public share-able permalink. Users copy this URL from the browser
	 * address bar to share an article, so any visitor — owner, different
	 * logged-in user, or anonymous — must land somewhere useful. Owners get
	 * their personalised reader (mark-as-read button, progress). Everyone
	 * else is redirected to `/view/<original-url>`, the public route that
	 * already has full OG/Twitter/Schema.org metadata so social-media
	 * previews unfurl correctly. Declared BEFORE `router.use(deps.dualAuth)`
	 * so the auth middleware doesn't pre-empt anonymous traffic with a
	 * /login redirect.
	 *
	 * The `/queue/:id/read` URL 301-redirects to `/queue/:id/view` so
	 * existing bookmarks, share links, search-engine indexes and Siren
	 * `rel="read"` hrefs keep resolving. */
	router.get("/:id/read", noindexMiddleware, (req: Request, res: Response) => {
		const queryIndex = req.originalUrl.indexOf("?");
		const queryString = queryIndex !== -1 ? req.originalUrl.slice(queryIndex) : "";
		res.redirect(301, `${READLIST_PATH}/${req.params.id}/view${queryString}`);
	});

	const readerOwnerControlsFor = async (params: {
		userId: UserId;
		article: SavedArticle;
		returnTo: string;
		filed: readonly ReadlistSlug[];
	}): Promise<{ readlistFiling: ReaderReadlistFiling; deleteAcknowledged: boolean }> => {
		const [definitions, saves, signals] = await Promise.all([
			deps.listReadlistDefinitions(params.userId),
			deps.listUserSavesForUrl({ userId: params.userId, url: params.article.url }),
			deps.getOnboardingSignals({ userId: params.userId }),
		]);
		return {
			readlistFiling: readerReadlistFilingFrom({
				article: params.article,
				definitions,
				saves,
				signals,
				returnTo: params.returnTo,
				filed: params.filed,
			}),
			deleteAcknowledged: signals.deleteArticleAcrossReadlistsAckedAt !== undefined,
		};
	};

	const readerDeletionFor = (req: Request, input: { article: SavedArticle; acknowledged: boolean }): ArticleDeletion => {
		const query = [readlistReturnQuery(parseReadlistUrl(req.query)).slice(1), surfaceQuery(surfaceOf(req))]
			.filter((part) => part !== "")
			.join("&");
		const removePick = requestReadlistContext(req).state.readlist === HAND_PICKED_SCOPE;
		return buildArticleDeletion({
			articleId: input.article.id.value,
			pickFields: removePick ? pickGestureFields(deps.now(), input.article.personalDecision) : undefined,
			query: query === "" ? "" : `?${query}`,
			acknowledged: input.acknowledged,
			surface: "reader",
		});
	};

	type ResolvedReaderState = Awaited<ReturnType<typeof reader.resolveReaderState>>;
	type OwnerReaderResolution =
		| { kind: "continuation"; html: string | undefined }
		| { kind: "redirect"; redirect: Redirect }
		| { kind: "not-found" }
		| {
				kind: "ready";
				article: SavedArticle;
				state: ResolvedReaderState;
				section: ReaderSectionInput;
				highlightRows: ReaderPageHighlights["rows"];
				readingPlace: ReadingPlace | undefined;
				related: RelatedArticles;
				relatedPollUrl: string | undefined;
				previouslyRead: PastReads;
				previouslyReadPollUrl: string | undefined;
				previouslyReadBudgetBlocked: boolean;
				readlistFiling: ReaderReadlistFiling;
				deletion: ArticleDeletion;
				provenance: Awaited<ReturnType<ResolveReaderProvenance>>;
				contentVersion: string;
			};

	/** Ownership/access (owner → reader; non-owner or anonymous → permalink
	 * redirect) comes entirely from resolveReaderPermalink, so both the full-shell
	 * and the `?platform=ios` chromeless renders of `/view` inherit it identically.
	 * Stamps reader-view presence on the owner open — the only server-side signal
	 * that the reader was opened. */
	const readerStateOnOpen = async (
		req: Request<{ id: string }>,
		ownedArticle: SavedArticle,
		opened: { content: ResolvedReaderState["content"]; section: ReaderSectionInput },
	): Promise<ResolvedReaderState> => {
		if (ownedArticle.bookmark !== undefined) {
			return bookmarkReaderState(ownedArticle.bookmark, pollUrlBuilderFor(req, ownedArticle.id.value), 0);
		}
		const params = {
			preloadedSection: opened.content,
			viewer: viewerFor(req.userId),
			generatedContent: generatedContentOf(req),
			article: {
				url: ownedArticle.url,
				metadata: ownedArticle.metadata,
				estimatedReadTime: ownedArticle.estimatedReadTime,
			},
			pollUrlBuilder: pollUrlBuilderFor(req, ownedArticle.id.value, opened.section.requested),
			historyOwnerId: isNativeSurface(req) ? undefined : ownedArticle.userId,
		};
		if (!isDeliberateReaderRequest(req) || isBotUserAgent(req.get("user-agent"))) {
			return reader.resolveReaderState(params);
		}
		const { url } = ownedArticle;
		const [crawl, summary] = await Promise.all([
			deps.findArticleCrawlStatus(url),
			deps.findGeneratedSummary({ url, viewer: params.viewer, generatedContent: params.generatedContent }),
		]);
		const [resolved] = await Promise.all([
			deps.requestResolutionOnView({
				surface: "reader",
				viewer: params.viewer,
				generatedContent: params.generatedContent,
				viewerCanCapture: requestCanCapture(req),
				articles: [{ url, crawl, summary }],
			}),
			deps.requestIssueLinksOnView({ surface: "reader", viewer: params.viewer, urls: [url] }),
		]);
		return reader.resolveReaderStateFrom(params, resolved.get(url) ?? { crawl, summary });
	};

	const findPlaceIn = async (article: SavedArticle) =>
		article.bookmark !== undefined ? undefined : deps.findReadingPlace({ userId: article.userId, url: article.url });

	const openWithoutBook = async (input: {
		req: Request;
		article: SavedArticle;
		section: ReaderSectionInput;
		place: ReadingPlace | undefined;
		highlightRows: readonly Highlight[];
	}) => {
		const { req, article, section, place, highlightRows } = input;
		if (place === undefined) return { section, content: undefined };
		const [stored, highlights] = await Promise.all([
			deps.readArticleContent({ url: article.url, viewer: viewerFor(req.userId) }),
			readerHighlightOptions(req, { article, rows: highlightRows }),
		]);
		if (stored.kind !== "article") return { section, content: undefined };
		const prepared = prepareReaderContent({
			content: stored.body,
			appOrigin: deps.appOrigin,
			url: article.url,
			section,
			presentation: readerPresentationFor(article.url),
			highlights,
		});
		if (prepared.kind === "whole") return { section, content: stored.body };
		const requested = pageOfPlace({ place, total: prepared.pager.total, pageOfAnchor: prepared.pageOfAnchor });
		return { section: { ...section, requested }, content: stored.body };
	};

	const loadSection = async (req: Request<{ id: string }>, article: SavedArticle) => {
		const [highlightRows, readingPlace] = await Promise.all([
			article.bookmark !== undefined ? [] : deps.listArticleHighlights({
				userId: article.userId, url: ArticleResourceUniqueId.parse(article.url).value,
			}),
			findPlaceIn(article),
		]);
		const place = addressNamesTarget(req) || req.query.section !== undefined || req.get(CONTINUE_BOOK_HEADER) !== undefined ? undefined : readingPlace;
		const part = await readOwnerBookSection(req, article, place);
		const asked = ownerReaderSection(req, article, part?.book.text);
		if (part === undefined) return { highlightRows, readingPlace, ...(await openWithoutBook({ req, article, section: asked, place, highlightRows })) };
		const section = { ...asked, requested: part.book.current };
		if (highlightRows.length === 0) return { highlightRows, readingPlace, section: { ...section, book: part.book }, content: part.content };
		const highlights = bookSectionHighlights({
			url: article.url,
			appOrigin: deps.appOrigin,
			content: part.content,
			book: part.book,
			rows: highlightRows,
			snapshot: await deps.readCanonicalSnapshot(article.url),
			readerPath: section.readerPath,
		});
		if (highlights === undefined) return { highlightRows, readingPlace, ...(await openWithoutBook({ req, article, section: asked, place, highlightRows })) };
		const revision = withHighlightsVersion({ contentVersion: part.book.revision, highlights: highlightRows });
		return { highlightRows, readingPlace, section: { ...section, book: { ...part.book, revision }, highlights }, content: part.content };
	};

	const openBody = async (
		req: Request<{ id: string }>,
		article: SavedArticle,
		loaded: Awaited<ReturnType<typeof loadSection>> | undefined,
	) => {
		const { section, highlightRows, readingPlace, content } = loaded ?? (await loadSection(req, article));
		const state = await readerStateOnOpen(req, article, { content, section });
		return { state, highlightRows, readingPlace, section };
	};

	const resolveOwnerReader = async (
		req: Request<{ id: string }>,
		options: { markViewed: boolean },
	): Promise<OwnerReaderResolution> => {
		const readerReadlist = requestReadlistContext(req).state.readlist;
		const result = await resolveReaderPermalinkIn(readerReadlist)({
			rawId: req.params.id,
			requesterId: req.userId,
			query: req.query,
		});

		// Follow the same owner-only link as Next. A background read must never
		// append a redirect, mix versions, mark a view or consume a one-shot notice.
		const revision = req.get(CONTINUE_BOOK_HEADER);
		if (revision !== undefined && req.method === "GET" && req.get("HX-Request") === "true") {
			if (result.kind !== "article") return { kind: "continuation", html: undefined };
			const { section, content, highlightRows } = await loadSection(req, result.article);
			if (!content || section.book?.revision !== revision || section.book.current !== requestedReaderSection(req.query.section)) {
				return { kind: "continuation", html: undefined };
			}
			const { url } = result.article;
			return { kind: "continuation", html: renderBookContinuation({
				appOrigin: deps.appOrigin, url, readerSection: section, content, presentation: readerPresentationFor(url),
				highlights: { rows: highlightRows, canonicalContentHash: undefined, scope: undefined, share: undefined },
			}) };
		}

		if (result.kind === "redirect") {
			return { kind: "redirect", redirect: result.redirect };
		}

		if (result.kind === "not-found") {
			return { kind: "not-found" };
		}

		const ownedArticle = result.article;

		const sectionAddress = appSectionAddress({ req, wordCount: ownedArticle.metadata.wordCount, appOrigin: deps.appOrigin });
		if (sectionAddress !== undefined) {
			const place = addressNamesTarget(req) ? undefined : await findPlaceIn(ownedArticle);
			const opening = await deps.readBookSection({ url: ownedArticle.url, requested: undefined, place, viewer: viewerFor(req.userId) });
			if (opening !== undefined && opensOnSmallSection(opening.book.text)) {
				return { kind: "redirect", redirect: { statusCode: 302, location: sectionAddress(opening.book.current) } };
			}
		}

		const jumpTarget = HighlightIdSchema.safeParse(req.query[JUMP_HIGHLIGHT_PARAM]).data;
		const loaded = jumpTarget === undefined ? undefined : await loadSection(req, ownedArticle);
		const jumpHref = jumpTarget === undefined ? undefined : loaded?.section.highlights?.jumpHrefs.get(jumpTarget);
		if (jumpHref !== undefined) {
			return { kind: "redirect", redirect: { statusCode: 303, location: untrackedLocation({ href: jumpHref, appOrigin: deps.appOrigin }) } };
		}

		if (options.markViewed && !isPrefetchRequest(req)) {
			await storeFor(readerReadlist).markArticleViewed({
				userId: ownedArticle.userId,
				url: ownedArticle.url,
				at: deps.now(),
			});
		}

		const [related, storedPreviouslyRead, body, { readlistFiling, deleteAcknowledged }, provenance] = await Promise.all([
			ownedArticle.bookmark !== undefined || readerReadlist === HAND_PICKED_SCOPE ? { status: "skipped" as const } : loadRelatedArticles(deps.findRelatedArticles, ownedArticle, generatedContentOf(req), deps.logError),
			ownedArticle.bookmark !== undefined ? NO_PAST_READS : loadPastReads(deps.findPastReads, ownedArticle, readerReadlist, generatedContentOf(req), deps.logError),
			openBody(req, ownedArticle, loaded),
			readerOwnerControlsFor({
				userId: ownedArticle.userId,
				article: ownedArticle,
				returnTo: readerReturnPath(req, ownedArticle.id.value),
				filed: isNativeSurface(req) ? [] : (ReadlistSlugsSchema.safeParse(req.query[FILED_READLIST_PARAM]).data ?? []),
			}),
			deps.resolveReaderProvenance(ownedArticle.provenance),
		]);
		const relatedPollUrl =
			readerReadlist !== HAND_PICKED_SCOPE && ownedArticle.relatedDismissedAt === undefined
				? relatedPollUrlFor({
						articleId: ownedArticle.id.value,
						pollCount: 1,
						surfaceQuery: surfaceQuery(surfaceOf(req)),
					})
				: undefined;
		// Never gated on Next-read dismissal — the topic section polls until its own
		// selection settles regardless of whether the end suggestion was dismissed.
		const { pastReads: previouslyRead, budgetBlocked: previouslyReadBudgetBlocked } = pastReadsPresentation({
			pastReads: storedPreviouslyRead,
			now: deps.now(),
		});
		const previouslyReadPollUrl = previouslyReadBudgetBlocked
			? undefined
			: pastReadsPollUrlFor({
					articleId: ownedArticle.id.value,
					pollCount: 1,
					readlist: readerReadlist,
					surfaceQuery: surfaceQuery(surfaceOf(req)),
				});
		const { state } = body;
		const contentVersion = computeArticleContentVersion({
			article: ownedArticle,
			crawl: state.crawl,
			summary: state.summary,
		});
		const deletion = readerDeletionFor(req, { article: ownedArticle, acknowledged: deleteAcknowledged });

		if (state.readerView.kind === "not-an-article" || ownedArticle.bookmark !== undefined) {
			return {
				kind: "ready",
				article: {
					...ownedArticle,
					content: undefined,
					metadata: { ...hostStubMetadata(ownedArticle.destinationUrl), wordCount: 0 },
					estimatedReadTime: calculateReadTime(0),
				},
				...body,
				related: { status: "skipped" },
				relatedPollUrl: undefined,
				previouslyRead: NO_PAST_READS,
				previouslyReadPollUrl: undefined,
				previouslyReadBudgetBlocked: false,
				readlistFiling,
				deletion,
				provenance,
				contentVersion,
			};
		}

		return {
			kind: "ready",
			article: ownedArticle,
			...body,
			related,
			relatedPollUrl,
			previouslyRead,
			previouslyReadPollUrl,
			previouslyReadBudgetBlocked,
			readlistFiling,
			deletion,
			provenance,
			contentVersion,
		};
	};

	router.get("/:id/media/:file", noindexMiddleware, async (req: Request<{ id: string; file: string }>, res: Response) => {
		const file = MediaImageFileSchema.safeParse(req.params.file);
		const id = ReaderArticleHashIdSchema.safeParse(req.params.id);
		if (!file.success || !id.success) {
			res.status(404).type("html").send("");
			return;
		}
		const url = PrivateItemUrlSchema.safeParse(await deps.findArticleUrlById(id.data));
		if (!url.success) {
			res.status(404).type("html").send("");
			return;
		}
		const ownerUserId = await deps.findItemOwner(url.data);
		if (!mayReadItem({ url: url.data, viewer: viewerFor(req.userId), ownerUserId })) {
			res.status(404).type("html").send("");
			return;
		}
		const location = await deps.presignMediaImage({ uploadId: uploadIdOfPrivateItemUrl(url.data), file: file.data });
		res.set("Cache-Control", "private, no-store");
		res.redirect(302, location);
	});

	router.get("/:id/enclosure", noindexMiddleware, async (req: Request<{ id: string }>, res: Response) => {
		const id = ReaderArticleHashIdSchema.safeParse(req.params.id);
		const article = id.success && req.userId ? await deps.findArticleById(id.data, req.userId) : null;
		const read = article ? ownedEnclosure({ viewer: viewerFor(req.userId), article }) : ABSENT_ENCLOSURE;
		if (read.kind === "absent") {
			res.status(404).type("html").send("");
			return;
		}
		const location = await deps.presignEnclosure({ object: read.enclosure.object, mediaType: read.enclosure.mediaType });
		res.set("Cache-Control", "private, no-store");
		res.redirect(302, location);
	});

	router.get(
		"/:id/view",
		noindexMiddleware,
		deps.markdownBearerAuth,
		initOwnerArticleMarkdown(deps),
		initOwnerArticleEpub(deps),
	);

	const renderOwnerReader: RenderOwnerReader = async (req, res, options) => {
		const resolved = await resolveOwnerReader(req, { markViewed: options.markViewed });
		if (resolved.kind === "continuation") {
			res.vary(CONTINUE_BOOK_HEADER);
			res.set("Cache-Control", "private, no-store");
			res.set(READER_SECTION_HEADER, "1");
			if (resolved.html === undefined) res.status(204).end();
			else res.type("html").send(resolved.html);
			return;
		}
		if (resolved.kind === "redirect") {
			sendComponent(req, res, RedirectComponent(resolved.redirect));
			return;
		}

		if (resolved.kind === "not-found") {
			sendComponent(req, res, Base(NotFoundPage({ trackSource: "not-found" }), await deps.buildBannerState(req)));
			return;
		}

		if (options.markViewed && isDeliberateReaderRequest(req)) {
			await deps.recordEngagementActivity({
				userId: resolved.article.userId,
				kind: "reader-open",
				at: deps.now(),
				articleId: resolved.article.id,
				campaignId: resolved.article.suggestionAttribution?.campaignId,
			});
		}
		const {
			article: ownedArticle,
			state,
			related,
			relatedPollUrl,
			previouslyRead,
			previouslyReadPollUrl,
			previouslyReadBudgetBlocked,
			readlistFiling,
			deletion,
			provenance,
		} = resolved;
		const { highlightRows, readingPlace, section } = resolved;
		const bodyBytes = Buffer.byteLength(state.content ?? "");
		const isBook = ownedArticle.metadata.wordCount >= BOOK_MINIMUM_WORDS;
		if (!isNativeSurface(req) && isBook) {
			res.vary(OFFLINE_REQUEST_HEADER);
			res.vary(CONTINUE_BOOK_HEADER);
		}
		if (section.book || bodyBytes > section.thresholdBytes) {
			res.set(READER_SECTION_HEADER, "1");
		}
		const issuePanel = await issueLinksPanelFor(req, ownedArticle, { returnTo: readerReturnPath(req, ownedArticle.id.value), pollCount: 0 });
		const issueLinks = issuePanel?.section;
		const allowance = takeDailySaveNotice(req, res, deps.now());
		const dailySaveNoticeHtml = renderDailySaveNotice(req, allowance, issueLinks?.dailyLimitReached ? "details" : "alert");
		if (issueLinks) issueLinks.dailySaveNoticeHtml = dailySaveNoticeHtml;
		const contentVersion = withIssueLinksVersion({
			contentVersion: withHighlightsVersion({
				contentVersion: resolved.contentVersion,
				highlights: highlightRows,
			}),
			issueLinksRevision: issuePanel?.activity.revision,
		});
		const highlights: ReaderPageHighlights = {
			...(await readerHighlightOptions(req, {
				article: ownedArticle,
				rows: highlightRows,
				section: section.requested,
			})),
			openNote: HighlightIdSchema.safeParse(req.query[OPEN_NOTE_PARAM]).data,
		};
		const settle = (component: Component): Component =>
			options.statusCode === 200
				? FreshForComponent(component, {
						ifNoneMatch: req.get("If-None-Match"),
						cspNonce,
						cacheControl: "private, no-cache",
					})
				: withStatusCode(component, options.statusCode);
		const [access, user] = await Promise.all([
			deps.getEffectiveAccess(ownedArticle.userId),
			deps.findUserById(ownedArticle.userId),
		]);
		const paidFeaturesLocked = !hasPaidFeatures(access);
		const nextReadLocks = paidFeaturesLocked && requestReadlistContext(req).state.readlist !== HAND_PICKED_SCOPE ? nextReadLocksFor({ req, access }) : undefined;
		const pastReadsOptions = {
			previouslyRead: paidFeaturesLocked ? NO_PAST_READS : previouslyRead,
			previouslyReadPollUrl: paidFeaturesLocked ? undefined : previouslyReadPollUrl,
			previouslyReadComputeUrl:
				ownedArticle.bookmark !== undefined || paidFeaturesLocked || isAccountLocked(req) || previouslyReadBudgetBlocked || (isNativeSurface(req) && isPrefetchRequest(req))
					? undefined
					: pastReadsComputeUrlFor({
							articleId: ownedArticle.id.value,
							surfaceQuery: surfaceQuery(surfaceOf(req)),
						}),
			readerPathForReadlist: readerPathForReadlist(req),
		};

		const cspNonce = requireCspNonce(req);
		const currentPath =
			options.statusCode === 200
				? withoutOneShotParams(req.originalUrl)
				: highlightActionUrl({
						path: `${READLIST_PATH}/${ownedArticle.id.value}/view`,
						...highlightFormScopeFor(req, ownedArticle.id.value, section.requested),
					});
		const textSizeAction = highlightActionUrl({
			path: `${READLIST_PATH}/${ownedArticle.id.value}/text-size`,
			...highlightFormScopeFor(req, ownedArticle.id.value, section.requested),
		});
		const readingPlaceAction = highlightActionUrl({
			path: `${READLIST_PATH}/${ownedArticle.id.value}/place`,
			...highlightFormScopeFor(req, ownedArticle.id.value, section.requested),
		});
		const readerNotice = ownedArticle.bookmark?.status === "exhausted" ? "origin-down" : readerNoticeOf(state.readerView) ?? transcriptNoticeOf(ownedArticle.media);

		res.set(ARTICLE_VERSION_HEADER, contentVersion);

		const sendState = sendEpubRequestState(req.query);
		const epubSend = epubSendFor({ req, article: ownedArticle, ready: sendState.ready });
		const sendNoticeHtml = (epubSend === undefined ? "" : renderSendEpubNotice({ state: sendState, surface: surfaceOf(req) })) +
			(issueLinks ? "" : dailySaveNoticeHtml);

		if (isNativeSurface(req)) {
			const offersListen = generatedContentOf(req) !== "withheld";
			const readerBody = ReaderPage(ownedArticle, {
				appOrigin: deps.appOrigin,
				enclosure: ownedEnclosure({ viewer: viewerFor(req.userId), article: ownedArticle }),
				readerSection: section,
				offersFeedLinks: !isNativeSurface(req),
				content: state.content,
				summary: state.summary,
				summaryPollUrl: state.summaryPollUrl,
				crawl: state.crawl,
				readerPollUrl: state.readerPollUrl,
				capturePollUrls: state.capturePollUrls,
				related,
				relatedPollUrl,
				nextReadLocks,
				...pastReadsOptions,
				currentPath,
				now: deps.now(),
				extensionInstallUrl: undefined,
				backLink: appBackLink(),
				renderActions: deps.chromelessReader,
				readlistFiling,
				provenance,
				exitConfirmScopes: [EXIT_CONFIRM_SCOPE.nextReadCard],
				readerPathFor: readerPathForReadlist(req),
				markStatusConfirmReadlists: readlistFiling.markStatusConfirmReadlists,
				readerNotice,
				epubDownloadHref: epubHrefFor(req, ownedArticle, state.content),
				crawlVersions: isBook ? state.crawlVersions : undefined,
				epubSend,
				sendNoticeHtml,
				issueLinks,
				deletion,
				highlights,
				highlightRefusal: options.highlightRefusal,
				offersListen,
				textSize: user?.textSize,
				textSizeAction,
				readingPlace,
				readingPlaceAction,
			});
			assert(readerBody.scripts, "the reader page always sets its scripts");
			sendComponent(
				req, res,
				settle(
					ChromelessPage(
						{
							...readerBody,
							scripts:
								readerBody.scripts +
								readerMarkReadBridgeScript(cspNonce) +
								readerStatusChangedBridgeScript(cspNonce) +
								(offersListen ? readerListenBridgeScript(cspNonce) + READER_LISTEN_SCRIPT : "") +
								(isBook ? readerBookPanelBridgeScript(cspNonce) : "") +
								(state.readerView.kind !== "not-an-article" ? readerCaptureBridgeScript(cspNonce) : ""),
						},
						{
							changelogBanner: FETCH_CHANGELOG_BANNER_IN_BROWSER,
							// The dismiss form posts this back so the 303 lands on the same
							// article, still carrying `platform=ios` — so the reader returns to
							// the chromeless shell rather than the full web one.
							currentPath,
							cspNonce,
							appearance: user?.appearance ?? "system",
						},
					),
				),
			);
			return;
		}

		res.vary("Cookie");
		res.vary("User-Agent");

		const showExtensionSuggestionBanner =
			readerContentUnavailable(state.readerView) && canOfferExtensionInstall(req);

		const articleHistoryRemoval = {
			authoredMinuteIds: state.authoredMinuteIds ?? [],
			removeVersionUrl: withInternalTracking(
				`${READLIST_PATH}/${ownedArticle.id.value}/remove-my-version`,
				{ source: "reader-crawl-bookmark", content: "remove-my-version" },
			),
		};

		sendComponent(
			req, res,
			settle(
				Base(withOfflineReading(ReaderPage(ownedArticle, {
					appOrigin: deps.appOrigin,
					enclosure: ownedEnclosure({ viewer: viewerFor(req.userId), article: ownedArticle }),
					readerSection: section,
					offersFeedLinks: !isNativeSurface(req),
					content: state.content,
					summary: state.summary,
					summaryPollUrl: state.summaryPollUrl,
					crawl: state.crawl,
					readerPollUrl: state.readerPollUrl,
					capturePollUrls: state.capturePollUrls,
					related,
					relatedPollUrl,
					nextReadLocks,
					...pastReadsOptions,
					currentPath,
					now: deps.now(),
					extensionInstallUrl: extensionInstallUrlIfMissing(req),
					backLink: viewBackLink(),
					renderActions: deps.webReader,
					readlistFiling,
					provenance,
					markStatusConfirmReadlists: readlistFiling.markStatusConfirmReadlists,
					crawlVersions: state.crawlVersions,
					articleHistoryRemoval,
					offlineCopyRow: true,
					exitConfirmScopes: [
						EXIT_CONFIRM_SCOPE.articleBody,
						EXIT_CONFIRM_SCOPE.nextReadCard,
					],
					readerPathFor: readerPathForReadlist(req),
					readerNotice,
					epubDownloadHref: epubHrefFor(req, ownedArticle, state.content),
					epubDownloadGuide: epubGuideFor(req, ownedArticle),
					epubSend,
					sendNoticeHtml,
					issueLinks,
					deletion,
					highlights,
					highlightRefusal: options.highlightRefusal,
					textSize: user?.textSize,
					textSizeAction,
					readingPlace,
					readingPlaceAction,
				}), cspNonce), {
					...(await deps.buildBannerState(req, { preFetchedAccess: access, preFetchedUser: user })),
					currentPath,
					showExtensionSuggestionBanner,
					extensionInstalled: isExtensionInstalled(req),
				}),
			),
		);
	};

	router.get("/:id/view", noindexMiddleware, (req: Request<{ id: string }>, res: Response) =>
		renderOwnerReader(req, res, { statusCode: 200, highlightRefusal: undefined, markViewed: true }),
	);

	return { router, renderOwnerReader };
}
