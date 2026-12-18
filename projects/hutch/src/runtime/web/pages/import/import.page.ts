import assert from "node:assert";
import { dailySaveLanding, renderDailySaveNotice, takeDailySaveNotice } from "../readlist/daily-save-notice";
import type { ErrorRequestHandler, Request, RequestHandler, Response, Router } from "express";
import express from "express";
import { extractUrls } from "@packages/domain/import-session";
import {
	IMPORT_COMMIT_CONCURRENCY,
	IMPORT_PAGE_SIZE,
	ImportSessionIdSchema,
	ImportToggleAllSchema,
	ImportToggleSchema,
	MAX_IMPORT_FILE_BYTES,
} from "@packages/domain/import-session";
import type { ImportSessionStore } from "@packages/domain/import-session";
import { newSaveAttemptId, type ValidateSaveableUrl, type SaveableUrl, type SaveableUrlErrorCode } from "@packages/domain/article";
import { DEFAULT_READLIST_SLUG } from "@packages/domain/readlist";
import { BOOK } from "@packages/media-contracts";
import type { PublishSubmitLink } from "@packages/provider-contracts/events";
import type { ExtractLinksFromPageUrl } from "@packages/extract-links-from-page";
import type { AllocateSavedAtSequence } from "@packages/provider-contracts/article-store";
import type { RecordEngagementActivity } from "@packages/provider-contracts/engagement-starter";
import type { ConsumeRateLimit } from "@packages/provider-contracts/rate-limit";
import type { RateLimitRule } from "@packages/domain/rate-limit";
import { createRateLimitMiddleware } from "../../middleware/rate-limit";
import { initObserveSaveRefusal } from "../../shared/save-refusal";
import { Base } from "../../base.component";
import type { BuildBannerState } from "../../banner-state";
import { sendComponent } from "@packages/web-shell";
import { initSaveArticleFromUrl, type SaveArticleFromUrlDependencies } from "@packages/save-article";
import type { RefreshIdentifiedArticleIfStale } from "@packages/provider-contracts/article-freshness";
import { type AnalyticsEvent, hashIp, type RecordAudienceEvent, type RecordUngatedEvent } from "@packages/web-analytics";
import { viewerOf } from "@packages/viewer-identity";
import { ANALYTICS_EVENTS, STREAMS } from "@packages/web-analytics";
import {
	IMPORT_SKIPPED_COOKIE_NAME,
	encodeImportSkippedCookie,
} from "./import-skipped-cookie";
import { READLIST_PATH } from "../readlist/readlist.url";
import { ImportAcquirePage, ImportPage } from "./import.component";
import { type ImportRefusalCode, importErrorMessageMapping, importRefusalMessage } from "./import.error";
import { SIREN_MEDIA_TYPE, sirenError } from "../../api/siren";
import { wantsSiren } from "../../content-negotiation";
import { HxRedirectPage } from "../../hx-redirect-page";
import { renderUploadDropzoneRefusal } from "../../shared/upload-dropzone/upload-dropzone.component";
import { toImportAcquireViewModel, toImportViewModel } from "./import.viewmodel";
import { initMultipartUpload } from "./multipart-upload";
import { buildImportDailyLimitUrl, buildImportUrl, parseImportDailyLimitSavedCount, parseImportPage } from "./import.url";
import { buildSaveTip } from "../../shared/save-tip/save-tip.component";
import { markSaveTipSeen } from "../../shared/save-tip/save-tip";
import type { LogError } from "@packages/logger";
import type { ClaimDailySaves } from "../readlist/daily-save-allowance";

