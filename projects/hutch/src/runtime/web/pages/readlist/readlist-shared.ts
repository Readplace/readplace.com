import { asksForWholeBook, mayReadInSections, readsInSections } from "./book-section-rule";
import type { ReadBookSection } from "../../../providers/reader-book/reader-book";
import type { BookTextIndex } from "../../../providers/reader-book/s3-reader-book";
import { isNativeSurface, nativeSurfaceOf, surfaceQuery, surfaceOf } from "@packages/web-shell";
import { renderDailySaveNotice, takeDailySaveNotice } from "./daily-save-notice";
import { HAND_PICKED_SCOPE } from "./built-in-readlists";
import type { SendEpubActions } from "../../shared/epub/send-epub-actions.component";
import type { SendEpubDestination } from "../../shared/epub/send-epub-email";
import {
	type ReaderSectionInput,
	WEB_BOOK_THRESHOLD_BYTES,
	type ReaderSectionRequest,
	requestedReaderSection,
} from "../../shared/article-body/reader-slot/section-pages";
import { renderedLockFor, standingOf, type UpgradeStanding, upgradeOfferFor } from "../../shared/upgrade-offer/upgrade-offer";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchReader } from "@packages/translations/hutch-reader";
import { isFreePlanBannerDismissed } from "./free-plan-banner-dismiss";

import {
	DISMISS_COOKIE_NAME,
} from "@packages/onboarding-extension-signal";
import type { Request, Response, } from "express";
import { z } from "zod";
import type { ReaderArticleHashId, SaveableUrlErrorCode } from "@packages/domain/article";
import {
	EmailLinkOrdinalSchema,
	inboxEmailPath,
	parseEmailIssueArticleUrl,
} from "@packages/domain/inbox";
import type { IssueLinksSectionInput } from "../../shared/issue-links/issue-links.component";
import { type IssueLinksActivity, issueLinksActivity } from "../../shared/issue-links/issue-links-activity";
import type { ReaderProvenance } from "../../shared/article-body/article-header/provenance-label";
import type { UserId } from "@packages/domain/user";
import { buildKeepOfferShownEvent, KEEP_OFFER_SURFACES, classifyDeviceClass, classifyOsFamily, type SaveClient, } from "@packages/web-analytics";
import type { ImportSkippedViewModel } from "./readlist.viewmodel";
import { NEXT_READ_MINIMUM_SAVES, hasEnoughSavesForNextRead } from "@packages/domain/article";
import type {
	FindArticlesResult,
	ReadlistDefinitionData,
} from "@packages/provider-contracts/article-store";
import type {
	ArticleCrawl,
	FindArticleCrawlStatuses,
} from "@packages/provider-contracts/article-crawl";
import type {
	FindGeneratedSummaries,
} from "@packages/provider-contracts/article-summary";
import { initArticleReader } from "../../shared/article-reader/article-reader";
import { captureWatchQuery, } from "../../shared/article-reader/capture-watch";
import type { PollUrlBuilder, } from "../../shared/article-reader/article-reader.types";
import { EPUB_GUIDE_CONTENT, epubDownloadGuideFor, KINDLE_GUIDE_PATH, type EpubDownloadGuide } from "../../shared/epub/epub-download-guide";
import { articleEpubHref, ownerArticleEpubHref } from "../../shared/epub/epub-link";
import {
	initDeleteArticleFromAllReadlists,
	initDeleteArticleFromReadlist,
	initDeleteArticleHighlightsUnlessSavedElsewhere,
	initDeleteReadingPlaceUnlessSavedElsewhere,
	initPublishLinkDequeuedUnlessSavedElsewhere,
	initSaveArticleAtReadlistTop, initSaveArticleFromUrl,
} from "@packages/save-article";
import type {
	FindPastReads,
	FindRelatedArticles,
	PastReads,
	RelatedArticles,
} from "@packages/provider-contracts/related-articles";
import { Base, } from "../../base.component";
import {
	requireCspNonce,
	sendComponent,
	withInternalTracking,
} from "@packages/web-shell";
import { wantsSiren } from "../../content-negotiation";
import { FreshForComponent } from "../../conditional-get";
import { buildSaveTip } from "../../shared/save-tip/save-tip.component";
import {
	parseReadlistUrl,
	READLIST_PATH,
	readlistReturnQuery,
	type ReadlistUrlState,
} from "./readlist.url";
import {
	type ReadlistContext,
	initResolveReadlistContext,
	mainlineReadlistContext,
	sessionIdOf,
} from "./readlist-context";
import { composeReadlistNav } from "./readlist-nav-layout";
import { readlistScopedStore } from "./readlist-scoped-store";
import { MINUTES_TO_SPARE } from "./readlist-minutes/longest-within";
import { renderReadlistMinutes } from "./readlist-minutes/readlist-minutes.component";
import { initFindMinutesToSpare, minutesToSpareOffered } from "./readlist-minutes/readlist-minutes.load";
import {
	pinnedReadlistSlugs,
	type ReadlistSlug,
	type ReadlistRef,
	readlistsHoldingArticle,
	readerReadlists,
	DEFAULT_READLIST_SLUG,
	type UnreadCheckView,
	unreadCheckView,
} from "@packages/domain/readlist";
import {
	type ReaderReadlistFiling,
	buildReaderReadlistFiling,
} from "./reader-readlist-filing";
import { ReadlistPage } from "./readlist.component";
import { initFindNonEmptyReadlists } from "./readlist-holdings";
import { buildReadlistRail } from "./readlist-rail";
import { tabQuery } from "./readlist.tabs";
import type { MoveFlash, StatusFlash } from "./readlist.error";
import { toReadlistViewModel } from "./readlist.viewmodel";
import { formatReaderDocumentTitle, } from "../reader/reader.component";
import { GMAIL_ONBOARDING_VERSION, NO_CLIENT_ONBOARDING_VERSION, ONBOARDING_VERSION, hasOutstandingGmailStep, hasOutstandingSmartReadlistStep, hasOutstandingStep, onboardingVersion } from "../../onboarding/onboarding.steps";
import { gmailConnectionState, } from "@packages/domain/gmail";
import { canConnectGmail } from "../integrations/gmail-connection-access";
import {
	isExtensionInstalled,
	isExtensionSavedArticle,
	advertisedPlatformOf,
} from "../../onboarding/extension-install";
import type {
	GetOnboardingSignals,
	NativeAppPlatform,
} from "@packages/provider-contracts/onboarding-signals";
import type { InstallableClientOnboarding, OnboardingContext } from "../../onboarding/onboarding.types";
import type { AdvertisedClientNameInCategory } from "@packages/supported-clients";
import { type EffectiveAccess, hasPaidFeatures } from "@packages/subscription-access";
import type { ArticleDiscoveryQuery, GeneratedContentAccess, ReadlistFilter, ReadingPlace, SavedArticle, ShownSummary, Viewer } from "@packages/domain/article";
import { generatedContentOf } from "../../generated-content-of";
import { offersEpubDownload, ownedEnclosuresByUrl, resolveArticleDiscovery, viewerFor } from "@packages/domain/article";
import type { IssueLinksOnViewSurface } from "@packages/provider-contracts/events";
import { overlayResolution } from "../../../domain/resolve-on-view/request-resolution-on-view";
import { requestCanCapture } from "../../onboarding/capture-capable-request";
import { OFFLINE_REQUEST_HEADER } from "../../shared/offline-reader/offline-cache";
import { isPrefetchOrBot } from "../../shared/prefetch-request";
import type { ReadlistDependencies } from "./readlist-dependencies.types";
import type { LogError } from "@packages/logger";

