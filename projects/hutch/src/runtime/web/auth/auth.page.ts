import { founderSender } from "../../email-senders";
import type { Request, Response, Router } from "express";
import express from "express";
import { z } from "zod";
import type { Logger, LogError } from "@packages/logger";
import type {
	CreateSession,
	RenewSession,
	CreateUserWithPasswordHash,
	DestroySession,
	FindUserByEmail,
	FindUserById,
	MarkEmailVerified,
	MarkSessionEmailVerified,
	VerifyCredentials,
	BotDefenseEvent,
} from "@packages/provider-contracts/auth";
import type { UserId } from "@packages/domain/user";
import type { ValidateAccessToken } from "@packages/provider-contracts/oauth";
import { getBuiltInClient } from "@packages/domain/oauth";
import type { SendEmail } from "@packages/provider-contracts/email";
import type {
	CreateVerificationToken,
	VerifyEmailToken,
} from "@packages/provider-contracts/email-verification";
import { VerificationTokenSchema } from "@packages/provider-contracts/email-verification";
import assert from "node:assert";
import type { ClaimPendingSignup, FindPendingSignup } from "@packages/provider-contracts/pending-signup";
import type {
	FindSubscriptionByUserId,
	UpsertActiveSubscription,
	UpsertTrialingSubscription,
} from "@packages/provider-contracts/subscription-providers";
import type { CreateChargeReminderSchedule } from "@packages/provider-contracts/trial-scheduler";
import {
	type TrialSchedulerPort,
	startTrial,
	trialEndsAtFromNow,
} from "../../domain/trial/start-trial";
import {
	CheckoutSessionIdSchema,
	type CheckoutSessionId,
	type RetrieveCheckoutSession,
} from "@packages/provider-contracts/hosted-checkout";
import type {
	ConsumeRateLimit,
	RateLimitRules,
} from "@packages/provider-contracts/rate-limit";
import { createRateLimitMiddleware, sendRateLimited } from "../middleware/rate-limit";
import { initActivateCheckout } from "../../domain/subscription/activate-checkout";
import { initClaimSignupAllowance, signupAllowanceSpentMessage } from "./signup-allowance";
import { Base } from "../base.component";
import { bannerStateFromRequest, sendComponent, toAbsoluteDate } from "@packages/web-shell";
import { emailLocaleOf, type SupportedLocale } from "@packages/translations/locale";
import { currentReaderLocale, readerTranslator, withReaderLocale } from "@packages/translations/reader-locale";
import { readerLocaleCookie } from "@packages/web-shell/reader-locale-negotiation";
import { hutchAuth } from "@packages/translations/hutch-auth";
import { hutchEmails } from "@packages/translations/hutch-emails";
import type { BuildBannerState } from "../banner-state";

import type { ComponentError } from "../shared/component-error.types";
import { LoginSchema } from "./auth.schema";
import { LoginPage, SignupPage, VerifyEmailPage } from "./auth.component";
import { extractReturnUrl, parseReturnUrl } from "./parse-return-url";
import { pendingSaveHostFrom } from "./pending-save-host";
import { oauthClientIdFrom } from "./oauth-client-id";
import { suppressClickCount } from "@packages/web-analytics";
import { SESSION_COOKIE_NAME } from "@packages/web-session";
import { readLastAuthProvider } from "../last-auth-provider";
import { sessionCookie } from "../session-cookie";
import { buildVerificationEmailHtml } from "./verification-email";
import { flattenZodErrors } from "./flatten-zod-errors";
import { initSendWelcomeEmail } from "./send-welcome-email";
import { type ResolveSignupClient, signupClientOrOther } from "./signup-client";
import type { EmitLifecycleEmailSent } from "../../observability/lifecycle-email-events";
import { createBotDefenseEvent } from "./bot-defense-event";
import { initValidateSignup } from "./validate-signup";
import { initSignInWithPassword } from "./sign-in-with-password";
import { readClickAttribution } from "@packages/web-analytics";
import type { AnalyticsEvent, RecordAudienceEvent } from "@packages/web-analytics";
import { consumePendingSaveId } from "../pending-save";
import { LAST_VIEW_COOKIE_NAME } from "../last-view";
import type { ConversionEvent } from "@packages/provider-contracts/auth";
import { buildUserCreatedEvent } from "../../conversions";
import { readHomepageVariantSlug } from "../experiments/homepage-assignment";
import { buildSignupAttemptedEvent } from "@packages/web-analytics";
import { viewerOf } from "@packages/viewer-identity";
import { SIGNUP_OUTCOMES, type SignupOutcome } from "@packages/web-analytics";
import {
	CHECKOUT_RETURN_FAILURE_REASONS,
	type CheckoutReturnFailureReason,
} from "../../observability/events";
import {
	buildCheckoutCompletedEvent,
	buildCheckoutReturnFailedEvent,
	type SubscriptionLogEvent,
} from "../../observability/subscription-events";
import { disposableEmailMessage } from "./disposable-email";
import { requireValidBearer } from "./require-valid-bearer";

