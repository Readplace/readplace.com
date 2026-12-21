import { isAppShell, isNativeSurface, nativeSurfaceOf, surfaceOf } from "@packages/web-shell";
import assert from "node:assert";
import { accountKindleUrl, kindleNoticeOf, renderKindleSection } from "./account-kindle.component";
import type { Request, Response, Router } from "express";
import express from "express";
import { z } from "zod";
import type { Logger } from "@packages/logger";
import { SESSION_COOKIE_NAME } from "@packages/web-session";
import type {
	FindEmailByUserId,
	FindUserById,
	FindUserPasswordStatus,
	SetUserAppearance,
	SetUserDisplayName,
	SetUserLocale,
	SetKindleAddress,
} from "@packages/provider-contracts/auth";
import { SUPPORTED_LOCALES } from "@packages/translations/locale";
import {
	AppearancePreferenceSchema,
	DISPLAY_NAME_MAX_LENGTH,
	parseDisplayNameInput,
	KindleAddressSchema,
} from "@packages/domain/user";
import { OAuthClientIdSchema } from "@packages/domain/oauth";
import type { RevokeUserOAuthClient } from "@packages/provider-contracts/oauth";
import type { DeleteAccount } from "../../../domain/account/delete-account";
import type { initKeepOffer } from "../../../domain/engagement/keep-offer";
import {
	CHECKOUT_OFFERS,
	type CheckoutOffer,
	CheckoutOfferSchema,
	type CheckoutSessionId,
	type CreateCheckoutSession,
	type SubscribePlansSource,
	SubscribePlansSourceSchema,
} from "@packages/provider-contracts/hosted-checkout";
import {
	BillingPlanSchema,
	DEFAULT_BILLING_PLAN,
	type BillingPlan,
	type FindSubscriptionByUserId,
	type MarkSubscriptionActive,
	type SetSubscriptionNextCharge,
	type SubscriptionRecord,
	type UpsertActiveSubscription,
	type UpsertTrialingSubscription,
} from "@packages/provider-contracts/subscription-providers";
import type {
	PublishCancelSubscriptionCommand,
} from "@packages/provider-contracts/events";
import type {
	CreateSubscriptionOnExistingCustomer,
	FindSubscriptionNextCharge,
	FindSubscriptionPaymentMethod,
	ListInvoices,
	ResolvePriceId,
	ReverseScheduledCancellation,
	SubscriptionNextCharge,
} from "@packages/provider-contracts/subscription-billing";
import {
	type BeginAddCard,
	CardSetupIdSchema,
	type GetCardSetupResult,
	type ListCards,
	PaymentMethodIdSchema,
	type RemoveCard,
	type SetPrimaryCard,
} from "@packages/provider-contracts/payment-methods";
import type { CreateChargeReminderSchedule } from "@packages/provider-contracts/trial-scheduler";
import type { StorePendingSignup } from "@packages/provider-contracts/pending-signup";
import { chargeReminderFiresAt } from "../../../domain/stripe/stripe-trial-config";
import { type TrialSchedulerPort, startTrial } from "../../../domain/trial/start-trial";
import type { ListConnectedOAuthClients } from "../../../domain/oauth/connected-oauth-clients";
import { initLoadNextCharge } from "../../../domain/subscription/next-charge";
import { CHECKOUT_VARIANTS, type CheckoutVariant } from "../../../observability/events";
import {
	ANALYTICS_EVENTS,
	buildKeepOfferClickedEvent,
	KEEP_OFFER_SURFACES,
	type KeepOfferClickedEvent,
	type PlansPageViewedEvent,
	type RecordAudienceEvent,
	STREAMS,
} from "@packages/web-analytics";
import type { UserId } from "@packages/domain/user";
import {
	buildCheckoutStartedEvent,
	buildResubscribeCompletedEvent,
	type SubscriptionLogEvent,
} from "../../../observability/subscription-events";
import { Base, ChromelessPage } from "../../base.component";
import type { BuildBannerState } from "../../banner-state";
import { ACCOUNT_LOGOUT_HREF, appBackLink } from "../../shared/native-app-links";
import { redirectFullPage } from "../../hx-redirect-page";
import { negotiateReaderLocale } from "@packages/web-shell/reader-locale-negotiation";
import { withReaderLocale } from "@packages/translations/reader-locale";
import { requireCspNonce, sendComponent } from "@packages/web-shell";
import {
	type EffectiveAccess,
	type GetEffectiveAccess,
	hasPaidFeatures,
	resolveEffectiveAccess,
} from "@packages/subscription-access";
import { AccountPage, AccountSummaryPage, renderAccountCard, renderLanguageSavedToast } from "./account.component";
import { buildConnectedAppsSection } from "./account-connected-apps.view-model";
import { AccountInvoicesPage } from "./account-invoices.component";
import {
	type AccountInvoicesFetch,
	type InvoiceCursor,
	InvoiceCursorQuerySchema,
	buildAccountInvoicesViewModel,
} from "./account-invoices.view-model";
import { PlansPage } from "./plans-page.component";
import { type PlansPageViewModel, toPlansPageOutcome } from "./plans-page.view-model";
import {
	ACCOUNT_LANGUAGE_SECTION_ID,
	type AccountUrlState,
	type CardError,
	DELETE_ACCOUNT_CONFIRMATION_FIELD,
	DELETE_ACCOUNT_CONFIRMATION_PHRASE,
	MAX_CARDS,
	type PaymentSectionInput,
	SYSTEM_LOCALE_CHOICE,
	buildAppearanceSection,
	buildLanguageSection,
	buildProfileSection,
	buildSecuritySection,
	parseAccountQuery,
	toAccountViewModel,
	withoutCommerce,
} from "./account.view-model";
import { NATIVE_APP_OAUTH_CLIENT_ID } from "../../onboarding/native-client";
import {
	ACCOUNT_CONNECTED_APPS_ANCHOR,
	ACCOUNT_ERROR_ADD_CARD_FAILED_URL,
	ACCOUNT_ERROR_CANNOT_REMOVE_PRIMARY_URL,
	ACCOUNT_ERROR_CARD_LIMIT_URL,
	ACCOUNT_ERROR_CARD_SETUP_FAILED_URL,
	ACCOUNT_ERROR_CARD_SETUP_UNVERIFIED_URL,
	ACCOUNT_ERROR_PAID_NOT_APPLIED_URL,
	ACCOUNT_ERROR_REACTIVATE_FAILED_URL,
	ACCOUNT_ERROR_SUBSCRIBE_FAILED_URL,
	buildAccountUrl,
	ACCOUNT_PLANS_URL,
} from "./account.url";