interface ImportRouteDependencies extends SaveArticleFromUrlDependencies {
	refreshArticleIfStale: RefreshIdentifiedArticleIfStale;
	publishSubmitLink: PublishSubmitLink;
	validateNewSaveUrl: ValidateSaveableUrl;
	allocateSavedAtSequence: AllocateSavedAtSequence;
	importSessionStore: ImportSessionStore;
	extractLinksFromPageUrl: ExtractLinksFromPageUrl;
	recordEngagementActivity: RecordEngagementActivity;
	logError: LogError;
	recordAnalyticsEvent: RecordAudienceEvent<AnalyticsEvent>;
	recordUngatedAnalyticsEvent: RecordUngatedEvent<AnalyticsEvent>;
	salt: string;
	now: () => Date;
	buildBannerState: BuildBannerState;
	secureCookies: boolean;
	/** Save gates applied only at commit, the sole route that creates content.
	 * The earlier routes (upload, review, toggle) are public so a logged-out
	 * visitor can build a review before signing up. `requireNotLocked` blocks a
	 * locked (unverified-past-window) account. */
	requireNotLocked: RequestHandler;
	claimDailySaves: ClaimDailySaves;
	/** Per-IP throttle for the public, unauthenticated import routes. The whole
	 * router is reachable logged out, so without this a single client can create
	 * unbounded review sessions and — via `/from-url` — drive unbounded outbound
	 * fetches of attacker-chosen origins. `importFromUrl` is tighter than `import`
	 * because each `/from-url` request makes the server fetch a remote page. */
	consumeRateLimit: ConsumeRateLimit;
	importRateLimit: RateLimitRule;
	importFromUrlRateLimit: RateLimitRule;
}

const UPLOAD_ERROR_REDIRECT = {
	sessionNotFound: "/import?mode=upload&error_code=import_session_not_found",
} as const;

const IMPORT_REFUSAL_STATUS: Record<ImportRefusalCode, number> = {
	import_too_large: 413,
	import_no_urls: 422,
	import_is_book: 422,
};

const BOOK_SNIFF_BYTES = 4096;

function isHtmxRequest(req: Request): boolean {
	return req.get("HX-Request") === "true";
}

function refuseImport(req: Request, res: Response, code: ImportRefusalCode): void {
	if (wantsSiren(req)) {
		res
			.status(IMPORT_REFUSAL_STATUS[code])
			.type(SIREN_MEDIA_TYPE)
			.json(sirenError({ code, message: importRefusalMessage(code) }));
		return;
	}
	if (isHtmxRequest(req)) {
		res.status(422).type("html").send(renderUploadDropzoneRefusal(importRefusalMessage(code)));
		return;
	}
	res.redirect(303, `/import?mode=upload&error_code=${code}`);
}

const FROM_URL_ERROR_REDIRECT = {
	invalid: "/import?error_code=import_url_invalid",
	fetchFailed: "/import?error_code=import_url_fetch_failed",
	unsupported: "/import?error_code=import_url_unsupported",
	tooLarge: "/import?error_code=import_url_too_large",
	noUrls: "/import?error_code=import_url_no_links",
} as const;