const TokenQuerySchema = z.looseObject({ token: z.string().optional() });
const { t: tAuth } = readerTranslator(hutchAuth);
const { t: tEmails } = readerTranslator(hutchEmails);

const CheckoutSuccessQuerySchema = z.looseObject({ session_id: z.string().min(1) });
const SignupQuerySchema = z.looseObject({ email: z.string().email() });


interface AuthDependencies {
	hashPassword: (password: string) => Promise<string>;
	createUserWithPasswordHash: CreateUserWithPasswordHash;
	findUserByEmail: FindUserByEmail;
	verifyCredentials: VerifyCredentials;
	validateAccessToken: ValidateAccessToken;
	createSession: CreateSession;
	renewSession: RenewSession;
	destroySession: DestroySession;
	markEmailVerified: MarkEmailVerified;
	markSessionEmailVerified: MarkSessionEmailVerified;
	sendEmail: SendEmail;
	createVerificationToken: CreateVerificationToken;
	verifyEmailToken: VerifyEmailToken;
	retrieveCheckoutSession: RetrieveCheckoutSession;
	findPendingSignup: FindPendingSignup;
	claimPendingSignup: ClaimPendingSignup;
	subscriptionProviders: {
		upsertActive: UpsertActiveSubscription;
		upsertTrialing: UpsertTrialingSubscription;
	};
	findSubscriptionByUserId: FindSubscriptionByUserId;
	trialScheduler: TrialSchedulerPort & {
		createChargeReminderSchedule: CreateChargeReminderSchedule;
	};
	baseUrl: string;
	staticBaseUrl: string;
	secureCookies: boolean;
	logError: LogError;
	now: () => Date;
	botDefenseLogger: Logger.Typed<BotDefenseEvent>;
	recordConversionEvent: RecordAudienceEvent<ConversionEvent>;
	recordAnalyticsEvent: RecordAudienceEvent<AnalyticsEvent>;
	salt: string;
	recordSubscriptionEvent: RecordAudienceEvent<SubscriptionLogEvent>;
	buildBannerState: BuildBannerState;
	consumeRateLimit: ConsumeRateLimit;
	rateLimitRules: Pick<RateLimitRules, "login" | "loginAccount" | "signup" | "signupCreated">;
	emitLifecycleEmailSent: EmitLifecycleEmailSent;
	resolveSignupClient: ResolveSignupClient;
	signUnsubscribeToken: (userId: UserId) => string;
	findUserById: FindUserById;
}

