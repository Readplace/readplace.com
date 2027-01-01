import { DailySaveLimitExceeded } from "@packages/provider-contracts/rate-limit";
import { isNativeSurface, surfaceQuery, surfaceOf } from "@packages/web-shell";
import { HAND_PICKED_SCOPE } from "./built-in-readlists";
import { currentReaderLocale } from "@packages/translations/reader-locale";

import { generatedContentOf } from "../../generated-content-of";
import { tagSaveRefusal } from "../../shared/save-refusal";
import { SAVE_REFUSAL_CODES } from "@packages/web-analytics";
import assert from "node:assert";
import type { Request, Response, Router } from "express";
import express from "express";
import { z } from "zod";
import { hasPaidFeatures } from "@packages/subscription-access";
import type { SaveableUrl, } from "@packages/domain/article";
import {
	type EmailLinkOrdinal,
	EmailLinkOrdinalSchema,
	parseEmailIssueArticleUrl,
} from "@packages/domain/inbox";
import { TextSizeSchema, type UserId } from "@packages/domain/user";
import { newSaveAttemptId, offersEpubDownload, } from "@packages/domain/article";
import { hashIp, } from "@packages/web-analytics";
import { viewerOf } from "@packages/viewer-identity";
import { ANALYTICS_EVENTS, STREAMS } from "@packages/web-analytics";
import { appClientOf, } from "../../shared/save-client";
import { ReaderArticleHashIdSchema, nextReadDismissalOf } from "@packages/domain/article";
import { ownedEnclosure, viewerFor } from "@packages/domain/article";
import { parseCaptureWatch } from "../../shared/article-reader/capture-watch";
import { renderReaderSlot } from "../../shared/article-body/reader-slot/reader-slot.component";
import { readerPresentationFor } from "../../shared/article-body/reader-slot/reader-presentation";
import { bookmarkReaderState } from "./bookmark-reader";
import { transcriptNoticeOf } from "../../shared/article-reader/reader-view";
import { renderReaderDownloadsOob, renderReaderDownloadsSlotOob } from "../../shared/article-body/reader-actions/reader-actions.component";
import type { PollHighlights, ReaderViewFailedOob } from "../../shared/article-reader/article-reader.types";
import {
	requireCspNonce,
	sendComponent,
	toRelativeOrDate,
} from "@packages/web-shell";
import { requireNotLocked } from "../../middleware/require-not-locked.middleware";
import { FreshForComponent } from "../../conditional-get";
import {
	NO_READER_VIEW_FAILED_OOB,
	extensionSuggestionBannerOob,
} from "../../shared/article-reader/reader-view-failed-oob";
import {
	READLIST_PATH,
} from "./readlist.url";
import {
	DEFAULT_READLIST_SLUG,
} from "@packages/domain/readlist";
import { HtmlPage } from "@packages/web-shell";
import { readerHighlightShareFor, renderReaderShareUpgradeOob } from "../reader/reader.component";
import { MAX_POLLS } from "@packages/web-shell";
import { parsePollParam } from "@packages/web-shell";
import { renderLockedNextRead, renderNextRead } from "../../shared/next-read/next-read.component";
import { renderPastReadsSection } from "../../shared/past-reads/past-reads.component";
import { renderIssueLinksSection } from "../../shared/issue-links/issue-links.component";
import { safeReturnPath } from "../../shared/safe-return-path";
import {
	extensionInstallUrlIfMissing,
} from "../../onboarding/extension-install";
import type { SavedArticle } from "@packages/domain/article";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { highlightActionUrl } from "./highlight-surface";
import { highlightFormScopeFor, initReaderHighlightOptions } from "./reader-highlight-options";
import { initRequestRelatedPasses } from "./request-related-passes";
import { dailySaveLanding } from "./daily-save-notice";
import type { ReadlistDependencies } from "./readlist-dependencies.types";
import { type ReadlistShared, relatedPollUrlFor, loadRelatedArticles, pastReadsPollUrlFor, loadPastReads, pastReadsPresentation, nextReadLocksFor, NO_PAST_READS, ISSUE_LINK_SAVED_PARAM, ISSUE_LINK_DAILY_LIMIT_PARAM, ISSUE_LINKS_MAX_POLLS, downloadsOwnerEpub, readerEpubHrefFor } from "./readlist-shared";