/** Client devices dismiss the version of their applicable checklist. Accounts
 * eligible for Gmail include it in that version; other accounts retain their
 * existing token. The no-client notice keeps its stable, independent token.
 * GET and POST use the same device and access predicates. */
export function dismissTokenFor({ hasClient, gmailEligible }: { hasClient: boolean; gmailEligible: boolean }): string {
	if (!hasClient) return NO_CLIENT_ONBOARDING_VERSION;
	return gmailEligible ? GMAIL_ONBOARDING_VERSION : ONBOARDING_VERSION;
}

export const SaveArticleReadlistsSchema = z.array(z.string()).optional().catch(undefined);

export async function loadSummaries(params: {
	findGeneratedSummaries: FindGeneratedSummaries;
	articles: readonly SavedArticle[];
	viewer: Viewer;
	generatedContent: GeneratedContentAccess;
	logError: LogError;
}): Promise<Map<string, ShownSummary | undefined>> {
	const { findGeneratedSummaries, articles, viewer, generatedContent, logError } = params;
	const urls = articles.filter((article) => article.bookmark === undefined).map((article) => article.url);
	try {
		const byUrl = await findGeneratedSummaries({ urls, viewer, generatedContent });
		return new Map(urls.map((url) => [url, byUrl.get(url)] as const));
	} catch (error) {
		// A whole-batch transport failure degrades every card to "no summary chip"
		// (the same visible outcome the old per-item allSettled produced), but log
		// it — the previous silent swallow made this class of failure invisible.
		logError("Failed to batch-load article summaries", error instanceof Error ? error : undefined);
		return new Map(urls.map((url) => [url, undefined] as const));
	}
}

export async function loadCrawls(
	findArticleCrawlStatuses: FindArticleCrawlStatuses,
	articles: readonly SavedArticle[],
	logError: LogError,
): Promise<Map<string, ArticleCrawl | undefined>> {
	const urls = articles.filter((article) => article.bookmark === undefined).map((article) => article.url);
	try {
		const byUrl = await findArticleCrawlStatuses(urls);
		return new Map(urls.map((url) => [url, byUrl.get(url)] as const));
	} catch (error) {
		logError("Failed to batch-load article crawl statuses", error instanceof Error ? error : undefined);
		return new Map(urls.map((url) => [url, undefined] as const));
	}
}

export const joinedSurfaceQuery = (surfaceQuery: string): string =>
	surfaceQuery === "" ? "" : `&${surfaceQuery}`;

export const relatedPollUrlFor = (params: {
	articleId: string;
	pollCount: number;
	surfaceQuery: string;
}): string =>
	`${READLIST_PATH}/${params.articleId}/related?poll=${params.pollCount}${joinedSurfaceQuery(params.surfaceQuery)}`;

export async function loadRelatedArticles(
	findRelatedArticles: FindRelatedArticles,
	article: SavedArticle,
	generatedContent: GeneratedContentAccess,
	logError: LogError,
): Promise<RelatedArticles> {
	try {
		return await findRelatedArticles({
			userId: article.userId,
			url: article.url,
			generatedContent,
		});
	} catch (error) {
		logError(
			"Failed to load related articles",
			error instanceof Error ? error : undefined,
		);
		return { status: "pending" };
	}
}

export const pastReadsPollUrlFor = (params: {
	articleId: string;
	pollCount: number;
	surfaceQuery: string;
	readlist?: ReadlistSlug;
}): string =>
	`${READLIST_PATH}/${params.articleId}/topic-reads?poll=${params.pollCount}${joinedSurfaceQuery(params.surfaceQuery)}${joinedSurfaceQuery(readlistReturnQuery({ readlist: params.readlist }).slice(1))}`;

const { t: tReader } = readerTranslator(hutchReader);

export const NO_PAST_READS: PastReads = { status: "ready", items: [] };

export function nextReadLocksFor(input: { req: Request; access: EffectiveAccess }): readonly string[] {
	return renderedLockFor({
		offer: upgradeOfferFor(input),
		gated: true,
		key: "next-read",
		label: tReader("reader.nextRead.lock"),
		controlClass: "btn btn--neutral btn--m",
		source: "reader",
	});
}

export async function loadPastReads(
	findPastReads: FindPastReads,
	article: SavedArticle,
	sourceReadlist: ReadlistSlug,
	generatedContent: GeneratedContentAccess,
	logError: LogError,
): Promise<PastReads> {
	try {
		return await findPastReads({
			userId: article.userId,
			url: article.url,
			sourceReadlist,
			generatedContent,
		});
	} catch (error) {
		logError(
			"Failed to load previously read on this topic",
			error instanceof Error ? error : undefined,
		);
		return { status: "pending" };
	}
}