export function initAuthRoutes(deps: AuthDependencies): Router {
	const router = express.Router();

	const validateSignup = initValidateSignup({ findUserByEmail: deps.findUserByEmail });

	const signInWithPassword = initSignInWithPassword({
		consumeRateLimit: deps.consumeRateLimit,
		loginAccountRule: deps.rateLimitRules.loginAccount,
		verifyCredentials: deps.verifyCredentials,
		createSession: deps.createSession,
	});

	const sendWelcomeEmail = initSendWelcomeEmail({
		sendEmail: deps.sendEmail,
		baseUrl: deps.baseUrl,
		staticBaseUrl: deps.staticBaseUrl,
		logError: deps.logError,
		emitLifecycleEmailSent: deps.emitLifecycleEmailSent,
		now: deps.now,
		signUnsubscribeToken: deps.signUnsubscribeToken,
	});

	const sendVerificationEmail = (recipient: { userId: UserId; email: string; locale: SupportedLocale }): Promise<void> => withReaderLocale(recipient.locale, () => {
		const { userId, email } = recipient;
		return deps.createVerificationToken({ userId, email })
			.then((token) => {
				const verifyUrl = `${deps.baseUrl}/verify-email?token=${token}`;
				const html = buildVerificationEmailHtml(verifyUrl);
				return deps.sendEmail({
					from: founderSender(),
					to: email,
					subject: tEmails("verificationEmail.subject"),
					html,
				});
			})
			.catch((err) => {
				deps.logError("[Email] Verification email failed", err instanceof Error ? err : new Error(String(err)));
			});
	});

	router.get("/login", async (req: Request, res: Response) => {
		if (req.userId) {
			res.redirect(303, parseReturnUrl(req.query));
			return;
		}
		const returnUrl = extractReturnUrl(req.query);
		// Set only when arriving from the OAuth "use a different account" switch,
		// which always carries a return — so the appended param stays well-formed on
		// the Google button's href (it forces Google's own account chooser).
		const chooseAccount = req.query.prompt === "select_account" && returnUrl !== undefined;
		sendComponent(req, res, Base(LoginPage({ returnUrl, chooseAccount, pendingSaveHost: pendingSaveHostFrom(returnUrl), lastUsedProvider: readLastAuthProvider(req) }), bannerStateFromRequest(req)));
	});

	const loginRateLimit = createRateLimitMiddleware({
		consumeRateLimit: deps.consumeRateLimit,
		bucket: "login",
		rule: deps.rateLimitRules.login,
	});
	router.post("/login", loginRateLimit, async (req: Request, res: Response) => {
		const returnUrl = extractReturnUrl(req.query);
		const pendingSaveHost = pendingSaveHostFrom(returnUrl);
		const parsed = LoginSchema.safeParse(req.body);

		if (!parsed.success) {
			sendComponent(
				req, res,
				Base(LoginPage(
					{
						returnUrl,
						pendingSaveHost,
						lastUsedProvider: readLastAuthProvider(req),
						email: req.body?.email,
						errors: flattenZodErrors(parsed.error.issues),
					},
					{ statusCode: 422 },
				), bannerStateFromRequest(req)),
			);
			return;
		}

		const { email, password } = parsed.data;

		const signIn = await signInWithPassword({ email, password });
		if (!signIn.ok && signIn.reason === "rate-limited") {
			sendRateLimited(res, signIn.retryAfterSeconds);
			return;
		}

		if (!signIn.ok) {
			sendComponent(
				req, res,
				Base(LoginPage(
					{
						returnUrl,
						pendingSaveHost,
						lastUsedProvider: readLastAuthProvider(req),
						email,
						errors: [{ message: tAuth("login.invalidCredentials") }],
					},
					{ statusCode: 422 },
				), bannerStateFromRequest(req)),
			);
			return;
		}

		sessionCookie.set({ res, value: signIn.sessionId, secure: deps.secureCookies });
		res.set("Clear-Site-Data", '"storage"');
		res.redirect(303, parseReturnUrl(req.query));
	});

	router.get("/signup", async (req: Request, res: Response) => {
		if (req.userId) {
			res.redirect(303, parseReturnUrl(req.query));
			return;
		}
		const returnUrl = extractReturnUrl(req.query);
		const parsed = SignupQuerySchema.safeParse(req.query);
		const email = parsed.success ? parsed.data.email : undefined;
		sendComponent(req, res, Base(SignupPage({ returnUrl, pendingSaveHost: pendingSaveHostFrom(returnUrl), lastUsedProvider: readLastAuthProvider(req), loadedAt: deps.now().getTime(), email }), bannerStateFromRequest(req)));
	});

	const signupRateLimit = createRateLimitMiddleware({
		consumeRateLimit: deps.consumeRateLimit,
		bucket: "signup",
		rule: deps.rateLimitRules.signup,
	});
	const claimSignupAllowance = initClaimSignupAllowance({
		consumeRateLimit: deps.consumeRateLimit,
		rule: deps.rateLimitRules.signupCreated,
	});
	router.post("/signup", signupRateLimit, async (req: Request, res: Response) => {
		const returnUrl = extractReturnUrl(req.query);
		const pendingSaveHost = pendingSaveHostFrom(returnUrl);
		const body = (req.body ?? {}) as Record<string, unknown>;

		const logSignupAttempt = (outcome: SignupOutcome) =>
			deps.recordAnalyticsEvent(
				req,
				buildSignupAttemptedEvent({ now: deps.now, salt: deps.salt }, { req, outcome }),
			);

		const renderFailure = async ({ email, errors, statusCode = 422 }: { email: string | undefined; errors: ComponentError[]; statusCode?: number }) => {
			sendComponent(
				req, res,
				Base(SignupPage(
					{
						returnUrl,
						pendingSaveHost,
						lastUsedProvider: readLastAuthProvider(req),
						loadedAt: deps.now().getTime(),
						email,
						errors,
					},
					{ statusCode },
				), bannerStateFromRequest(req)),
			);
		};

		const signInExistingAccount = async (credentials: { email: string; password: string }) => {
			const signIn = await signInWithPassword(credentials);
			if (!signIn.ok) {
				if (signIn.reason === "rate-limited") {
					sendRateLimited(res, signIn.retryAfterSeconds);
					return;
				}
				logSignupAttempt(SIGNUP_OUTCOMES.duplicateEmail);
				await renderFailure({
					email: credentials.email,
					errors: [{ message: tAuth("signup.emailTaken") }],
				});
				return;
			}
			sessionCookie.set({ res, value: signIn.sessionId, secure: deps.secureCookies });
			res.set("Clear-Site-Data", '"storage"');
			logSignupAttempt(SIGNUP_OUTCOMES.signedIn);
			res.redirect(303, parseReturnUrl(req.query));
		};

		const result = await validateSignup({ body, nowMs: deps.now().getTime() });

		if (!result.ok) {
			switch (result.kind) {
				case "bot-rejected":
					deps.botDefenseLogger.info(createBotDefenseEvent({
						trip: { reason: result.reason, timeToSubmitMs: result.timeToSubmitMs },
						ip: viewerOf(req).ip,
						userAgent: req.get("user-agent"),
						body,
						now: deps.now(),
					}));
					if (result.reason === "submit_too_fast") {
						logSignupAttempt(SIGNUP_OUTCOMES.tooFast);
						await renderFailure({
							email: typeof body.email === "string" ? body.email : undefined,
							errors: [{ message: tAuth("signup.tooFast") }],
						});
						break;
					}
					suppressClickCount(res);
					res.redirect(303, "/?signup=pending");
					break;
				case "field-errors":
					logSignupAttempt(
						result.errors.some((e) => e.message === disposableEmailMessage())
							? SIGNUP_OUTCOMES.disposableEmail
							: SIGNUP_OUTCOMES.invalidInput,
					);
					await renderFailure({ email: result.email, errors: result.errors });
					break;
				case "duplicate-email":
					await signInExistingAccount({ email: result.email, password: result.password });
					break;
			}
			return;
		}

		const { email, password } = result;
		const allowance = await claimSignupAllowance(req);
		if (!allowance.allowed) {
			res.set("Retry-After", String(allowance.retryAfterSeconds));
			logSignupAttempt(SIGNUP_OUTCOMES.allowanceSpent);
			await renderFailure({
				email,
				errors: [{ message: signupAllowanceSpentMessage({ limit: deps.rateLimitRules.signupCreated.limit }) }],
				statusCode: 429,
			});
			return;
		}
		const passwordHash = await deps.hashPassword(password);
		/* Read once, then persisted on the user row (durable) AND emitted on the
		 * user_created conversion event (30-day retention). */
		const attribution = readClickAttribution(req);
		const oauthClientId = oauthClientIdFrom(returnUrl);
		const signupOAuthClientId = oauthClientId ?? null;

		const created = await deps.createUserWithPasswordHash({ email, passwordHash, attribution, signupOAuthClientId, locale: readerLocaleCookie.read(req) });
		if (!created.ok) {
			await signInExistingAccount({ email, password });
			return;
		}

		await startTrial({
			mode: "signup",
			userId: created.userId,
			trialEndsAt: trialEndsAtFromNow(deps.now()),
			now: deps.now(),
			upsertTrialing: deps.subscriptionProviders.upsertTrialing,
			trialScheduler: deps.trialScheduler,
			logError: deps.logError,
		});

		const sessionId = await deps.createSession({ userId: created.userId, emailVerified: false });
		sessionCookie.set({ res, value: sessionId, secure: deps.secureCookies });
		res.set("Clear-Site-Data", '"storage"');
		await sendVerificationEmail({ userId: created.userId, email, locale: currentReaderLocale() });
		logSignupAttempt(SIGNUP_OUTCOMES.created);
		deps.recordConversionEvent(
			req,
			buildUserCreatedEvent(
				{ now: deps.now },
				{
					userId: created.userId,
					email,
					method: "email",
					tier: "trial",
					attribution,
					homepageVariant: readHomepageVariantSlug(req),
					visitorId: req.visitorId,
					pendingSaveId: consumePendingSaveId({ req, res }),
					oauthClientId,
				},
			),
		);
		res.redirect(303, parseReturnUrl({ return: returnUrl }));
	});

	async function unpaidCheckoutMessage(userId: UserId | undefined): Promise<string> {
		const row = userId === undefined ? undefined : await deps.findSubscriptionByUserId(userId);
		const trialEndsAt = row?.status === "trialing" ? row.trialEndsAt : undefined;
		if (trialEndsAt === undefined || Date.parse(trialEndsAt) <= deps.now().getTime()) {
			return tAuth("checkoutReturn.notPaid.noTrial");
		}
		return tAuth("checkoutReturn.notPaid.trial", { trialEnd: toAbsoluteDate({ iso: trialEndsAt, locale: currentReaderLocale() }).label });
	}

	router.get("/auth/checkout/success", async (req: Request, res: Response) => {
		const renderFailure = async (params: {
			statusCode: number;
			message: string;
			reason: CheckoutReturnFailureReason;
			checkoutSessionId?: CheckoutSessionId;
		}) => {
			deps.recordSubscriptionEvent(
				req,
				buildCheckoutReturnFailedEvent(
					{ now: deps.now },
					{
						reason: params.reason,
						userId: req.userId,
						checkoutSessionId: params.checkoutSessionId,
					},
				),
			);
			sendComponent(
				req, res,
				Base(SignupPage({ lastUsedProvider: readLastAuthProvider(req), loadedAt: deps.now().getTime(), errors: [{ message: params.message }] }, { statusCode: params.statusCode }), bannerStateFromRequest(req)),
			);
		};

		const parsedQuery = CheckoutSuccessQuerySchema.safeParse(req.query);
		if (!parsedQuery.success) {
			await renderFailure({
				statusCode: 400,
				message: tAuth("checkoutReturn.missingSession"),
				reason: CHECKOUT_RETURN_FAILURE_REASONS.invalidQuery,
			});
			return;
		}

		const checkoutSessionId = CheckoutSessionIdSchema.parse(parsedQuery.data.session_id);
		const session = await deps.retrieveCheckoutSession(checkoutSessionId);

		if (!session.ok) {
			await renderFailure({
				statusCode: 404,
				message: tAuth("checkoutReturn.sessionNotFound"),
				reason: CHECKOUT_RETURN_FAILURE_REASONS.sessionNotFound,
				checkoutSessionId,
			});
			return;
		}

		if (!session.paid || session.status !== "complete") {
			await renderFailure({
				statusCode: 402,
				message: await unpaidCheckoutMessage(req.userId),
				reason: CHECKOUT_RETURN_FAILURE_REASONS.notPaid,
				checkoutSessionId,
			});
			return;
		}

		const { subscriptionId, customerId, amountTotal } = session;
		assert(subscriptionId, "Stripe checkout session must carry a subscriptionId for a paid signup");
		assert(customerId, "Stripe checkout session must carry a customerId for a paid signup");

		const activateCheckout = initActivateCheckout({
			findPendingSignup: deps.findPendingSignup,
			findSubscriptionByUserId: deps.findSubscriptionByUserId,
			claimPendingSignup: deps.claimPendingSignup,
			upsertActive: deps.subscriptionProviders.upsertActive,
			recordCheckoutCompleted: (completion) =>
				deps.recordSubscriptionEvent(req, buildCheckoutCompletedEvent({ now: deps.now }, completion)),
			deleteTrialEndSchedule: deps.trialScheduler.deleteTrialEndSchedule,
			deleteTrialReminderSchedule: deps.trialScheduler.deleteTrialReminderSchedule,
			deleteDeferredCancellationSchedule: deps.trialScheduler.deleteDeferredCancellationSchedule,
			createChargeReminderSchedule: deps.trialScheduler.createChargeReminderSchedule,
			logError: deps.logError,
			now: deps.now,
		});
		const activation = await activateCheckout({
			checkoutSessionId,
			subscriptionId,
			customerId,
			amountTotal,
			activatedBy: "redirect",
		}).catch((err: unknown) => {
			deps.logError("[checkout/success] paid checkout could not be applied", err instanceof Error ? err : new Error(String(err)));
			return { outcome: "failed" } as const;
		});
		if (activation.outcome === "failed" || activation.outcome === "not-found") {
			await renderFailure({
				statusCode: activation.outcome === "failed" ? 500 : 409,
				message: tAuth("checkoutReturn.paidNotApplied"),
				reason:
					activation.outcome === "failed"
						? CHECKOUT_RETURN_FAILURE_REASONS.activationFailed
						: CHECKOUT_RETURN_FAILURE_REASONS.replayed,
				checkoutSessionId,
			});
			return;
		}
		res.redirect(303, parseReturnUrl({ return: activation.returnUrl }));
	});

	router.get("/verify-email", async (req: Request, res: Response) => {
		const parsed = TokenQuerySchema.safeParse(req.query);
		const token = parsed.success ? (parsed.data.token ?? "") : "";

		if (!token) {
			sendComponent(
				req, res,
				Base(VerifyEmailPage({
					success: false,
					error: tAuth("verifyEmail.failed.noToken"),
				}), await deps.buildBannerState(req)),
			);
			return;
		}

		const verifyResult = await deps.verifyEmailToken(VerificationTokenSchema.parse(token));

		if (!verifyResult.ok) {
			sendComponent(
				req, res,
				Base(VerifyEmailPage({
					success: false,
					error: tAuth("verifyEmail.failed.invalidLink"),
				}), await deps.buildBannerState(req)),
			);
			return;
		}

		await deps.markEmailVerified(verifyResult.email);
		const subscription = await deps.findSubscriptionByUserId(verifyResult.userId);
		let accountLocale: SupportedLocale | undefined;
		const signupClient = await signupClientOrOther({
			resolve: async () => {
				const user = await deps.findUserById(verifyResult.userId);
				assert(user, "a verified token always names an existing user");
				accountLocale = user.locale;
				return deps.resolveSignupClient(user.signupOAuthClientId);
			},
			logError: deps.logError,
		});
		const locale = emailLocaleOf({ locale: accountLocale, systemLocale: currentReaderLocale() });
		if (subscription?.status === "trialing") {
			assert(subscription.trialEndsAt, "a trialing subscription row always carries trialEndsAt");
			await sendWelcomeEmail({ email: verifyResult.email, userId: verifyResult.userId, signupClient, tier: "trial", trialEndsAt: subscription.trialEndsAt, locale });
		} else {
			await sendWelcomeEmail({ email: verifyResult.email, userId: verifyResult.userId, signupClient, tier: "free", locale });
		}

		const sessionId = req.cookies?.[SESSION_COOKIE_NAME];
		if (sessionId) {
			await deps.markSessionEmailVerified(sessionId);
		}

		sendComponent(req, res, Base(VerifyEmailPage({ success: true }), await deps.buildBannerState(req)));
	});

	/** Mints a browser session cookie from a valid OAuth bearer token so a native
	 * client's in-app webview can reach cookie-authenticated pages — the reader at
	 * /queue/:id/view and its htmx poll/mutation XHRs resolve ownership from the
	 * hutch_sid session, never from a bearer. Grants no new privilege (the bearer
	 * already authorizes the full API) and is CSRF-safe because browsers never
	 * auto-attach bearer tokens. The auth router is not behind dualAuth, so the
	 * endpoint validates the bearer itself; 204 with no redirect keeps it free of
	 * an open-redirect surface and reusable for any future authenticated webview. */
	router.post("/auth/session", async (req: Request, res: Response) => {
		const validated = await requireValidBearer({ req, res, validateAccessToken: deps.validateAccessToken });
		if (!validated) return;
		const binding = getBuiltInClient(validated.oauthClientId) ? validated.oauthGrantId : undefined;
		if (req.userId === validated.userId) {
			const presentedSessionId = req.cookies?.[SESSION_COOKIE_NAME];
			assert(presentedSessionId, "a resolved req.userId must come from a session cookie");
			const outcome = await deps.renewSession({ sessionId: presentedSessionId, oauthGrantId: binding });
			if (outcome === "renewed") {
				sessionCookie.set({ res, value: presentedSessionId, secure: deps.secureCookies });
				res.status(204).end();
				return;
			}
		}
		const sessionId = await deps.createSession({
			userId: validated.userId,
			emailVerified: validated.emailVerified,
			oauthGrantId: binding,
		});
		sessionCookie.set({ res, value: sessionId, secure: deps.secureCookies });
		res.status(204).end();
	});

	router.post("/logout", async (req: Request, res: Response) => {
		const sessionId = req.cookies?.[SESSION_COOKIE_NAME];
		if (sessionId) {
			await deps.destroySession(sessionId);
		}
		res.clearCookie(SESSION_COOKIE_NAME, { path: "/" });
		res.clearCookie(LAST_VIEW_COOKIE_NAME, { path: "/" });
		res.set("Clear-Site-Data", '"storage"');
		res.redirect(303, "/");
	});

	return router;
}