interface AccountDependencies {
	getEffectiveAccess: GetEffectiveAccess;
	findSubscriptionByUserId: FindSubscriptionByUserId;
	findSubscriptionNextCharge: FindSubscriptionNextCharge;
	listInvoices: ListInvoices;
	setSubscriptionNextCharge: SetSubscriptionNextCharge;
	upsertActiveSubscription: UpsertActiveSubscription;
	upsertTrialingSubscription: UpsertTrialingSubscription;
	markActiveSubscription: MarkSubscriptionActive;
	findEmailByUserId: FindEmailByUserId;
	findUserById: FindUserById;
	findUserPasswordStatus: FindUserPasswordStatus;
	setUserAppearance: SetUserAppearance;
	setUserLocale: SetUserLocale;
	setUserDisplayName: SetUserDisplayName;
	setKindleAddress: SetKindleAddress;
	deleteAccount: DeleteAccount;
	listConnectedOAuthClients: ListConnectedOAuthClients;
	revokeUserOAuthClient: RevokeUserOAuthClient;
	publishCancelSubscriptionCommand: PublishCancelSubscriptionCommand;
	createCheckoutSession: CreateCheckoutSession;
	createSubscriptionOnExistingCustomer: CreateSubscriptionOnExistingCustomer;
	findSubscriptionPaymentMethod: FindSubscriptionPaymentMethod;
	reverseScheduledCancellation: ReverseScheduledCancellation;
	listCards: ListCards;
	beginAddCard: BeginAddCard;
	getCardSetupResult: GetCardSetupResult;
	removeCard: RemoveCard;
	setPrimaryCard: SetPrimaryCard;
	stripePublishableKey: string | undefined;
	trialScheduler: TrialSchedulerPort & {
		createChargeReminderSchedule: CreateChargeReminderSchedule;
	};
	storePendingSignup: StorePendingSignup;
	resolvePriceId: ResolvePriceId;
	buildCheckoutSuccessUrl: (sessionIdPlaceholder: string) => string;
	appOrigin: string;
	dailySaveLimit: number;
	logger: Logger;
	now: () => Date;
	buildBannerState: BuildBannerState;
	recordSubscriptionEvent: RecordAudienceEvent<SubscriptionLogEvent>;
	recordAnalyticsEvent: RecordAudienceEvent<PlansPageViewedEvent | KeepOfferClickedEvent>;
	salt: string;
	keepOffer: ReturnType<typeof initKeepOffer>;
	keepOfferCouponId: string;
}

export type SubscribeBranchKey = "trialing" | "cancelled" | "noop" | "forbidden";

