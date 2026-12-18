import type { AllowanceNotice } from "@packages/domain/rate-limit";
import { withSaveAllowance } from "../../api/save-allowance-siren";
import { hasPaidFeatures } from "@packages/subscription-access";
import { nativeClientOf, nativeSurfaceOf } from "@packages/web-shell";
import { readPickGesture } from "./pick-gesture";

import { safeJsonParse } from "../../../safe-json-parse";
import { generatedContentOf } from "../../generated-content-of";
import assert from "node:assert";
import {
	EXTENSION_LIVENESS_TTL_MS,
	SAVE_COOKIE_NAME,
	SAVE_COOKIE_VALUE,
} from "@packages/onboarding-extension-signal";
import type { Request, Response, Router } from "express";
import express from "express";
import { z } from "zod";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchApi } from "@packages/translations/hutch-api";
import type { PersonalPickRequest, BulkSaveOutcome, SaveAttemptId, SaveTrigger, SaveableUrl, SaveableUrlErrorCode, ValidateSaveableUrl } from "@packages/domain/article";
import type { UserId } from "@packages/domain/user";
import { SaveAttemptIdSchema, newSaveAttemptId, BulkSaveManifestSchema, MAX_PAGES_PER_BULK_SAVE, MAX_UPLOAD_REQUEST_BYTES, } from "@packages/domain/article";
import { buildSaveIntentEvent, } from "@packages/web-analytics";
import { SAVE_OUTCOMES, SAVE_SURFACES, type SaveOutcome, type SaveSurface } from "@packages/web-analytics";
import { saveClientOf } from "../../shared/save-client";
import { isNonArticleHost, ownedEnclosuresByUrl, viewerFor } from "@packages/domain/article";
import { CaptureTriggerSchema, type CaptureTrigger, } from "@packages/domain/article";
import type { ResolvedFreshnessResult } from "@packages/provider-contracts/article-freshness";
import { isPDF, MAX_HTML_BYTES, MAX_PDF_BYTES } from "@packages/crawl-article";
import { initMultipartUpload } from "../import/multipart-upload";
import { UPLOAD_COMPLETION_MAX_AGE_SECONDS } from "./upload-slot-ttl";
import { SAVE_ARTICLES_TOO_LARGE, SAVE_CONTENT_TOO_LARGE, saveLinkFallbackAction, initBodyTooLargeHandler } from "./body-too-large-handler";
import {initSaveArticleFromUrl,
	rankNewLinksAbove,
} from "@packages/save-article";
import { requireNotLocked } from "../../middleware/require-not-locked.middleware";
import { dailySaveLimitMessage, OCR_PAGE_QUOTA_CODE, ocrPageQuotaMessage, sendDailySaveLimit } from "../../middleware/rate-limit";
import { dailySaveLimitFormError } from "./readlist.error";
import { dailySaveLanding, renderDailySaveNotice, takeDailySaveNotice } from "./daily-save-notice";
import { tagSaveRefusal } from "../../shared/save-refusal";
import { SAVE_REFUSAL_CODES } from "@packages/web-analytics";
import { markSaveTipSeen } from "../../shared/save-tip/save-tip";
import { wantsSiren } from "../../content-negotiation";
import { SIREN_MEDIA_TYPE, sirenError } from "../../api/siren";
import { toArticleCollectionEntity } from "../../api/collection-siren";
import { toBulkSaveResultEntity } from "../../api/bulk-save-siren";
import { articleSelfHref, toSavedArticleEntity } from "../../api/article-siren";
import { readlistsAtHrefs } from "../../api/readlist-href";
import { megabytesLabel } from "../../shared/bytes-to-mb";
import { toUploadSlotEntity } from "../../api/upload-slot-siren";
import { saveQueuedSirenNotice } from "../../api/save-queued-siren";
import {
	parseReadlistUrl,
	buildReadlistUrl,
	READLIST_PATH,
} from "./readlist.url";
import {
	readlistToFileInto,
} from "./readlist-context";
import { HAND_PICKED_SCOPE } from "./built-in-readlists";
import {
	DEFAULT_READLIST_SLUG,
	type ReadlistSlug,
	DEFAULT_READLIST,
} from "@packages/domain/readlist";
import { readlistTabStatuses, } from "./readlist.tabs";
import { readlistPageSizeForClient } from "./readlist-page-size";
import { addToReadlistOfferForClient } from "./add-to-readlist-offer";
import { resolveSaveProvenance } from "../../shared/save-provenance";
import { saveFailedMessage, READLIST_NOTICE_SAVE_QUEUED, saveFormRejectionMessage, } from "./readlist.error";
import { ADD_LINK_POPOVER_ID, type AddLinkFormError, renderAddLinkForm } from "./readlist-add-link.component";
import { type HxLocationScroll, hxLocationToMain } from "../../hx-location";
import { isIosBuildBeforeRekeyedShareTargets, readlistQueryKeyOf } from "../../onboarding/native-client";
import type { ReadlistDependencies } from "./readlist-dependencies.types";
import { type ReadlistShared, SaveArticleReadlistsSchema, loadSummaries, loadCrawls, NO_READLIST_FILTER, SAVE_ROUTE, SAVE_INTENT_PATH, } from "./readlist-shared";

function markExtensionSavedArticle(res: Response, { secureCookies }: { secureCookies: boolean }): void {
	res.cookie(SAVE_COOKIE_NAME, SAVE_COOKIE_VALUE, {
		path: "/",
		maxAge: EXTENSION_LIVENESS_TTL_MS,
		sameSite: "lax",
		httpOnly: true,
		secure: secureCookies,
	});
}

type SaveContentResult =
	| { ok: true; dispatch: () => Promise<void> }
	| { ok: false; code: string; message: string };

type SaveContentMedia = {
	uploadCeilingBytes: number;
	stageInlineBytes: (input: {
		url: string;
		bytes: Buffer;
		title?: string;
		userId: UserId;
		saveAttemptId: SaveAttemptId;
		sourceUrl: string;
		sourceOriginalUrl: string;
		captureTrigger: CaptureTrigger;
	}) => Promise<SaveContentResult>;
	admitUploadedBytes: (input: {
		url: string;
		mediaType: string;
		title?: string;
		userId: UserId;
		saveAttemptId: SaveAttemptId;
		sourceUrl: string;
		sourceOriginalUrl: string;
		captureTrigger: CaptureTrigger;
	}) => Promise<SaveContentResult>;
};

const { t } = readerTranslator(hutchApi);

