import { isNativeSurface, WEB_SURFACE } from "@packages/web-shell";
import { type ReaderSectionRequest, requestedReaderSection } from "../../shared/article-body/reader-slot/section-pages";
import { generatedContentOf } from "../../generated-content-of";
import assert from "node:assert";
import type { NextFunction, Request, Response, Router } from "express";
import express from "express";
import type {
	Minutes,
	SavedArticle,
} from "@packages/domain/article";
import type { ValidateSaveableUrl } from "@packages/domain/article";
import { ABSENT_ENCLOSURE, newSaveAttemptId, articleDestinationUrl, calculateReadTime, hostStubMetadata, isArchiveHost, isPrivateItemUrl, isPubliclyWithheld, isWrapperUrl, offersEpubDownload, unwrapWrapperUrl, viewerFor, wrapperFamilyOf } from "@packages/domain/article";
import type {
	FindArticleByUrl,
	FindItemOwner,
	FindArticleCrawlVersions,
	FindArticleFreshness,
	FindIdentityRow,
	GlobalArticleData,
	PinContentSource,
	SaveArticleGlobally,
} from "@packages/provider-contracts/article-store";
import type { ReadArticleContent, ReadArticleImage } from "@packages/provider-contracts/article-store";
import type {
	FindArticleCrawlStatus,
	MarkCrawlPending,
} from "@packages/provider-contracts/article-crawl";
import type {
	FindGeneratedSummary,
	MarkSummaryPending,
} from "@packages/provider-contracts/article-summary";
import type {
	PublishSaveAnonymousLink,
	RequestStaleCheck,
} from "@packages/provider-contracts/events";
import type { ConsumeRateLimit } from "@packages/provider-contracts/rate-limit";
import type { EffectiveAccess, GetEffectiveAccess } from "@packages/subscription-access";
import type { RateLimitRule } from "@packages/domain/rate-limit";
import { articleHostFrom, buildSaveRefusedEvent, buildViewEndCtaShownEvent, classifyOsFamily, hashIp, isCountableBrowserRequest, SAVE_REFUSAL_CODES, type AnalyticsEvent, type RecordAudienceEvent, type RecordUngatedEvent } from "@packages/web-analytics";
import { saveClientOf } from "../../shared/save-client";
import { viewerOf } from "@packages/viewer-identity";
import { rateLimitKeyFromRequest, sendRateLimited } from "../../middleware/rate-limit";
import { ANALYTICS_EVENTS, SAVE_SURFACE_QUERY, SAVE_SURFACES, STREAMS } from "@packages/web-analytics";
import { CLICK_SURFACES, wantsMarkdown, htmlToMarkdown, buildMarkdownFrontmatter, MarkdownPage, NotFoundPage, requireCspNonce, sendComponent, withClickSurface, withInternalTracking } from "@packages/web-shell";
import { FreshForComponent } from "../../conditional-get";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchReader } from "@packages/translations/hutch-reader";
import { firstDaysStatement, freePlanStatement } from "../../price-statement";
import { DOWNLOAD_GUIDE_POPOVER_ID } from "../../shared/download-guide/download-guide.component";

import { Base } from "../../base.component";
import type { BuildBannerState } from "../../banner-state";

import {
	extensionInstallUrlIfMissing,
	canOfferExtensionInstall,
	isExtensionInstalled,
} from "../../onboarding/extension-install";
import { setLastViewUrl } from "../../last-view";
import { buildSaveTip } from "../../shared/save-tip/save-tip.component";
import { markSaveTipSeen, saveTipState, type SaveTipState } from "../../shared/save-tip/save-tip";
import { initArticleReader } from "../../shared/article-reader/article-reader";
import { offersSaveTip, readerContentUnavailable, readerNoticeOf } from "../../shared/article-reader/reader-view";
import { NO_CAPTURE_WATCH } from "../../shared/article-reader/capture-watch";
import type {
	ArticleReaderDeps,
	PollUrlBuilder,
	ReaderViewFailedOob,
} from "../../shared/article-reader/article-reader.types";
import { extensionSuggestionBannerOob } from "../../shared/article-reader/reader-view-failed-oob";
import { isPrefetchOrBot, isPrefetchRequest } from "../../shared/prefetch-request";
import { collectUtmParams } from "../../shared/utm";
import { readerErrorLink, SaveErrorPage } from "../save/save-error.component";
import { ViewCrawlLimitPage } from "./view-crawl-limit.component";
import { ViewDailySaveLimitPage } from "./view-daily-save-limit.component";
import type { ClaimDailySaves } from "../readlist/daily-save-allowance";
import { parseViewPath, viewPathFor } from "./view-path";
import {
	type BuildArticleEpub,
	epubFilename,
	initBuildArticleEpub,
} from "../../shared/epub/article-epub";
import { initBuildBookEpub } from "../../shared/epub/book-epub";
import { initBookRoutes } from "./book/book.page";
import { EPUB_GUIDE_CONTENT, epubDownloadGuideFor, KINDLE_GUIDE_PATH, type EpubDownloadGuide } from "../../shared/epub/epub-download-guide";
import { EPUB_SAMPLE_SOURCE } from "../../shared/epub/epub-link";
import { renderSendEpubNotice, sendEpubRequestState, type SendEpubActions } from "../../shared/epub/send-epub-actions.component";
import type { SendEpubDestination } from "../../shared/epub/send-epub-email";
import { initResolveStoredArticle, type StoredArticle } from "../../shared/resolve-stored-article";
import { staleCheckRequesterOf } from "../../shared/stale-check-requester";
import { initStartAnonymousCrawl, type ResolveSaveIdentity } from "@packages/save-article";
import {
	ViewPage,
	renderViewDownloadsOob,
	renderViewShareUpgradeOob,
	viewEpubHref,
	splitTrackedHref,
	formatViewDocumentTitle,
	renderViewCtaActionOob,
	type ViewAction,
	type ViewEndCta,
	type ViewEndCtaAction,
} from "./view.component";
import type { LogError } from "@packages/logger";
import type { SaveOnFirstVisit } from "./first-visit-save.types";
import type { AllowanceNotice } from "@packages/domain/rate-limit";
import { renderDailySaveNotice, takeDailySaveNotice } from "../readlist/daily-save-notice";
import { recordEpubResponse } from "./epub-response";
import { initEpubStatusRoute } from "./epub-status/epub-status.page";
import type { DownloadEmphasis } from "../../shared/article-body/reader-actions/reader-actions.component";

