import type { FindHomeReadlist } from "@packages/provider-contracts/auth";
import { homeEntryReadlistOf, homeReadlistOf, homeReadlistTargets } from "./readlist-home";
import assert from "node:assert";
import {
	AliasNameSchema,
	type CreateRoutedInboxAddress,
	decideInboxRouting,
	decideRoutedAliasCreation,
	InboxAddressLimitReachedError,
	type InboxAddressStore,
	type InboxRoutingRejection,
} from "@packages/domain/inbox";
import {
	DEFAULT_READLIST_SLUG,
	ReadlistFitOverrideIdSchema,
	ReadlistSlugSchema,
	decideReadlistPurpose,
	pinnedReadlistSlugs,
	readerReadlists,
	type ReadlistPurposeRejection,
	type ReadlistSlug,
	type UnreadCheckRunId,
	type UnreadCheckView,
	unreadCheckView,
} from "@packages/domain/readlist";
import type { UserId } from "@packages/domain/user";
import type { LogError } from "@packages/logger";
import type {
	DeleteReadlistFitOverride,
	FindUnreadCheck,
	ListReadlistDefinitions,
	ListReadlistFitOverrides,
	ReadlistDefinitionData,
	SetSmartReadlistRule,
	StartUnreadCheck,
	StopUnreadCheck,
	TurnOffSmartReadlistMatching,
} from "@packages/provider-contracts/article-store";
import type { PublishCheckUnreadSaves } from "@packages/provider-contracts/events";
import { type EffectiveAccess, type GetEffectiveAccess, hasPaidFeatures } from "@packages/subscription-access";
import { HtmlPage, isAppShell, requireCspNonce, sendComponent, surfaceOf } from "@packages/web-shell";
import type { AlertContent } from "@packages/web-shell";
import express from "express";
import type { Request, RequestHandler, Response, Router } from "express";
import { z } from "zod";

import { Base, ChromelessPage } from "../../base.component";
import type { BuildBannerState } from "../../banner-state";
import { redirectFullPage } from "../../hx-redirect-page";
import { requireNotLocked } from "../../middleware/require-not-locked.middleware";
import {
	gmailSelectionAlert,
	gmailUnavailableAlert,
	inboxCreateFailedAlert,
	inboxLimitAlert,
	inboxUnavailableAlert,
} from "./readlist-alerts";
import type { ReadlistOnboarding } from "./readlist.component";
import { readlistKeptPurposeOf, readlistPurposeOf } from "./readlist-context";
import type { LoadReadlistGmailSenders } from "./readlist-gmail-senders.page";
import type { FindNonEmptyReadlists } from "./readlist-holdings";
import { answerReadlistNaming, type ReadlistNaming } from "./readlist-naming-answer";
import { READLIST_PREFERENCES_WIZARD_ID } from "./readlist-preferences-wizard.component";
import { type InboxNameError, READLIST_INBOXES_SECTION_ID } from "./readlist-inboxes.component";
import { ReadlistPreferencesAppPage, ReadlistPreferencesPage, type ReadlistPreferencesViewModel } from "./readlist-preferences.component";
import { ReadlistGoneAppPage } from "./readlist-gone-app.component";
import { renderReadlistPurposeWizard } from "./readlist-purpose-card.component";
import { buildReadlistRail } from "./readlist-rail";
import { readlistSmartViewOf } from "./readlist-smart-filing.component";
import { READLIST_SMART_UNREAD_SECTION_ID, renderReadlistSmartUnread } from "./readlist-smart-unread.component";
import { readlistPurposeInvalidMessage } from "./readlist.error";
import { PURPOSE_ORIGINS, readlistPreferencesPath, readlistPurposeLandingPath } from "./readlist.url";
import { unknownReadlistLanding } from "./readlist-gone-landing";
import { type UpgradeStanding, standingOf, upgradeOfferFor } from "../../shared/upgrade-offer/upgrade-offer";
import { toSubscriptionBannerState } from "./readlist.viewmodel";
import { isFreePlanBannerDismissed } from "./free-plan-banner-dismiss";

