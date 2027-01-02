import { isNativeClient, isNativeSurface, isNativeSurfaceMarked, APP_SHELL_QUERY, PLATFORM_QUERY } from "@packages/web-shell";
import { submittedPickRequest } from "./pick-gesture";
import { HAND_PICKED_SCOPE, withHandPicked, withHandPickedHolding } from "./built-in-readlists";
import { generatedContentOf } from "../../generated-content-of";
import { toArticleSubEntity } from "../../api/article-siren";
import { addToReadlistOfferForClient } from "./add-to-readlist-offer";
import { loadHighlightsInContentVersion } from "./highlights-in-content-version";
import { SIREN_MEDIA_TYPE } from "../../api/siren";

import assert from "node:assert";
import type { Request, Response, Router } from "express";
import express from "express";
import { z } from "zod";
import type { UserId } from "@packages/domain/user";
import { ArticleStatusSchema, nextPersonalDecision } from "@packages/domain/article";
import { classifyDeviceClass, hashIp, } from "@packages/web-analytics";
import { viewerOf } from "@packages/viewer-identity";
import { ANALYTICS_EVENTS, STREAMS } from "@packages/web-analytics";
import { FILED_READLIST_PARAM } from "../../shared/filing-flash";
import { ReaderArticleHashIdSchema, ownedEnclosure, searchMatchOf, viewerFor } from "@packages/domain/article";
import {
	sendComponent,
} from "@packages/web-shell";
import { requireNotLocked } from "../../middleware/require-not-locked.middleware";
import { HxRedirectPage } from "../../hx-redirect-page";
import { wantsSiren } from "../../content-negotiation";
import { buildQueryString, findArticlesOf } from "../../api/collection-query";
import { readlistsAtHrefs } from "../../api/readlist-href";
import {
	hasDiscoveryFilters,
	parseReadlistUrl,
	buildReadlistUrl,
	READLIST_PATH,
} from "./readlist.url";
import {
	type ReadlistContext,
	readlistToFileInto,
} from "./readlist-context";
import { MARK_STATUS_ACK_NEVER } from "./mark-status-confirm.component";
import { DELETE_ACK_NEVER, renderRetiredDeletionDecisionsOob } from "./readlist-card/delete-confirm.component";
import {
	DEFAULT_READLIST_SLUG,
	ReadlistSlugSchema,
	type ReadlistSlug,
	type ReadlistRef,
	decideReadlistArticleMove,
	type ReadlistArticleMoveDecision,
	readerReadlists,
	readlistsHoldingArticle,
} from "@packages/domain/readlist";
import {
	READER_READLIST_CREATE_POPOVER_ID,
} from "./reader-readlist-filing";
import { renderReaderFilingFragment } from "./reader-filing-fragment";
import {
	renderReadlistCard,
	toReadlistCardDisplayModel,
} from "./readlist-card/readlist-card.component";
import { collectUtmParams } from "../../shared/utm";
import { type TabId, tabQuery } from "./readlist.tabs";
import type { AssignToReadlistOutcome, SortOrder } from "@packages/provider-contracts/article-store";
import { landedInReadlist } from "@packages/save-article";
import { readlistPageSizeForClient } from "./readlist-page-size";
import type { StatusFlash } from "./readlist.error";
import { readlistCreateRejections, READLIST_ERROR_LIMIT, readlistLimitMessage, type ReadlistCreateDialogRejection, READLIST_ERROR_UNKNOWN_READLIST, statusFlashFor } from "./readlist.error";
import { renderReadlistCreateForm } from "./readlist-create.component";
import { moveCreatePopoverId, renderMoveCreateForm } from "./readlist-card/move-dialog.component";
import type { HxLocationScroll, } from "../../hx-location";
import { answerReadlistNaming, } from "./readlist-naming-answer";
import { unknownArticleRefusal, unknownReadlistRefusal, refuseOverSiren } from "./readlist-siren-refusal";
import { renderReadlistMutationFragment } from "./readlist-mutation-fragments";
import { MAX_POLLS } from "@packages/web-shell";
import { parsePollParam } from "@packages/web-shell";
import { toReadlistArticleViewModel, } from "./readlist.viewmodel";
import { computeReadlistCardEtag } from "./readlist-card/readlist-card.etag";
import { etagMatches } from "@packages/web-shell";
import { readerMarkStatusConfirm } from "../reader/reader.component";
import { safeReturnPath } from "../../shared/safe-return-path";
import { returnInReadingSection } from "./reading-section";
import { readlistQueryKeyOf } from "../../onboarding/native-client";
import { appBackLink } from "../../shared/native-app-links";
import type { ReadlistDependencies } from "./readlist-dependencies.types";
import { type ReadlistShared, SaveArticleReadlistsSchema, readerReadlistFilingFrom, } from "./readlist-shared";
import { ReadlistDestinationSchema, ReadlistDestinationsSchema, ReadlistSlugsSchema } from "./readlist-slugs";