function originalUnresolvedMessage() {
	return t("saveError.originalUnresolved");
}

function urlRejectedMessage(): Record<SaveableUrlErrorCode, string> {
	return {
		malformed_url: t("urlRejected.malformedUrl"),
		unsupported_scheme: t("urlRejected.unsupportedScheme"),
		private_network: t("urlRejected.privateNetwork"),
		private_item: t("urlRejected.privateItem"),
	};
}

function notAPdf(): SaveContentResult {
	return {
		ok: false,
		code: "not-a-pdf",
		message: t("saveError.notAPdf"),
	};
}

function normalizeMediaType(mediaType: string): string {
	const base = mediaType.split(";")[0].trim().toLowerCase();
	if (isPDF({ contentType: base })) return "application/pdf";
	return base;
}

function isPdfMediaType(mediaType: string): boolean {
	return normalizeMediaType(mediaType) === "application/pdf";
}

const SAVE_ATTEMPT_ID_HEADER = "x-readplace-save-attempt-id";

export function initReadlistSaveRoutes(
	deps: Pick<
		ReadlistDependencies,
		"saveArticleKeepingPosition" | "saveArticleWithoutActivity" | "saveArticleKeepingPositionWithoutActivity" | "recordNativeAppSavedArticle" | "secureCookies" | "recordAnalyticsEvent" | "now" | "salt" | "publishSubmitLink" | "putPendingPdf" | "publishSaveLinkRawPdfCommand" | "readPendingUploadPrefix" | "putPendingHtml" | "publishSaveLinkRawHtmlCommand" | "claimDailySaves" | "hasNoOcrPagesLeft" | "validateNewSaveUrl" | "findArticlesByUser" | "findArticleCrawlStatuses" | "logError" | "findGeneratedSummaries" | "refreshArticleIfStale" | "fileArticleIntoReadlist" | "refreshArticleIfStaleStored" | "findSavedUrls" | "allocateSavedAtSequence" | "recordEngagementActivity" | "allocateSavedAt" | "validateSaveableUrl" | "statPendingUpload" | "resolveSaveIdentity" | "createUploadSlot" | "updateArticleStatus" | "markCrawlPending" | "markSummaryPending" | "pinContentSource" | "publishUpdateFetchTimestamp" | "publishLinkSaved" | "publishLinkQueued" | "publishQueueEntryCreated" | "publishComputeRelatedPasses" | "publishComputeRelatedPastReads" | "readRelatedPassRequestState" | "markRelatedPassesRequested" | "getEffectiveAccess"
	>,
	shared: ReadlistShared,
): Router {
	const router = express.Router();
	const { saveArticleAtReadlistTop, resolveReadlistContext, rememberReadlistFilter, recordOnboardingSignalBestEffort } = shared;

	const attachArticleContent = initSaveArticleFromUrl({
		...deps,
		saveArticle: deps.saveArticleKeepingPosition,
	});
	const saveArticleFromUrlWithoutActivity = initSaveArticleFromUrl({
		...deps,
		saveArticle: deps.saveArticleWithoutActivity,
	});
	const attachArticleContentWithoutActivity = initSaveArticleFromUrl({
		...deps,
		saveArticle: deps.saveArticleKeepingPositionWithoutActivity,
	});

	/** Records that the user saved their first article. From a native app (client
	 * header present) this is a per-user server-side write so the phone browser's
	 * `/queue` can read it; from the extension it is the same-browser-jar liveness
	 * cookie. */
	const recordSaveSignal = async (req: Request, res: Response, userId: UserId): Promise<void> => {
		const platform = nativeClientOf(req);
		if (platform) {
			await recordOnboardingSignalBestEffort(() =>
				deps.recordNativeAppSavedArticle({ userId, platform }),
			);
			return;
		}
		markExtensionSavedArticle(res, { secureCookies: deps.secureCookies });
	};

	/** Records a save-intent for an authenticated save surface. The save has
	 * already happened (or failed) by the time this is called, so `outcome` is
	 * `saved` or `error` — never `prompted_to_sign_up`, which is anonymous-only. */
	const emitSaveIntent = (params: {
		req: Request;
		url: string;
		path: string;
		surface: SaveSurface;
		outcome: SaveOutcome;
	}): void => {
		deps.recordAnalyticsEvent(
			params.req,
			buildSaveIntentEvent({ now: deps.now, salt: deps.salt }, { ...params, client: saveClientOf(params.req) }),
		);
	};

	const queueUnresolvedSave = async (params: {
		notice?: AllowanceNotice;
		req: Request;
		res: Response;
		userId: UserId;
		url: SaveableUrl;
		readlists: Iterable<ReadlistSlug>;
		saveTrigger: SaveTrigger;
		requestedAt?: string;
		personalPickAt?: string;
		personalPickGesture?: PersonalPickRequest;
		saveAttemptId: SaveAttemptId;
		path: string;
	}): Promise<void> => {
		for (const readlist of params.readlists) {
			await deps.publishSubmitLink({
				url: params.url,
				userId: params.userId,
				provenance: resolveSaveProvenance(params.req.oauthClientId),
				readlist,
				saveTrigger: params.saveTrigger,
				personalPickAt: params.personalPickAt,
				personalPickGesture: params.personalPickGesture,
				requestedAt: params.requestedAt,
				saveAttemptId: params.saveAttemptId,
			});
		}
		emitSaveIntent({ req: params.req, url: params.url, path: params.path, surface: SAVE_SURFACES.extension, outcome: SAVE_OUTCOMES.saved });
		params.res
			.status(409)
			.type(SIREN_MEDIA_TYPE)
			.json(withSaveAllowance(params.req, params.notice, saveQueuedSirenNotice()));
	};

	const saveContentMedia: Record<string, SaveContentMedia> = {
		"application/pdf": {
			uploadCeilingBytes: MAX_PDF_BYTES.bytes,
			stageInlineBytes: async ({ url, bytes, title, userId, saveAttemptId, sourceUrl, sourceOriginalUrl }) => {
				if (!isPDF({ bodyBytes: bytes })) return notAPdf();
				await deps.putPendingPdf({ url, bytes, saveAttemptId });
				return { ok: true, dispatch: () => deps.publishSaveLinkRawPdfCommand({ url, userId, title, saveAttemptId, sourceUrl, sourceOriginalUrl }) };
			},
			admitUploadedBytes: async ({ url, mediaType, title, userId, saveAttemptId, sourceUrl, sourceOriginalUrl }) => {
				const prefix = await deps.readPendingUploadPrefix({ url, mediaType, bytes: 8, saveAttemptId });
				if (!isPDF({ bodyBytes: prefix })) return notAPdf();
				return { ok: true, dispatch: () => deps.publishSaveLinkRawPdfCommand({ url, userId, title, saveAttemptId, sourceUrl, sourceOriginalUrl }) };
			},
		},
		"text/html": {
			uploadCeilingBytes: MAX_HTML_BYTES.bytes,
			stageInlineBytes: async ({ url, bytes, title, userId, saveAttemptId, sourceUrl, sourceOriginalUrl, captureTrigger }) => {
				await deps.putPendingHtml({ url, html: bytes.toString("utf8"), saveAttemptId });
				return { ok: true, dispatch: () => deps.publishSaveLinkRawHtmlCommand({ url, userId, title, saveAttemptId, sourceUrl, sourceOriginalUrl, captureTrigger }) };
			},
			admitUploadedBytes: async ({ url, title, userId, saveAttemptId, sourceUrl, sourceOriginalUrl, captureTrigger }) => {
				return { ok: true, dispatch: () => deps.publishSaveLinkRawHtmlCommand({ url, userId, title, saveAttemptId, sourceUrl, sourceOriginalUrl, captureTrigger }) };
			},
		},
	};

	const mediaFor = (params: { mediaType: string; url: string }): SaveContentMedia | undefined =>
		isNonArticleHost(params.url)
			? undefined
			: saveContentMedia[normalizeMediaType(params.mediaType)];

	const parseCaptureTrigger = (raw: string | undefined) =>
		CaptureTriggerSchema.default("manual").safeParse(raw);

	router.post(SAVE_ROUTE.saveArticle, requireNotLocked, express.json(), async (req: Request, res: Response) => {
		if (!wantsSiren(req)) {
			res.status(406).send("Not Acceptable");
			return;
		}

		assert(req.userId, "userId required - route must be protected by requireAuth");
		const userId = req.userId;
		const now = deps.now().toISOString();
		const personalPickGesture = readPickGesture(req.body?.pickGesture, now);
		const personalPickAt = personalPickGesture?.requestedAt ?? now;
		const context = await resolveReadlistContext(req, userId);
		const submittedUrl = typeof req.body?.url === "string" ? req.body.url : "";
		const validation = deps.validateNewSaveUrl(submittedUrl);

		if (validation.status === "ERROR") {
			emitSaveIntent({ req, url: submittedUrl, path: SAVE_INTENT_PATH.saveArticle, surface: SAVE_SURFACES.extension, outcome: SAVE_OUTCOMES.error });
			if (validation.error.code === "malformed_url") {
				res.status(422).type(SIREN_MEDIA_TYPE).json(
					sirenError({ code: "invalid-url", message: urlRejectedMessage()[validation.error.code] }),
				);
				return;
			}
			/** Scheme/host that the crawler can't reach (chrome://, file:,
			 * localhost, *.home.arpa, ...). Return the current collection so
			 * the extension can drop the user back into the list view, and
			 * surface a `warning` property carrying the failure code + a
			 * human-readable message that the client can render as a warning
			 * banner alongside the list. */
			const collection = await deps.findArticlesByUser({
				userId,
				includeTotal: true,
				pageSize: readlistPageSizeForClient(req.oauthClientId),
				excludeContent: true,
			});
			const [crawlByUrl, summaryByUrl] = await Promise.all([
				loadCrawls(deps.findArticleCrawlStatuses, collection.articles, deps.logError),
				loadSummaries({ findGeneratedSummaries: deps.findGeneratedSummaries, articles: collection.articles, viewer: viewerFor(userId), generatedContent: generatedContentOf(req), logError: deps.logError }),
			]);
			res.status(422).type(SIREN_MEDIA_TYPE).json(
				toArticleCollectionEntity(
					collection,
					{ readlistKey: readlistQueryKeyOf(req), page: collection.page },
					{
						tabs: readlistTabStatuses(),
						readlists: context.readlists,
						pinnedReadlists: context.pinnedReadlists,
						addToReadlist: addToReadlistOfferForClient(req.oauthClientId),
						now: deps.now(),
						warning: { code: validation.error.code, message: urlRejectedMessage()[validation.error.code] },
						surfacePlatform: nativeSurfaceOf(req),
						hasPaidFeatures: hasPaidFeatures(await deps.getEffectiveAccess(userId)),
						crawlByUrl,
						enclosureByUrl: ownedEnclosuresByUrl({ viewer: viewerFor(userId), articles: collection.articles }),
						summaryByUrl,
					},
				),
			);
			return;
		}

		try {
			const allowance = await deps.claimDailySaves({ userId, urls: [validation.url] });
			if (allowance.granted.length === 0) {
				sendDailySaveLimit(res, allowance);
				return;
			}
			const addressedFiling = readlistToFileInto(context);
			const ticked = readlistsAtHrefs({
				hrefs: [
					...(SaveArticleReadlistsSchema.parse(req.body?.readlists) ?? []),
					...(isIosBuildBeforeRekeyedShareTargets(req) ? (SaveArticleReadlistsSchema.parse(req.body?.queues) ?? []) : []),
				],
				readlists: context.readlists,
			});
			const destinations = [
				...(addressedFiling ? [context.activeReadlist] : []),
				...ticked.filter(
					(readlist) =>
						readlist.slug !== DEFAULT_READLIST_SLUG && readlist.slug !== addressedFiling,
				),
			];
			const freshness = await deps.refreshArticleIfStale({ url: validation.url, requester: { account: userId } });
			const saveAttemptId = newSaveAttemptId();
			if (freshness.action === "unresolved") {
				await queueUnresolvedSave({
					notice: allowance.notice,
					req,
					res,
					userId,
					url: validation.url,
					readlists: new Set([DEFAULT_READLIST_SLUG, ...destinations.map((destination) => destination.slug)]),
					personalPickAt,
					personalPickGesture,
					saveTrigger: "manual",
					saveAttemptId,
					path: SAVE_INTENT_PATH.saveArticle,
				});
				return;
			}
			const result = await saveArticleAtReadlistTop({
				userId,
				url: validation.url,
				freshness,
				provenance: resolveSaveProvenance(req.oauthClientId),
				personalPickAt,
				personalPickGesture,
				saveTrigger: "manual",
				saveAttemptId,
			});

			const filings: { createdUserArticle: boolean; wroteUserArticle: boolean; resurfacedFromRead: boolean }[] = [result];
			for (const destination of destinations) {
				filings.push(await deps.fileArticleIntoReadlist({
					userId,
					readlist: destination.slug,
					article: result.saved,
					provenance: resolveSaveProvenance(req.oauthClientId),
				}));
			}
			await recordSaveSignal(req, res, userId);
			emitSaveIntent({ req, url: validation.url, path: SAVE_INTENT_PATH.saveArticle, surface: SAVE_SURFACES.extension, outcome: SAVE_OUTCOMES.saved });
			res.status(201).location(articleSelfHref(result.saved.id.value)).type(SIREN_MEDIA_TYPE).json(
				withSaveAllowance(req, allowance.notice, toSavedArticleEntity({
					article: result.saved,
					createdUserArticle: filings.some((filing) => filing.createdUserArticle),
					wroteUserArticle: filings.some((filing) => filing.wroteUserArticle),
					resurfacedFromRead: filings.some((filing) => filing.resurfacedFromRead),
					destination: {
						filedInto: destinations.length > 0 ? destinations : [context.state.readlist === HAND_PICKED_SCOPE ? DEFAULT_READLIST : context.activeReadlist],
						readlists: context.readlists,
					},
					readlistKey: readlistQueryKeyOf(req),
					now: deps.now(),
				})),
			);
		} catch (error) {
			deps.logError("Failed to save article", error instanceof Error ? error : undefined);
			emitSaveIntent({ req, url: validation.url, path: SAVE_INTENT_PATH.saveArticle, surface: SAVE_SURFACES.extension, outcome: SAVE_OUTCOMES.error });
			res.status(500).type(SIREN_MEDIA_TYPE).json(
				sirenError({ code: "save-failed", message: t("saveError.failed") }),
			);
		}
	});

	/** Bulk "Save All Tabs": the extension captures every open tab and hands the
	 * server one multipart request — a JSON `manifest` part listing each page
	 * (`{ url, title?, mediaType? }`) plus a `content-<index>` file part carrying
	 * the captured bytes of every page whose entry declares a `mediaType`. Each
	 * page is classified and saved best-effort:
	 *   - unsaveable scheme (chrome://, file:, private host) → skipped;
	 *   - captured content → staged via the shared save-content handlers, then
	 *     stub-saved so the crawl enriches it (the sized parser limit already
	 *     bounds every content part, so there is no per-page refusal — `tooBig`
	 *     is always empty but stays in the response because deployed extensions'
	 *     response schema requires the field);
	 *   - no captured content (unscriptable or discarded tab) → saved URL-only.
	 * The window is chunked client-side to MAX_PAGES_PER_BULK_SAVE; a request over
	 * that count is rejected early, and saveArticlesLimitHandler turns a body over
	 * the sized parser limit into a Siren 422 rather than an unhandled 413. */
	const saveArticlesUpload = initMultipartUpload({ maxBytes: MAX_UPLOAD_REQUEST_BYTES });
	const saveArticlesLimitHandler = initBodyTooLargeHandler({
		logError: deps.logError,
		maxBytes: MAX_UPLOAD_REQUEST_BYTES,
		...SAVE_ARTICLES_TOO_LARGE,
	});
	router.post(SAVE_ROUTE.saveArticles, requireNotLocked, saveArticlesUpload.rawBodyParser, saveArticlesLimitHandler, async (req: Request, res: Response) => {
		const requestedAt = deps.now().toISOString();
		if (!wantsSiren(req)) {
			tagSaveRefusal(res, SAVE_REFUSAL_CODES.notSiren);
			res.status(406).send("Not Acceptable");
			return;
		}

		assert(req.userId, "userId required - route must be protected by requireAuth");
		const userId = req.userId;

		const parsed = saveArticlesUpload.parseAllParts(req);
		if (!parsed.ok) {
			tagSaveRefusal(res, SAVE_REFUSAL_CODES.invalidManifest);
			res.status(422).type(SIREN_MEDIA_TYPE).json(
				sirenError({ code: "invalid-save-articles", message: "save-articles requires a multipart/form-data body" }),
			);
			return;
		}

		const manifestPart = parsed.parts.find((p) => p.name === "manifest" && !p.isFile);
		const manifest = BulkSaveManifestSchema.safeParse(
			manifestPart ? safeJsonParse(manifestPart.content.toString("utf8")) : undefined,
		);
		if (!manifest.success) {
			tagSaveRefusal(res, SAVE_REFUSAL_CODES.invalidManifest);
			res.status(422).type(SIREN_MEDIA_TYPE).json(
				sirenError({ code: "invalid-save-articles", message: "Invalid save-articles manifest" }),
			);
			return;
		}

		if (manifest.data.length > MAX_PAGES_PER_BULK_SAVE) {
			tagSaveRefusal(res, SAVE_REFUSAL_CODES.tooManyPages);
			res.status(422).type(SIREN_MEDIA_TYPE).json(
				sirenError({ code: "save-articles-too-many-pages", message: t("saveError.tooManyTabs", { max: MAX_PAGES_PER_BULK_SAVE }) }),
			);
			return;
		}

		type PageJob =
			| { kind: "content"; index: number; url: SaveableUrl; title?: string; keepPosition: boolean; mediaType: string; bytes: Buffer }
			| { kind: "url-only"; index: number; url: SaveableUrl; title?: string; keepPosition: boolean };
		type PageOutcome = { index: number; outcome: Exclude<BulkSaveOutcome, "skipped">; code?: "queued" };
		type SkipCode = SaveableUrlErrorCode | typeof SAVE_REFUSAL_CODES.dailySaveLimit | typeof OCR_PAGE_QUOTA_CODE;
		const manifestJobs: PageJob[] = [];
		const skipped: { url: string; code: SkipCode; message: string }[] = [];
		const entryOutcomes: { outcome: BulkSaveOutcome; code?: SkipCode | "queued" }[] = [];

		manifest.data.forEach((entry, index) => {
			const validation = deps.validateNewSaveUrl(entry.url);
			if (validation.status !== "SUCCESS") {
				skipped.push({ url: entry.url, code: validation.error.code, message: urlRejectedMessage()[validation.error.code] });
				entryOutcomes[index] = { outcome: "skipped", code: validation.error.code };
				return;
			}
			const url = validation.url;
			const keepPosition = entry.keepPosition === true;
			const mediaType = entry.mediaType;
			/** Only an entry that declares a mediaType carries a content part; a
			 * declared-but-missing part (unscriptable/discarded tab) and an entry
			 * with no mediaType both fall through to a URL-only save. */
			const contentPart = mediaType
				? parsed.parts.find((p) => p.name === `content-${index}` && p.isFile)
				: undefined;
			if (mediaType && contentPart) {
				manifestJobs.push({ kind: "content", index, url, title: entry.title, keepPosition, mediaType, bytes: contentPart.content });
			} else {
				manifestJobs.push({ kind: "url-only", index, url, title: entry.title, keepPosition });
			}
		});

		const findHeldKeepPositionJobs = async (keepPositionJobs: PageJob[]): Promise<Set<PageJob>> => {
			if (keepPositionJobs.length === 0) return new Set();
			const identities = await Promise.all(keepPositionJobs.map((job) => deps.resolveSaveIdentity(job.url)));
			const identityUrls = identities.map((identity) => (identity.status === "unresolved" ? undefined : identity.url));
			const held = new Set(await deps.findSavedUrls({ userId, urls: identityUrls.filter((url) => url !== undefined) }));
			return new Set(keepPositionJobs.filter((_job, index) => {
				const identityUrl = identityUrls[index];
				return identityUrl !== undefined && held.has(identityUrl);
			}));
		};

		const isPdfJob = (job: PageJob): boolean => job.kind === "content" && isPdfMediaType(job.mediaType);
		const outOfOcrPages = manifestJobs.some(isPdfJob) && (await deps.hasNoOcrPagesLeft({ userId }));
		const ocrAdmittedJobs = outOfOcrPages ? manifestJobs.filter((job) => !isPdfJob(job)) : manifestJobs;
		for (const job of manifestJobs) {
			if (!outOfOcrPages || !isPdfJob(job)) continue;
			skipped.push({ url: manifest.data[job.index].url, code: OCR_PAGE_QUOTA_CODE, message: ocrPageQuotaMessage() });
			entryOutcomes[job.index] = { outcome: "skipped", code: OCR_PAGE_QUOTA_CODE };
		}
		const heldKeepPositionJobs = await findHeldKeepPositionJobs(ocrAdmittedJobs.filter((job) => job.keepPosition));
		const claimedJobs = ocrAdmittedJobs.filter((job) => !heldKeepPositionJobs.has(job));
		const allowance = await deps.claimDailySaves({ userId, urls: claimedJobs.map((job) => job.url) });
		if (claimedJobs.length > 0 && allowance.granted.length === 0 && heldKeepPositionJobs.size === 0) {
			sendDailySaveLimit(res, allowance);
			return;
		}
		const refusedUrls = new Set<string>(allowance.refused);
		const isRefused = (job: PageJob): boolean => !heldKeepPositionJobs.has(job) && refusedUrls.has(job.url);
		const jobs = ocrAdmittedJobs.filter((job) => !isRefused(job));
		for (const job of ocrAdmittedJobs) {
			if (!isRefused(job)) continue;
			skipped.push({ url: manifest.data[job.index].url, code: SAVE_REFUSAL_CODES.dailySaveLimit, message: dailySaveLimitMessage() });
			entryOutcomes[job.index] = { outcome: "skipped", code: SAVE_REFUSAL_CODES.dailySaveLimit };
		}

		const failOnePage = (job: PageJob, error: unknown): PageOutcome => {
			deps.logError(`Failed to bulk-save url=${job.url}`, error instanceof Error ? error : undefined);
			emitSaveIntent({ req, url: job.url, path: SAVE_INTENT_PATH.saveArticles, surface: SAVE_SURFACES.extension, outcome: SAVE_OUTCOMES.error });
			return { index: job.index, outcome: "failed" };
		};

		type PreparedPage = { job: PageJob; freshness: ResolvedFreshnessResult; saveAttemptId: SaveAttemptId };

		const prepareOnePage = async (job: PageJob): Promise<PreparedPage | PageOutcome> => {
			try {
				const freshness = await deps.refreshArticleIfStaleStored({ url: job.url, requester: { account: userId } });
				const saveAttemptId = newSaveAttemptId();
				if (freshness.action === "unresolved") {
					await deps.publishSubmitLink({
						url: job.url,
						userId,
						provenance: resolveSaveProvenance(req.oauthClientId),
						readlist: DEFAULT_READLIST_SLUG,
						bulkSave: true,
						requestedAt,
						personalPickAt: job.keepPosition ? undefined : requestedAt,
						saveTrigger: "manual",
						saveAttemptId,
					});
					emitSaveIntent({ req, url: job.url, path: SAVE_INTENT_PATH.saveArticles, surface: SAVE_SURFACES.extension, outcome: SAVE_OUTCOMES.saved });
					return { index: job.index, outcome: "created", code: "queued" };
				}
				return { job, freshness, saveAttemptId };
			} catch (error) {
				return failOnePage(job, error);
			}
		};

		const writeOnePage = async (page: PreparedPage, savedAt: Date): Promise<PageOutcome> => {
			const { job, freshness } = page;
			try {
				let staged: SaveContentResult | undefined;
				if (job.kind === "content") {
					/** Stage the captured bytes when the media type is supported; an
					 * unsupported type stages nothing and the page is saved URL-only,
					 * so the crawl enriches it the ordinary way. */
					const media = mediaFor({ mediaType: job.mediaType, url: freshness.identity.url });
					if (media) staged = await media.stageInlineBytes({ url: freshness.identity.url, bytes: job.bytes, title: job.title, userId, saveAttemptId: page.saveAttemptId, sourceUrl: job.url, sourceOriginalUrl: freshness.identity.originalUrl, captureTrigger: "manual" });
				}
				const save = job.keepPosition ? attachArticleContentWithoutActivity : saveArticleFromUrlWithoutActivity;
				const { createdUserArticle } = await save({
					userId,
					url: job.url,
					freshness,
					provenance: resolveSaveProvenance(req.oauthClientId),
					bulkSave: true,
					requestedAt,
					personalPickAt: job.keepPosition ? undefined : requestedAt,
					saveTrigger: "manual",
					savedAt,
					saveAttemptId: page.saveAttemptId,
				});
				if (staged?.ok) await staged.dispatch();
				emitSaveIntent({ req, url: job.url, path: SAVE_INTENT_PATH.saveArticles, surface: SAVE_SURFACES.extension, outcome: SAVE_OUTCOMES.saved });
				return { index: job.index, outcome: createdUserArticle ? "created" : "merged" };
			} catch (error) {
				return failOnePage(job, error);
			}
		};

		const findAlreadySaved = async (ready: PreparedPage[]): Promise<Set<string>> => {
			const canonicalUrls = ready.map((page) => page.freshness.identity.url);
			try {
				return new Set(await deps.findSavedUrls({ userId, urls: canonicalUrls }));
			} catch (error) {
				deps.logError("Failed to rank a bulk save; keeping manifest order", error instanceof Error ? error : undefined);
				return new Set(canonicalUrls);
			}
		};

		const writeAllPages = async (ready: PreparedPage[]): Promise<PageOutcome[]> => {
			if (ready.length === 0) return [];
			const alreadySavedPending = findAlreadySaved(ready);
			let savedAts: Date[];
			try {
				savedAts = await deps.allocateSavedAtSequence({ userId, count: ready.length });
			} catch (error) {
				await alreadySavedPending;
				return ready.map((page) => failOnePage(page.job, error));
			}
			const alreadySaved = await alreadySavedPending;
			const ranked = rankNewLinksAbove({
				items: ready,
				instants: savedAts,
				isNew: (page) => !alreadySaved.has(page.freshness.identity.url),
			});
			return Promise.all(ready.map((page, index) => writeOnePage(page, ranked[index])));
		};

		const prepared = await Promise.all(jobs.map(prepareOnePage));
		const ready = prepared.flatMap((page) => ("outcome" in page ? [] : [page]));
		const prepareFailures = prepared.flatMap((page) => ("outcome" in page ? [page] : []));
		const pageOutcomes = [...prepareFailures, ...(await writeAllPages(ready))];
		const saved = pageOutcomes.filter((o) => o.outcome !== "failed").length;
		const failed = pageOutcomes.filter((o) => o.outcome === "failed").length;
		if (saved > 0) {
			await deps.recordEngagementActivity({ userId, kind: "personal-save", at: deps.now() });
		}

		for (const page of pageOutcomes) {
			entryOutcomes[page.index] = { outcome: page.outcome, code: page.code };
		}
		const results = manifest.data.map((entry, index) => {
			const entryOutcome = entryOutcomes[index];
			assert(entryOutcome, `bulk-save outcome missing for manifest entry ${index}`);
			return { url: entry.url, ...entryOutcome };
		});

		if (saved > 0) markExtensionSavedArticle(res, { secureCookies: deps.secureCookies });
		res.status(200).type(SIREN_MEDIA_TYPE).json(
			withSaveAllowance(req, allowance.notice, toBulkSaveResultEntity({
				saved,
				skipped: skipped.length,
				failed,
				tooBig: [],
				skippedUrls: skipped,
				results,
			})),
		);
	});

	/** Unified content entry point. The extension sends captured bytes (HTML or
	 * PDF) together with a `mediaType` hint; the server validates and dispatches
	 * to the existing HTML or PDF pipeline. */
	const contentUpload = initMultipartUpload({ maxBytes: MAX_UPLOAD_REQUEST_BYTES });
	const saveContentLimitHandler = initBodyTooLargeHandler({
		logError: deps.logError,
		maxBytes: MAX_UPLOAD_REQUEST_BYTES,
		...SAVE_CONTENT_TOO_LARGE,
	});

	router.post(
		SAVE_ROUTE.saveContent,
		requireNotLocked,
		contentUpload.rawBodyParser,
		saveContentLimitHandler,
		async (req: Request, res: Response) => {
			if (!wantsSiren(req)) {
				res.status(406).send("Not Acceptable");
				return;
			}

			assert(req.userId, "userId required - route must be protected by requireAuth");
			const userId = req.userId;

			const receivedAt = deps.now().toISOString();
			const parsed = contentUpload.parseAllParts(req);
			if (!parsed.ok) {
				res.status(422).type(SIREN_MEDIA_TYPE).json(
					sirenError({
						code: "invalid-save-content",
						message: "save-content requires a multipart/form-data body",
						actions: [saveLinkFallbackAction()],
					}),
				);
				return;
			}

			const textPart = (name: string): string | undefined => {
				const part = parsed.parts.find((p) => p.name === name && !p.isFile);
				return part ? part.content.toString("utf8") : undefined;
			};
			const rawGesture = textPart("pickGesture") ?? req.get("X-Readplace-Pick-Gesture");
			const personalPickGesture = readPickGesture(rawGesture, receivedAt);
			const requestedAt = personalPickGesture?.requestedAt ?? receivedAt;
			const attachment = req.get("X-Readplace-Attachment") === "1";
			const contentBytes = parsed.parts.find((p) => p.name === "content" && p.isFile)?.content;
			const submittedUrl = textPart("url") ?? "";
			const mediaType = textPart("mediaType") ?? "";
			const title = textPart("title");
			const uploaded = textPart("uploaded");
			const completionAttempt = z.uuid().pipe(SaveAttemptIdSchema).safeParse(textPart("saveAttemptId"));
			const saveAttemptId = uploaded === "true" && completionAttempt.success ? completionAttempt.data : newSaveAttemptId();
			const sizeRaw = textPart("size");
			const size = sizeRaw !== undefined ? Number(sizeRaw) : Number.NaN;
			const captureTrigger = parseCaptureTrigger(textPart("captureTrigger"));

			const refuse = (message: string, code = "invalid-save-content", { status }: { status: 422 | 429 } = { status: 422 }) => {
				emitSaveIntent({ req, url: submittedUrl, path: SAVE_INTENT_PATH.saveContent, surface: SAVE_SURFACES.extension, outcome: SAVE_OUTCOMES.error });
				res.status(status).type(SIREN_MEDIA_TYPE).json(
					withSaveAllowance(req, code === SAVE_REFUSAL_CODES.dailySaveLimit ? contentNotice : undefined, sirenError({ code, message, actions: [saveLinkFallbackAction()] })),
				);
			};

			if (!captureTrigger.success) {
				refuse("captureTrigger must be automatic or manual");
				return;
			}

			let contentNotice: AllowanceNotice | undefined;
			const claimOneDailySave = async (url: string): Promise<boolean> => {
				const allowance = await deps.claimDailySaves({ userId, urls: [url] });
				contentNotice = allowance.notice;
				if (allowance.granted.length > 0) return true;
				assert(allowance.retryAfterSeconds !== undefined, "a refused daily save carries the seconds until the window resets");
				tagSaveRefusal(res, SAVE_REFUSAL_CODES.dailySaveLimit);
				res.set("Retry-After", String(allowance.retryAfterSeconds));
				refuse(dailySaveLimitMessage(), SAVE_REFUSAL_CODES.dailySaveLimit, { status: 429 });
				return false;
			};

			const refuseWithoutOcrPages = async (pdfMediaType: string): Promise<boolean> => {
				if (!isPdfMediaType(pdfMediaType) || !(await deps.hasNoOcrPagesLeft({ userId }))) return false;
				refuse(ocrPageQuotaMessage(), OCR_PAGE_QUOTA_CODE, { status: 429 });
				return true;
			};

			const resolveTarget = (validate: ValidateSaveableUrl): { articleUrl: SaveableUrl; normalized: string; media: SaveContentMedia } | undefined => {
				if (!mediaType) {
					refuse("save-content requires a mediaType field");
					return undefined;
				}
				const validation = validate(submittedUrl);
				if (validation.status === "ERROR") {
					refuse(urlRejectedMessage()[validation.error.code]);
					return undefined;
				}
				if (isNonArticleHost(validation.url)) {
					refuse(
						t("saveError.captureNotAllowed"),
						"capture-not-allowed",
					);
					return undefined;
				}
				const normalized = normalizeMediaType(mediaType);
				const media = saveContentMedia[normalized];
				if (!media) {
					refuse(`Unsupported media type: ${mediaType}`, "unsupported-media-type");
					return undefined;
				}
				return { articleUrl: validation.url, normalized, media };
			};


			const finishSave = async (articleUrl: SaveableUrl, freshness: ResolvedFreshnessResult, dispatch?: () => Promise<void>): Promise<void> => {
				const result = await attachArticleContent({
					userId,
					url: articleUrl,
					freshness,
					provenance: resolveSaveProvenance(req.oauthClientId),
					personalPickAt: captureTrigger.data === "manual" && !attachment ? requestedAt : undefined,
					personalPickGesture,
					requestedAt,
					saveTrigger: captureTrigger.data,
					savedAt: await deps.allocateSavedAt({ userId }),
					saveAttemptId,
				});
				if (dispatch !== undefined) await dispatch();
				const context = await resolveReadlistContext(req, userId);
				await recordSaveSignal(req, res, userId);
				emitSaveIntent({ req, url: articleUrl, path: SAVE_INTENT_PATH.saveContent, surface: SAVE_SURFACES.extension, outcome: SAVE_OUTCOMES.saved });
				res.status(201).location(articleSelfHref(result.saved.id.value)).type(SIREN_MEDIA_TYPE).json(
					withSaveAllowance(req, contentNotice, toSavedArticleEntity({
						article: result.saved,
						createdUserArticle: result.createdUserArticle,
						wroteUserArticle: result.wroteUserArticle,
						resurfacedFromRead: result.resurfacedFromRead,
						destination: { filedInto: [DEFAULT_READLIST], readlists: context.readlists },
						readlistKey: readlistQueryKeyOf(req),
						now: deps.now(),
					})),
				);
			};

			try {
				if (contentBytes && contentBytes.length > 0) {
					if (!mediaType) {
						refuse("save-content requires a mediaType field");
						return;
					}
					const validation = deps.validateNewSaveUrl(submittedUrl);
					if (validation.status === "ERROR") {
						refuse(urlRejectedMessage()[validation.error.code]);
						return;
					}
					if (await refuseWithoutOcrPages(mediaType)) return;
					if (!(await claimOneDailySave(validation.url))) return;
					const freshness = await deps.refreshArticleIfStale({ url: validation.url, requester: { account: userId } });
					if (freshness.action === "unresolved") {
						await queueUnresolvedSave({
							notice: contentNotice,
							req,
							res,
							userId,
							url: validation.url,
							readlists: [DEFAULT_READLIST_SLUG],
							personalPickAt: captureTrigger.data === "manual" && !attachment ? requestedAt : undefined,
							personalPickGesture,
							requestedAt,
							saveTrigger: captureTrigger.data,
							saveAttemptId,
							path: SAVE_INTENT_PATH.saveContent,
						});
						return;
					}
					const { identity } = freshness;
					const stageUrl = identity.url;
					const media = mediaFor({ mediaType, url: stageUrl });
					const staged = await media?.stageInlineBytes({ url: stageUrl, bytes: contentBytes, title, userId, saveAttemptId, sourceUrl: validation.url, sourceOriginalUrl: identity.originalUrl, captureTrigger: captureTrigger.data });
					await finishSave(validation.url, freshness, staged?.ok ? staged.dispatch : undefined);
					return;
				}

				if (uploaded === "true") {
					if (!completionAttempt.success) {
						refuse(t("saveError.uploadAttemptInvalid"), "upload-not-found");
						return;
					}
					const target = resolveTarget(deps.validateSaveableUrl);
					if (!target) return;
					if (await refuseWithoutOcrPages(target.normalized)) return;
					const freshness = await deps.refreshArticleIfStale({ url: target.articleUrl, requester: { account: userId } });
					if (freshness.action === "unresolved") {
						refuse(originalUnresolvedMessage(), "original-unresolved");
						return;
					}
					const { identity } = freshness;
					const stat = await deps.statPendingUpload({ url: identity.url, mediaType: target.normalized, saveAttemptId });
					if (!stat) {
						refuse(t("saveError.uploadNotFound"), "upload-not-found");
						return;
					}
					if (stat.byteLength > target.media.uploadCeilingBytes) {
						refuse(t("saveError.contentTooLarge", { limit: megabytesLabel(target.media.uploadCeilingBytes) }), "content-too-large");
						return;
					}
					const ageSeconds = (deps.now().getTime() - stat.lastModified.getTime()) / 1000;
					if (ageSeconds > UPLOAD_COMPLETION_MAX_AGE_SECONDS) {
						refuse(t("saveError.uploadExpired"), "upload-not-found");
						return;
					}
					const admitted = await target.media.admitUploadedBytes({
						url: identity.url,
						saveAttemptId,
						sourceUrl: target.articleUrl,
						sourceOriginalUrl: identity.originalUrl,
						mediaType: target.normalized,
						title,
						userId,
						captureTrigger: captureTrigger.data,
					});
					if (!admitted.ok) {
						refuse(admitted.message, admitted.code);
						return;
					}
					await finishSave(target.articleUrl, freshness, admitted.dispatch);
					return;
				}

				if (Number.isInteger(size) && size > 0) {
					const target = resolveTarget(deps.validateNewSaveUrl);
					if (!target) return;
					if (size > target.media.uploadCeilingBytes) {
						refuse(t("saveError.contentTooLarge", { limit: megabytesLabel(target.media.uploadCeilingBytes) }), "content-too-large");
						return;
					}
					const identity = await deps.resolveSaveIdentity(target.articleUrl);
					if (identity.status === "unresolved") {
						refuse(originalUnresolvedMessage(), "original-unresolved");
						return;
					}
					if (await refuseWithoutOcrPages(target.normalized)) return;
					if (!(await claimOneDailySave(identity.url))) return;
					const slot = await deps.createUploadSlot({ url: identity.url, mediaType: target.normalized, byteLength: size, saveAttemptId });
					res.status(200).type(SIREN_MEDIA_TYPE).json(
						withSaveAllowance(req, contentNotice, toUploadSlotEntity({
							saveAttemptId,
							pickGesture: personalPickGesture && JSON.stringify(personalPickGesture),
							uploadUrl: slot.uploadUrl,
							expiresAt: slot.expiresAt,
							url: target.articleUrl,
							mediaType: target.normalized,
							title,
							completionHref: `${READLIST_PATH}${SAVE_ROUTE.saveContent}`,
						})),
					);
					return;
				}

				refuse("save-content requires a content field, a size to request an upload slot, or uploaded=true to complete an upload");
			} catch (error) {
				deps.logError("Failed to save article from content", error instanceof Error ? error : undefined);
				const intent = deps.validateNewSaveUrl(submittedUrl);
				if (intent.status === "SUCCESS") {
					emitSaveIntent({ req, url: intent.url, path: SAVE_INTENT_PATH.saveContent, surface: SAVE_SURFACES.extension, outcome: SAVE_OUTCOMES.error });
				}
				res.status(500).type(SIREN_MEDIA_TYPE).json(
					sirenError({ code: "save-failed", message: t("saveError.failed") }),
				);
			}
		},
	);

	router.post(SAVE_ROUTE.save, requireNotLocked, async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const userId = req.userId;
		const now = deps.now().toISOString();
		const personalPickGesture = readPickGesture(req.body?.pickGesture, now);
		const personalPickAt = personalPickGesture?.requestedAt ?? now;
		markSaveTipSeen(res, { secureCookies: deps.secureCookies });
		const submittedUrl = typeof req.body?.url === "string" ? req.body.url : "";
		const validation = deps.validateNewSaveUrl(submittedUrl);
		const saveState = parseReadlistUrl({});
		const fromDialog = req.get("HX-Request") === "true";
		const landing = (path: string, notice: AllowanceNotice | undefined) =>
			dailySaveLanding({ req, res, path, secure: deps.secureCookies, notice });
		const land = (target: string, scroll: HxLocationScroll, notice: AllowanceNotice | undefined): void => {
			const path = landing(target, notice);
			if (!fromDialog) {
				res.redirect(303, scroll === "latest-saved" ? `${path}#latest-saved` : path);
				return;
			}
			res.set("HX-Location", hxLocationToMain({ path, source: `#${ADD_LINK_POPOVER_ID}`, scroll }));
			res.status(204).end();
		};
		const refuse = (error: AddLinkFormError, errorCode: string, notice?: AllowanceNotice): void => {
			if (!fromDialog) {
				res.redirect(303, landing(buildReadlistUrl(saveState, [["error_code", errorCode]]), notice));
				return;
			}
			res.status(422).type("html").send(
				renderAddLinkForm({
					action: req.originalUrl,
					value: submittedUrl,
					pickGesture: personalPickGesture && JSON.stringify(personalPickGesture),
					error,
					dailySaveDetailsHtml: renderDailySaveNotice(req, notice, "details"),
					saveTipState: "seen",
					autoSubmit: false,
					autofocus: true,
				}),
			);
		};

		if (validation.status === "ERROR") {
			emitSaveIntent({ req, url: submittedUrl, path: SAVE_INTENT_PATH.save, surface: SAVE_SURFACES.readlistSaveBar, outcome: SAVE_OUTCOMES.error });
			refuse(
				{ message: saveFormRejectionMessage(validation.error.code), code: validation.error.code },
				validation.error.code,
			);
			return;
		}

		try {
			const allowance = await deps.claimDailySaves({ userId, urls: [validation.url] });
			if (allowance.granted.length === 0) {
				tagSaveRefusal(res, SAVE_REFUSAL_CODES.dailySaveLimit);
				refuse(dailySaveLimitFormError(), SAVE_REFUSAL_CODES.dailySaveLimit, allowance.notice);
				return;
			}
			const freshness = await deps.refreshArticleIfStale({ url: validation.url, requester: { account: userId } });
			const saveAttemptId = newSaveAttemptId();
			if (freshness.action === "unresolved") {
				await deps.publishSubmitLink({ url: validation.url, userId, provenance: resolveSaveProvenance(req.oauthClientId), readlist: DEFAULT_READLIST_SLUG, personalPickAt, personalPickGesture, saveTrigger: "manual", saveAttemptId });
				await rememberReadlistFilter(req, NO_READLIST_FILTER);
				emitSaveIntent({ req, url: validation.url, path: SAVE_INTENT_PATH.save, surface: SAVE_SURFACES.readlistSaveBar, outcome: SAVE_OUTCOMES.saved });
				res.set(SAVE_ATTEMPT_ID_HEADER, saveAttemptId);
				land(buildReadlistUrl(saveState, [["queue_error", READLIST_NOTICE_SAVE_QUEUED]]), "top", allowance.notice);
				return;
			}
			await saveArticleAtReadlistTop({
				userId,
				url: validation.url,
				freshness,
				provenance: resolveSaveProvenance(req.oauthClientId),
				personalPickAt,
				personalPickGesture,
				saveTrigger: "manual",
				saveAttemptId,
			});
			await rememberReadlistFilter(req, NO_READLIST_FILTER);
			emitSaveIntent({ req, url: validation.url, path: SAVE_INTENT_PATH.save, surface: SAVE_SURFACES.readlistSaveBar, outcome: SAVE_OUTCOMES.saved });
			res.set(SAVE_ATTEMPT_ID_HEADER, saveAttemptId);
			const notice = allowance.notice ?? takeDailySaveNotice(req, res, deps.now(), submittedUrl);
			land(buildReadlistUrl(saveState), notice ? "top" : "latest-saved", notice);
		} catch (error) {
			deps.logError("Failed to save article", error instanceof Error ? error : undefined);
			emitSaveIntent({ req, url: validation.url, path: SAVE_INTENT_PATH.save, surface: SAVE_SURFACES.readlistSaveBar, outcome: SAVE_OUTCOMES.error });
			refuse({ message: saveFailedMessage() }, "save_failed");
		}
	});

	return router;
}