const PREFERENCES_ERROR_CODES = [
	"invalid-purpose",
	"invalid-smart-purpose",
	"unknown-inbox",
	"gmail-selection",
	"gmail-unavailable",
	"inbox-name",
	"inbox-name-taken",
	"inbox-limit",
	"inbox-create",
] as const;

type PreferencesErrorCode = (typeof PREFERENCES_ERROR_CODES)[number];

interface PreferencesError {
	purposeError?: string;
	smartPurposeError?: string;
	inboxNameError?: InboxNameError;
	alert?: AlertContent;
}

function preferencesErrors(): Record<PreferencesErrorCode, PreferencesError> {
	return {
		"invalid-purpose": { purposeError: readlistPurposeInvalidMessage() },
		"invalid-smart-purpose": { smartPurposeError: readlistPurposeInvalidMessage() },
		"unknown-inbox": { alert: inboxUnavailableAlert() },
		"gmail-selection": { alert: gmailSelectionAlert() },
		"gmail-unavailable": { alert: gmailUnavailableAlert() },
		"inbox-name": { inboxNameError: "invalid-name" },
		"inbox-name-taken": { inboxNameError: "name-taken" },
		"inbox-limit": { alert: inboxLimitAlert() },
		"inbox-create": { alert: inboxCreateFailedAlert() },
	};
}

const PreferencesQuerySchema = z.object({
	purpose: z.string().optional().catch(undefined),
	preferences_error: z.enum(PREFERENCES_ERROR_CODES).optional().catch(undefined),
	preferences_saved: z.literal("1").optional().catch(undefined),
	inbox_name: z.string().optional().catch(undefined),
	inbox_created: AliasNameSchema.optional().catch(undefined),
	smart_toggle: z.literal("1").optional().catch(undefined),
	smart: z.literal("1").optional().catch(undefined),
});

const PurposeOriginQuerySchema = z.object({
	from: z.enum(PURPOSE_ORIGINS).catch("preferences"),
});

const InboxRoutingBodySchema = z
	.object({
		address: z.string().catch(""),
		send_here: z.literal("1").optional().catch(undefined),
	})
	.catch({ address: "", send_here: undefined });

const InboxCreateBodySchema = z.object({ name: z.string().catch("") }).catch({ name: "" });

const SmartToggleBodySchema = z
	.object({ smart: z.literal("1").optional().catch(undefined) })
	.catch({ smart: undefined });

function smartStandingOf(req: Request, access: EffectiveAccess): UpgradeStanding {
	return standingOf({ gated: !hasPaidFeatures(access), offer: upgradeOfferFor({ req, access }) });
}