/** Minute-precision UTC id as recorded in the crawl-version log, e.g.
 * "2026-07-10T09:41Z" — the value the reader's remove-version form submits. */
const CrawlVersionMinuteIdSchema = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z$/);

const ArticleMoveBodySchema = z.union([
	z
		.object({ from: ReadlistDestinationSchema, to: ReadlistDestinationsSchema })
		.refine((body) => body.to.length === 1 || body.from === DEFAULT_READLIST_SLUG),
	z.object({ from: ReadlistSlugSchema, label: z.string() }),
]);

export function initReadlistCardRoutes(
	deps: Pick<
		ReadlistDependencies,
		"changePersonalPick" | "appOrigin" | "findArticleById" | "findSearchableText" | "findArticleCrawlStatus" | "findGeneratedSummary" | "resolveReaderProvenance" | "getOnboardingSignals" | "now" | "recordMarkReadAcrossQueuesAcknowledged" | "updateArticleStatusAcrossReadlists" | "recordEngagementActivity" | "recordAnalyticsEvent" | "salt" | "recordDeleteArticleAcknowledged" | "addArticleToReadlist" | "listReadlistDefinitions" | "listUserSavesForUrls" | "upsertReadlist" | "listUserSavesForUrl" | "publishRemoveMyContent" | "listArticleHighlights" | "logError"
	>,
	shared: ReadlistShared,
): Router {
	const router = express.Router();
	const unpick = async (target: {
		pickGesture: unknown;
		undo?: true;
		articleId: Parameters<typeof deps.findArticleById>[0];
		userId: Parameters<typeof deps.findArticleById>[1];
	}): Promise<void> => {
		const article = await deps.findArticleById(target.articleId, target.userId);
		if (article) await deps.changePersonalPick({ userId: target.userId, url: article.url, picked: false, request: submittedPickRequest(target.pickGesture, deps.now(), { undo: target.undo }) });
	};
	const { resolveReadlistContext, requestReadlistContext, storeFor, storeDiscoveryOf, deleteArticleFromReadlistFor, savesAcrossReadlists, markStatusConfirmReadlistsFor, renderReadlistListing } = shared;

	const closeAppReader = (req: Request, res: Response): void => {
		if (req.get("HX-Request") === "true") {
			sendComponent(req, res, HxRedirectPage(appBackLink().topHref));
			return;
		}
		res.redirect(303, appBackLink().topHref);
	};

	const sirenLanding = (req: Request, place: { readlist: ReadlistSlug; tab: TabId; order?: SortOrder }): string =>
		`${READLIST_PATH}${buildQueryString({
			readlistKey: readlistQueryKeyOf(req),
			readlist: place.readlist,
			status: tabQuery(place.tab).status,
			order: place.order,
			findArticles: findArticlesOf(req.query),
		})}`;

	const returnPathOf = (req: Request): string => returnInReadingSection(req, safeReturnPath(req.body?.returnTo));

	const filedLanding = (returnPath: string, slugs: readonly ReadlistSlug[]): string => {
		const landing = new URL(returnPath, deps.appOrigin);
		for (const slug of slugs) landing.searchParams.append(FILED_READLIST_PARAM, slug);
		return `${landing.pathname}${landing.search}`;
	};

	/** Answers an htmx card status change. The server — never the client —
	 * decides the response shape from a metadata-only re-probe of the requested
	 * page: an applied change on a page that still has rows removes just the card
	 * (empty primary body) and refreshes toast/counts out of band; anything else
	 * (page emptied, page beyond the last, or the change didn't apply) re-renders
	 * the full listing exactly as the 303 → GET path would, retargeted to <main>
	 * so the DOM resyncs to truth. Delete keeps its full-<main> confirm flow, so
	 * this covers status only. */
	const respondCardStatusSwap = async (
		req: Request,
		res: Response,
		{
			userId,
			statusFlash,
			context,
			resolveFullContext,
		}: {
			userId: UserId;
			statusFlash?: StatusFlash;
			context: ReadlistContext;
			resolveFullContext: () => Promise<ReadlistContext>;
		},
	): Promise<void> => {
		const urlState = context.state;
		const store = storeFor(urlState.readlist, urlState.managedSource, urlState.senders);
		const tab = tabQuery(urlState.tab);
		const order = urlState.order ?? tab.defaultOrder;
		const pageSize = readlistPageSizeForClient(req.oauthClientId);
		const discovery = storeDiscoveryOf(req, urlState);
		const probePage = (page: number) =>
			store.findArticlesByUser({
				userId,
				status: tab.status,
				sort: tab.sort,
				order,
				page,
				pageSize,
				includeTotal: false,
				excludeContent: true,
				discovery,
			});

		const result = await probePage(urlState.page);
		const rows = result.articles.length;

		/** The card-removal fast path leaves <main> — and so the pagination nav —
		 * untouched, so it is only safe while that nav stays correct. Removing the
		 * card drops the tab total by one, which erases the Next link exactly when
		 * that leaves the current page full with nothing after it: the next page
		 * held the single row this page just absorbed (`rows === pageSize &&
		 * !hasMore`). Treat that like any other DOM drift and fall through to the
		 * full render, which re-renders the nav — the counts loader only re-arms the
		 * "Page X of Y" label, never the Previous/Next links. */
		const paginationWouldDrift = rows === pageSize && !result.hasMore;

		const bulkControlsMayChange = urlState.readlist !== DEFAULT_READLIST_SLUG ||
			urlState.managedSource || urlState.discovery && hasDiscoveryFilters(urlState.discovery);
		if (statusFlash && rows > 0 && !paginationWouldDrift && !bulkControlsMayChange) {
			res
				.status(200)
				.type("html")
				.send(renderReadlistMutationFragment({ filters: urlState, statusFlash }));
			return;
		}

		let renderState = urlState;
		let renderResult = result;
		if (statusFlash && rows === 0 && urlState.page > 1) {
			const total = await store.countArticlesByUser({ userId, status: tab.status, discovery });
			const totalPages = Math.max(1, Math.ceil(total / pageSize));
			renderState = { ...urlState, page: totalPages };
			renderResult = await probePage(totalPages);
		}

		res.set("HX-Retarget", "main");
		res.set("HX-Reswap", "outerHTML show:none");
		res.set("HX-Reselect", "main");
		await renderReadlistListing(req, res, {
			userId,
			context: { ...(await resolveFullContext()), state: renderState },
			result: renderResult,
			store,
			statusFlash,
		});
	};

	router.get("/:id/card", async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const userId = req.userId;
		const parsedId = ReaderArticleHashIdSchema.safeParse(req.params.id);
		const { readlist: addressed } = requestReadlistContext(req).state;
		const article = parsedId.success
			? await storeFor(wantsSiren(req) && addressed !== HAND_PICKED_SCOPE ? DEFAULT_READLIST_SLUG : addressed).findArticleById(parsedId.data, userId)
			: null;

		if (!article) {
			if (wantsSiren(req)) {
				refuseOverSiren(res, unknownArticleRefusal());
				return;
			}
			res.status(404).type("html").send("");
			return;
		}

		const searched = wantsSiren(req) ? findArticlesOf(req.query)?.discovery : parseReadlistUrl(req.query).discovery;
		const generatedContent = generatedContentOf(req);
		const terms = storeDiscoveryOf(req, { discovery: searched })?.terms ?? [];
		const [searchMatch, crawl, summary, readerProvenance] = await Promise.all([
			terms.length > 0 ? deps.findSearchableText({ userId, article, generatedContent }).then((text) => searchMatchOf({ text, terms })) : undefined,
			article.bookmark === undefined ? deps.findArticleCrawlStatus(article.url) : undefined,
			article.bookmark === undefined ? deps.findGeneratedSummary({ url: article.url, viewer: viewerFor(userId), generatedContent }) : undefined,
			deps.resolveReaderProvenance(article.provenance),
		]);
		if (wantsSiren(req)) {
			const [context, highlightsByUrl] = await Promise.all([
				resolveReadlistContext(req, userId),
				loadHighlightsInContentVersion(deps, { oauthClientId: req.oauthClientId, userId, articles: [article] }),
			]);
			const { state } = context;
			const { rel: _rel, ...entity } = toArticleSubEntity(article, {
				addToReadlist: addToReadlistOfferForClient(req.oauthClientId),
				crawl,
				summary,
				collectionQuery: {
					readlistKey: readlistQueryKeyOf(req),
					readlist: state.readlist,
					status: tabQuery(state.tab).status,
					order: state.order,
					findArticles: findArticlesOf(req.query),
				},
				now: deps.now(),
				pollCount: parsePollParam(req.query.poll, MAX_POLLS) + 1,
				enclosure: ownedEnclosure({ viewer: viewerFor(userId), article }),
				highlights: highlightsByUrl.get(article.url),
				readerProvenance,
				searchMatch,
			});
			res.set("Cache-Control", "private, no-cache");
			res.vary("Accept, Authorization");
			res.type(SIREN_MEDIA_TYPE).json(entity);
			return;
		}

		const etag = computeReadlistCardEtag({ article, crawl, summary, readerProvenance, searchMatch });
		/** Per-user data — never share across CDN edges or between users on a
		 * shared cache. `no-cache` requires revalidation on every request, which
		 * is exactly what we want: the browser always asks, the server cheaply
		 * returns 304 when the row hasn't changed during the wait window. */
		res.set("Cache-Control", "private, no-cache");
		res.vary("Cookie");
		res.set("ETag", etag);

		if (etagMatches(req.get("If-None-Match"), etag)) {
			res.status(304).end();
			return;
		}

		const filters = parseReadlistUrl(req.query);
		const readlistUrl = buildReadlistUrl(filters);
		const queryIndex = readlistUrl.indexOf("?");
		const returnQuery = queryIndex !== -1 ? readlistUrl.slice(queryIndex) : "";
		const requestedPoll = parsePollParam(req.query.poll, MAX_POLLS);
		/** The fragment must agree with the listing it replaces a row in: a card
		 * still polling when the reader silences the delete confirmation would
		 * otherwise come back pointing at a panel the page no longer renders,
		 * leaving its Delete button inert. */
		const [signals, context] = await Promise.all([
			deps.getOnboardingSignals({ userId }),
			resolveReadlistContext(req, userId),
		]);
		const savesByUrl = await savesAcrossReadlists({ userId, context, urls: [article.url] });
		const confirmReadlistsByUrl = markStatusConfirmReadlistsFor({
			context,
			urls: [article.url],
			savesByUrl,
			acknowledgedAt: signals.markReadAcrossQueuesAckedAt,
		});
		const articleVm = toReadlistArticleViewModel({
			article,
			enclosure: ownedEnclosure({ viewer: viewerFor(userId), article }),
			now: deps.now(),
			returnQuery,
			summary,
			crawl,
			readerProvenance,
			filters,
			pollCount: requestedPoll + 1,
			confirmReadlists: confirmReadlistsByUrl?.get(article.url),
			deleteAcknowledged: signals.deleteArticleAckedAt !== undefined,
			filing: {
				readlists: context.readlists,
				saves: savesByUrl?.get(article.url),
			},
			searchMatch,
		});
		const cardOptions = { isFirst: false, deviceClass: classifyDeviceClass(req.get("user-agent")) };
		const card = renderReadlistCard(toReadlistCardDisplayModel(articleVm, cardOptions));
		const retired = articleVm.deletion.confirm === undefined ? renderRetiredDeletionDecisionsOob(articleVm.id) : "";
		res.status(200).type("html").send(card + retired);
	});

	router.post("/:id/status", async (req: Request<{ id: string }>, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const userId = req.userId;
		const parsedId = ReaderArticleHashIdSchema.safeParse(req.params.id);
		const parsedStatus = ArticleStatusSchema.safeParse(req.body.status);
		const context = requestReadlistContext(req);

		if (req.body?.ack === MARK_STATUS_ACK_NEVER) {
			await deps.recordMarkReadAcrossQueuesAcknowledged({ userId });
		}

		let statusFlash: StatusFlash | undefined;
		const flashParams: [string, string][] = [];
		if (parsedId.success && parsedStatus.success) {
			const updated = await deps.updateArticleStatusAcrossReadlists({
				id: parsedId.data,
				userId,
				addressed: context.state.readlist === HAND_PICKED_SCOPE ? DEFAULT_READLIST_SLUG : context.state.readlist,
				status: parsedStatus.data,
			});
			if (updated) {
				await deps.recordEngagementActivity({
					userId,
					kind: "read-status",
					at: deps.now(),
					articleId: updated.id,
					markedRead: parsedStatus.data === "read",
					campaignId: updated.suggestionAttribution?.campaignId,
				});
				statusFlash = statusFlashFor({ articleId: req.params.id, changed: parsedStatus.data });
				flashParams.push(["status_changed", parsedStatus.data]);
				flashParams.push(["status_article", req.params.id]);
			}
			if (updated && parsedStatus.data === "read") {
				deps.recordAnalyticsEvent(req, {
					stream: STREAMS.analytics,
					event: ANALYTICS_EVENTS.articleRead,
					timestamp: deps.now().toISOString(),
					user_id: userId,
					visitor_hash: hashIp({ ip: viewerOf(req).ip, salt: deps.salt }),
					device_class: classifyDeviceClass(req.get("user-agent")),
					opened_in_reader: updated.viewedAt !== undefined,
				});
			}
		}

		if (req.get("HX-Request") === "true" && req.query.swap === "card") {
			/** The fallback branch re-renders the whole listing, rail included, so
			 * that render needs the reader's real readlists — the shape-only context
			 * above knows the addressed slug but not the set it belongs to. */
			await respondCardStatusSwap(req, res, {
				userId,
				statusFlash,
				context,
				resolveFullContext: () => resolveReadlistContext(req, userId),
			});
			return;
		}

		res.redirect(303, wantsSiren(req) ? sirenLanding(req, context.state) : buildReadlistUrl(context.state, [...collectUtmParams(req.query), ...flashParams]));
	});

	router.post("/:id/delete-all", async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const userId = req.userId;
		const parsedId = ReaderArticleHashIdSchema.safeParse(req.params.id);
		if (!parsedId.success) {
			res.status(404).type("html").send("");
			return;
		}

		const { state } = requestReadlistContext(req);
		const deleted = await shared.deleteArticleFromAllReadlists(state.readlist)({ articleId: parsedId.data, userId });
		if (deleted && req.body?.ack === DELETE_ACK_NEVER) {
			await deps.recordDeleteArticleAcknowledged({ userId, scope: "all-readlists" });
		}

		if (isNativeSurface(req)) {
			closeAppReader(req, res);
			return;
		}
		res.redirect(303, buildReadlistUrl(state));
	});

	router.post("/:id/delete", async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const userId = req.userId;
		const parsedId = ReaderArticleHashIdSchema.safeParse(req.params.id);

		if (isNativeSurface(req) && !parsedId.success) {
			res.status(404).type("html").send("");
			return;
		}

		if (req.body?.ack === DELETE_ACK_NEVER) {
			await deps.recordDeleteArticleAcknowledged({ userId, scope: "readlist" });
		}

		const context = requestReadlistContext(req);
		if (parsedId.success && context.state.readlist === HAND_PICKED_SCOPE) {
			await unpick({ articleId: parsedId.data, userId, pickGesture: req.body?.pickGesture });
		} else if (parsedId.success) {
			await deleteArticleFromReadlistFor(context.state.readlist)({ articleId: parsedId.data, userId });
		}

		if (isNativeSurface(req) && !(wantsSiren(req) && context.state.readlist === HAND_PICKED_SCOPE)) {
			closeAppReader(req, res);
			return;
		}
		res.redirect(303, wantsSiren(req) ? sirenLanding(req, context.state) : buildReadlistUrl(context.state));
	});

	router.post(
		"/:id/assign",
		requireNotLocked,
		express.json(),
		async (req: Request<{ id: string }>, res: Response) => {
			assert(req.userId, "userId required - route must be protected by requireAuth");
			const userId = req.userId;
			const parsedId = ReaderArticleHashIdSchema.safeParse(req.params.id);
			if (wantsSiren(req)) {
				const context = await resolveReadlistContext(req, userId);
				const targets = readlistsAtHrefs({
					hrefs: SaveArticleReadlistsSchema.parse(req.body?.readlists) ?? [],
					readlists: context.readlists,
				}).filter((readlist) => readlist.slug !== DEFAULT_READLIST_SLUG);
				if (targets.length === 0) {
					refuseOverSiren(res, unknownReadlistRefusal());
					return;
				}
				const article = parsedId.success
					? await storeFor(context.state.readlist).findArticleById(parsedId.data, userId)
					: null;
				if (!article) {
					refuseOverSiren(res, unknownArticleRefusal());
					return;
				}
				const from = context.state.readlist === HAND_PICKED_SCOPE ? DEFAULT_READLIST_SLUG : context.state.readlist;
				const outcomes: AssignToReadlistOutcome[] = [];
				for (const target of targets) {
					const { outcome } = await deps.addArticleToReadlist({ userId, readlist: target.slug, from, url: article.url });
					outcomes.push(outcome);
				}
				if (!outcomes.some(landedInReadlist)) {
					refuseOverSiren(res, outcomes.includes("readlist-gone") ? unknownReadlistRefusal() : unknownArticleRefusal());
					return;
				}
				res.redirect(303, sirenLanding(req, context.state));
				return;
			}
			const parsedReadlists = ReadlistSlugsSchema.safeParse(req.body?.queue);
			if (!parsedId.success || !parsedReadlists.success) {
				res.status(404).type("html").send("");
				return;
			}
			const definitions = await deps.listReadlistDefinitions(userId);
			const owned = new Set(definitions.map((definition) => definition.slug));
			if (!parsedReadlists.data.every((slug) => owned.has(slug))) {
				res.status(404).type("html").send("");
				return;
			}
			const targets = [...new Set(parsedReadlists.data)];
			const article = await deps.findArticleById(parsedId.data, userId);
			if (article) {
				const filed: ReadlistSlug[] = [];
				for (const target of targets) {
					const { outcome } = await deps.addArticleToReadlist({
						userId,
						readlist: target,
						from: DEFAULT_READLIST_SLUG,
						url: article.url,
					});
					if (outcome === "assigned") filed.push(target);
				}
				if (req.get("HX-Request") === "true" && req.query.swap === "filing") {
					const returnPath = returnPathOf(req);
					const returnQuery = new URL(returnPath, deps.appOrigin).searchParams;
					const appSurface =
						isNativeClient(req) ||
						isNativeSurfaceMarked({
							platform: returnQuery.get(PLATFORM_QUERY),
							shell: returnQuery.get(APP_SHELL_QUERY),
						});
					const [savesByUrl, signals] = await Promise.all([
						deps.listUserSavesForUrls({
							userId,
							urls: [article.url],
							readlists: readerReadlists(definitions).map(({ slug }) => slug),
						}),
						deps.getOnboardingSignals({ userId }),
					]);
					const saves = savesByUrl.get(article.url);
					assert(saves, "listUserSavesForUrls must answer an entry for every requested url");
					const filing = readerReadlistFilingFrom({
						article,
						definitions,
						saves,
						signals,
						returnTo: returnPath,
						filed: appSurface ? [] : filed,
					});
					res
						.set("HX-Reswap", "none show:none")
						.set("HX-Replace-Url", returnPath)
						.type("html")
						.send(
							renderReaderFilingFragment({
								filing,
								markStatusConfirm:
									filing.markStatusConfirmReadlists === undefined
										? undefined
										: readerMarkStatusConfirm({ article, readlists: filing.markStatusConfirmReadlists }),
							}),
						);
					return;
				}
				if (filed.length > 0) {
					res.redirect(303, filedLanding(returnPathOf(req), filed));
					return;
				}
			}
			res.redirect(303, returnPathOf(req));
		},
	);

	router.post(
		"/:id/create-and-assign",
		requireNotLocked,
		async (req: Request<{ id: string }>, res: Response) => {
			assert(req.userId, "userId required - route must be protected by requireAuth");
			const userId = req.userId;
			const parsedId = ReaderArticleHashIdSchema.safeParse(req.params.id);
			if (!parsedId.success) {
				res.status(404).type("html").send("");
				return;
			}
			const returnTo = returnPathOf(req);
			const land = (landing: { path: string; scroll: HxLocationScroll }): void =>
				answerReadlistNaming(req, res, {
					dialogId: READER_READLIST_CREATE_POPOVER_ID,
					naming: { landing: landing.path, scroll: landing.scroll },
				});
			const article = await deps.findArticleById(parsedId.data, userId);
			if (!article) {
				land({ path: returnTo, scroll: "top" });
				return;
			}
			const label = typeof req.body?.label === "string" ? req.body.label : "";
			const refuse = (error: string): void =>
				answerReadlistNaming(req, res, {
					dialogId: READER_READLIST_CREATE_POPOVER_ID,
					naming: {
						refusal: returnTo,
						form: () =>
							renderReadlistCreateForm({
								popoverId: READER_READLIST_CREATE_POPOVER_ID,
								key: "readlist-create",
								action: req.originalUrl,
								value: label,
								error,
								hiddenFields: [{ name: "returnTo", value: returnTo }],
							}),
					},
				});
			const outcome = await deps.upsertReadlist({ userId, name: label });
			switch (outcome.status) {
				case "ok": {
					const filing = await deps.addArticleToReadlist({
						userId,
						readlist: outcome.readlist.slug,
						from: DEFAULT_READLIST_SLUG,
						url: article.url,
					});
					land({ path: filing.outcome === "assigned" ? filedLanding(returnTo, [outcome.readlist.slug]) : returnTo, scroll: "stay-put" });
					return;
				}
				case "invalid-name":
				case "reserved-name":
					refuse(readlistCreateRejections()[outcome.status].message);
					return;
				case "limit-reached":
					refuse(readlistLimitMessage());
					return;
			}
		},
	);

	router.post("/:id/unassign", async (req: Request<{ id: string }>, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const userId = req.userId;
		const parsedId = ReaderArticleHashIdSchema.safeParse(req.params.id);
		if (wantsSiren(req)) {
			const context = await resolveReadlistContext(req, userId);
			const addressed = readlistToFileInto(context);
			if (addressed === undefined) {
				refuseOverSiren(res, unknownReadlistRefusal());
				return;
			}
			const removed = parsedId.success
				? await deleteArticleFromReadlistFor(addressed)({ articleId: parsedId.data, userId })
				: false;
			if (!removed) {
				refuseOverSiren(res, unknownArticleRefusal());
				return;
			}
			res.redirect(303, sirenLanding(req, { ...context.state, readlist: addressed }));
			return;
		}
		const parsedReadlists = ReadlistDestinationsSchema.safeParse(req.body?.queue);
		if (parsedId.success && parsedReadlists.success) {
			for (const slug of new Set(parsedReadlists.data)) {
				if (slug === HAND_PICKED_SCOPE) await unpick({ undo: true, articleId: parsedId.data, userId, pickGesture: req.body?.pickGesture });
				else if (slug !== DEFAULT_READLIST_SLUG) await deleteArticleFromReadlistFor(slug)({ articleId: parsedId.data, userId });
			}
		}
		res.redirect(303, returnPathOf(req));
	});

	router.post(
		"/:id/move",
		requireNotLocked,
		async (req: Request<{ id: string }>, res: Response) => {
			assert(req.userId, "userId required - route must be protected by requireAuth");
			const userId = req.userId;
			const parsedId = ReaderArticleHashIdSchema.safeParse(req.params.id);
			const parsedBody = ArticleMoveBodySchema.safeParse(req.body);
			if (!parsedId.success || !parsedBody.success) {
				res.status(404).type("html").send("");
				return;
			}
			const articleId = parsedId.data;
			const body = parsedBody.data;
			const { from } = body;
			const dialogId = moveCreatePopoverId(articleId.value);
			const context = await resolveReadlistContext(req, userId);
			const land = (landing: { path: string; scroll: HxLocationScroll }): void => {
				if ("label" in body) {
					answerReadlistNaming(req, res, { dialogId, naming: { landing: landing.path, scroll: landing.scroll } });
					return;
				}
				res.redirect(303, landing.path);
			};
			const quietLanding = { path: buildReadlistUrl(context.state), scroll: "stay-put" } as const;
			const unknownReadlistLanding = {
				path: buildReadlistUrl(context.state, [["queue_error", READLIST_ERROR_UNKNOWN_READLIST]]),
				scroll: "top",
			} as const;
			const url = await shared.findSavedUrl(from)(articleId, userId);
			if (url === null) {
				land(quietLanding);
				return;
			}
			const picked = (await storeFor(HAND_PICKED_SCOPE).findArticleById(articleId, userId)) !== null;
			const saves = withHandPickedHolding(await deps.listUserSavesForUrl({ userId, url }), picked);
			const holders = readlistsHoldingArticle({ saves, readlists: withHandPicked(context.readlists) });
			if (!holders.some((readlist) => readlist.slug === from)) {
				land(quietLanding);
				return;
			}
			const moveInto = async (destination: {
				to: readonly ReadlistSlug[];
				readlists: readonly ReadlistRef[];
			}): Promise<void> => {
				const accepted: Extract<ReadlistArticleMoveDecision, { ok: true }>[] = [];
				for (const to of destination.to) {
					const decision = decideReadlistArticleMove({ from, to, readlists: destination.readlists, saves });
					if (!decision.ok) {
						land(decision.reason === "unknown-readlist" ? unknownReadlistLanding : quietLanding);
						return;
					}
					accepted.push(decision);
				}
				const pickChange = accepted.find((decision) => decision.copyInto === HAND_PICKED_SCOPE || decision.removeFrom === HAND_PICKED_SCOPE);
				let pickedDecision: string | undefined;
				if (pickChange) {
					const request = submittedPickRequest(req.body?.pickGesture, deps.now(), { undo: from === HAND_PICKED_SCOPE });
					const outcome = await deps.changePersonalPick({ userId, url, picked: pickChange.copyInto === HAND_PICKED_SCOPE, request });
					if (outcome !== "updated") {
						land(quietLanding);
						return;
					}
					pickedDecision = nextPersonalDecision({
						request, latest: request.observedDecision ?? undefined, currentlyPicked: picked, picked: pickChange.copyInto === HAND_PICKED_SCOPE,
					});
				}
				const landed: ReadlistSlug[] = [];
				let readlistGone = false;
				for (const decision of accepted) {
					if (decision.copyInto !== undefined && decision.copyInto !== HAND_PICKED_SCOPE) {
						const { outcome } = await deps.addArticleToReadlist({ userId, readlist: decision.copyInto, from: from === HAND_PICKED_SCOPE ? DEFAULT_READLIST_SLUG : from, url });
						if (!landedInReadlist(outcome)) {
							readlistGone ||= outcome === "readlist-gone";
							continue;
						}
					}
					landed.push(decision.to);
					if (decision.removeFrom !== undefined && decision.removeFrom !== HAND_PICKED_SCOPE) {
						await deleteArticleFromReadlistFor(decision.removeFrom)({ articleId, userId });
					}
				}
				if (landed.length === 0) {
					land(readlistGone ? unknownReadlistLanding : quietLanding);
					return;
				}
				land({
					path: buildReadlistUrl(context.state, [
						...collectUtmParams(req.query),
						["moved_article", articleId.value],
						["moved_from", from],
						...(pickedDecision ? [["picked_decision", pickedDecision] as const] : []),
						...landed.map((slug): [string, string] => ["moved_to", slug]),
					]),
					scroll: "stay-put",
				});
			};
			if (!("label" in body)) {
				await moveInto({ to: body.to, readlists: withHandPicked(context.readlists) });
				return;
			}
			const refuse = (reason: ReadlistCreateDialogRejection): void =>
				answerReadlistNaming(req, res, {
					dialogId,
					naming: {
						refusal: buildReadlistUrl(context.state, [["queue_error", `create_${reason}`]]),
						form: () =>
							renderMoveCreateForm({
								articleId: articleId.value,
								action: req.originalUrl,
								from,
								value: body.label,
								error: readlistCreateRejections()[reason].message,
							}),
					},
				});
			const outcome = await deps.upsertReadlist({ userId, name: body.label });
			switch (outcome.status) {
				case "ok":
					if (!outcome.created) {
						refuse("name-taken");
						return;
					}
					await moveInto({ to: [outcome.readlist.slug], readlists: withHandPicked([...context.readlists, outcome.readlist]) });
					return;
				case "invalid-name":
				case "reserved-name":
					refuse(outcome.status);
					return;
				case "limit-reached":
					land({ path: buildReadlistUrl(context.state, [["queue_error", READLIST_ERROR_LIMIT]]), scroll: "top" });
					return;
			}
		},
	);

	/** Remove one crawl-version snapshot the viewer authored. Guardless (only
	 * dualAuth + resolveVerificationStatus, matching `/delete`): removing content
	 * you authored is a deletion right. The
	 * publisher only ever deletes objects whose sidecar/log entry credits this
	 * userId, so a forged id/version resolves to nothing server-side. */
	router.post("/:id/remove-my-version", async (req: Request<{ id: string }>, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const userId = req.userId;
		const parsedId = ReaderArticleHashIdSchema.safeParse(req.params.id);
		const parsedVersion = CrawlVersionMinuteIdSchema.safeParse(req.body?.versionMinuteId);
		const article = parsedId.success
			? await deps.findArticleById(parsedId.data, userId)
			: null;

		if (article && parsedVersion.success) {
			await deps.publishRemoveMyContent({
				url: article.url,
				userId,
				versionMinuteId: parsedVersion.data,
			});
			res.redirect(303, `${READLIST_PATH}/${article.id.value}/view`);
			return;
		}

		res.redirect(303, `${READLIST_PATH}/${req.params.id}/view`);
	});

	return router;
}