export function initAccountRoutes(deps: AccountDependencies): Router {
	const router = express.Router();

	const loadNextCharge = initLoadNextCharge({
		findSubscriptionNextCharge: deps.findSubscriptionNextCharge,
		setSubscriptionNextCharge: deps.setSubscriptionNextCharge,
		logger: deps.logger,
		now: deps.now,
	});

	/** Server-authoritative card section. The live card set is re-read from the
	 * provider on every render and every mutation — the UI is never trusted. */
	async function loadCardSection(input: {
		customerId: string | undefined;
		subscriptionId: string | undefined;
		access: EffectiveAccess;
		cardError: CardError | undefined;
		adding: { clientSecret: string; setupId: string } | undefined;
	}): Promise<PaymentSectionInput> {
		if (!input.customerId || !hasPaidFeatures(input.access)) {
			return { kind: "no-customer" };
		}
		try {
			const cards = await deps.listCards({
				customerId: input.customerId,
				subscriptionId: input.subscriptionId,
			});
			return {
				kind: "loaded",
				cards,
				publishableKey: deps.stripePublishableKey,
				cardError: input.cardError,
				adding: input.adding,
			};
		} catch (err) {
			deps.logger.error("[account/cards] live read failed", {
				error: err instanceof Error ? err.message : String(err),
			});
			return { kind: "provider-error" };
		}
	}

	async function renderAccount(
		req: Request,
		res: Response,
		input: {
			access: EffectiveAccess;
			payment: PaymentSectionInput;
			nextCharge: SubscriptionNextCharge | undefined;
			plan: BillingPlan | undefined;
			hasCustomer: boolean;
			statusToastHtml: string;
		},
	): Promise<void> {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const [email, user, passwordStatus, connectedClients] = await Promise.all([
			deps.findEmailByUserId(req.userId),
			deps.findUserById(req.userId),
			deps.findUserPasswordStatus(req.userId),
			deps.listConnectedOAuthClients(req.userId),
		]);
		assert(email, "an authenticated account page must resolve an email");
		assert(user, "an authenticated account page must resolve a user");
		assert(passwordStatus, "an authenticated account page must resolve a password status");
		const profile = buildProfileSection({
			email,
			displayName: user.displayName,
			nativeSurface: isNativeSurface(req),
		});
		const currentAppearance = user.appearance ?? "system";
		const appearanceSection = buildAppearanceSection({
			current: currentAppearance,
			appShell: isAppShell(req),
			platform: nativeSurfaceOf(req),
		});
		const languageSection = buildLanguageSection({
			stored: user.locale,
			appShell: isAppShell(req),
			platform: nativeSurfaceOf(req),
		});
		const now = deps.now();
		const connectedApps = buildConnectedAppsSection({
			apps: connectedClients,
			now,
			appShell: isAppShell(req),
			platform: nativeSurfaceOf(req),
		});
		const queryState = parseAccountQuery(req.query);
		const security = buildSecuritySection({
			status: passwordStatus,
			now,
			changed: queryState.passwordChanged,
			appShell: isAppShell(req),
			platform: nativeSurfaceOf(req),
		});
		const kindleSectionHtml = renderKindleSection({ kindleAddress: user.kindleAddress, notice: kindleNoticeOf(req.query), surface: surfaceOf(req) });
		const webVm = toAccountViewModel({
			access: input.access,
			queryState,
			now,
			nextCharge: input.nextCharge,
			plan: input.plan,
			hasCustomer: input.hasCustomer,
			payment: input.payment,
			dailySaveLimit: deps.dailySaveLimit,
		});
		// Inside the app's web sheet every nav and footer link would yank the user out
		// into their OS default browser, where they are not signed in — so the app
		// shell gets the same chromeless page the reader does, with a deep link back
		// to the native list as its only navigation.
		if (isAppShell(req)) {
			sendComponent(
				req, res,
				ChromelessPage(
					AccountPage(
						withoutCommerce(webVm, { appShell: true, platform: nativeSurfaceOf(req) }),
						{
							profile,
							security,
							appearance: appearanceSection,
							language: languageSection,
							connectedApps,
							kindleSectionHtml,
							statusToastHtml: input.statusToastHtml,
							surface: { backLink: { href: appBackLink().topHref, label: appBackLink().label } },
						},
					),
					{ cspNonce: requireCspNonce(req), appearance: currentAppearance },
				),
			);
			return;
		}
		const vm = isNativeSurface(req)
			? withoutCommerce(webVm, { appShell: false, platform: nativeSurfaceOf(req) })
			: webVm;
		const bannerState = await deps.buildBannerState(req, {
			preFetchedAccess: input.access,
			preFetchedUser: user,
			upgradeSource: "account",
		});
		sendComponent(
			req,
			res,
			Base(AccountPage(vm, { profile, security, appearance: appearanceSection, language: languageSection, connectedApps, kindleSectionHtml, statusToastHtml: input.statusToastHtml }), bannerState),
		);
	}

	async function showAccount(req: Request, res: Response, statusToastHtml: string): Promise<void> {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const access = await deps.getEffectiveAccess(req.userId);
		const row = await deps.findSubscriptionByUserId(req.userId);
		const plan = row?.plan;
		const hasCustomer = row?.customerId !== undefined;
		if (isNativeSurface(req)) {
			// The iOS surface hides the payment-methods section and the renewal line, so
			// skip the live provider reads whose results would only be discarded.
			await renderAccount(req, res, {
				access,
				payment: { kind: "no-customer" },
				nextCharge: undefined,
				plan,
				hasCustomer,
				statusToastHtml,
			});
			return;
		}
		const query = parseAccountQuery(req.query);
		const payment = await loadCardSection({
			customerId: row?.customerId,
			subscriptionId: row?.subscriptionId,
			access,
			cardError: query.cardError,
			adding: undefined,
		});
		const nextCharge = await loadNextCharge({
			userId: req.userId,
			row,
			suppressed: query.cancelling || query.errorPaidNotApplied || query.errorReactivateFailed,
		});
		await renderAccount(req, res, { access, payment, nextCharge, plan, hasCustomer, statusToastHtml });
	}

	router.get("/", async (req: Request, res: Response) => {
		if (req.query.summary === "1" && isNativeSurface(req)) {
			assert(req.userId, "userId required - route must be protected by requireAuth");
			// Share sheets cannot drive account management. Ignore those query controls
			// so neither a management panel nor a poll can bring the actions back.
			const [vm, user] = await Promise.all([
				subscriptionCard(req.userId, parseAccountQuery({})),
				deps.findUserById(req.userId),
			]);
			assert(user, "an authenticated account page must resolve a user");
			const surface = surfaceOf(req);
			sendComponent(
				req,
				res,
				ChromelessPage(
					AccountSummaryPage(withoutCommerce(vm, surface), surface.appShell ? appBackLink().topHref : undefined),
					{ cspNonce: requireCspNonce(req), appearance: user.appearance ?? "system" },
				),
			);
			return;
		}
		await showAccount(req, res, "");
	});

	router.get("/plans", async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		if (isNativeSurface(req)) {
			res.redirect(
				303,
				buildAccountUrl({ surfacePlatform: nativeSurfaceOf(req), appShell: isAppShell(req) }),
			);
			return;
		}
		const row = await deps.findSubscriptionByUserId(req.userId);
		const now = deps.now();
		const outcome = toPlansPageOutcome({ branch: pickSubscribeBranch({ row, now }), row, now });
		if (outcome.kind === "redirect-to-account") {
			res.redirect(303, buildAccountUrl());
			return;
		}
		deps.recordAnalyticsEvent(
			req,
			buildPlansPageViewedEvent({ req, userId: req.userId, viewModel: outcome.viewModel, now }),
		);
		sendComponent(
			req,
			res,
			Base(
				PlansPage(outcome.viewModel, { entrySource: entrySourceOf(req) ?? "plans-page" }),
				await deps.buildBannerState(req),
			),
		);
	});

	async function subscriptionCard(userId: UserId, queryState: AccountUrlState) {
		const access = await deps.getEffectiveAccess(userId);
		const row = await deps.findSubscriptionByUserId(userId);
		return toAccountViewModel({
			access,
			queryState,
			now: deps.now(),
			nextCharge: undefined,
			plan: row?.plan,
			hasCustomer: row?.customerId !== undefined,
			payment: { kind: "no-customer" },
			dailySaveLimit: deps.dailySaveLimit,
		});
	}

	router.get("/status", async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const webVm = await subscriptionCard(req.userId, parseAccountQuery(req.query));
		const vm = isNativeSurface(req)
			? withoutCommerce(webVm, { appShell: isAppShell(req), platform: nativeSurfaceOf(req) })
			: webVm;
		res.set("Cache-Control", "private, no-cache");
		res.vary("Cookie");
		res.status(200).type("html").send(renderAccountCard(vm));
	});

	async function loadInvoices(input: {
		userId: UserId;
		customerId: string | undefined;
		cursor: InvoiceCursor;
	}): Promise<AccountInvoicesFetch> {
		if (input.customerId === undefined) {
			return { kind: "no-customer" };
		}
		try {
			const page = await deps.listInvoices({ customerId: input.customerId, cursor: input.cursor });
			return { kind: "loaded", cursor: input.cursor, ...page };
		} catch (err) {
			deps.logger.error("[account/invoices] live read failed", {
				userId: input.userId,
				error: err instanceof Error ? err.message : String(err),
			});
			return { kind: "provider-error" };
		}
	}

	router.get("/invoices", async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const cursor = InvoiceCursorQuerySchema.safeParse({
			after: req.query.after,
			before: req.query.before,
		});
		if (!cursor.success) {
			res.status(400).send("Unknown invoice cursor");
			return;
		}
		const row = await deps.findSubscriptionByUserId(req.userId);
		const fetched = await loadInvoices({
			userId: req.userId,
			customerId: row?.customerId,
			cursor: cursor.data,
		});
		res.set("Cache-Control", "private, no-cache");
		res.vary("Cookie");
		sendComponent(
			req,
			res,
			Base(AccountInvoicesPage(buildAccountInvoicesViewModel(fetched)), await deps.buildBannerState(req)),
		);
	});

	router.post("/cards/:id/primary", async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const userId = req.userId;
		try {
			const row = await deps.findSubscriptionByUserId(userId);
			const access = await deps.getEffectiveAccess(userId);
			const parsed = PaymentMethodIdSchema.safeParse(req.params.id);
			if (!row?.customerId || !hasPaidFeatures(access) || !parsed.success) {
				res.redirect(303, buildAccountUrl());
				return;
			}
			const cardId = parsed.data;
			const cards = await deps.listCards({
				customerId: row.customerId,
				subscriptionId: row.subscriptionId,
			});
			const target = cards.find((card) => card.id === cardId);
			// Unknown card or already-primary → idempotent noop; the next render
			// shows whatever the live read actually contains.
			if (!target || target.isPrimary) {
				res.redirect(303, buildAccountUrl({ manage: "payment" }));
				return;
			}
			await deps.setPrimaryCard({
				customerId: row.customerId,
				cardId,
				subscriptionId: row.subscriptionId,
			});
			res.redirect(303, buildAccountUrl({ manage: "payment" }));
		} catch (err) {
			deps.logger.error("[account/cards/primary] failed", {
				userId,
				error: err instanceof Error ? err.message : String(err),
			});
			res.redirect(303, buildAccountUrl({ manage: "payment" }));
		}
	});

	router.post("/cards/:id/remove", async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const userId = req.userId;
		try {
			const row = await deps.findSubscriptionByUserId(userId);
			const access = await deps.getEffectiveAccess(userId);
			const parsed = PaymentMethodIdSchema.safeParse(req.params.id);
			if (!row?.customerId || !hasPaidFeatures(access) || !parsed.success) {
				res.redirect(303, buildAccountUrl());
				return;
			}
			const cardId = parsed.data;
			const cards = await deps.listCards({
				customerId: row.customerId,
				subscriptionId: row.subscriptionId,
			});
			const target = cards.find((card) => card.id === cardId);
			if (!target) {
				res.redirect(303, buildAccountUrl({ manage: "payment" }));
				return;
			}
			// The primary card is never removable — the user must promote a backup
			// first so there is always exactly one primary card.
			if (target.isPrimary) {
				res.redirect(303, ACCOUNT_ERROR_CANNOT_REMOVE_PRIMARY_URL);
				return;
			}
			await deps.removeCard({ customerId: row.customerId, cardId });
			res.redirect(303, buildAccountUrl({ manage: "payment" }));
		} catch (err) {
			deps.logger.error("[account/cards/remove] failed", {
				userId,
				error: err instanceof Error ? err.message : String(err),
			});
			res.redirect(303, buildAccountUrl({ manage: "payment" }));
		}
	});

	router.post("/cards/new", async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const userId = req.userId;
		try {
			const row = await deps.findSubscriptionByUserId(userId);
			const access = await deps.getEffectiveAccess(userId);
			const publishableKey = deps.stripePublishableKey;
			if (
				!row?.customerId ||
				!hasPaidFeatures(access) ||
				publishableKey === undefined ||
				publishableKey.length === 0
			) {
				res.redirect(303, buildAccountUrl());
				return;
			}
			const cards = await deps.listCards({
				customerId: row.customerId,
				subscriptionId: row.subscriptionId,
			});
			if (cards.length >= MAX_CARDS) {
				res.redirect(303, ACCOUNT_ERROR_CARD_LIMIT_URL);
				return;
			}
			const { clientSecret, setupId } = await deps.beginAddCard({ customerId: row.customerId });
			/* Whatever the row already knows, so the renewal line does not blink out
			 * while a card is being added. Adding a card is not a reason to re-ask the
			 * provider for a price. */
			await renderAccount(req, res, {
				access,
				payment: {
					kind: "loaded",
					cards,
					publishableKey,
					cardError: undefined,
					adding: { clientSecret, setupId },
				},
				nextCharge: row.nextCharge,
				plan: row.plan,
				hasCustomer: true,
				statusToastHtml: "",
			});
		} catch (err) {
			deps.logger.error("[account/cards/new] failed", {
				userId,
				error: err instanceof Error ? err.message : String(err),
			});
			res.redirect(303, ACCOUNT_ERROR_ADD_CARD_FAILED_URL);
		}
	});

	/** The card is attached client-side when Stripe.js confirms the SetupIntent,
	 * out of the server's sight — so the posted setup id is re-verified against
	 * the provider before the card is accepted, and the cap is re-checked
	 * because a second tab can out-race the begin-time check in /cards/new. */
	router.post("/cards/confirm", async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const userId = req.userId;
		try {
			const row = await deps.findSubscriptionByUserId(userId);
			const access = await deps.getEffectiveAccess(userId);
			if (!row?.customerId || !hasPaidFeatures(access)) {
				res.redirect(303, buildAccountUrl());
				return;
			}
			const customerId = row.customerId;
			const parsed = CardSetupIdSchema.safeParse(req.body?.setupId);
			if (!parsed.success) {
				res.redirect(303, buildAccountUrl());
				return;
			}
			const setup = await deps.getCardSetupResult({ setupId: parsed.data });
			const ownCardId = setup.customerId === customerId ? setup.cardId : undefined;
			if (setup.status !== "succeeded" || ownCardId === undefined) {
				deps.logger.warn("[account/cards/confirm] card setup verification failed", {
					userId,
					status: setup.status,
					customerMatched: setup.customerId === customerId,
					failureReason: setup.failureReason,
				});
				if (ownCardId !== undefined) {
					const cards = await deps.listCards({
						customerId,
						subscriptionId: row.subscriptionId,
					});
					const attached = cards.find((card) => card.id === ownCardId && !card.isPrimary);
					if (attached) {
						await deps.removeCard({ customerId, cardId: attached.id });
					}
				}
				res.redirect(303, ACCOUNT_ERROR_CARD_SETUP_FAILED_URL);
				return;
			}
			const cards = await deps.listCards({
				customerId,
				subscriptionId: row.subscriptionId,
			});
			if (cards.length <= MAX_CARDS) {
				res.redirect(303, buildAccountUrl({ manage: "payment" }));
				return;
			}
			const surplus = cards.find((card) => card.id === ownCardId && !card.isPrimary);
			if (!surplus) {
				res.redirect(303, buildAccountUrl({ manage: "payment" }));
				return;
			}
			await deps.removeCard({ customerId, cardId: surplus.id });
			res.redirect(303, ACCOUNT_ERROR_CARD_LIMIT_URL);
		} catch (err) {
			deps.logger.error("[account/cards/confirm] failed", {
				userId,
				error: err instanceof Error ? err.message : String(err),
			});
			res.redirect(303, ACCOUNT_ERROR_CARD_SETUP_UNVERIFIED_URL);
		}
	});

	router.post("/cancel", async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		await deps.publishCancelSubscriptionCommand({ userId: req.userId });
		res.redirect(
			303,
			buildAccountUrl({
				cancelling: true,
				surfacePlatform: nativeSurfaceOf(req),
				appShell: isAppShell(req),
			}),
		);
	});

	/** Irreversible account deletion. The synchronous work here revokes every
	 * *existing* credential the instant the user confirms — all sessions and bearer
	 * tokens die at once — after which the durable, at-least-once scrub of every
	 * user-owned store runs asynchronously via DeleteAccountCommand. */
	router.post("/delete", async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const userId = req.userId;
		if (req.body?.[DELETE_ACCOUNT_CONFIRMATION_FIELD] !== DELETE_ACCOUNT_CONFIRMATION_PHRASE) {
			// Thread the surface through the POST-Redirect-GET like /cancel does, so a
			// rejected delete on the iOS in-app surface re-renders commerce-free rather
			// than bouncing to the web surface with its subscribe CTAs (Guideline 3.1.1).
			res.redirect(
				303,
				buildAccountUrl({
					deleteConfirmationError: true,
					surfacePlatform: nativeSurfaceOf(req),
					appShell: isAppShell(req),
				}),
			);
			return;
		}
		await deps.deleteAccount(userId);
		res.clearCookie(SESSION_COOKIE_NAME, { path: "/" });
		res.set("Clear-Site-Data", '"storage"');
		// Deletion logs the user out, so the whole page (nav, banner) must reset to
		// the guest view. A boosted form would only swap <main> and leave a stale
		// signed-in chrome, so force a full navigation to the logged-out home —
		// HX-Redirect for HTMX requests, a plain 303 otherwise. Inside the app's web
		// sheet there is no chrome to reset and the logged-out marketing home would be
		// nonsense, so the app shell is sent a deep link its navigation delegate
		// intercepts: it dismisses the sheet and signs the app out locally.
		redirectFullPage(req, res, isAppShell(req) ? ACCOUNT_LOGOUT_HREF : "/");
	});

	router.post("/connected-apps/:clientId/disconnect", async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const clientId = OAuthClientIdSchema.parse(req.params.clientId);
		await deps.revokeUserOAuthClient({ userId: req.userId, clientId });
		const platform = nativeSurfaceOf(req);
		if (isAppShell(req) && platform !== undefined && NATIVE_APP_OAUTH_CLIENT_ID[platform] === clientId) {
			redirectFullPage(req, res, ACCOUNT_LOGOUT_HREF);
			return;
		}
		res.redirect(
			303,
			`${buildAccountUrl({ surfacePlatform: platform, appShell: isAppShell(req) })}#${ACCOUNT_CONNECTED_APPS_ANCHOR}`,
		);
	});

	router.post("/reactivate", async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const userId = req.userId;
		try {
			const row = await deps.findSubscriptionByUserId(userId);
			if (row?.status !== "pending_cancellation" || resolveEffectiveAccess(row, deps.now()).tier === "free") {
				// Defensive noop: covers double-click + race with the deferred
				// scheduler. The user lands back on /account and sees whatever
				// state they're actually in.
				res.redirect(303, buildAccountUrl());
				return;
			}

			if (row.subscriptionId) {
				// Paid path — Stripe still owns the subscription; tell it to stop
				// the scheduled cancel, then flip the row back to active. The
				// deferred-cancellation schedule has to go first or it fires later,
				// dispatches CancelSubscriptionCommand against the now-active row and
				// re-cancels the user. (The trial path below deletes it via
				// startTrial, so each branch owns its own schedule hygiene.)
				await deps.trialScheduler.deleteDeferredCancellationSchedule({ userId });
				const reversed = await deps.reverseScheduledCancellation({
					subscriptionId: row.subscriptionId,
				});
				await deps.markActiveSubscription({ userId });
				if (reversed.trialEndsAt) {
					try {
						await deps.trialScheduler.createChargeReminderSchedule({
							userId,
							firesAt: chargeReminderFiresAt({
								chargeAt: reversed.trialEndsAt,
								now: deps.now(),
							}),
							chargeAt: reversed.trialEndsAt,
						});
					} catch (err) {
						deps.logger.error(
							"[reactivate] Charge-reminder schedule creation failed — continuing without the pre-charge email",
							{ userId, error: err instanceof Error ? err.message : String(err) },
						);
					}
				}
				res.redirect(303, buildAccountUrl());
				return;
			}

			// Trial path — no Stripe subscription exists, so the original window is
			// simply re-opened. A create failure throws out to the catch below,
			// leaving the row pending_cancellation for the user to retry.
			assert(
				row.trialEndsAt,
				"trial pending_cancellation row must have trialEndsAt",
			);
			await startTrial({
				mode: "reset",
				userId,
				trialEndsAt: row.trialEndsAt,
				now: deps.now(),
				upsertTrialing: deps.upsertTrialingSubscription,
				trialScheduler: deps.trialScheduler,
			});
			res.redirect(303, buildAccountUrl());
		} catch (err) {
			deps.logger.error("[reactivate] failed", {
				userId,
				error: err instanceof Error ? err.message : String(err),
			});
			res.redirect(303, ACCOUNT_ERROR_REACTIVATE_FAILED_URL);
		}
	});

	async function startCheckout(
		req: Request,
		params: {
			variant: CheckoutVariant;
			plan: BillingPlan;
			offer: CheckoutOffer;
			coupon: string | null;
		},
	): Promise<{ id: CheckoutSessionId; url: string }> {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const userId = req.userId;
		const email = await deps.findEmailByUserId(userId);
		assert(email, "authenticated user must have an email address");

		const checkout = await deps.createCheckoutSession({
			customerEmail: email,
			priceId: await deps.resolvePriceId(params.plan),
			successUrl: deps.buildCheckoutSuccessUrl("{CHECKOUT_SESSION_ID}"),
			cancelUrl: `${deps.appOrigin}${buildAccountUrl()}`,
			coupon: params.coupon,
		});

		const entrySource = entrySourceOf(req);

		await deps.storePendingSignup({
			checkoutSessionId: checkout.id,
			signup: {
				method: "existing-user-subscribe",
				email,
				userId,
				returnUrl: "/queue",
				variant: params.variant,
				plan: params.plan,
				entrySource,
				offer: params.offer,
			},
			createdAt: deps.now().getTime(),
		});

		deps.recordSubscriptionEvent(
			req,
			buildCheckoutStartedEvent(
				{ now: deps.now },
				{
					userId,
					variant: params.variant,
					checkoutSessionId: checkout.id,
					plan: params.plan,
					entrySource,
					offer: params.offer,
				},
			),
		);

		return checkout;
	}

	const subscribeBranches: Record<
		SubscribeBranchKey,
		(
			req: Request,
			res: Response,
			input: {
				row: SubscriptionRecord | undefined;
				chosenPlan: BillingPlan | undefined;
				offer: CheckoutOffer | undefined;
			},
		) => Promise<void>
	> = {
		trialing: async (req, res, { row, chosenPlan, offer }) => {
			assert(req.userId, "userId required - route must be protected by requireAuth");
			assert(row, "trialing branch requires a row");
			const checkoutTerms = {
				variant: CHECKOUT_VARIANTS.trialCheckout,
				plan: chosenPlan ?? DEFAULT_BILLING_PLAN,
			};
			if (offer !== CHECKOUT_OFFERS.firstYear49) {
				const checkout = await startCheckout(req, { ...checkoutTerms, offer: CHECKOUT_OFFERS.none, coupon: null });
				redirectFullPage(req, res, checkout.url);
				return;
			}
			const eligibility = await deps.keepOffer.eligibility(req.userId);
			if (!eligibility.shown || eligibility.offer !== CHECKOUT_OFFERS.firstYear49) {
				res.redirect(303, `${ACCOUNT_PLANS_URL}?utm_source=keep-panel`);
				return;
			}
			if (entrySourceOf(req) === "keep-panel") {
				deps.recordAnalyticsEvent(
					req,
					buildKeepOfferClickedEvent(
						{ now: deps.now, salt: deps.salt },
						{ req, userId: req.userId, surface: KEEP_OFFER_SURFACES.readlistPanel, trialDay: eligibility.trialDay },
					),
				);
			}
			const checkout = await startCheckout(req, {
				...checkoutTerms,
				offer: CHECKOUT_OFFERS.firstYear49,
				coupon: deps.keepOfferCouponId,
			});
			redirectFullPage(req, res, checkout.url);
		},
		cancelled: async (req, res, { row, chosenPlan }) => {
			assert(req.userId, "userId required - route must be protected by requireAuth");
			const userId = req.userId;
			assert(row, "cancelled branch requires a row");
			const plan = chosenPlan ?? row.plan ?? DEFAULT_BILLING_PLAN;
			if (!row.customerId) {
				deps.logger.warn(
					"[subscribe] cancelled row without customerId — falling back to checkout",
					{ userId },
				);
				const checkout = await startCheckout(req, {
					variant: CHECKOUT_VARIANTS.cancelledResubscribe,
					plan,
					offer: CHECKOUT_OFFERS.none,
					coupon: null,
				});
				redirectFullPage(req, res, checkout.url);
				return;
			}
			assert(row.subscriptionId, "a cancelled row with a customer keeps its last subscriptionId");
			const lastSubscriptionId = row.subscriptionId;
			let charge: { subscriptionId: string } | "no-saved-card";
			try {
				const subscriptionCard = await deps.findSubscriptionPaymentMethod({
					subscriptionId: lastSubscriptionId,
				});
				const paymentMethodId =
					subscriptionCard === undefined
						? (await deps.listCards({ customerId: row.customerId })).find((card) => card.isPrimary)?.id
						: subscriptionCard;
				charge =
					paymentMethodId === undefined
						? "no-saved-card"
						: await deps.createSubscriptionOnExistingCustomer({
								customerId: row.customerId,
								priceId: await deps.resolvePriceId(plan),
								userId,
								onUnpaidFirstInvoice: "refuse",
								paymentMethodId,
							});
			} catch (err) {
				deps.logger.error(
					`[subscribe/cancelled] saved-card charge failed for ${userId} — falling back to checkout: ${
						err instanceof Error ? err.message : String(err)
					}`,
				);
				const checkout = await startCheckout(req, {
					variant: CHECKOUT_VARIANTS.cardDeclineFallback,
					plan,
					offer: CHECKOUT_OFFERS.none,
					coupon: null,
				});
				redirectFullPage(req, res, checkout.url);
				return;
			}
			if (charge === "no-saved-card") {
				deps.logger.warn(
					"[subscribe/cancelled] no saved card on the last subscription or the customer — starting checkout",
					{ userId },
				);
				const checkout = await startCheckout(req, {
					variant: CHECKOUT_VARIANTS.cancelledResubscribe,
					plan,
					offer: CHECKOUT_OFFERS.none,
					coupon: null,
				});
				redirectFullPage(req, res, checkout.url);
				return;
			}
			const { subscriptionId } = charge;
			try {
				await deps.trialScheduler.deleteDeferredCancellationSchedule({ userId });
				await deps.upsertActiveSubscription({
					userId,
					subscriptionId,
					customerId: row.customerId,
					plan,
				});
			} catch (err) {
				deps.logger.error("[subscribe/cancelled] charged but the account update failed", {
					userId,
					subscriptionId,
					error: err instanceof Error ? err.message : String(err),
				});
				res.redirect(303, ACCOUNT_ERROR_PAID_NOT_APPLIED_URL);
				return;
			}
			deps.recordSubscriptionEvent(req, buildResubscribeCompletedEvent({ now: deps.now }, { userId, subscriptionId, plan }));
			res.redirect(303, buildAccountUrl());
		},
		noop: async (_req, res) => {
			res.redirect(303, buildAccountUrl());
		},
		forbidden: async (_req, res) => {
			res.status(400).send("No subscription record to subscribe from");
		},
	};

	router.post("/subscribe", async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const chosenPlan = z
			.object({ plan: BillingPlanSchema.optional(), offer: CheckoutOfferSchema.optional() })
			.safeParse(req.body ?? {});
		if (!chosenPlan.success) {
			res.status(400).send("Unknown subscription plan");
			return;
		}
		const row = await deps.findSubscriptionByUserId(req.userId);
		const branch = pickSubscribeBranch({ row, now: deps.now() });
		try {
			await subscribeBranches[branch](req, res, {
				row,
				chosenPlan: chosenPlan.data.plan,
				offer: chosenPlan.data.offer,
			});
		} catch (err) {
			deps.logger.error(`[subscribe/${branch}] failed`, {
				userId: req.userId,
				error: err instanceof Error ? err.message : String(err),
			});
			res.redirect(303, ACCOUNT_ERROR_SUBSCRIBE_FAILED_URL);
		}
	});

	router.post("/appearance", async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const parsed = AppearancePreferenceSchema.safeParse(req.body?.appearance);
		if (parsed.success) {
			await deps.setUserAppearance({ userId: req.userId, appearance: parsed.data });
		}
		res.redirect(
			303,
			buildAccountUrl({ appShell: isAppShell(req), surfacePlatform: nativeSurfaceOf(req) }),
		);
	});

	router.post("/locale", async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const languageUrl = `${buildAccountUrl({ appShell: isAppShell(req), surfacePlatform: nativeSurfaceOf(req) })}#${ACCOUNT_LANGUAGE_SECTION_ID}`;
		const parsed = LocaleChoiceSchema.safeParse(req.body);
		if (!parsed.success) {
			res.redirect(303, languageUrl);
			return;
		}
		const choice = parsed.data.locale;
		const chosen = choice === SYSTEM_LOCALE_CHOICE ? undefined : choice;
		await deps.setUserLocale({ userId: req.userId, locale: chosen });
		if (req.get("HX-Request") !== "true") {
			res.redirect(303, languageUrl);
			return;
		}
		const locale = negotiateReaderLocale({
			reader: { kind: "signed-in", userId: req.userId, chosen },
			acceptsLanguages: (...tags) => req.acceptsLanguages(...tags),
		});
		res.set("Content-Language", locale);
		await withReaderLocale(locale, () => showAccount(req, res, renderLanguageSavedToast()));
	});

	router.post("/kindle", async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const accountUrl = buildAccountUrl({ appShell: isAppShell(req), surfacePlatform: nativeSurfaceOf(req) });
		const parsed = KindleAddressSchema.safeParse(req.body?.kindleAddress);
		if (!parsed.success) {
			res.redirect(303, accountKindleUrl({ accountUrl, notice: "invalid" }));
			return;
		}
		await deps.setKindleAddress({ userId: req.userId, kindleAddress: parsed.data });
		res.redirect(303, accountKindleUrl({ accountUrl, notice: "saved" }));
	});

	router.post("/kindle/remove", async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		await deps.setKindleAddress({ userId: req.userId, kindleAddress: undefined });
		const accountUrl = buildAccountUrl({ appShell: isAppShell(req), surfacePlatform: nativeSurfaceOf(req) });
		res.redirect(303, accountKindleUrl({ accountUrl, notice: "removed" }));
	});

	router.post("/profile", async (req: Request, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const body = z.object({ displayName: z.string() }).safeParse(req.body);
		if (!body.success) {
			res.status(400).send("Missing name");
			return;
		}
		const parsed = parseDisplayNameInput(body.data.displayName);
		if (!parsed.ok) {
			res.status(400).send(`Names are ${DISPLAY_NAME_MAX_LENGTH} characters or fewer.`);
			return;
		}
		await deps.setUserDisplayName({ userId: req.userId, displayName: parsed.displayName });
		res.redirect(
			303,
			buildAccountUrl({ appShell: isAppShell(req), surfacePlatform: nativeSurfaceOf(req) }),
		);
	});

	return router;
}