const HTMX_STOP_POLLING_STATUS = 286;

export function initReaderPanelRoutes(
	deps: Pick<
		ReadlistDependencies,
		"secureCookies" |
		"findArticleById" | "markArticleViewed" | "now" | "resolveReaderProvenance" | "findRelatedArticles" | "logError" | "markRelatedDismissed" | "findIssueLink" | "validateNewSaveUrl" | "requirePaidFeatures" | "claimDailySaves" | "refreshArticleIfStale" | "appOrigin" | "findPastReads" | "publishComputeRelatedPastReads" | "publishComputeRelatedPasses" | "readRelatedPassRequestState" | "markRelatedPassesRequested" | "recordEngagementActivity" | "markSummaryToggled" | "setUserTextSize" | "recordAnalyticsEvent" | "salt" | "listArticleHighlights" | "readCanonicalSnapshot" | "getEffectiveAccess"
	>,
	shared: ReadlistShared,
): Router {
	const router = express.Router();
	const requestRelatedPasses = initRequestRelatedPasses(deps);
	const readerHighlightOptions = initReaderHighlightOptions(deps);
	const { saveArticleAtReadlistTop, requestReadlistContext, storeFor, reader, pollUrlBuilderFor, ownerReaderSection, readerPathForReadlist, readerReturnPath, epubGuideFor, issueLinksPanelFor, epubSendFor } = shared;

	const ownerReaderViewFailedOob = (req: Request): ReaderViewFailedOob =>
		isNativeSurface(req)
			? NO_READER_VIEW_FAILED_OOB
			: extensionSuggestionBannerOob(req);

	const downloadsOobFor = (req: Request, article: SavedArticle): ((articleUrl: string) => string) | undefined =>
		parseEmailIssueArticleUrl(article.url) === undefined && offersEpubDownload(article)
			? (articleUrl) =>
					downloadsOwnerEpub(req)
						? renderReaderDownloadsSlotOob({
								downloadHref: readerEpubHrefFor(req, { article, appClient: appClientOf(req) }),
								guide: epubGuideFor(req, article),
								emphasis: "icon",
								send: epubSendFor({ req, article, ready: undefined }),
								placements: ["toolbar", "menu"],
							})
						: renderReaderDownloadsOob({
								articleUrl,
								appClient: appClientOf(req),
								guide: epubGuideFor(req, article),
								send: epubSendFor({ req, article, ready: undefined }),
							})
			: undefined;

	const pollHighlightsFor = async (req: Request, article: SavedArticle): Promise<PollHighlights> =>
		readerHighlightOptions(req, {
			article,
			rows: await deps.listArticleHighlights({
				userId: article.userId,
				url: ArticleResourceUniqueId.parse(article.url).value,
			}),
		});

	router.get("/:id/summary", async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const userId = req.userId;
		const parsedId = ReaderArticleHashIdSchema.safeParse(req.params.id);
		const article = parsedId.success
			? await storeFor(requestReadlistContext(req).state.readlist).findArticleById(parsedId.data, userId)
			: null;

		if (!article) {
			res.status(404).type("html").send("");
			return;
		}

		if (article.bookmark !== undefined) {
			res.set("Cache-Control", "private, no-cache").status(HTMX_STOP_POLLING_STATUS).end();
			return;
		}

		await deps.markArticleViewed({ userId, url: article.url, at: deps.now() });

		const pollCount = parsePollParam(req.query.poll, MAX_POLLS);
		const component = await reader.handleSummaryPoll({
			articleUrl: article.url,
			viewer: viewerFor(userId),
			generatedContent: generatedContentOf(req),
			enclosure: ownedEnclosure({ viewer: viewerFor(userId), article }),
			articleId: article.id.value,
			pollCount,
			pollUrlBuilder: pollUrlBuilderFor(req, article.id.value),
			readerSection: ownerReaderSection(req, article),
			offersFeedLinks: !isNativeSurface(req),
			capture: parseCaptureWatch(req.query),
			extensionInstallUrl: extensionInstallUrlIfMissing(req),
			summaryToggleUrl: `${READLIST_PATH}/${article.id.value}/summary-toggle`,
			provenance: await deps.resolveReaderProvenance(article.provenance),
			readerNotice: transcriptNoticeOf(article.media),
			ocrPagesHold: article.ocrPagesHold,
			saved: toRelativeOrDate({ iso: article.savedAt.toISOString(), now: deps.now(), locale: currentReaderLocale() }),
			factsDisclosureFor: article.url,
			readerViewFailedOob: ownerReaderViewFailedOob(req),
			renderDownloadsOob: downloadsOobFor(req, article),
			renderShareOob: (state) => renderReaderShareUpgradeOob({ article, appOrigin: deps.appOrigin, state }),
			highlightShareFor: (state) => readerHighlightShareFor({ article, appOrigin: deps.appOrigin, state }),
			highlights: await pollHighlightsFor(req, article),
		});
		res.vary("User-Agent");
		sendComponent(req, res, FreshForComponent(component, {
			ifNoneMatch: req.get("If-None-Match"),
			cspNonce: requireCspNonce(req),
			cacheControl: "private, no-cache",
		}));
	});

	router.get("/:id/reader", async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const userId = req.userId;
		const parsedId = ReaderArticleHashIdSchema.safeParse(req.params.id);
		const article = parsedId.success
			? await storeFor(requestReadlistContext(req).state.readlist).findArticleById(parsedId.data, userId)
			: null;

		if (!article) {
			res.status(404).type("html").send("");
			return;
		}

		const pollCount = parsePollParam(req.query.poll, MAX_POLLS);
		if (req.query.bookmark === "1" && article.bookmark?.status !== "pending") {
			res.set("Cache-Control", "private, no-cache").set("HX-Refresh", "true").status(204).end();
			return;
		}
		if (article.bookmark !== undefined) {
			const state = bookmarkReaderState(article.bookmark, pollUrlBuilderFor(req, article.id.value), pollCount);
			const { slot, notice } = renderReaderSlot({
				url: article.destinationUrl,
				articleId: article.id.value,
				notice: article.bookmark.status === "exhausted" ? "origin-down" : undefined,
				bookmarkPending: article.bookmark.status === "pending",
				noticeOob: true,
				readerPollUrl: state.readerPollUrl,
				readerSection: ownerReaderSection(req, article),
				presentation: readerPresentationFor(article.url),
				offersFeedLinks: !isNativeSurface(req),
				appOrigin: deps.appOrigin,
				now: deps.now(),
			});
			res.set("Cache-Control", "private, no-cache");
			sendComponent(req, res, HtmlPage(slot + notice));
			return;
		}
		await deps.markArticleViewed({ userId, url: article.url, at: deps.now() });

		const component = await reader.handleReaderPoll({
			articleUrl: article.url,
			viewer: viewerFor(userId),
			generatedContent: generatedContentOf(req),
			enclosure: ownedEnclosure({ viewer: viewerFor(userId), article }),
			articleId: article.id.value,
			pollCount,
			pollUrlBuilder: pollUrlBuilderFor(req, article.id.value),
			readerSection: ownerReaderSection(req, article),
			offersFeedLinks: !isNativeSurface(req),
			capture: parseCaptureWatch(req.query),
			extensionInstallUrl: extensionInstallUrlIfMissing(req),
			summaryToggleUrl: `${READLIST_PATH}/${article.id.value}/summary-toggle`,
			provenance: await deps.resolveReaderProvenance(article.provenance),
			readerNotice: transcriptNoticeOf(article.media),
			ocrPagesHold: article.ocrPagesHold,
			saved: toRelativeOrDate({ iso: article.savedAt.toISOString(), now: deps.now(), locale: currentReaderLocale() }),
			factsDisclosureFor: article.url,
			readerViewFailedOob: ownerReaderViewFailedOob(req),
			renderDownloadsOob: downloadsOobFor(req, article),
			renderShareOob: (state) => renderReaderShareUpgradeOob({ article, appOrigin: deps.appOrigin, state }),
			highlightShareFor: (state) => readerHighlightShareFor({ article, appOrigin: deps.appOrigin, state }),
			highlights: await pollHighlightsFor(req, article),
		});
		res.vary("User-Agent");
		sendComponent(req, res, FreshForComponent(component, {
			ifNoneMatch: req.get("If-None-Match"),
			cspNonce: requireCspNonce(req),
			cacheControl: "private, no-cache",
		}));
	});

	router.get("/:id/related", async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const userId = req.userId;

		if (requestReadlistContext(req).state.readlist === HAND_PICKED_SCOPE) {
			res.status(HTMX_STOP_POLLING_STATUS).type("html").send("");
			return;
		}

		const parsedId = ReaderArticleHashIdSchema.safeParse(req.params.id);
		const article = parsedId.success
			? await deps.findArticleById(parsedId.data, userId)
			: null;

		if (!article) {
			res.status(HTMX_STOP_POLLING_STATUS).type("html").send("");
			return;
		}

		const access = await deps.getEffectiveAccess(userId);
		if (!hasPaidFeatures(access)) {
			res.status(HTMX_STOP_POLLING_STATUS).type("html").send(renderLockedNextRead({ locks: nextReadLocksFor({ req, access }) }));
			return;
		}

		const pollCount = parsePollParam(req.query.poll, MAX_POLLS);
		const html = renderNextRead({
			related: {
				articles: await loadRelatedArticles(
					deps.findRelatedArticles,
					article,
					generatedContentOf(req),
					deps.logError,
				),
				sourceArticleId: article.id.value,
				now: deps.now(),
				dismissal: nextReadDismissalOf(article),
			},
			pollUrl:
				pollCount < MAX_POLLS
					? relatedPollUrlFor({
							articleId: article.id.value,
							pollCount: pollCount + 1,
							surfaceQuery: surfaceQuery(surfaceOf(req)),
						})
					: undefined,
			returnTo: readerReturnPath(req, article.id.value),
			readerPathFor: readerPathForReadlist(req),
		});
		sendComponent(req, res, FreshForComponent(HtmlPage(html), {
			ifNoneMatch: req.get("If-None-Match"),
			cspNonce: requireCspNonce(req),
			cacheControl: "private, no-cache",
		}));
	});

	router.post("/:id/related-dismiss", async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const userId = req.userId;

		const parsedId = ReaderArticleHashIdSchema.safeParse(req.params.id);
		const article = parsedId.success
			? await deps.findArticleById(parsedId.data, userId)
			: null;

		if (article) {
			const suggestionId = ReaderArticleHashIdSchema.safeParse(req.body.suggestionId);
			await deps.markRelatedDismissed({
				userId,
				url: article.url,
				at: deps.now(),
				suggestionId: suggestionId.success ? suggestionId.data : undefined,
			});
		}

		res.redirect(303, safeReturnPath(req.body.returnTo));
	});

	const resolveIssueLinkSave = async (
		req: Request<{ id: string }>,
		userId: UserId,
	): Promise<{ article: SavedArticle; ordinal: EmailLinkOrdinal; url: SaveableUrl } | undefined> => {
		const parsedId = ReaderArticleHashIdSchema.safeParse(req.params.id);
		const ordinal = EmailLinkOrdinalSchema.safeParse(req.body.ordinal);
		if (!parsedId.success || !ordinal.success) return undefined;
		const article = await deps.findArticleById(parsedId.data, userId);
		if (article === null) return undefined;
		const issue = parseEmailIssueArticleUrl(article.url);
		if (issue === undefined) return undefined;
		const link = await deps.findIssueLink({ userId, receivedAtMessageId: issue.receivedAtMessageId, ordinal: ordinal.data });
		if (link === undefined) return undefined;
		const validation = deps.validateNewSaveUrl(link.url);
		return validation.status === "SUCCESS" ? { article, ordinal: ordinal.data, url: validation.url } : undefined;
	};

	router.post("/:id/issue-links", requireNotLocked, async (req: Request<{ id: string }>, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const userId = req.userId;
		const personalPickAt = deps.now().toISOString();
		const target = await resolveIssueLinkSave(req, userId);
		if (target === undefined) {
			res.status(404).type("html").send("");
			return;
		}
		assert(target.article.provenance, "an issue is saved with its newsletter's provenance");
		const returnTo = new URL(safeReturnPath(req.body.returnTo), deps.appOrigin);
		const allowance = await deps.claimDailySaves({ userId, urls: [target.url] });
		const returnToIssue = (notice?: typeof allowance.notice) => res.redirect(303, dailySaveLanding({
			req, res, path: `${returnTo.pathname}${returnTo.search}#issue-links`, secure: deps.secureCookies, notice,
		}));
		const refuseForDailyLimit = (notice?: typeof allowance.notice) => {
			tagSaveRefusal(res, SAVE_REFUSAL_CODES.dailySaveLimit);
			returnTo.searchParams.set(ISSUE_LINK_DAILY_LIMIT_PARAM, target.ordinal);
			returnToIssue(notice);
		};
		if (allowance.granted.length === 0) return refuseForDailyLimit(allowance.notice);
		const freshness = await deps.refreshArticleIfStale({ url: target.url, requester: { account: userId } });
		const saveAttemptId = newSaveAttemptId();
		try {
			const result = await saveArticleAtReadlistTop({
				dailySaveCharge: allowance.charges?.get(target.url),
				userId,
				url: target.url,
				freshness,
				provenance: target.article.provenance,
				personalPickAt,
				saveTrigger: "manual",
				saveAttemptId,
			});
			returnTo.searchParams.set(ISSUE_LINK_SAVED_PARAM, target.ordinal);
			returnToIssue(result.createdUserArticle ? allowance.notice : undefined);
		} catch (error) {
			if (error instanceof DailySaveLimitExceeded) return refuseForDailyLimit();
			throw error;
		}
	});

	router.get("/:id/issue-links", async (req: Request<{ id: string }>, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const parsedId = ReaderArticleHashIdSchema.safeParse(req.params.id);
		const article = parsedId.success ? await deps.findArticleById(parsedId.data, req.userId) : null;
		const panel = article === null
			? undefined
			: await issueLinksPanelFor(req, article, {
					returnTo: safeReturnPath(req.query.returnTo),
					pollCount: parsePollParam(req.query.poll, ISSUE_LINKS_MAX_POLLS),
				});
		if (panel === undefined) {
			res.status(HTMX_STOP_POLLING_STATUS).type("html").send("");
			return;
		}
		res.set("Cache-Control", "private, no-cache").type("html").send(renderIssueLinksSection(panel.section));
	});

	// Poll fragment for the "Previously read on this topic" section. A pure read,
	// like the Next-read poll — it never triggers computation. Its own poll budget
	// is independent of Next-read dismissal.
	router.get("/:id/topic-reads", async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const userId = req.userId;

		const parsedId = ReaderArticleHashIdSchema.safeParse(req.params.id);
		const article = parsedId.success
			? await deps.findArticleById(parsedId.data, userId)
			: null;

		if (!article) {
			res.status(HTMX_STOP_POLLING_STATUS).type("html").send("");
			return;
		}

		const paidFeaturesLocked = !hasPaidFeatures(await deps.getEffectiveAccess(userId));
		const pollCount = parsePollParam(req.query.poll, MAX_POLLS);
		const sourceReadlist = requestReadlistContext(req).state.readlist;
		const { pastReads, budgetBlocked } = paidFeaturesLocked
			? { pastReads: NO_PAST_READS, budgetBlocked: false }
			: pastReadsPresentation({
					pastReads: await loadPastReads(
						deps.findPastReads,
						article,
						sourceReadlist,
						generatedContentOf(req),
						deps.logError,
					),
					now: deps.now(),
				});
		const pastReadsInput = {
			pastReads,
			sourceArticleId: article.id.value,
			now: deps.now(),
			readerPathForReadlist: readerPathForReadlist(req),
		};
		const railHtml = renderPastReadsSection({
			...pastReadsInput,
			placement: {
				kind: "rail",
				pollUrl:
					!budgetBlocked && pollCount < MAX_POLLS
						? pastReadsPollUrlFor({
								articleId: article.id.value,
								pollCount: pollCount + 1,
								readlist: sourceReadlist,
								surfaceQuery: surfaceQuery(surfaceOf(req)),
							})
						: undefined,
			},
		});
		const inlineHtml = renderPastReadsSection({
			...pastReadsInput,
			placement: { kind: "inline", oob: true },
		});
		const html = `${railHtml}\n${inlineHtml}`;
		if (paidFeaturesLocked) {
			res.status(HTMX_STOP_POLLING_STATUS).type("html").send(html);
			return;
		}
		sendComponent(req, res, FreshForComponent(HtmlPage(html), {
			ifNoneMatch: req.get("If-None-Match"),
			cspNonce: requireCspNonce(req),
			cacheControl: "private, no-cache",
		}));
	});

	// The worker fingerprint-guards, so re-firing on every visit is cheap when
	// nothing changed. htmx fires it on load and ignores the reply (204); the
	// no-JS fallback form lands back on the reader (303).
	router.post("/:id/topic-reads", requireNotLocked, deps.requirePaidFeatures, async (req: Request<{ id: string }>, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const userId = req.userId;

		const parsedId = ReaderArticleHashIdSchema.safeParse(req.params.id);
		const article = parsedId.success
			? await deps.findArticleById(parsedId.data, userId)
			: null;

		if (article) {
			const sourceReadlist = requestReadlistContext(req).state.readlist;
			await requestRelatedPasses({
				url: article.url,
				userId,
				...(sourceReadlist === DEFAULT_READLIST_SLUG
					? {}
					: { readlist: sourceReadlist }),
			});
		}

		if (req.get("HX-Request") !== undefined) {
			res.status(204).end();
			return;
		}
		res.redirect(303, readerReturnPath(req, req.params.id));
	});

	/** Fire-and-forget beacon target for the TL;DR open/close toggle. Records the
	 * latest state on the per-user row (last-write-wins) and emits a
	 * `summary_toggled` analytics event. Always answers 204 with no body — a
	 * beacon must never surface an error to the page — so an unparseable/absent
	 * `state` is a silent no-op rather than a 4xx. */
	router.post("/:id/summary-toggle", async (req: Request<{ id: string }>, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const userId = req.userId;
		const parsedId = ReaderArticleHashIdSchema.safeParse(req.params.id);
		const article = parsedId.success
			? await deps.findArticleById(parsedId.data, userId)
			: null;

		if (!article) {
			res.status(404).type("html").send("");
			return;
		}

		const parsedState = z.enum(["open", "closed"]).safeParse(req.query.state);
		if (!parsedState.success) {
			res.status(204).end();
			return;
		}

		if (parsedState.data === "open") {
			await deps.recordEngagementActivity({
				userId,
				kind: "summary-open",
				at: deps.now(),
				articleId: article.id,
				campaignId: article.suggestionAttribution?.campaignId,
			});
		}
		await deps.markSummaryToggled({
			userId,
			url: article.url,
			state: parsedState.data,
			at: deps.now(),
		});
		deps.recordAnalyticsEvent(req, {
			stream: STREAMS.analytics,
			event: ANALYTICS_EVENTS.summaryToggled,
			timestamp: deps.now().toISOString(),
			user_id: userId,
			state: parsedState.data,
			visitor_hash: hashIp({ ip: viewerOf(req).ip, salt: deps.salt }),
		});
		res.status(204).end();
	});

	router.post("/:id/text-size", async (req: Request<{ id: string }>, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const userId = req.userId;
		const parsedId = ReaderArticleHashIdSchema.safeParse(req.params.id);
		const article = parsedId.success
			? await storeFor(requestReadlistContext(req).state.readlist).findArticleById(parsedId.data, userId)
			: null;

		if (!article) {
			res.status(404).type("html").send("");
			return;
		}

		const textSize = TextSizeSchema.safeParse(req.body?.textSize);
		if (textSize.success) await deps.setUserTextSize({ userId, textSize: textSize.data });

		if (req.get("HX-Request") === "true") {
			res.status(204).end();
			return;
		}
		res.redirect(303, highlightActionUrl({
			path: `${READLIST_PATH}/${article.id.value}/view`,
			...highlightFormScopeFor(req, article.id.value),
		}));
	});

	return router;
}