export function initReadlistPreferencesRoutes(deps: {
	findHomeReadlist: FindHomeReadlist;
	listReadlistDefinitions: ListReadlistDefinitions;
	setSmartReadlistRule: SetSmartReadlistRule;
	turnOffSmartReadlistMatching: TurnOffSmartReadlistMatching;
	startUnreadCheck: StartUnreadCheck;
	stopUnreadCheck: StopUnreadCheck;
	findUnreadCheck: FindUnreadCheck;
	publishCheckUnreadSaves: PublishCheckUnreadSaves;
	newUnreadCheckRunId: () => UnreadCheckRunId;
	listReadlistFitOverrides: ListReadlistFitOverrides;
	deleteReadlistFitOverride: DeleteReadlistFitOverride;
	listInboxAddresses: InboxAddressStore["listAddressesByUserId"];
	setInboxAddressReadlist: InboxAddressStore["setAddressReadlist"];
	createRoutedInboxAddress: CreateRoutedInboxAddress;
	logError: LogError;
	getEffectiveAccess: GetEffectiveAccess;
	buildBannerState: BuildBannerState;
	requirePaidFeatures: RequestHandler;
	findNonEmptyReadlists: FindNonEmptyReadlists;
	now: () => Date;
	resolveOnboarding: (req: Request, userId: UserId, access: EffectiveAccess, definitions: Awaited<ReturnType<ListReadlistDefinitions>>, active: ReadlistSlug) => Promise<ReadlistOnboarding>;
	loadGmailSenders: LoadReadlistGmailSenders | undefined;
}): Router {
	const router = express.Router();

	const unknownReadlistRedirect = (req: Request, res: Response): void => {
		res.redirect(303, unknownReadlistLanding(req));
	};

	const unknownReadlistNaming = (req: Request): ReadlistNaming => ({ landing: unknownReadlistLanding(req), scroll: "top" });

	const readlistGone = async (req: Request, res: Response): Promise<void> => {
		const banner = await deps.buildBannerState(req, { upgradeSource: "queue-preferences-banner" });
		sendComponent(
			req,
			res,
			ChromelessPage(ReadlistGoneAppPage(), {
				changelogBanner: banner.changelogBanner,
				currentPath: banner.currentPath,
				appearance: banner.appearance,
				cspNonce: requireCspNonce(req),
			}),
		);
	};

	const unknownReadlistPage = async (req: Request, res: Response): Promise<void> => {
		if (isAppShell(req)) {
			await readlistGone(req, res);
			return;
		}
		unknownReadlistRedirect(req, res);
	};

	const unreadCheckOf = async (input: {
		userId: UserId;
		definition: ReadlistDefinitionData;
		standing: UpgradeStanding;
	}): Promise<UnreadCheckView | undefined> => {
		const { filing, slug: readlist } = input.definition;
		if (filing?.mode !== "smart" || input.standing !== "open") return undefined;
		const check = await deps.findUnreadCheck({ userId: input.userId });
		return unreadCheckView({ check, readlist, revision: filing.revision, now: deps.now() });
	};

	router.get("/queues/:slug/preferences", async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const userId = req.userId;
		const requested = ReadlistSlugSchema.safeParse(req.params.slug);
		if (!requested.success) {
			await unknownReadlistPage(req, res);
			return;
		}
		const [definitions, preference] = await Promise.all([
			deps.listReadlistDefinitions(userId),
			deps.findHomeReadlist(userId),
		]);
		const definition = definitions.find((owned) => owned.slug === requested.data);
		if (!definition) {
			await unknownReadlistPage(req, res);
			return;
		}

		const parsed = PreferencesQuerySchema.parse(req.query);
		const purpose = readlistPurposeOf(definition);
		const readlists = readerReadlists(definitions);
		const accessPromise = deps.getEffectiveAccess(userId);
		const standingPromise = accessPromise.then((resolved) => smartStandingOf(req, resolved));
		const smartViewPromise = standingPromise.then((standing) =>
			readlistSmartViewOf({
				smart: definition.filing?.mode === "smart",
				standing,
				toggle: { submitted: parsed.smart_toggle !== undefined, ticked: parsed.smart !== undefined },
			}),
		);
		const { loadGmailSenders } = deps;
		const [access, smartView, onboarding, inboxes, nonEmptyReadlists, choices, gmailSenders, unreadCheck] = await Promise.all([
			accessPromise,
			smartViewPromise,
			accessPromise.then((resolved) => deps.resolveOnboarding(req, userId, resolved, definitions, definition.slug)),
			smartViewPromise.then((view) => (view === "regular" ? deps.listInboxAddresses(userId) : undefined)),
			deps.findNonEmptyReadlists({ userId, readlists }),
			smartViewPromise.then((view) =>
				view === "draft" ? [] : deps.listReadlistFitOverrides({ userId, readlist: definition.slug }),
			),
			Promise.all([accessPromise, smartViewPromise]).then(([resolved, view]) =>
				view !== "regular" || loadGmailSenders === undefined
					? undefined
					: loadGmailSenders({
						userId,
						readlist: { slug: definition.slug, label: definition.label },
						readlists,
						query: req.query,
						offer: upgradeOfferFor({ req, access: resolved }),
						surface: surfaceOf(req),
					}),
			),
			standingPromise.then((standing) => unreadCheckOf({ userId, definition, standing })),
		]);
		const saved = parsed.preferences_saved !== undefined;
		const inboxCreated = parsed.inbox_created;
		if ((saved || inboxCreated !== undefined) && req.get("HX-Request") === "true") {
			res.set("HX-Replace-Url", readlistPreferencesPath(definition.slug));
		}
		const paidFeaturesLocked = !hasPaidFeatures(access);
		const activeReadlist = { slug: definition.slug, label: definition.label, closing: definition.deletingAt !== undefined };
		const homeSlug = homeReadlistOf(preference, definitions);
		const context = {
			home: { slug: homeSlug, entry: homeEntryReadlistOf(preference, definitions), targets: homeReadlistTargets(homeSlug, definitions) },
			definitions,
			state: { readlist: definition.slug, tab: "queue", page: 1 } as const,
			activeReadlist,
			readlists,
			activePurpose: purpose,
			pinnedReadlists: pinnedReadlistSlugs(definitions),
		};
		const draft = parsed.purpose;
		const error: PreferencesError =
			parsed.preferences_error === undefined ? {} : preferencesErrors()[parsed.preferences_error];

		const offer = upgradeOfferFor({ req, access });

		const vm: ReadlistPreferencesViewModel = {
			readlist: { ...activeReadlist, purpose },
			rail: buildReadlistRail({
				context,
				originalUrl: req.originalUrl,
				offer,
				nonEmptyReadlists,
			}),
			values: { purpose: draft ?? purpose },
			wizardOpen: draft !== undefined || error.purposeError !== undefined,
			inboxes,
			inboxCreate: { submittedName: parsed.inbox_name, error: error.inboxNameError },
			inboxCreated,
			alert: error.alert,
			saved,
			gmailSenders,
			choices,
			paidFeaturesLocked,
			subscriptionBanner: toSubscriptionBannerState(access, deps.now(), {
				upgradeOffer: offer,
				freePlanBannerDismissed: isFreePlanBannerDismissed(req),
			}),
			onboarding,
			query: req.query,
			purposeError: error.purposeError,
			smartView,
			smartRestorable: readlistKeptPurposeOf(definition) !== undefined,
			smartError: error.smartPurposeError,
			unreadCheck,
			cspNonce: requireCspNonce(req),
			surface: surfaceOf(req),
		};
		const bannerState = await deps.buildBannerState(req, { preFetchedAccess: access, upgradeSource: "queue-preferences-banner" });
		if (isAppShell(req)) {
			sendComponent(
				req,
				res,
				ChromelessPage(ReadlistPreferencesAppPage(vm), {
					changelogBanner: bannerState.changelogBanner,
					currentPath: bannerState.currentPath,
					appearance: bannerState.appearance,
					cspNonce: vm.cspNonce,
				}),
			);
			return;
		}
		sendComponent(req, res, Base(ReadlistPreferencesPage(vm), bannerState));
	});

	router.post(
		"/queues/:slug/preferences",
		requireNotLocked,
		deps.requirePaidFeatures,
		async (req: Request, res: Response) => {
			assert(req.userId, "userId required - route must be protected by requireAuth");
			const userId = req.userId;
			const answer = (naming: ReadlistNaming): void =>
				answerReadlistNaming(req, res, { dialogId: READLIST_PREFERENCES_WIZARD_ID, naming });
			const requested = ReadlistSlugSchema.safeParse(req.params.slug);
			if (!requested.success) {
				answer(unknownReadlistNaming(req));
				return;
			}
			const slug = requested.data;
			const { from } = PurposeOriginQuerySchema.parse(req.query);
			const typed = typeof req.body?.purpose === "string" ? req.body.purpose : "";
			const definitions = await deps.listReadlistDefinitions(userId);
			const rejections: Record<ReadlistPurposeRejection, () => ReadlistNaming> = {
				"unknown-readlist": () => unknownReadlistNaming(req),
				"invalid-purpose": () => ({
					refusal: `${readlistPreferencesPath(slug)}?preferences_error=invalid-purpose`,
					form: () => {
						assert(stored, "a purpose is refused only for a readlist the reader owns");
						return renderReadlistPurposeWizard({
							readlist: stored,
							values: { purpose: typed },
							from,
							error: readlistPurposeInvalidMessage(),
							surface: surfaceOf(req),
						}).popoverFormHtml;
					},
				}),
			};

			const stored = definitions.find((owned) => owned.slug === slug);
			const decision = decideReadlistPurpose({
				slug,
				purpose: typed,
				readlists: readerReadlists(definitions),
			});
			if (!decision.ok) {
				answer(rejections[decision.reason]());
				return;
			}

			const outcome = await deps.setSmartReadlistRule({
				userId,
				slug: decision.slug,
				purpose: decision.purpose,
				effectiveAt: deps.now(),
			});
			if (outcome.kind === "readlist-gone") {
				answer(unknownReadlistNaming(req));
				return;
			}
			answer({ landing: readlistPurposeLandingPath({ readlist: decision.slug, from }), scroll: "stay-put" });
		},
	);

	router.post(
		"/queues/:slug/preferences/smart",
		requireNotLocked,
		deps.requirePaidFeatures,
		async (req: Request, res: Response) => {
			assert(req.userId, "userId required - route must be protected by requireAuth");
			const userId = req.userId;
			const requested = ReadlistSlugSchema.safeParse(req.params.slug);
			if (!requested.success) {
				unknownReadlistRedirect(req, res);
				return;
			}
			const typed = typeof req.body?.purpose === "string" ? req.body.purpose : "";
			const definitions = await deps.listReadlistDefinitions(userId);
			const decision = decideReadlistPurpose({
				slug: requested.data,
				purpose: typed,
				readlists: readerReadlists(definitions),
			});
			if (!decision.ok) {
				SMART_RULE_REJECTIONS[decision.reason]({ req, res, slug: requested.data });
				return;
			}
			const outcome = await deps.setSmartReadlistRule({
				userId,
				slug: decision.slug,
				purpose: decision.purpose,
				effectiveAt: deps.now(),
			});
			if (outcome.kind === "readlist-gone") {
				unknownReadlistRedirect(req, res);
				return;
			}
			res.redirect(303, `${readlistPreferencesPath(decision.slug)}?preferences_saved=1`);
		},
	);

	router.post(
		"/queues/:slug/preferences/smart/off",
		requireNotLocked,
		async (req: Request, res: Response) => {
			assert(req.userId, "userId required - route must be protected by requireAuth");
			const userId = req.userId;
			const requested = ReadlistSlugSchema.safeParse(req.params.slug);
			if (!requested.success) {
				unknownReadlistRedirect(req, res);
				return;
			}
			if (SmartToggleBodySchema.parse(req.body).smart !== undefined) {
				res.redirect(303, readlistPreferencesPath(requested.data));
				return;
			}
			const { turnedOff } = await deps.turnOffSmartReadlistMatching({ userId, slug: requested.data });
			if (!turnedOff) {
				unknownReadlistRedirect(req, res);
				return;
			}
			res.redirect(303, `${readlistPreferencesPath(requested.data)}?preferences_saved=1`);
		},
	);

	router.post(
		"/queues/:slug/preferences/smart/on",
		requireNotLocked,
		deps.requirePaidFeatures,
		async (req: Request, res: Response) => {
			assert(req.userId, "userId required - route must be protected by requireAuth");
			const userId = req.userId;
			const requested = ReadlistSlugSchema.safeParse(req.params.slug);
			if (!requested.success) {
				unknownReadlistRedirect(req, res);
				return;
			}
			const slug = requested.data;
			if (SmartToggleBodySchema.parse(req.body).smart === undefined) {
				res.redirect(303, readlistPreferencesPath(slug));
				return;
			}
			const definitions = await deps.listReadlistDefinitions(userId);
			const definition = definitions.find((owned) => owned.slug === slug);
			if (!definition) {
				unknownReadlistRedirect(req, res);
				return;
			}
			const keptPurpose = readlistKeptPurposeOf(definition);
			if (keptPurpose === undefined) {
				res.redirect(303, `${readlistPreferencesPath(slug)}?smart_toggle=1&smart=1`);
				return;
			}
			const outcome = await deps.setSmartReadlistRule({ userId, slug, purpose: keptPurpose, effectiveAt: deps.now() });
			if (outcome.kind === "readlist-gone") {
				unknownReadlistRedirect(req, res);
				return;
			}
			res.redirect(303, `${readlistPreferencesPath(slug)}?preferences_saved=1`);
		},
	);

	router.post(
		"/queues/:slug/preferences/smart/unread",
		requireNotLocked,
		deps.requirePaidFeatures,
		async (req: Request, res: Response) => {
			assert(req.userId, "userId required - route must be protected by requireAuth");
			const userId = req.userId;
			const requested = ReadlistSlugSchema.safeParse(req.params.slug);
			if (!requested.success) {
				unknownReadlistRedirect(req, res);
				return;
			}
			const slug = requested.data;
			const definitions = await deps.listReadlistDefinitions(userId);
			const definition = definitions.find((owned) => owned.slug === slug);
			if (!definition) {
				unknownReadlistRedirect(req, res);
				return;
			}
			if (definition.filing?.mode !== "smart") {
				res.redirect(303, readlistPreferencesPath(slug));
				return;
			}
			const runId = deps.newUnreadCheckRunId();
			const { outcome } = await deps.startUnreadCheck({
				userId,
				runId,
				readlist: slug,
				revision: definition.filing.revision,
				pressedAt: deps.now(),
			});
			if (outcome === "started") {
				try {
					await deps.publishCheckUnreadSaves({ userId, runId, generation: 0 });
				} catch (error) {
					deps.logError(
						`[ReadlistPreferences] Failed to send unread check ${runId} of readlist ${slug} for user ${userId}`,
						error instanceof Error ? error : new Error(String(error)),
					);
					await deps.stopUnreadCheck({ userId, runId, generation: 0 });
				}
			}
			res.redirect(303, `${readlistPreferencesPath(slug)}#${READLIST_SMART_UNREAD_SECTION_ID}`);
		},
	);

	router.get("/queues/:slug/preferences/smart/unread", async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const userId = req.userId;
		const requested = ReadlistSlugSchema.safeParse(req.params.slug);
		if (!requested.success) {
			redirectFullPage(req, res, unknownReadlistLanding(req));
			return;
		}
		const slug = requested.data;
		const [definitions, access] = await Promise.all([
			deps.listReadlistDefinitions(userId),
			deps.getEffectiveAccess(userId),
		]);
		const definition = definitions.find((owned) => owned.slug === slug);
		const view = definition && (await unreadCheckOf({ userId, definition, standing: smartStandingOf(req, access) }));
		res.set("Cache-Control", "private, no-store");
		if (view === undefined) {
			redirectFullPage(req, res, readlistPreferencesPath(slug));
			return;
		}
		sendComponent(req, res, HtmlPage(renderReadlistSmartUnread({ slug, view, surface: surfaceOf(req) })));
	});

	const SMART_RULE_REJECTIONS: Record<
		ReadlistPurposeRejection,
		(input: { req: Request; res: Response; slug: ReadlistSlug }) => void
	> = {
		"unknown-readlist": ({ req, res }) => unknownReadlistRedirect(req, res),
		"invalid-purpose": ({ res, slug }) => {
			res.redirect(303, `${readlistPreferencesPath(slug)}?smart_toggle=1&smart=1&preferences_error=invalid-smart-purpose`);
		},
	};

	router.post(
		"/queues/:slug/preferences/overrides/:id/delete",
		requireNotLocked,
		async (req: Request, res: Response) => {
			assert(req.userId, "userId required - route must be protected by requireAuth");
			const userId = req.userId;
			const requested = ReadlistSlugSchema.safeParse(req.params.slug);
			if (!requested.success) {
				unknownReadlistRedirect(req, res);
				return;
			}
			const slug = requested.data;
			const definitions = await deps.listReadlistDefinitions(userId);
			if (!definitions.some((owned) => owned.slug === slug)) {
				unknownReadlistRedirect(req, res);
				return;
			}
			const id = ReadlistFitOverrideIdSchema.safeParse(req.params.id);
			if (id.success) {
				await deps.deleteReadlistFitOverride({ userId, readlist: slug, id: id.data });
			}
			res.redirect(303, readlistPreferencesPath(slug));
		},
	);

	router.post(
		"/queues/:slug/preferences/inboxes",
		requireNotLocked,
		deps.requirePaidFeatures,
		async (req: Request, res: Response) => {
			assert(req.userId, "userId required - route must be protected by requireAuth");
			const userId = req.userId;
			const requested = ReadlistSlugSchema.safeParse(req.params.slug);
			if (!requested.success) {
				unknownReadlistRedirect(req, res);
				return;
			}
			const slug = requested.data;
			const unavailableInbox = (): void => {
				res.redirect(
					303,
					`${readlistPreferencesPath(slug)}?preferences_error=unknown-inbox`,
				);
			};
			const rejections: Record<InboxRoutingRejection, () => void> = {
				"unknown-readlist": () => unknownReadlistRedirect(req, res),
				"unknown-inbox": unavailableInbox,
				"invalid-destination": unavailableInbox,
			};

			const body = InboxRoutingBodySchema.parse(req.body);
			const [definitions, inboxes] = await Promise.all([
				deps.listReadlistDefinitions(userId),
				deps.listInboxAddresses(userId),
			]);
			const decision = decideInboxRouting({
				slug,
				address: body.address,
				destination: body.send_here === undefined ? DEFAULT_READLIST_SLUG : slug,
				inboxes,
				readlists: readerReadlists(definitions),
			});
			if (!decision.ok) {
				rejections[decision.reason]();
				return;
			}

			await deps.setInboxAddressReadlist({
				userId,
				address: decision.address,
				readlist: decision.readlist,
			});
			res.redirect(303, `${readlistPreferencesPath(slug)}?preferences_saved=1#${READLIST_INBOXES_SECTION_ID}`);
		},
	);

	router.post(
		"/queues/:slug/preferences/inboxes/create",
		requireNotLocked,
		deps.requirePaidFeatures,
		async (req: Request, res: Response) => {
			assert(req.userId, "userId required - route must be protected by requireAuth");
			const userId = req.userId;
			const requested = ReadlistSlugSchema.safeParse(req.params.slug);
			if (!requested.success) {
				unknownReadlistRedirect(req, res);
				return;
			}
			const slug = requested.data;
			const inboxesSection = (params: Record<string, string>): void => {
				res.redirect(
					303,
					`${readlistPreferencesPath(slug)}?${new URLSearchParams(params).toString()}#${READLIST_INBOXES_SECTION_ID}`,
				);
			};

			const body = InboxCreateBodySchema.parse(req.body);
			const [definitions, owned] = await Promise.all([
				deps.listReadlistDefinitions(userId),
				deps.listInboxAddresses(userId),
			]);
			const decision = decideRoutedAliasCreation({
				slug,
				requested: body.name,
				owned,
				readlists: readerReadlists(definitions),
			});
			if (!decision.ok) {
				const nameErrors = {
					"unknown-readlist": () => unknownReadlistRedirect(req, res),
					"invalid-name": () => inboxesSection({ preferences_error: "inbox-name", inbox_name: body.name }),
					"name-taken": () => inboxesSection({ preferences_error: "inbox-name-taken", inbox_name: body.name }),
				};
				nameErrors[decision.reason]();
				return;
			}

			try {
				await deps.createRoutedInboxAddress({ userId, name: decision.name, readlist: decision.readlist });
			} catch (error) {
				if (error instanceof InboxAddressLimitReachedError) {
					inboxesSection({ preferences_error: "inbox-limit" });
					return;
				}
				deps.logError(
					"[ReadlistPreferences] Failed to create a custom email",
					error instanceof Error ? error : new Error(String(error)),
				);
				inboxesSection({ preferences_error: "inbox-create" });
				return;
			}
			inboxesSection({ inbox_created: decision.name });
		},
	);

	return router;
}