function entrySourceOf(req: Request): SubscribePlansSource | null {
	const parsed = SubscribePlansSourceSchema.safeParse(req.query.utm_source);
	return parsed.success ? parsed.data : null;
}

const LocaleChoiceSchema = z.object({ locale: z.enum([SYSTEM_LOCALE_CHOICE, ...SUPPORTED_LOCALES]) });

const PlansPageCampaignSchema = z.object({
	utm_source: z.string().optional().catch(undefined),
	utm_campaign: z.string().optional().catch(undefined),
	utm_term: z.string().optional().catch(undefined),
});

function buildPlansPageViewedEvent(input: {
	req: Request;
	userId: UserId;
	viewModel: PlansPageViewModel;
	now: Date;
}): PlansPageViewedEvent {
	const campaign = PlansPageCampaignSchema.parse(input.req.query);
	return {
		stream: STREAMS.analytics,
		event: ANALYTICS_EVENTS.plansPageViewed,
		timestamp: input.now.toISOString(),
		user_id: input.userId,
		tier: input.viewModel.tier,
		terms: input.viewModel.terms,
		utm_source: campaign.utm_source,
		utm_campaign: campaign.utm_campaign,
		utm_term: campaign.utm_term,
	};
}

function pickSubscribeBranch(input: { row: SubscriptionRecord | undefined; now: Date }): SubscribeBranchKey {
	const { row, now } = input;
	switch (row?.status) {
		case "trialing":
			return "trialing";
		case "cancelled":
			return "cancelled";
		case "active":
			return "noop";
		// Sending pending_cancellation users through the "cancelled"
		// resubscribe path would create a NEW Stripe subscription while the
		// existing one is still scheduled to cancel, double-billing the user.
		// Reactivation lives on /account/reactivate; treat /subscribe as a
		// noop here so the form click only re-renders /account.
		case "pending_cancellation":
			return resolveEffectiveAccess(row, now).tier === "free" ? "cancelled" : "noop";
		default:
			return "forbidden";
	}
}