const LEAD_QUERY = "lead";
const EPUB_LEAD = "epub";

function leadsWithEpubOf(req: Request): boolean {
	return req.query[LEAD_QUERY] === EPUB_LEAD;
}

function downloadEmphasisFor(leadsWithEpub: boolean): DownloadEmphasis {
	return leadsWithEpub ? "labelled" : "icon";
}

export interface ViewDependencies {
	readerSectionThresholdBytes: number;
	validateSaveableUrl: ValidateSaveableUrl;
	appOrigin: string;
	ownHost: string;
	secureCookies: boolean;
	findArticleByUrl: FindArticleByUrl;
	findItemOwner: FindItemOwner;
	findArticleFreshness: FindArticleFreshness;
	findArticleCrawlVersions: FindArticleCrawlVersions;
	readArticleContent: ReadArticleContent;
	readArticleImage: ReadArticleImage;
	logError: LogError;
	findGeneratedSummary: FindGeneratedSummary;
	markSummaryPending: MarkSummaryPending;
	findArticleCrawlStatus: FindArticleCrawlStatus;
	markCrawlPending: MarkCrawlPending;
	saveArticleGlobally: SaveArticleGlobally;
	resolveCanonicalIdentity: (url: string) => Promise<string>;
	findIdentityRow: FindIdentityRow;
	resolveSaveIdentity: ResolveSaveIdentity;
	pinContentSource: PinContentSource;
	findContentSourceUrl: (url: string) => Promise<string | undefined>;
	publishSaveAnonymousLink: PublishSaveAnonymousLink;
	requestStaleCheck: RequestStaleCheck;
	consumeRateLimit: ConsumeRateLimit;
	getEffectiveAccess: GetEffectiveAccess;
	isDailyLimited: (access: EffectiveAccess) => boolean;
	claimDailySaves: ClaimDailySaves;
	dailySaveWindowSeconds: number;
	viewCrawlRateLimit: RateLimitRule;
	viewCrawlSignedInRateLimit: RateLimitRule;
	now: () => Date;
	buildBannerState: BuildBannerState;
	recordAnalyticsEvent: RecordAudienceEvent<AnalyticsEvent>;
	recordUngatedAnalyticsEvent: RecordUngatedEvent<AnalyticsEvent>;
	salt: string;
}

async function renderError(
	deps: ViewDependencies,
	req: Request,
	res: Response,
	page: { title: string; statusCode?: number },
): Promise<void> {
	const link = readerErrorLink({ signedIn: req.userId !== undefined, source: "view-error" });
	sendComponent(req, res, Base(SaveErrorPage({ ...link, ...page }), await deps.buildBannerState(req)));
}

async function captureAlreadyOffered(
	deps: ViewDependencies,
	visit: { wrapperUrl: string; articleUrl: string },
): Promise<{ offered: boolean; provenOriginalUrl?: string }> {
	const row = await deps.findIdentityRow(visit.wrapperUrl);
	if (row.kind !== "alias") return { offered: false };
	if (row.sourceBinding === undefined) {
		const local = unwrapWrapperUrl(visit.wrapperUrl);
		if (local.contentSourceUrl !== visit.wrapperUrl || (await deps.findContentSourceUrl(local.url)) !== visit.wrapperUrl) return { offered: false };
		if ((await deps.findArticleCrawlStatus(local.url))?.status === "failed") return { offered: false };
		return { offered: true, provenOriginalUrl: local.url };
	}
	const crawl = await deps.findArticleCrawlStatus(visit.articleUrl);
	return { offered: crawl?.status !== "failed" };
}