export function initImportSessionRoutes(deps: ImportRouteDependencies): Router {
	const router = express.Router();
	const { rawBodyParser, parseRequest } = initMultipartUpload({ maxBytes: MAX_IMPORT_FILE_BYTES });

	const importRateLimit = createRateLimitMiddleware({
		consumeRateLimit: deps.consumeRateLimit,
		bucket: "import",
		rule: deps.importRateLimit,
	});
	const importFromUrlRateLimit = createRateLimitMiddleware({
		consumeRateLimit: deps.consumeRateLimit,
		bucket: "import-from-url",
		rule: deps.importFromUrlRateLimit,
	});

	const sizeLimitHandler: ErrorRequestHandler = (err, req, res, next) => {
		if (err && typeof err === "object" && "type" in err && err.type === "entity.too.large") {
			refuseImport(req, res, "import_too_large");
			return;
		}
		next(err);
	};

	/** Commit is the one route that needs an account: an anonymous visitor who has
	 * built a review is sent to sign up, carrying the review's id in `?return=` so
	 * the post-signup redirect lands them back on the same review (selections
	 * intact, since the session is reached by capability). An unparseable id has no
	 * review to return to, so it falls back to a bare /signup. */
	const redirectAnonymousToSignup: RequestHandler = (req, res, next) => {
		if (req.userId) {
			next();
			return;
		}
		const parsedId = ImportSessionIdSchema.safeParse(req.params.id);
		if (!parsedId.success) {
			res.redirect(303, "/signup");
			return;
		}
		res.redirect(303, `/signup?return=${encodeURIComponent(`/import/${parsedId.data}`)}`);
	};

	router.get("/", async (req: Request, res: Response) => {
		const errorMessage = importErrorMessageMapping(req.query);
		const mode = typeof req.query.mode === "string" ? req.query.mode : undefined;
		const vm = toImportAcquireViewModel({
			mode,
			errors: errorMessage ? [{ message: errorMessage }] : undefined,
			isSignedIn: Boolean(req.userId),
		});
		sendComponent(req, res, Base(ImportAcquirePage(vm, { saveTip: buildSaveTip(req, { kind: "import", mode: "advisory" }) }), await deps.buildBannerState(req)));
	});

	router.post("/", importRateLimit, rawBodyParser, sizeLimitHandler, async (req: Request, res: Response) => {
		const parsed = parseRequest(req);
		if (!parsed.ok) {
			refuseImport(req, res, "import_no_urls");
			return;
		}
		if (BOOK.sniff(parsed.file.content.subarray(0, BOOK_SNIFF_BYTES))) {
			refuseImport(req, res, "import_is_book");
			return;
		}

		const { urls, truncated, totalFound } = extractUrls(parsed.file.content);
		if (urls.length === 0) {
			refuseImport(req, res, "import_no_urls");
			return;
		}

		const session = await deps.importSessionStore.createImportSession({
			userId: req.userId,
			urls,
			truncated,
			totalFound,
		});
		deps.recordAnalyticsEvent(req, {
			stream: STREAMS.analytics,
			event: ANALYTICS_EVENTS.importUploaded,
			timestamp: deps.now().toISOString(),
			path: "/import",
			utm_source: "import-feature",
			utm_medium: "form",
			utm_campaign: "file-upload",
			url_count: urls.length,
			truncated: truncated ? 1 : 0,
			visitor_hash: hashIp({ ip: viewerOf(req).ip, salt: deps.salt }),
			is_authenticated: req.userId ? 1 : 0,
		});
		if (isHtmxRequest(req)) {
			sendComponent(req, res, HxRedirectPage(`/import/${session.id}`));
			return;
		}
		res.redirect(303, `/import/${session.id}`);
	});

	router.post("/from-url", importFromUrlRateLimit, async (req: Request, res: Response) => {
		markSaveTipSeen(res, { secureCookies: deps.secureCookies });
		const rawUrl = typeof req.body?.url === "string" ? req.body.url.trim() : "";
		if (rawUrl === "") {
			res.redirect(303, FROM_URL_ERROR_REDIRECT.invalid);
			return;
		}

		const result = await deps.extractLinksFromPageUrl(rawUrl);
		if (result.status === "INVALID_URL") {
			res.redirect(303, FROM_URL_ERROR_REDIRECT.invalid);
			return;
		}
		if (result.status === "UNSUPPORTED_CONTENT_TYPE") {
			res.redirect(303, FROM_URL_ERROR_REDIRECT.unsupported);
			return;
		}
		if (result.status === "FETCH_FAILED") {
			const redirect =
				result.reason === "too_large"
					? FROM_URL_ERROR_REDIRECT.tooLarge
					: FROM_URL_ERROR_REDIRECT.fetchFailed;
			res.redirect(303, redirect);
			return;
		}

		const { urls, truncated, totalFound } = result.links;
		if (urls.length === 0) {
			res.redirect(303, FROM_URL_ERROR_REDIRECT.noUrls);
			return;
		}

		const session = await deps.importSessionStore.createImportSession({
			userId: req.userId,
			urls,
			truncated,
			totalFound,
		});
		deps.recordAnalyticsEvent(req, {
			stream: STREAMS.analytics,
			event: ANALYTICS_EVENTS.importFromUrlAcquired,
			timestamp: deps.now().toISOString(),
			path: "/import/from-url",
			utm_source: "import-feature",
			utm_medium: "form",
			utm_campaign: "from-url",
			url_count: urls.length,
			truncated: truncated ? 1 : 0,
			visitor_hash: hashIp({ ip: viewerOf(req).ip, salt: deps.salt }),
			is_authenticated: req.userId ? 1 : 0,
		});
		res.redirect(303, `/import/${session.id}`);
	});

	router.get("/:id", async (req: Request, res: Response) => {
		const parsedId = ImportSessionIdSchema.safeParse(req.params.id);
		if (!parsedId.success) {
			res.redirect(303, READLIST_PATH);
			return;
		}

		const page = parseImportPage(req.query);
		const pageResult = await deps.importSessionStore.loadImportSessionPage({
			id: parsedId.data,
			userId: req.userId,
			page,
			pageSize: IMPORT_PAGE_SIZE,
		});

		if (!pageResult) {
			res.redirect(303, UPLOAD_ERROR_REDIRECT.sessionNotFound);
			return;
		}

		const totalSelected =
			pageResult.session.totalUrls - pageResult.session.deselected.size;
		const vm = toImportViewModel(pageResult, totalSelected);
		const details = renderDailySaveNotice(req, takeDailySaveNotice(req, res, deps.now()), "details");
		sendComponent(req, res, Base(ImportPage(vm, { dailyLimitSavedCount: parseImportDailyLimitSavedCount(req.query), details }), await deps.buildBannerState(req)));
	});

	router.post("/:id/toggle", async (req: Request, res: Response) => {
		const parsedId = ImportSessionIdSchema.safeParse(req.params.id);
		const parsedBody = ImportToggleSchema.safeParse(req.body);
		if (!parsedId.success || !parsedBody.success) {
			res.status(400).send("");
			return;
		}

		await deps.importSessionStore.toggleImportSelection({
			id: parsedId.data,
			userId: req.userId,
			index: parsedBody.data.index,
			checked: parsedBody.data.checked === "true",
		});

		const page = parseImportPage(req.query);
		res.redirect(303, buildImportUrl(parsedId.data, page));
	});

	router.post("/:id/toggle-all", async (req: Request, res: Response) => {
		const parsedId = ImportSessionIdSchema.safeParse(req.params.id);
		const parsedBody = ImportToggleAllSchema.safeParse(req.body);
		if (!parsedId.success || !parsedBody.success) {
			res.status(400).send("");
			return;
		}

		await deps.importSessionStore.toggleAllImportSelection({
			id: parsedId.data,
			userId: req.userId,
			checked: parsedBody.data.checked === "true",
		});

		const page = parseImportPage(req.query);
		res.redirect(303, buildImportUrl(parsedId.data, page));
	});

	router.post(
		"/:id/commit",
		initObserveSaveRefusal({
			recordUngatedAnalyticsEvent: deps.recordUngatedAnalyticsEvent,
			now: deps.now,
			salt: deps.salt,
			path: "/import/:id/commit",
		}),
	);

	router.post("/:id/commit", redirectAnonymousToSignup, deps.requireNotLocked, async (req: Request, res: Response) => {
		const requestedAt = deps.now().toISOString();
		assert(req.userId, "userId required - redirectAnonymousToSignup guarantees an authenticated identity here");
		const userId = req.userId;
		const parsedId = ImportSessionIdSchema.safeParse(req.params.id);
		if (!parsedId.success) {
			res.redirect(303, UPLOAD_ERROR_REDIRECT.sessionNotFound);
			return;
		}

		const session = await deps.importSessionStore.findImportSession({
			id: parsedId.data,
			userId,
		});
		if (!session) {
			res.redirect(303, UPLOAD_ERROR_REDIRECT.sessionNotFound);
			return;
		}

		const allUrls = await deps.importSessionStore.loadAllImportSessionUrls({
			id: parsedId.data,
			userId,
		});
		assert(allUrls, "session row was found but URL chunks missing");

		const saveableEntries: Array<{ url: SaveableUrl; indices: number[] }> = [];
		const skipped: Array<{ url: string; code: SaveableUrlErrorCode }> = [];
		for (const [index, url] of allUrls.entries()) {
			if (session.deselected.has(index)) continue;
			const validation = deps.validateNewSaveUrl(url);
			if (validation.status === "SUCCESS") {
				const known = saveableEntries.find((entry) => entry.url === validation.url);
				if (known) known.indices.push(index);
				else saveableEntries.push({ url: validation.url, indices: [index] });
			} else {
				skipped.push({ url, code: validation.error.code });
			}
		}

		const allowance = await deps.claimDailySaves({ userId, urls: saveableEntries.map((entry) => entry.url) });
		const saveable = allowance.granted;
		const reachedDailyLimit = allowance.refused.length > 0;

		const saveArticleFromUrl = initSaveArticleFromUrl(deps);
		const logImportFailure = (url: SaveableUrl, error: unknown): "failed" => {
			deps.logError(
				`Failed to import url=${url}`,
				error instanceof Error ? error : undefined,
			);
			return "failed";
		};
		let savedCount = 0;
		for (let i = 0; i < saveable.length; i += IMPORT_COMMIT_CONCURRENCY) {
			const batch = saveable.slice(i, i + IMPORT_COMMIT_CONCURRENCY);
			const prepared = await Promise.all(
				batch.map((url) =>
					deps
						.refreshArticleIfStale({ url, requester: { account: userId } })
						.then(
							(freshness) => ({ url, freshness }),
							(error: unknown) => logImportFailure(url, error),
						),
				),
			);
			const settled = prepared.flatMap((page) => (page === "failed" ? [] : [page]));
			const submitted = settled.filter(({ freshness }) => freshness.action === "unresolved");
			await Promise.all(
				submitted.map(({ url }) =>
					deps
						.publishSubmitLink({ url, userId, provenance: { kind: "import" }, readlist: DEFAULT_READLIST_SLUG, requestedAt, saveTrigger: "automatic", saveAttemptId: newSaveAttemptId() })
						.catch((error: unknown) => logImportFailure(url, error)),
				),
			);
			const ready = settled.flatMap(({ url, freshness }) => (freshness.action === "unresolved" ? [] : [{ url, freshness }]));
			if (ready.length === 0) continue;
			let savedAts: Date[];
			try {
				savedAts = await deps.allocateSavedAtSequence({ userId, count: ready.length });
			} catch (error) {
				for (const { url } of ready) logImportFailure(url, error);
				continue;
			}
			const outcomes = await Promise.all(
				ready.map(({ url, freshness }, index) =>
					saveArticleFromUrl({
						userId,
						url,
						freshness,
						provenance: { kind: "import" },
						requestedAt,
						saveTrigger: "automatic",
						savedAt: savedAts[index],
						saveAttemptId: newSaveAttemptId(),
					}).catch((error: unknown) => logImportFailure(url, error)),
				),
			);
			savedCount += outcomes.filter((outcome) => outcome !== "failed").length;
		}
		if (savedCount > 0) {
			await deps.recordEngagementActivity({ userId, kind: "personal-save", at: deps.now() });
		}

		if (reachedDailyLimit) {
			const granted = new Set<string>(saveable);
			await deps.importSessionStore.deselectImportIndices({
				id: parsedId.data,
				userId,
				indices: saveableEntries.filter((entry) => granted.has(entry.url)).flatMap((entry) => entry.indices),
			});
		} else {
			await deps.importSessionStore.deleteImportSession({ id: parsedId.data, userId });
		}

		if (skipped.length > 0) {
			/** Cookie carries the skipped URL list so the readlist page can render
			 * a "couldn't import these N links" banner. Cleared on the next
			 * readlist render. Capped at MAX_COOKIE_ITEMS to stay under the 4 KiB
			 * cookie limit on large skip volumes. */
			res.cookie(IMPORT_SKIPPED_COOKIE_NAME, encodeImportSkippedCookie(skipped), {
				path: READLIST_PATH,
				maxAge: 5 * 60 * 1000,
				sameSite: "lax",
				httpOnly: true,
				secure: deps.secureCookies,
			});
		}

		deps.recordAnalyticsEvent(req, {
			stream: STREAMS.analytics,
			event: ANALYTICS_EVENTS.importCommitted,
			timestamp: deps.now().toISOString(),
			path: "/import/commit",
			utm_source: "import-feature",
			utm_medium: "form",
			utm_campaign: "submit",
			imported_count: saveable.length,
			skipped_count: skipped.length,
			total_in_session: session.totalUrls,
			visitor_hash: hashIp({ ip: viewerOf(req).ip, salt: deps.salt }),
			is_authenticated: 1,
		});
		const path = reachedDailyLimit
			? buildImportDailyLimitUrl({ sessionId: parsedId.data, savedCount: saveable.length })
			: `${READLIST_PATH}?import_imported=${saveable.length}&import_total=${session.totalUrls}&import_skipped=${skipped.length}`;
		res.redirect(303, dailySaveLanding({ req, res, path, secure: deps.secureCookies, notice: allowance.notice }));
	});

	return router;
}