export function pastReadsPresentation(input: { pastReads: PastReads; now: Date }): {
	pastReads: PastReads;
	budgetBlocked: boolean;
} {
	const pastReads = input.pastReads;
	if (pastReads.status === "budget-limited") {
		return pastReads.until > input.now
			? { pastReads, budgetBlocked: true }
			: { pastReads: { status: "pending" }, budgetBlocked: false };
	}
	if (pastReads.status === "ready" && pastReads.budgetBlockedUntil !== undefined) {
		return { pastReads, budgetBlocked: pastReads.budgetBlockedUntil > input.now };
	}
	return { pastReads, budgetBlocked: false };
}

export const NO_READLIST_FILTER: ReadlistFilter = { time: [], saved: [] };

export const SAVE_ROUTE = {
	saveArticle: "/",
	saveArticles: "/save-articles",
	save: "/save",
	saveContent: "/save-content",
} as const;

/** Root ("/") maps to READLIST_PATH alone; appending it would record a spurious "/queue/" trailing slash. */
const saveIntentPath = (route: string): string =>
	route === "/" ? READLIST_PATH : `${READLIST_PATH}${route}`;

export const SAVE_INTENT_PATH = {
	saveArticle: saveIntentPath(SAVE_ROUTE.saveArticle),
	saveArticles: saveIntentPath(SAVE_ROUTE.saveArticles),
	save: saveIntentPath(SAVE_ROUTE.save),
	saveContent: saveIntentPath(SAVE_ROUTE.saveContent),
} as const;


export const downloadsOwnerEpub = (req: Request): boolean =>
	nativeSurfaceOf(req) !== "android";

export const readerEpubHrefFor = (
	req: Request,
	params: { article: SavedArticle; appClient: SaveClient | undefined },
): string =>
	downloadsOwnerEpub(req)
		? ownerArticleEpubHref({ articleId: params.article.id.value, appClient: params.appClient })
		: articleEpubHref({ articleUrl: params.article.url, utmSource: "reader", appClient: params.appClient });

export function readerReadlistFilingFrom(input: {
	article: SavedArticle;
	definitions: readonly ReadlistDefinitionData[];
	saves: readonly { readlist?: ReadlistSlug }[];
	signals: Awaited<ReturnType<GetOnboardingSignals>>;
	returnTo: string;
	filed: readonly ReadlistSlug[];
}): ReaderReadlistFiling {
	return buildReaderReadlistFiling({
		articleId: input.article.id.value,
		definitions: input.definitions,
		saves: input.saves,
		returnTo: input.returnTo,
		filed: input.filed,
		markStatusConfirmGated:
			readerReadlists(input.definitions).length > 1 &&
			input.signals.markReadAcrossQueuesAckedAt === undefined,
	});
}

/** Whose install/save signals a device's platform reads: a native app's own
 * server-side pair, or `undefined` for the extension's same-browser cookies.
 * Every platform is answered explicitly, so a new content-capture client is a
 * compile error here until it is told which signals it ticks — a phone app
 * silently reading another phone's pair would tick a step on a device the user
 * does not have. */
const NATIVE_APP_SIGNAL_PLATFORM = {
	iphone: "ios",
	android: "android",
	firefox: undefined,
	chrome: undefined,
} as const satisfies Record<AdvertisedClientNameInCategory<"contentCapture">, NativeAppPlatform | undefined>;

export const ISSUE_LINK_SAVED_PARAM = "issue_link_saved";

export const ISSUE_LINK_DAILY_LIMIT_PARAM = "issue_link_daily_limit";

export const ISSUE_LINKS_MAX_POLLS = 40;

export interface IssueLinksPanel {
	section: IssueLinksSectionInput;
	activity: IssueLinksActivity;
}