function pollUrlBuilderFor(input: {
	articleUrl: string;
	utmParams: [string, string][];
	section: ReaderSectionRequest;
	leadsWithEpub: boolean;
}): PollUrlBuilder {
	const { articleUrl, utmParams, section } = input;
	const utmSuffix = `${utmParams
		.map(([key, value]) => `&${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
		.join("")}${section === undefined ? "" : `&section=${section}`}${input.leadsWithEpub ? `&${LEAD_QUERY}=${EPUB_LEAD}` : ""}`;
	return {
		summary: (n) => `/view/summary?url=${encodeURIComponent(articleUrl)}&poll=${n}${utmSuffix}`,
		reader: (n) => `/view/reader?url=${encodeURIComponent(articleUrl)}&poll=${n}${utmSuffix}`,
	};
}

function saveAction(input: {
	articleUrl: string;
	utmParams: [string, string][];
	saveTipState: SaveTipState | undefined;
	variant: ViewAction["variant"];
}): ViewAction {
	const saveParams = new URLSearchParams([["url", input.articleUrl], ...input.utmParams]);
	saveParams.set(SAVE_SURFACE_QUERY, SAVE_SURFACES.readerView);
	return {
		key: "save",
		name: t("view.actions.save.name"),
		shortName: t("view.actions.save.shortName"),
		href: `/save?${saveParams.toString()}`,
		variant: input.variant,
		saveTipState: input.saveTipState,
	};
}

const { t } = readerTranslator(hutchReader);

const FOUNDER_POST_HOSTS: readonly string[] = ["fagnerbrack.com", "www.fagnerbrack.com"];

function isFounderPost(articleUrl: string): boolean {
	return FOUNDER_POST_HOSTS.includes(articleHostFrom(articleUrl));
}

function endCtaSaveAction(input: { articleUrl: string; variant: "primary" | "secondary" }): ViewEndCtaAction {
	const saveParams = new URLSearchParams([["url", input.articleUrl], [SAVE_SURFACE_QUERY, SAVE_SURFACES.readerViewEnd]]);
	return {
		kind: "form",
		key: "save",
		label: t("view.endCta.saveLabel"),
		variant: input.variant,
		...splitTrackedHref(
			withInternalTracking(`/save?${saveParams.toString()}`, {
				source: "view-end-cta",
				content: "save",
				term: CLICK_SURFACES.readerPublic,
			}),
		),
	};
}

function endCtaSendActions(epubSend: SendEpubActions | undefined): ViewEndCtaAction[] {
	if (epubSend === undefined) return [];
	return [{ kind: "send", key: "send-epub", actions: epubSend }];
}

function arrivedFromSend(state: ReturnType<typeof sendEpubRequestState>): boolean {
	return state.ready !== undefined || state.status !== undefined;
}

function endCtaEpubAction(input: {
	articleUrl: string;
	guide: EpubDownloadGuide | undefined;
	variant: "primary" | "secondary";
}): ViewEndCtaAction {
	if (input.guide !== undefined) {
		return { kind: "guide", key: "download-epub", label: t("articleBody.actions.downloadEpub"), variant: input.variant, popoverId: DOWNLOAD_GUIDE_POPOVER_ID };
	}
	return {
		kind: "form",
		key: "download-epub",
		label: t("articleBody.actions.downloadEpub"),
		variant: input.variant,
		...splitTrackedHref(viewEpubHref({ articleUrl: input.articleUrl, utmSource: "view-end-cta" })),
	};
}

function endCtaActionsFor(input: {
	articleUrl: string;
	guide: EpubDownloadGuide | undefined;
	leadsWithEpub: boolean;
	epubSend: SendEpubActions | undefined;
}): ViewEndCtaAction[] {
	if (input.leadsWithEpub) {
		return [
			endCtaEpubAction({ articleUrl: input.articleUrl, guide: input.guide, variant: "primary" }),
			...endCtaSendActions(input.epubSend),
			endCtaSaveAction({ articleUrl: input.articleUrl, variant: "secondary" }),
		];
	}
	return [
		endCtaSaveAction({ articleUrl: input.articleUrl, variant: "primary" }),
		endCtaEpubAction({ articleUrl: input.articleUrl, guide: input.guide, variant: "secondary" }),
		...endCtaSendActions(input.epubSend),
	];
}

function pasteAnotherAction(): ViewAction {
	return {
		key: "paste-another-link",
		name: t("view.actions.pasteAnother.name"),
		shortName: t("view.actions.pasteAnother.shortName"),
		href: withInternalTracking("/", {
			source: "view-article",
			content: "paste-another-link",
			term: CLICK_SURFACES.readerPublic,
		}),
		variant: "neutral",
	};
}

function publicViewBackLink(): { topHref: string; label: string } {
	return {
		topHref: withInternalTracking("/queue", {
			source: "view-article",
			content: "back-to-queue",
			term: CLICK_SURFACES.readerPublic,
		}),
		label: t("view.actions.backToReadlist"),
	};
}

function readerPublicInstallUrl(req: Request): string | undefined {
	const url = extensionInstallUrlIfMissing(req);
	return url === undefined ? undefined : withClickSurface(url, CLICK_SURFACES.readerPublic);
}

function viewReaderViewFailedOob(input: {
	req: Request;
	articleUrl: string;
	utmParams: [string, string][];
}): ReaderViewFailedOob {
	return (failure) =>
		extensionSuggestionBannerOob(input.req)(failure) +
		renderViewCtaActionOob(
			saveAction({
				articleUrl: input.articleUrl,
				utmParams: input.utmParams,
				saveTipState: saveTipState(input.req),
				variant: "primary",
			}),
		);
}

function buildArticleReaderDeps(deps: ViewDependencies): ArticleReaderDeps {
	return {
		findArticleCrawlStatus: deps.findArticleCrawlStatus,
		findGeneratedSummary: deps.findGeneratedSummary,
		readArticleContent: deps.readArticleContent,
		findArticleByUrl: deps.findArticleByUrl,
		findItemOwner: deps.findItemOwner,
		findArticleFreshness: deps.findArticleFreshness,
		findArticleCrawlVersions: deps.findArticleCrawlVersions,
		appOrigin: deps.appOrigin,
		now: deps.now,
		formatDocumentTitle: formatViewDocumentTitle,
		requestResolutionOnView: undefined,
	};
}

/** `/view` normalises `?url=` (the homepage form and the backstory link) to the
 * canonical `/view/<url>` permalink. A bare hit is a 404: the paste-a-link
 * surface lives on the homepage now, so `/view` on its own names no page. */
function handleViewRoot(deps: ViewDependencies) {
	return async (req: Request, res: Response) => {
		const submittedUrl =
			typeof req.query.url === "string" ? req.query.url : undefined;
		if (submittedUrl === undefined) {
			sendComponent(req, res, Base(NotFoundPage({ trackSource: "not-found" }), await deps.buildBannerState(req)));
			return;
		}
		const validation = deps.validateSaveableUrl(submittedUrl);
		if (validation.status === "ERROR") {
			await renderError(deps, req, res, { title: t("saveError.noArticleUrl") });
			return;
		}
		// Only this route, never the canonical article path: a shared /view link
		// must not spend the session's one warning on a reader who never saw it.
		markSaveTipSeen(res, { secureCookies: deps.secureCookies });
		const viewPath = viewPathFor(validation.url);
		res.redirect(302, leadsWithEpubOf(req) ? `${viewPath}?${LEAD_QUERY}=${EPUB_LEAD}` : viewPath);
	};
}

type FirstVisitProceeds = { articleUrl: string; existing: GlobalArticleData | null; notice?: AllowanceNotice };

type FirstVisitWaits = { articleUrl: string; retryAfterSeconds: number };

export type FirstVisitOutcome =
	| ({ kind: "skipped" } & FirstVisitProceeds)
	| ({ kind: "withheld" } & FirstVisitProceeds)
	| ({ kind: "existing" } & FirstVisitProceeds)
	| ({ kind: "started" } & FirstVisitProceeds)
	| ({ kind: "limited" } & FirstVisitWaits)
	| ({ kind: "daily-limited"; notice?: AllowanceNotice } & FirstVisitWaits)
	| { kind: "unresolved" }
	| { kind: "purged" };

export type StartFirstVisit = (input: { req: Request; validatedUrl: string; stored: StoredArticle }) => Promise<FirstVisitOutcome>;

/** Decides and starts the paid work of a first visit: the crawl of a link
 * nobody stored yet, a wrapper capture, or the stale check of a stored row. */
export function initStartFirstVisit(deps: ViewDependencies): StartFirstVisit {
	const startAnonymousCrawl = initStartAnonymousCrawl(deps);
	return async ({ req, validatedUrl, stored }) => {
		let { articleUrl, existing } = stored;
		// A prefetch gets the rendered page but triggers none of the paid crawl
		// work: a speculative fetch is not a reader asking to spend budget. Bots
		// are deliberately NOT excluded — a third-party importer fetching a /view
		// link must be able to materialise the article it came for.
		if (req.method === "HEAD" || isPrefetchRequest(req)) return { kind: "skipped", articleUrl, existing };
		if (isPubliclyWithheld(articleUrl)) return { kind: "withheld", articleUrl, existing };
		let started = false;
		let notice: AllowanceNotice | undefined;
		let wrapperCandidatesQueued = false;
		const locallyUnwrapped = unwrapWrapperUrl(validatedUrl);
		const unwrapsToPlainOriginal =
			locallyUnwrapped.url !== validatedUrl &&
			locallyUnwrapped.contentSourceUrl === undefined &&
			!isWrapperUrl(locallyUnwrapped.url);
		const priorCapture =
			existing !== null &&
			articleUrl !== validatedUrl &&
			wrapperFamilyOf(validatedUrl) !== undefined &&
			!unwrapsToPlainOriginal
				? await captureAlreadyOffered(deps, { wrapperUrl: validatedUrl, articleUrl })
				: undefined;
		const offersCapture = priorCapture?.offered === false;
		if (priorCapture?.provenOriginalUrl !== undefined) {
			articleUrl = priorCapture.provenOriginalUrl;
			existing = await deps.findArticleByUrl(articleUrl);
			if (existing?.purgedAt) return { kind: "purged" };
		}
		if (!existing || offersCapture) {
			const meteredUserId =
				req.userId !== undefined && deps.isDailyLimited(await deps.getEffectiveAccess(req.userId)) ? req.userId : undefined;
			const decision = meteredUserId !== undefined
				? undefined
				: await deps.consumeRateLimit(
						req.userId === undefined
							? { bucket: "view-crawl", key: rateLimitKeyFromRequest(req), rule: deps.viewCrawlRateLimit }
							: { bucket: "view-crawl-signed-in", key: rateLimitKeyFromRequest(req), rule: deps.viewCrawlSignedInRateLimit },
					);
			if (decision !== undefined && !decision.allowed && !existing) {
				return { kind: "limited", articleUrl, retryAfterSeconds: decision.retryAfterSeconds };
			}
			const identity = decision === undefined || decision.allowed ? await deps.resolveSaveIdentity(validatedUrl) : undefined;
			if (identity?.status === "unresolved" && !existing) return { kind: "unresolved" };
			if (identity?.status === "resolved") {
				if (identity.url !== validatedUrl) {
					articleUrl = identity.url;
					existing = await deps.findArticleByUrl(articleUrl);
				}
				if (existing?.purgedAt) return { kind: "purged" };
				if (meteredUserId !== undefined && (!existing || identity.contentSourceUrl !== undefined)) {
					const claim = await deps.claimDailySaves({ userId: meteredUserId, urls: [articleUrl], reserve: true });
					notice = claim.notice;
					if (claim.refused.length > 0) {
						assert(claim.retryAfterSeconds !== undefined, "a refused daily-save claim carries Retry-After");
						return { kind: "daily-limited", articleUrl, retryAfterSeconds: claim.retryAfterSeconds, notice };
					}
				}
				wrapperCandidatesQueued = identity.contentSourceUrl !== undefined;
				if (!existing) {
					await startAnonymousCrawl({ identity: { ...identity, url: articleUrl }, userId: req.userId });
					started = true;
				} else if (identity.contentSourceUrl !== undefined) {
					if (isArchiveHost(identity.contentSourceUrl)) {
						await deps.pinContentSource({ articleUrl, contentSourceUrl: identity.contentSourceUrl, sourceOriginalUrl: identity.sourceOriginalUrl });
					}
					await deps.publishSaveAnonymousLink({ url: articleUrl, captureUrl: identity.contentSourceUrl, sourceOriginalUrl: identity.sourceOriginalUrl, saveAttemptId: newSaveAttemptId(), userId: req.userId });
					started = true;
				}
			}
		}
		if (existing !== null && !wrapperCandidatesQueued && !isPrefetchOrBot(req)) await deps.requestStaleCheck({ url: articleUrl, requester: staleCheckRequesterOf(req) });
		return started ? { kind: "started", articleUrl, existing, notice } : { kind: "existing", articleUrl, existing };
	};
}

function initSaveOnFirstVisit(deps: ViewDependencies, startFirstVisit: StartFirstVisit): SaveOnFirstVisit {
	return async ({ req, res, submittedUrl, articleUrl, existing, path }) => {
		const visit = await startFirstVisit({ req, validatedUrl: submittedUrl, stored: { articleUrl, existing } });
		if (visit.kind === "purged" || visit.kind === "unresolved") return visit;
		if (visit.kind === "limited") {
			if (req.userId !== undefined) return { kind: "signed-in-limited", retryAfterSeconds: visit.retryAfterSeconds };
			if (isCountableBrowserRequest({ req, ownHost: deps.ownHost })) {
				assert(req.visitorId, "visitor-id middleware must run before the /view router");
				deps.recordAnalyticsEvent(req, {
					stream: STREAMS.analytics,
					event: ANALYTICS_EVENTS.viewCrawlLimited,
					timestamp: deps.now().toISOString(),
					path,
					article_host: articleHostFrom(visit.articleUrl),
					visitor_hash: hashIp({ ip: viewerOf(req).ip, salt: deps.salt }),
					visitor_id: req.visitorId,
					is_authenticated: 0,
				});
			}
			if (!isPrefetchOrBot(req)) setLastViewUrl({ res, secure: deps.secureCookies }, visit.articleUrl);
			return { kind: "crawl-limited", retryAfterSeconds: visit.retryAfterSeconds };
		}
		if (visit.kind === "daily-limited") {
			deps.recordUngatedAnalyticsEvent(
				buildSaveRefusedEvent(
					{ now: deps.now, salt: deps.salt },
					{ req, path, status: 429, code: SAVE_REFUSAL_CODES.dailySaveLimit, client: saveClientOf(req) },
				),
			);
			return { kind: "daily-save-limited", retryAfterSeconds: visit.retryAfterSeconds, notice: visit.notice };
		}
		return { kind: "proceed", articleUrl: visit.articleUrl, existing: visit.existing, notice: visit.notice };
	};
}

function handleViewArticle(
	deps: ViewDependencies,
	reader: ReturnType<typeof initArticleReader>,
	buildArticleEpub: BuildArticleEpub,
	saveOnFirstVisit: SaveOnFirstVisit,
) {
	const resolveStoredArticle = initResolveStoredArticle(deps);
	return async (
		req: Request<{ splat: string[] }>,
		res: Response,
	): Promise<void> => {
		const queryIndex = req.originalUrl.indexOf("?");
		const originalPath = queryIndex === -1 ? req.originalUrl : req.originalUrl.slice(0, queryIndex);
		const encodedPath = originalPath.slice("/view/".length);
		const parsed = parseViewPath({ rawPath: req.params.splat.join("/"), encodedPath });
		if (parsed.kind === "redirect") {
			const queryString = queryIndex === -1 ? "" : req.originalUrl.slice(queryIndex);
			res.redirect(301, `${parsed.canonicalPath}${queryString}`);
			return;
		}
		const validation = deps.validateSaveableUrl(parsed.articleUrl);
		if (validation.status === "ERROR") {
			await renderError(deps, req, res, { title: t("saveError.noArticleUrl") });
			return;
		}
		// Collapse an adopted terminal URL onto the article it aliases before any
		// read/write, so viewing the terminal shows the deduped article and never
		// mints a real row on top of the inert alias marker.
		let { articleUrl, existing } = await resolveStoredArticle(validation.url, viewerFor(req.userId));

		// Freshness/conditional-GET is delegated to the stale-check Lambda so
		// /view never blocks on a remote crawl (Medium-hosted articles can take
		// 5-30s). On first visit we still write a stub synchronously so the page
		// has metadata to render and the existing summary/reader pollers see a row.
		// A purged (tombstoned) URL is gone: 404 above the first-visit save cascade
		// (so a visit can't re-stub it) and above the wantsMarkdown branch (so the
		// markdown surface 404s too). Metadata/OG never render because we return here.
		if (existing?.purgedAt) {
			sendComponent(req, res, Base(NotFoundPage({ trackSource: "not-found" }), await deps.buildBannerState(req)));
			return;
		}
		if (req.query.format === "epub") {
			if (isPrefetchRequest(req)) {
				res.status(204).end();
				return;
			}
			if (!existing) {
				sendComponent(req, res, Base(NotFoundPage({ trackSource: "not-found" }), await deps.buildBannerState(req)));
				return;
			}
			const stored = await deps.readArticleContent({ url: articleUrl, viewer: viewerFor(req.userId) });
			if (stored.kind !== "article") {
				sendComponent(req, res, Base(NotFoundPage({ trackSource: "not-found" }), await deps.buildBannerState(req)));
				return;
			}
			const title = existing.metadata.title;
			const summary = await deps.findGeneratedSummary({ url: articleUrl, viewer: viewerFor(req.userId), generatedContent: generatedContentOf(req) });
			const build = await buildArticleEpub({
				articleUrl,
				title,
				siteName: existing.metadata.siteName,
				sourceUrl: existing.destinationUrl,
				excerpt: existing.metadata.excerpt,
				summary,
				contentHtml: stored.body,
			});
			if (build.skippedOverBudget.length > 0 && isCountableBrowserRequest({ req, ownHost: deps.ownHost })) {
				assert(req.visitorId, "visitor-id middleware must run before the /view router");
				deps.recordAnalyticsEvent(req, {
					stream: STREAMS.analytics,
					event: ANALYTICS_EVENTS.epubImagesOverBudget,
					timestamp: deps.now().toISOString(),
					path: originalPath,
					article_host: articleHostFrom(articleUrl),
					skipped_count: build.skippedOverBudget.length,
					skipped_bytes: build.skippedOverBudget.reduce((total, image) => total + image.bytes, 0),
					embedded_bytes: build.embeddedBytes,
					visitor_id: req.visitorId,
					is_authenticated: req.userId ? 1 : 0,
				});
			}
			if (req.query.utm_source !== EPUB_SAMPLE_SOURCE) recordEpubResponse(deps, req, res, { event: ANALYTICS_EVENTS.epubDownloaded });
			res
				.status(200)
				.set({
					"Content-Type": "application/epub+zip",
					"Content-Disposition": `attachment; filename="${epubFilename({ title, destinationUrl: existing.destinationUrl })}"`,
					"Cache-Control": "private, no-cache",
					"X-Robots-Tag": "noindex",
					"Content-Signal": "search=no, ai-input=no, ai-train=no",
				})
				.send(Buffer.from(build.bytes));
			return;
		}
		const stubReadTime = calculateReadTime(0);
		const gated = isPubliclyWithheld(articleUrl);
		const save = await saveOnFirstVisit({ req, res, submittedUrl: validation.url, articleUrl, existing, path: originalPath });
		if (save.kind === "purged") {
			sendComponent(req, res, Base(NotFoundPage({ trackSource: "not-found" }), await deps.buildBannerState(req)));
			return;
		}
		if (save.kind === "signed-in-limited") {
			sendRateLimited(res, save.retryAfterSeconds);
			return;
		}
		if (save.kind === "crawl-limited") {
			res.set("Retry-After", String(save.retryAfterSeconds));
			sendComponent(req, res, Base(ViewCrawlLimitPage({ retryAfterSeconds: save.retryAfterSeconds }), await deps.buildBannerState(req)));
			return;
		}
		if (save.kind === "unresolved") {
			await renderError(deps, req, res, { title: t("view.error.unresolved"), statusCode: 422 });
			return;
		}
		if (save.kind === "daily-save-limited") {
			res.set("Retry-After", String(save.retryAfterSeconds));
			sendComponent(req, res, Base(ViewDailySaveLimitPage(renderDailySaveNotice(req, save.notice, "details")), await deps.buildBannerState(req)));
			return;
		}
		articleUrl = save.articleUrl;
		existing = save.existing;
		const fallbackDestination = articleDestinationUrl({ url: articleUrl, displayUrl: undefined });
		const renderStub: SavedArticle["metadata"] = { ...hostStubMetadata(fallbackDestination), wordCount: 0 };

		// Re-read metadata after any first-visit save. In production this returns
		// the stub we just wrote (the worker is async); in tests where the
		// in-memory worker fixture runs synchronously inside the awaited dispatch,
		// this picks up the parsed metadata the fixture wrote. A just-written stub
		// is not always visible on the immediately-following read (DynamoDB is
		// eventually consistent), so a transient miss renders the row we already
		// had or the stub we just wrote — pending, never a 500.
		const articleSnapshot = await deps.findArticleByUrl(articleUrl);
		const epubOffered = offersEpubDownload(articleSnapshot ?? existing ?? {});
		const pendingSnapshot: { metadata: SavedArticle["metadata"]; estimatedReadTime: Minutes } =
			existing ?? { metadata: renderStub, estimatedReadTime: stubReadTime };
		const snapshot = gated
			? { metadata: renderStub, estimatedReadTime: stubReadTime }
			: (articleSnapshot ?? pendingSnapshot);
		const metadata: SavedArticle["metadata"] = snapshot.metadata;
		const estimatedReadTime: Minutes = snapshot.estimatedReadTime;
		const destinationUrl = gated
			? fallbackDestination
			: (articleSnapshot?.destinationUrl ?? existing?.destinationUrl ?? fallbackDestination);

		const utmParams = collectUtmParams(req.query);
		const leadsWithEpub = leadsWithEpubOf(req);
		const pollUrlBuilder = pollUrlBuilderFor({ articleUrl, utmParams, section: requestedReaderSection(req.query.section), leadsWithEpub });
		const state = await reader.resolveReaderState({
			viewer: viewerFor(req.userId),
			generatedContent: generatedContentOf(req),
			article: { url: articleUrl, metadata, estimatedReadTime },
			pollUrlBuilder,
		});

		if (wantsMarkdown(req)) {
			const frontmatter = buildMarkdownFrontmatter({
				title: metadata.title,
				description: metadata.excerpt,
				canonicalUrl: articleUrl,
			});
			const articleMarkdown = state.content ? htmlToMarkdown(state.content) : "";
			sendComponent(req, res, MarkdownPage(`${frontmatter}\n\n${articleMarkdown}`));
			return;
		}

		const epubDownloadGuide = epubOffered ? viewEpubGuideFor(req, articleUrl) : undefined;
		const sendState = sendEpubRequestState(req.query);
		const epubSend = epubOffered ? viewEpubSendFor({ req, articleUrl, ready: sendState.ready }) : undefined;
		const endCta: ViewEndCta | undefined =
			req.userId === undefined && state.content !== undefined
				? {
						heading: t("view.endCta.heading"),
						signedByFounder: isFounderPost(articleUrl),
						lines: [freePlanStatement(), firstDaysStatement()],
						actions: endCtaActionsFor({ articleUrl, guide: epubDownloadGuide, leadsWithEpub, epubSend }),
					}
				: undefined;
		const endSend: ViewEndCta | undefined =
			req.userId !== undefined && epubSend !== undefined && state.content !== undefined && arrivedFromSend(sendState)
				? { heading: t("view.endCta.sendHeading"), signedByFounder: false, lines: [], actions: endCtaSendActions(epubSend) }
				: undefined;

		if (isCountableBrowserRequest({ req, ownHost: deps.ownHost })) {
			assert(req.visitorId, "visitor-id middleware must run before the /view router");
			deps.recordAnalyticsEvent(req, {
				stream: STREAMS.analytics,
				event: ANALYTICS_EVENTS.viewOpened,
				timestamp: deps.now().toISOString(),
				path: originalPath,
				article_host: articleHostFrom(articleUrl),
				visitor_hash: hashIp({ ip: viewerOf(req).ip, salt: deps.salt }),
				visitor_id: req.visitorId,
				is_authenticated: req.userId ? 1 : 0,
			});
			if (endCta !== undefined) {
				deps.recordAnalyticsEvent(
					req,
					buildViewEndCtaShownEvent(
						{ now: deps.now, salt: deps.salt },
						{ req, path: originalPath, articleHost: articleHostFrom(articleUrl) },
					),
				);
			}
		}
		if (req.userId === undefined && !isPrefetchOrBot(req)) {
			setLastViewUrl({ res, secure: deps.secureCookies }, articleUrl);
		}

		const saveTip = buildSaveTip(req, {
			kind: "article",
			mode: "gating",
			clickSurface: CLICK_SURFACES.readerPublic,
		});
		const actions: ViewAction[] = [
			pasteAnotherAction(),
			...(isPrivateItemUrl(articleUrl)
				? []
				: [
						saveAction({
							articleUrl,
							utmParams,
							saveTipState: offersSaveTip(state.readerView) ? saveTip.state : undefined,
							variant: leadsWithEpub && !readerContentUnavailable(state.readerView) ? "neutral" : "primary",
						}),
					]),
		];

		const showExtensionSuggestionBanner =
			readerContentUnavailable(state.readerView) && canOfferExtensionInstall(req);

		res.vary("User-Agent");
		sendComponent(
			req, res,
			Base(
				ViewPage({
					articleUrl,
					readerSection: { requested: requestedReaderSection(req.query.section), readerPath: viewPathFor(articleUrl), thresholdBytes: deps.readerSectionThresholdBytes },
					destinationUrl,
					appOrigin: deps.appOrigin,
					metadata,
					estimatedReadTime,
					content: state.content,
					crawl: state.crawl,
					readerPollUrl: state.readerPollUrl,
					summary: state.summary,
					summaryPollUrl: state.summaryPollUrl,
					actions,
					epubDownloadHref: state.content === undefined || !epubOffered ? undefined : viewEpubHref({ articleUrl, utmSource: "view-article" }),
					epubDownloadGuide,
					epubDownloadEmphasis: downloadEmphasisFor(leadsWithEpub),
					sendNoticeHtml: renderDailySaveNotice(req, save.notice ?? takeDailySaveNotice(req, res, deps.now())) +
						(epubSend === undefined ? "" : renderSendEpubNotice({ state: sendState, surface: WEB_SURFACE })),
					saveTip,
					extensionInstallUrl: readerPublicInstallUrl(req),
					crawlVersions: state.crawlVersions,
					readerNotice: readerNoticeOf(state.readerView),
					backLink: req.userId === undefined ? undefined : publicViewBackLink(),
					endCta: endCta ?? endSend,
					offersLocalHighlights:
						req.userId === undefined &&
						state.content !== undefined &&
						readerNoticeOf(state.readerView) === undefined &&
						!isPrivateItemUrl(articleUrl),
					now: deps.now(),
					signedIn: req.userId !== undefined,
				}),
				{ ...(await deps.buildBannerState(req)), showExtensionSuggestionBanner, extensionInstalled: isExtensionInstalled(req) },
			),
		);
	};
}

function handleViewPoll(deps: ViewDependencies, poll: ReturnType<typeof initArticleReader>["handleSummaryPoll"]) {
	const resolveStoredArticle = initResolveStoredArticle(deps);
	return async (req: Request, res: Response): Promise<void> => {
		const validation = deps.validateSaveableUrl(req.query.url);
		if (validation.status === "ERROR") {
			res.status(400).type("html").send("");
			return;
		}
		const { articleUrl, existing } = await resolveStoredArticle(validation.url, viewerFor(req.userId));
		// Stop the htmx poll chain once the URL is purged.
		if (existing?.purgedAt !== undefined) {
			res.status(404).type("html").send("");
			return;
		}
		const pollCount = Number(req.query.poll ?? "0");
		const utmParams = collectUtmParams(req.query);
		const leadsWithEpub = leadsWithEpubOf(req);
		const component = await poll({
			articleUrl,
			viewer: viewerFor(req.userId),
			generatedContent: generatedContentOf(req),
			enclosure: ABSENT_ENCLOSURE,
			articleId: undefined,
			pollCount,
			pollUrlBuilder: pollUrlBuilderFor({ articleUrl, utmParams, section: requestedReaderSection(req.query.section), leadsWithEpub }),
			readerSection: { requested: requestedReaderSection(req.query.section), readerPath: viewPathFor(articleUrl), thresholdBytes: deps.readerSectionThresholdBytes },
			offersFeedLinks: false,
			capture: NO_CAPTURE_WATCH,
			extensionInstallUrl: readerPublicInstallUrl(req),
			summaryToggleUrl: undefined,
			provenance: undefined,
			readerNotice: undefined,
			ocrPagesHold: undefined,
			saved: undefined,
			factsDisclosureFor: undefined,
			readerViewFailedOob: viewReaderViewFailedOob({ req, articleUrl, utmParams }),
			renderDownloadsOob: offersEpubDownload(existing ?? {})
				? (url) => renderViewDownloadsOob({ articleUrl: url, guide: viewEpubGuideFor(req, url), emphasis: downloadEmphasisFor(leadsWithEpub) })
				: undefined,
			renderShareOob: existing === null
				? undefined
				: (state) => renderViewShareUpgradeOob({ articleUrl, destinationUrl: existing.destinationUrl, title: existing.metadata.title, appOrigin: deps.appOrigin, state }),
			highlightShareFor: undefined,
		});
		res.vary("User-Agent");
		sendComponent(req, res, FreshForComponent(component, {
			ifNoneMatch: req.get("If-None-Match"),
			cspNonce: requireCspNonce(req),
			cacheControl: "private, no-cache",
		}));
	};
}

function viewEpubSendFor(input: {
	req: Request;
	articleUrl: string;
	ready: SendEpubDestination | undefined;
}): SendEpubActions | undefined {
	if (isNativeSurface(input.req)) return undefined;
	return { articleUrl: input.articleUrl, returnPath: viewPathFor(input.articleUrl), ready: input.ready, source: "view-end-cta", surface: WEB_SURFACE };
}

function viewEpubGuideFor(req: Request, articleUrl: string): EpubDownloadGuide | undefined {
	if (isNativeSurface(req)) return undefined;
	return epubDownloadGuideFor({
		osFamily: classifyOsFamily(req.get("user-agent")),
		downloadHref: viewEpubHref({ articleUrl, utmSource: "view-article" }),
		learnMoreHref: withClickSurface(
			withInternalTracking(KINDLE_GUIDE_PATH, { source: "view-article", content: EPUB_GUIDE_CONTENT }),
			CLICK_SURFACES.readerPublic,
		),
	});
}

function redirectMixedCaseMount(req: Request, res: Response, next: NextFunction): void {
	const lowercaseMount = req.baseUrl.toLowerCase();
	if (req.baseUrl === lowercaseMount) {
		next();
		return;
	}
	res.redirect(301, `${lowercaseMount}${req.url}`);
}

export function initViewRoutes(deps: ViewDependencies): Router {
	const router = express.Router();
	const reader = initArticleReader(buildArticleReaderDeps(deps));
	const buildArticleEpub = initBuildArticleEpub({
		readArticleImage: deps.readArticleImage,
		logError: deps.logError,
		now: deps.now,
	});
	const startFirstVisit = initStartFirstVisit(deps);
	const saveOnFirstVisit = initSaveOnFirstVisit(deps, startFirstVisit);
	router.use(redirectMixedCaseMount);

	const book = initBookRoutes({
		...deps,
		startFirstVisit,
		buildBookEpub: initBuildBookEpub({ readArticleImage: deps.readArticleImage, logError: deps.logError }),
	});

	router.get("/", handleViewRoot(deps));
	router.get("/book", book.page);
	router.get("/book/status", book.status);
	router.get("/summary", handleViewPoll(deps, reader.handleSummaryPoll));
	router.get("/reader", handleViewPoll(deps, reader.handleReaderPoll));
	router.get("/epub-status", initEpubStatusRoute({ ...deps, saveOnFirstVisit }));
	router.get<string, { splat: string[] }>("/*splat", handleViewArticle(deps, reader, buildArticleEpub, saveOnFirstVisit));

	return router;
}