export function initReadlistShared(deps: ReadlistDependencies) {
	const saveArticleFromUrl = initSaveArticleFromUrl(deps);
	const saveArticleAtReadlistTop = initSaveArticleAtReadlistTop({
		allocateSavedAt: deps.allocateSavedAt,
		saveArticleFromUrl,
	});
	const sourcesEligible = async (userId: UserId, slug: ReadlistSlug) => slug === DEFAULT_READLIST_SLUG || await storeFor(slug).countArticlesByUser({ userId, status: "unread", countLimit: 101 }) >= 101;
	const resolveContext = initResolveReadlistContext({
		sourcesEligible,
		listReadlistDefinitions: deps.listReadlistDefinitions,
		findSessionReadlistFilter: deps.findSessionReadlistFilter,
	});

	const resolveReadlistContext = (req: Request, userId: UserId, home?: Parameters<typeof resolveContext>[2]) =>
		resolveContext(req, userId, home, wantsSiren(req));

	/** Mutation and redirect handlers read the addressed readlist from the URL alone.
	 * A shape-valid readlist the reader does not own binds to a partition holding no
	 * rows, so the write no-ops on its `attribute_exists` condition and the reader
	 * lands back on a listing the next GET resolves for real. */
	const requestReadlistContext = (req: Request): ReadlistContext => ({
		...mainlineReadlistContext(req.query),
		state: parseReadlistUrl(req.query),
	});

	/** The one place a request's readlist decides which rows it reads and writes.
	 * The default readlist answers with the untouched mainline dependencies, so every
	 * handler below runs today's code path byte for byte unless a reader addressed
	 * one of their own readlists. */
	const storeFor = (readlist: ReadlistSlug, source?: ReadlistUrlState["managedSource"], senders?: ReadlistUrlState["senders"]) => readlistScopedStore(deps, readlist, source, senders);

	const rememberReadlistFilter = async (req: Request, filter: ReadlistFilter): Promise<void> => {
		const sessionId = sessionIdOf(req);
		if (sessionId === undefined) return;
		await deps.setSessionReadlistFilter({ sessionId, filter });
	};

	const storeDiscoveryOf = (req: Request, state: Pick<ReadlistUrlState, "discovery">, now = deps.now()): ArticleDiscoveryQuery | undefined =>
		state.discovery === undefined ? undefined : resolveArticleDiscovery({ ...state.discovery, now, generatedContent: generatedContentOf(req) });

	const findNonEmptyReadlists = initFindNonEmptyReadlists({ countReadlistArticles: deps.countReadlistArticles });

	const findSavedUrl = (readlist: ReadlistSlug) => async (id: ReaderArticleHashId, userId: UserId) =>
		await deps.findArticleUrlById(id) ?? (await storeFor(readlist).findArticleById(id, userId))?.url ?? null;

	const articleDeletion = {
		publishLinkDequeued: initPublishLinkDequeuedUnlessSavedElsewhere(deps),
		deleteArticleHighlights: initDeleteArticleHighlightsUnlessSavedElsewhere(deps),
		deleteReadingPlace: initDeleteReadingPlaceUnlessSavedElsewhere(deps),
	};

	const deleteArticleFromAllReadlists = (readlist: ReadlistSlug) => initDeleteArticleFromAllReadlists({
		...articleDeletion,
		findArticleUrlById: findSavedUrl(readlist),
		deleteArticle: deps.deleteArticle,
		deleteReadlistArticle: deps.deleteReadlistArticle,
		listUserSavesForUrl: deps.listUserSavesForUrl,
	});

	const deleteArticleFromReadlistFor = (readlist: ReadlistSlug) =>
		initDeleteArticleFromReadlist({
			...articleDeletion,
			findArticleUrlById: findSavedUrl(readlist),
			deleteArticle: storeFor(readlist).deleteArticle,
		});

	const purgeArticleFromReadlistFor = (readlist: ReadlistSlug) =>
		initDeleteArticleFromReadlist({
			...articleDeletion,
			findArticleUrlById: findSavedUrl(readlist),
			deleteArticle: (id, userId) => deps.purgeReadlistArticle({ id, userId, readlist }),
		});

	/** An onboarding signal is non-essential bookkeeping that sits on the critical
	 * path of the app's readlist load and every save. Unlike the extension's
	 * equivalent — a Set-Cookie header that cannot fail — these writes hit DynamoDB
	 * and can throw (a transient error, or `assert(row)` firing for a token that
	 * outlived a deleted account). Swallow and log so the bookkeeping can never
	 * turn a successful save into a 500 or break the iPhone app's readlist load; the
	 * signal is allowed to lag a render and catch up on the next request. */
	const recordOnboardingSignalBestEffort = async (record: () => Promise<void>): Promise<void> => {
		try {
			await record();
		} catch (error) {
			deps.logError(
				"Failed to record onboarding signal",
				error instanceof Error ? error : undefined,
			);
		}
	};

	const reader = initArticleReader({
		findArticleCrawlStatus: deps.findArticleCrawlStatus,
		findGeneratedSummary: deps.findGeneratedSummary,
		readArticleContent: deps.readArticleContent,
		findArticleByUrl: deps.findArticleByUrl,
		findItemOwner: deps.findItemOwner,
		findArticleFreshness: deps.findArticleFreshness,
		findArticleCrawlVersions: deps.findArticleCrawlVersions,
		appOrigin: deps.appOrigin,
		now: deps.now,
		formatDocumentTitle: formatReaderDocumentTitle,
		requestResolutionOnView: deps.requestResolutionOnView,
	});
	function pollUrlBuilderFor(
		req: Request,
		articleId: string,
		section: ReaderSectionRequest = requestedReaderSection(req.query.section),
	): PollUrlBuilder {
		const readlist = readlistReturnQuery(parseReadlistUrl(req.query)).slice(1);
		const surface = `${readlist === "" ? "" : `&${readlist}`}${joinedSurfaceQuery(surfaceQuery(surfaceOf(req)))}${section === undefined ? "" : `&section=${section}`}`;
		return {
			summary: (n) => `${READLIST_PATH}/${articleId}/summary?poll=${n}${surface}`,
			reader: (n, capture) =>
				`${READLIST_PATH}/${articleId}/reader?poll=${n}${captureWatchQuery(capture)}${surface}`,
		};
	}

	const readOwnerBookSection = async (
		req: Request,
		article: SavedArticle,
		place: ReadingPlace | undefined,
	): ReturnType<ReadBookSection> => {
		const request = { req, wordCount: article.metadata.wordCount };
		if (!mayReadInSections(request)) return undefined;
		const part = await deps.readBookSection({
			url: article.url,
			requested: requestedReaderSection(req.query.section),
			place,
			viewer: viewerFor(req.userId),
		});
		if (part === undefined || !readsInSections({ ...request, text: part.book.text })) return undefined;
		return asksForWholeBook(req) && part.book.wholeBytes <= deps.readerSectionThresholdBytes ? undefined : part;
	};

	const ownerReaderSection = (req: Request, article: SavedArticle, text?: BookTextIndex): ReaderSectionInput => {
		const readlist = requestReadlistContext(req).state.readlist;
		return {
			requested: requestedReaderSection(req.query.section),
			readerPath: readerPathForReadlist(req)(article.id.value, readlist === DEFAULT_READLIST_SLUG ? undefined : readlist),
			thresholdBytes: readsInSections({ req, wordCount: article.metadata.wordCount, text })
				? Math.min(deps.readerSectionThresholdBytes, WEB_BOOK_THRESHOLD_BYTES)
				: deps.readerSectionThresholdBytes,
		};
	};

	// A past-read match opens where the reader owns it: the destination readlist
	// (resolved server-side, absent for the default list) rides the `queue` param
	// alongside the preserved native-surface markers.
	const readerPathForReadlist =
		(req: Request) =>
		(articleId: string, readlist?: ReadlistSlug): string => {
			const parts: string[] = [];
			const surface = surfaceQuery(surfaceOf(req));
			if (surface !== "") parts.push(surface);
			if (readlist === HAND_PICKED_SCOPE) parts.push("scope=hand-picked");
			else if (readlist !== undefined) parts.push(`queue=${encodeURIComponent(readlist)}`);
			const query = parts.join("&");
			return query === ""
				? `${READLIST_PATH}/${articleId}/view`
				: `${READLIST_PATH}/${articleId}/view?${query}`;
		};

	const issueLinksPanelFor = async (
		req: Request,
		article: SavedArticle,
		panel: { returnTo: string; pollCount: number },
	): Promise<IssueLinksPanel | undefined> => {
		const issue = parseEmailIssueArticleUrl(article.url);
		if (issue === undefined) return undefined;
		const key = { userId: article.userId, receivedAtMessageId: issue.receivedAtMessageId };
		const [{ links, meta }, sweep] = await Promise.all([
			deps.listIssueLinks(key),
			deps.findIssueLinkSweep(key),
		]);
		const extraction = meta === undefined ? "pending" : meta.extractionFailed ? "failed" : "finished";
		const activity = issueLinksActivity({ links, extraction, sweep: sweep?.sweep, now: deps.now() });
		const pollUrl = new URL(`${READLIST_PATH}/${article.id.value}/issue-links`, deps.appOrigin);
		pollUrl.searchParams.set("poll", String(panel.pollCount + 1));
		pollUrl.searchParams.set("returnTo", panel.returnTo);
		return {
			activity,
			section: {
				links,
				extraction,
				saveStates: await deps.findIssueLinkSaveStates({ userId: article.userId, urls: links.map((link) => link.url) }),
				justSaved: EmailLinkOrdinalSchema.safeParse(req.query[ISSUE_LINK_SAVED_PARAM]).data,
				dailyLimitReached: EmailLinkOrdinalSchema.safeParse(req.query[ISSUE_LINK_DAILY_LIMIT_PARAM]).success,
				saveUrl: withInternalTracking(`${READLIST_PATH}/${article.id.value}/issue-links`, {
					source: "reader",
					content: "save-issue-link",
				}),
				returnTo: panel.returnTo,
				inboxHref: withInternalTracking(`${inboxEmailPath(issue.receivedAtMessageId)}?tab=articles`, {
					source: "reader",
					content: "open-issue-in-inbox",
				}),
				checking: activity.outstanding,
				pollUrl: activity.outstanding && panel.pollCount < ISSUE_LINKS_MAX_POLLS ? `${pollUrl.pathname}${pollUrl.search}` : undefined,
			},
		};
	};

	const readerReturnPath = (req: Request, articleId: string): string =>
		readerPathForReadlist(req)(articleId, requestReadlistContext(req).state.readlist === HAND_PICKED_SCOPE ? HAND_PICKED_SCOPE : undefined);

	const epubSendFor = (input: {
		req: Request;
		article: SavedArticle;
		ready: SendEpubDestination | undefined;
	}): SendEpubActions | undefined =>
		parseEmailIssueArticleUrl(input.article.url) !== undefined || !offersEpubDownload(input.article)
			? undefined
			: {
					articleUrl: input.article.url,
					returnPath: readerReturnPath(input.req, input.article.id.value),
					ready: input.ready,
					source: "reader",
					surface: surfaceOf(input.req),
				};

	const epubGuideFor = (req: Request, article: SavedArticle): EpubDownloadGuide | undefined =>
		isNativeSurface(req) || parseEmailIssueArticleUrl(article.url) !== undefined
			? undefined
			: epubDownloadGuideFor({
					osFamily: classifyOsFamily(req.get("user-agent")),
					downloadHref: readerEpubHrefFor(req, { article, appClient: undefined }),
					learnMoreHref: withInternalTracking(KINDLE_GUIDE_PATH, { source: "reader", content: EPUB_GUIDE_CONTENT }),
				});

	/** Resolves how far the account is toward the Next Read minimum, capped at it.
	 * Once the milestone is stamped the answer is the cap and no count is issued,
	 * which is both what makes the step sticky against later deletions and what
	 * keeps a bounded COUNT query off the steady-state `/queue` render. Stamping
	 * here memoises an observation the same request already made — the account
	 * really does hold that many saves — rather than mutating anything the user
	 * can see, which is why it is allowed on a GET. */
	const resolveSavedCount = async (
		userId: UserId,
		nextReadMinimumReachedAt: Date | undefined,
	): Promise<number> => {
		if (nextReadMinimumReachedAt) {
			return NEXT_READ_MINIMUM_SAVES;
		}
		const savedCount = await deps.countArticlesByUser({
			userId,
			countLimit: NEXT_READ_MINIMUM_SAVES,
		});
		if (hasEnoughSavesForNextRead(savedCount)) {
			await recordOnboardingSignalBestEffort(() =>
				deps.recordNextReadMinimumReached({ userId }),
			);
		}
		return savedCount;
	};

	const resolveSmartCount = async (
		userId: UserId, reachedAt: Date | undefined, lists: readonly ReadlistDefinitionData[],
	): Promise<number | undefined> => {
		if (reachedAt) return 10;
		if (!lists.length) return 0;
		try {
			const count = await deps.countSmartReadlistArticles({ userId, readlists: lists.map(({ slug }) => slug) });
			if (count === 10) {
				try {
					await deps.recordSmartReadlistMinimumReached({ userId });
				} catch (error) {
					if (!(await deps.getOnboardingSignals({ userId, consistentRead: true })).smartReadlistMinimumReachedAt) throw error;
				}
			}
			return count;
		} catch (error) {
			deps.logError("Failed to resolve Smart Readlist progress", error instanceof Error ? error : undefined);
			return undefined;
		}
	};

	const resolveSmartReadlist = async (
		userId: UserId, signals: Awaited<ReturnType<typeof deps.getOnboardingSignals>> | undefined,
		definitions: readonly ReadlistDefinitionData[], active: ReadlistSlug,
	) => {
		const configured = definitions.filter((list) => list.filing?.mode === "smart");
		const candidates = configured.length ? configured : definitions;
		const nav = composeReadlistNav({
			readlists: readerReadlists(definitions),
			pinned: pinnedReadlistSlugs(definitions),
			currentSlug: active,
		});
		const candidateSlugs = new Set(candidates.map((list) => list.slug));
		const target = candidateSlugs.has(active) ? active : [...nav.railEntries, ...nav.moreEntries]
			.find((list) => candidateSlugs.has(list.slug))?.slug;
		return {
			count: signals ? await resolveSmartCount(userId, signals.smartReadlistMinimumReachedAt, configured) : undefined,
			target,
			configured: configured.length > 0,
			viewingTarget: target === active,
		};
	};

	const gmailEligibleFor = (req: Request, access: EffectiveAccess): boolean =>
		deps.findGmailConnectionByUserId !== undefined &&
		req.verificationStatus?.state !== "locked" && canConnectGmail(access);

	/** Resolves the onboarding-checklist signals for an authenticated `/queue`
	 * HTML render.
	 *
	 * Completion source is resolved by platform: iPhone reads the per-user
	 * server-side iOS signal (Safari can't see the app's cookies); every other
	 * platform reads the same-browser extension liveness/save cookies.
	 *
	 * Dismissal compares the cookie against {@link dismissTokenFor} for the device
	 * class. Client devices additionally require the install step complete in *this*
	 * context: the dismiss button only appears once every step is done, so a dismiss
	 * without `installed` means a different context (a different browser, or a phone
	 * whose app isn't signed in) — re-show so the user can finish here. When a client
	 * later ships for a currently-clientless device, hasClient flips true and the read
	 * falls through to this `installed && …` arm, where the no-client token no longer
	 * matches and the new client isn't installed, so onboarding re-appears.
	 * Outstanding Gmail always overrides a whole-checklist dismissal; its own
	 * permanent dismissal is account-scoped and independent of this cookie. */
	const resolveOnboardingSignals = async (
		req: Request, userId: UserId, access: EffectiveAccess,
		definitions: readonly ReadlistDefinitionData[], active: ReadlistSlug,
	) => {
		const advertisedPlatform = advertisedPlatformOf(req);
		const hasClient = advertisedPlatform !== undefined;
		const dismissCookie = req.cookies?.[DISMISS_COOKIE_NAME];
		const gmailEligible = gmailEligibleFor(req, access);
		const dismissTokenMatches = dismissCookie === dismissTokenFor({ hasClient, gmailEligible });
		const onboardingCompletedBefore =
			dismissCookie !== undefined && dismissCookie !== NO_CLIENT_ONBOARDING_VERSION;
		const [signals, connection] = await Promise.all([
			deps.getOnboardingSignals({ userId }).catch((error: unknown) => {
				deps.logError("Failed to read onboarding progress", error instanceof Error ? error : undefined);
				return undefined;
			}),
			gmailEligible && deps.findGmailConnectionByUserId
				? deps.findGmailConnectionByUserId(userId)
				: undefined,
		]);
		const smartEligible = !wantsSiren(req) && hasPaidFeatures(access) && req.verificationStatus?.state !== "locked";
		const smartReadlist = smartEligible
			? await resolveSmartReadlist(userId, signals, definitions, active)
			: undefined;
		const gmailState = gmailConnectionState(connection);
		const gmail = gmailEligible && signals ? {
			connected: !["disconnected", "disconnecting", "revoked"].includes(gmailState),
			dismissed: signals.gmailStepDismissedAt !== undefined,
		} : undefined;
		const markReadAcrossQueuesAckedAt = signals?.markReadAcrossQueuesAckedAt;
		const deleteArticleAckedAt = signals?.deleteArticleAckedAt;
		if (advertisedPlatform === undefined) {
			const noClientContext = { hasInstallableClient: false, gmail, smartReadlist } satisfies OnboardingContext;
			return {
				markReadAcrossQueuesAckedAt,
				deleteArticleAckedAt,
				onboarding: {
					context: noClientContext,
					dismissed: dismissTokenMatches,
					completedBefore: onboardingCompletedBefore,
					completionUnearned: false,
				},
			};
		}
		const platform = advertisedPlatform;
		const nativeAppPlatform = NATIVE_APP_SIGNAL_PLATFORM[platform];
		const { installed, savedArticle } = nativeAppPlatform
			? (signals?.nativeApp[nativeAppPlatform] ?? { installed: false, savedArticle: false })
			: { installed: isExtensionInstalled(req), savedArticle: isExtensionSavedArticle(req) };
		const savedCount = await resolveSavedCount(userId, signals?.nextReadMinimumReachedAt);
		const context: InstallableClientOnboarding = {
			hasInstallableClient: true,
			smartReadlist,
			gmail,
			platform,
			installed,
			savedArticle,
			savedCount,
			inboxArticleQueued: signals?.firstInboxArticleQueuedAt !== undefined,
			emailStepMarkedDone: signals?.emailStepMarkedDoneAt !== undefined,
			paidFeatures: hasPaidFeatures(access),
		};
		const version = onboardingVersion(context);
		const seenUnderThisVersion = signals?.onboardingOutstandingVersion === version;
		// A failed read cannot earn a welcome on its own. Other known outstanding
		// steps still earn it when the reader subsequently completes them.
		const knownContext = smartReadlist?.count === undefined ? { ...context, smartReadlist: undefined } : context;
		if (signals && !seenUnderThisVersion && hasOutstandingStep(knownContext)) {
			await recordOnboardingSignalBestEffort(() =>
				deps.recordOnboardingOutstandingVersion({ userId, version }),
			);
		}
		return {
			markReadAcrossQueuesAckedAt,
			deleteArticleAckedAt,
			onboarding: {
				context,
				dismissed: (installed || (nativeAppPlatform !== undefined && !signals)) && dismissTokenMatches && !hasOutstandingGmailStep(context) && !hasOutstandingSmartReadlistStep(context),
				completedBefore: onboardingCompletedBefore,
				completionUnearned: !seenUnderThisVersion,
			},
		};
	};

	const savesAcrossReadlists = async (params: {
		userId: UserId;
		context: ReadlistContext;
		urls: readonly string[];
	}): Promise<ReadonlyMap<string, readonly { readlist?: ReadlistSlug }[]> | undefined> => {
		if (params.context.readlists.length <= 1) return undefined;
		return deps.listUserSavesForUrls({
			userId: params.userId,
			urls: params.urls,
			readlists: params.context.readlists.map((readlist) => readlist.slug),
		});
	};

	const markStatusConfirmReadlistsFor = (params: {
		context: ReadlistContext;
		urls: readonly string[];
		savesByUrl: ReadonlyMap<string, readonly { readlist?: ReadlistSlug }[]> | undefined;
		acknowledgedAt: Date | undefined;
	}): ReadonlyMap<string, readonly ReadlistRef[]> | undefined => {
		const { savesByUrl } = params;
		if (savesByUrl === undefined || params.acknowledgedAt !== undefined) return undefined;
		return new Map(
			params.urls.map((url) => [
				url,
				readlistsHoldingArticle({
					saves: savesByUrl.get(url) ?? [],
					readlists: params.context.readlists,
				}),
			]),
		);
	};

	const readlistHoldsAnyArticle = async (params: {
		userId: UserId;
		readlist: ReadlistSlug;
		result: FindArticlesResult;
	}): Promise<boolean> => {
		if (params.result.articles.length > 0) return true;
		const held = await storeFor(params.readlist).countArticlesByUser({
			userId: params.userId,
			countLimit: 1,
		});
		return held > 0;
	};

	const openTabHoldsRows = async (params: {
		store?: ReturnType<typeof storeFor>;
		userId: UserId;
		state: ReadlistUrlState;
		result: FindArticlesResult;
	}): Promise<boolean> => {
		if (params.result.articles.length > 0) return true;
		if (params.state.discovery === undefined) return false;
		const store = params.store ?? storeFor(params.state.readlist, params.state.managedSource, params.state.senders);
		const held = await store.countArticlesByUser({
			userId: params.userId,
			status: tabQuery(params.state.tab).status,
			countLimit: 1,
		});
		return held > 0;
	};

	/** Renders the full readlist listing from an already-fetched page of rows — the
	 * tail shared by the top-of-page GET and the card-mutation fallback. Never
	 * fetches the listing itself, so GET stays single-fetch and the fallback can
	 * feed it the metadata-only page probe it already holds. */
	const resolveListedOnView = async (
		req: Request,
		listed: {
			userId: UserId;
			surface: Exclude<IssueLinksOnViewSurface, "reader">;
			articles: readonly SavedArticle[];
			crawlByUrl: ReadonlyMap<string, ArticleCrawl | undefined>;
			summaryByUrl: ReadonlyMap<string, ShownSummary | undefined>;
		},
	) => {
		if (isPrefetchOrBot(req)) return { crawlByUrl: listed.crawlByUrl, summaryByUrl: listed.summaryByUrl };
		const viewer = viewerFor(listed.userId);
		const articles = listed.articles.filter((article) => article.bookmark === undefined);
		const [resolved] = await Promise.all([
			deps.requestResolutionOnView({
				surface: req.get(OFFLINE_REQUEST_HEADER) === "1" ? "readlist-offline-download" : listed.surface,
				viewer,
				generatedContent: generatedContentOf(req),
				viewerCanCapture: requestCanCapture(req),
				articles: articles.map((article) => ({
					url: article.url,
					crawl: listed.crawlByUrl.get(article.url),
					summary: listed.summaryByUrl.get(article.url),
				})),
			}),
			deps.requestIssueLinksOnView({ surface: listed.surface, viewer, urls: articles.map((article) => article.url) }),
		]);
		return overlayResolution(listed.crawlByUrl, listed.summaryByUrl, resolved);
	};

	const minutesHtmlFor = async (
		req: Request,
		page: { userId: UserId; state: ReadlistUrlState; rowCount: number },
	): Promise<string> => {
		const { userId, state, rowCount } = page;
		if (!minutesToSpareOffered({ state, rowCount })) return "";
		const limit = MINUTES_TO_SPARE.find((minutes) => String(minutes) === req.query.minutes);
		const findMinutesToSpare = initFindMinutesToSpare({
			findArticlesByUser: storeFor(state.readlist).findArticlesByUser,
			loadCrawls: (articles) => loadCrawls(deps.findArticleCrawlStatuses, articles, deps.logError),
		});
		return renderReadlistMinutes({
			state,
			answer: limit === undefined ? undefined : { limit, articles: await findMinutesToSpare({ userId, limit, generatedContent: generatedContentOf(req) }) },
			now: deps.now(),
			readerPathForReadlist: readerPathForReadlist(req),
		});
	};

	const emptyReadlistUnreadCheck = async (input: {
		userId: UserId;
		context: ReadlistContext;
		readlistHoldsArticles: boolean;
		standing: UpgradeStanding;
	}): Promise<UnreadCheckView | undefined> => {
		if (input.readlistHoldsArticles || input.standing !== "open") return undefined;
		const readlist = input.context.activeReadlist.slug;
		const filing = input.context.definitions.find((definition) => definition.slug === readlist)?.filing;
		if (filing?.mode !== "smart") return undefined;
		const check = await deps.findUnreadCheck({ userId: input.userId });
		return unreadCheckView({ check, readlist, revision: filing.revision, now: deps.now() });
	};

	const renderReadlistListing = async (
		req: Request,
		res: Response,
		input: {
			userId: UserId;
			context: ReadlistContext;
			store?: ReturnType<typeof storeFor>;
			result: FindArticlesResult;
			saveError?: string;
			saveErrorCode?: SaveableUrlErrorCode;
			importFlash?: string;
			statusFlash?: StatusFlash;
			moveFlash?: MoveFlash;
			importSkipped?: ImportSkippedViewModel;
			saveUrl?: string;
		},
	): Promise<void> => {
		const effectiveAccessPromise = deps.getEffectiveAccess(input.userId);
		const urls = input.result.articles.map((article) => article.url);
		const [loadedSummaryByUrl, loadedCrawlByUrl, effectiveAccess, readlistHoldsArticles, tabHoldsRows, signals, nonEmptyReadlists, savesByUrl, readerProvenances, keepOffer, minutesHtml, user] =
			await Promise.all([
				loadSummaries({
					findGeneratedSummaries: deps.findGeneratedSummaries,
					articles: input.result.articles,
					viewer: viewerFor(input.userId),
					generatedContent: generatedContentOf(req),
					logError: deps.logError,
				}),
				loadCrawls(deps.findArticleCrawlStatuses, input.result.articles, deps.logError),
				effectiveAccessPromise,
				readlistHoldsAnyArticle({
					userId: input.userId,
					readlist: input.context.state.readlist,
					result: input.result,
				}),
				openTabHoldsRows({
					store: input.store,
					userId: input.userId,
					state: input.context.state,
					result: input.result,
				}),
				effectiveAccessPromise.then((access) => resolveOnboardingSignals(req, input.userId, access, input.context.definitions, input.context.state.readlist)),
				findNonEmptyReadlists({ userId: input.userId, readlists: input.context.readlists }),
				savesAcrossReadlists({ userId: input.userId, context: input.context, urls }),
				deps.resolveReaderProvenances(input.result.articles.map((article) => article.provenance)),
				effectiveAccessPromise.then((access) => deps.keepOffer.eligibility(input.userId, access)),
				minutesHtmlFor(req, { userId: input.userId, state: input.context.state, rowCount: input.result.articles.length }),
				deps.findUserById(input.userId),
			]);
		const { crawlByUrl, summaryByUrl } = await resolveListedOnView(req, {
			userId: input.userId,
			surface: "readlist-html",
			articles: input.result.articles,
			crawlByUrl: loadedCrawlByUrl,
			summaryByUrl: loadedSummaryByUrl,
		});
		const readerProvenanceByUrl = new Map(
			input.result.articles.map((article, index): [string, ReaderProvenance | undefined] => [
				article.url,
				readerProvenances[index],
			]),
		);
		const confirmReadlistsByUrl = markStatusConfirmReadlistsFor({
			context: input.context,
			urls,
			savesByUrl,
			acknowledgedAt: signals.markReadAcrossQueuesAckedAt,
		});
		const upgradeOffer = upgradeOfferFor({ req, access: effectiveAccess });
		const vm = toReadlistViewModel(input.result, input.context.state, {
			errors: input.saveError ? [{ message: input.saveError }] : undefined,
			saveErrorCode: input.saveErrorCode,
			importFlash: input.importFlash,
			statusFlash: input.statusFlash,
			importSkipped: input.importSkipped,
			summaryByUrl,
			crawlByUrl,
			enclosureByUrl: ownedEnclosuresByUrl({ viewer: viewerFor(input.userId), articles: input.result.articles }),
			readerProvenanceByUrl,
			effectiveAccess,
			upgradeOffer,
			freePlanBannerDismissed: isFreePlanBannerDismissed(req),
			now: deps.now(),
			confirmReadlistsByUrl,
			deleteAcknowledged: signals.deleteArticleAckedAt !== undefined,
			readlists: input.context.readlists,
			savesByUrl,
			moveFlash: input.moveFlash,
		});
		const onboarding = signals.onboarding;
		const cspNonce = requireCspNonce(req);
		const unreadCheck = await emptyReadlistUnreadCheck({
			userId: input.userId,
			context: input.context,
			readlistHoldsArticles,
			standing: standingOf({ gated: vm.paidFeaturesLocked, offer: upgradeOffer }),
		});
		const pageOptions = { onboarding, cspNonce, readlistHoldsArticles, tabHoldsRows, saveUrl: input.saveUrl, deviceClass: classifyDeviceClass(req.get("user-agent")), rail: buildReadlistRail({ context: input.context, offer: upgradeOffer, nonEmptyReadlists, originalUrl: req.originalUrl }), saveTip: buildSaveTip(req, { kind: "article", mode: "advisory" }), purpose: input.context.activePurpose, generatedContent: generatedContentOf(req), unreadCheck };
		const libraryHoldsArticles = input.context.state.readlist !== HAND_PICKED_SCOPE || readlistHoldsArticles
			|| await storeFor(DEFAULT_READLIST_SLUG).countArticlesByUser({ userId: input.userId, countLimit: 1 }) > 0;
		const eligible = input.context.sourceEligibility?.slug === input.context.state.readlist
			? input.context.sourceEligibility.eligible
			: await sourcesEligible(input.userId, input.context.state.readlist);
		const senders = eligible && req.query.chooseSenders === "1" ? await deps.listReceivedSenders(input.userId) : undefined;
		const allowance = takeDailySaveNotice(req, res, deps.now());
		const dailySaveNoticeHtml = renderDailySaveNotice(req, allowance, input.saveError ? "message" : "alert");
		const page = ReadlistPage(vm, { ...pageOptions, dailySaveNoticeHtml, originCreatedAt: input.context.definitions.find(list => list.slug === input.context.state.readlist)?.createdAt.toISOString(), bulkEnabled: eligible, senders, libraryHoldsArticles, keepOffer, query: req.query, minutesHtml, textSize: user?.textSize });
		if (keepOffer.shown) {
			deps.recordAnalyticsEvent(
				req,
				buildKeepOfferShownEvent(
					{ now: deps.now, salt: deps.salt },
					{ req, userId: input.userId, surface: KEEP_OFFER_SURFACES.readlistPanel, trialDay: keepOffer.trialDay },
				),
			);
		}
		res.vary("Cookie");
		sendComponent(
			req, res,
			FreshForComponent(
				Base(
					page,
					await deps.buildBannerState(req, { preFetchedAccess: effectiveAccess, preFetchedUser: user, upgradeSource: "queue-banner" }),
				),
				{ ifNoneMatch: req.get("If-None-Match"), cspNonce, cacheControl: "private, max-age=5" },
			),
		);
	};

	return {
		saveArticleAtReadlistTop,
		resolveReadlistContext,
		requestReadlistContext,
		sourcesEligible,
		storeFor,
		rememberReadlistFilter,
		storeDiscoveryOf,
		findNonEmptyReadlists,
		deleteArticleFromAllReadlists,
		findSavedUrl,
		deleteArticleFromReadlistFor,
		purgeArticleFromReadlistFor,
		recordOnboardingSignalBestEffort,
		reader,
		pollUrlBuilderFor,
		readOwnerBookSection,
		ownerReaderSection,
		readerPathForReadlist,
		readerReturnPath,
		epubGuideFor,
		epubSendFor,
		gmailEligibleFor,
		resolveOnboardingSignals,
		savesAcrossReadlists,
		markStatusConfirmReadlistsFor,
		resolveListedOnView,
		issueLinksPanelFor,
		renderReadlistListing,
	};
}

export type ReadlistShared = ReturnType<typeof initReadlistShared>;
