import { randomBytes } from "node:crypto";
import type { Request, Response, Router } from "express";
import express from "express";
import { z } from "zod";
import { currentReaderLocale, readerTranslator } from "@packages/translations/reader-locale";
import { readerLocaleCookie } from "@packages/web-shell/reader-locale-negotiation";
import { hutchAuth } from "@packages/translations/hutch-auth";
import { type UserId, UserIdSchema } from "@packages/domain/user";
import type {
	CreateAppleUser,
	CreateSession,
	FindUserByEmail,
	MarkEmailVerified,
	SaveAppleRefreshToken,
} from "@packages/provider-contracts/auth";
import type { SendEmail } from "@packages/provider-contracts/email";
import type { ExchangeAppleCode } from "@packages/provider-contracts/apple-auth";
import type { UpsertTrialingSubscription } from "@packages/provider-contracts/subscription-providers";
import {
	type TrialSchedulerPort,
	startTrial,
	trialEndsAtFromNow,
} from "../../domain/trial/start-trial";
import { initSendWelcomeEmail } from "./send-welcome-email";
import { type ResolveSignupClient, signupClientOrOther } from "./signup-client";
import type { EmitLifecycleEmailSent } from "../../observability/lifecycle-email-events";

import { extractReturnUrl, parseReturnUrl } from "./parse-return-url";
import { oauthClientIdFrom } from "./oauth-client-id";
import { defineCookie } from "@packages/web-analytics";
import type { RecordAudienceEvent } from "@packages/web-analytics";
import { oauthCallbackResponses } from "./oauth-callback-responses";
import { ClickAttributionSchema, readClickAttribution } from "@packages/web-analytics";
import { PENDING_SAVE_COOKIE_NAME, readPendingSaveId } from "../pending-save";
import type { ConversionEvent } from "@packages/provider-contracts/auth";
import { buildUserCreatedEvent } from "../../conversions";
import { readHomepageVariantSlug } from "../experiments/homepage-assignment";
import { signState, verifyState } from "./oauth-state";
import type { Logger, LogError } from "@packages/logger";
import type { RateLimitRule } from "@packages/domain/rate-limit";
import type { ConsumeRateLimit } from "@packages/provider-contracts/rate-limit";
import { initClaimSignupAllowance } from "./signup-allowance";

const { t } = readerTranslator(hutchAuth);

const CallbackBodySchema = z.object({
	code: z.string().min(1),
	state: z.string().min(1),
});

const CancelBodySchema = z.object({
	error: z.literal("user_cancelled_authorize"),
});

const StatePayloadSchema = z.object({
	nonce: z.string(),
	returnUrl: z.string().optional(),
	createdAt: z.number(),
	attribution: ClickAttributionSchema.optional(),
	visitorId: z.string().optional(),
	homepageVariant: z.string().optional(),
	pendingSaveId: z.string().optional(),
});

const STATE_COOKIE = "hutch_astate";
const STATE_TTL_MS = 5 * 60 * 1000;
// The state cookie must survive the cross-site form_post callback, where a
// SameSite=Lax cookie would not be sent — so it is SameSite=None (implying
// Secure). Clearing it later uses the matching sameSite/secure attributes.
const appleStateCookie = defineCookie({ name: STATE_COOKIE, maxAgeMs: STATE_TTL_MS, sameSite: "none", httpOnly: true, schema: z.string() });

interface AppleAuthDependencies {
	appleClientId: string;
	stateSigningSecret: string;
	appOrigin: string;
	baseUrl: string;
	staticBaseUrl: string;
	secureCookies: boolean;
	createSession: CreateSession;
	createAppleUser: CreateAppleUser;
	saveAppleRefreshToken: SaveAppleRefreshToken;
	findUserByEmail: FindUserByEmail;
	markEmailVerified: MarkEmailVerified;
	exchangeAppleCode: ExchangeAppleCode;
	upsertTrialing: UpsertTrialingSubscription;
	trialScheduler: TrialSchedulerPort;
	sendEmail: SendEmail;
	logError: LogError;
	now: () => Date;
	recordConversionEvent: RecordAudienceEvent<ConversionEvent>;
	emitLifecycleEmailSent: EmitLifecycleEmailSent;
	resolveSignupClient: ResolveSignupClient;
	signUnsubscribeToken: (userId: UserId) => string;
	consumeRateLimit: ConsumeRateLimit;
	signupCreatedRule: RateLimitRule;
	logger: Logger;
}

export const initAppleAuthRoutes = (deps: AppleAuthDependencies): Router => {
	const router = express.Router();
	const redirectUri = `${deps.appOrigin}/auth/apple/callback`;
	const claimSignupAllowance = initClaimSignupAllowance({
		consumeRateLimit: deps.consumeRateLimit,
		rule: deps.signupCreatedRule,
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

	router.get("/auth/apple", (req: Request, res: Response) => {
		const returnUrl = extractReturnUrl(req.query);
		const nonce = randomBytes(16).toString("hex");
		const createdAt = Date.now();
		/* Read (not consume) — an abandoned flow must leave the pending save
		 * intact for a later signup. */
		const attribution = readClickAttribution(req);
		const visitorId = req.visitorId;
		const homepageVariant = readHomepageVariantSlug(req);
		const pendingSaveId = readPendingSaveId(req);
		const signedState = signState({
			payload: JSON.stringify({
				nonce,
				returnUrl,
				createdAt,
				...(attribution ? { attribution } : {}),
				...(visitorId ? { visitorId } : {}),
				...(homepageVariant ? { homepageVariant } : {}),
				...(pendingSaveId ? { pendingSaveId } : {}),
			}),
			secret: deps.stateSigningSecret,
		});

		appleStateCookie.set({ res, value: signedState, secure: deps.secureCookies });

		const params = new URLSearchParams({
			client_id: deps.appleClientId,
			redirect_uri: redirectUri,
			response_type: "code",
			scope: "email",
			response_mode: "form_post",
			state: signedState,
		});

		res.redirect(303, `https://appleid.apple.com/auth/authorize?${params.toString()}`);
	});

	router.post("/auth/apple/callback", async (req: Request, res: Response) => {
		res.clearCookie(STATE_COOKIE, { path: "/", sameSite: "none", secure: deps.secureCookies });

		/* User backed out of Apple's consent screen. Under form_post this posts
		 * error=user_cancelled_authorize (with state, no code) straight to us, so
		 * return quietly to /login — a deliberate cancel is not an error and a 400
		 * would only pollute monitoring. */
		if (CancelBodySchema.safeParse(req.body).success) {
			res.locals.authDiagnosticReason = "user_cancelled";
			res.redirect(303, "/login");
			return;
		}

		const parsedBody = CallbackBodySchema.safeParse(req.body);
		const stateCookie = req.cookies?.[STATE_COOKIE];

		const { renderError, renderAllowanceSpent, signIn } = oauthCallbackResponses({ req, res, provider: "apple", deps });

		if (!parsedBody.success || !stateCookie || parsedBody.data.state !== stateCookie) {
			renderError({ message: t("oauthCallback.signInFailed", { provider: "Apple" }), reason: "callback_invalid" });
			return;
		}
		const { code, state: stateParam } = parsedBody.data;

		const payload = verifyState({ signed: stateParam, secret: deps.stateSigningSecret });
		if (!payload) {
			renderError({ message: t("oauthCallback.signInFailed", { provider: "Apple" }), reason: "callback_invalid" });
			return;
		}

		const stateData = StatePayloadSchema.parse(JSON.parse(payload));
		if (Date.now() - stateData.createdAt > STATE_TTL_MS) {
			renderError({ message: t("oauthCallback.signInExpired", { provider: "Apple" }), reason: "expired" });
			return;
		}

		let tokenResult: Awaited<ReturnType<ExchangeAppleCode>>;
		try {
			tokenResult = await deps.exchangeAppleCode(code);
		} catch (error) {
			deps.logError("[Apple Auth] Token exchange failed", error instanceof Error ? error : new Error(String(error)));
			renderError({ message: t("oauthCallback.signInFailed", { provider: "Apple" }) });
			return;
		}

		if (!tokenResult.emailVerified) {
			renderError({ message: t("oauthCallback.emailNotVerified", { provider: "Apple" }) });
			return;
		}

		const existing = await deps.findUserByEmail(tokenResult.email);
		if (existing) {
			/* Every code exchange mints a fresh grant, and a returning user may
			 * predate token persistence — store it on login too, or account
			 * deletion could not revoke their Sign in with Apple grant. */
			await deps.saveAppleRefreshToken({
				email: tokenResult.email,
				appleRefreshToken: tokenResult.appleRefreshToken,
			});
			if (!existing.emailVerified) {
				await deps.markEmailVerified(tokenResult.email);
			}
			const sessionId = await deps.createSession({ userId: existing.userId, emailVerified: true });
			signIn(sessionId);
			res.redirect(303, parseReturnUrl({ return: stateData.returnUrl }));
			return;
		}

		const newUserId = UserIdSchema.parse(randomBytes(16).toString("hex"));
		const safeReturnUrl = extractReturnUrl({ return: stateData.returnUrl });
		const oauthClientId = oauthClientIdFrom(safeReturnUrl);
		const signupOAuthClientId = oauthClientId ?? null;
		const welcomeSignupClient = () =>
			signupClientOrOther({
				resolve: () => deps.resolveSignupClient(signupOAuthClientId),
				logError: deps.logError,
			});

		/* Tunneled from GET /auth/apple — the cross-site callback carries none of
		 * the cookies these came from, so reading them off `req` here would record
		 * an orphan visitor id and lose attribution on every real Apple signup. */
		const attribution = stateData.attribution;
		const conversionContext = {
			attribution,
			visitorId: stateData.visitorId,
			homepageVariant: stateData.homepageVariant,
			pendingSaveId: stateData.pendingSaveId,
			oauthClientId,
		};
		/* hutch_psid is same-site so it is not sent on this cross-site POST, but
		 * the response Set-Cookie still applies to readplace.com — clear it so the
		 * consumed save cannot re-attach to a later signup. */
		const clearPendingSave = () => res.clearCookie(PENDING_SAVE_COOKIE_NAME, { path: "/" });

		const allowance = await claimSignupAllowance(req);
		if (!allowance.allowed) {
			renderAllowanceSpent({ returnUrl: safeReturnUrl, retryAfterSeconds: allowance.retryAfterSeconds });
			return;
		}
		const created = await deps.createAppleUser({
			email: tokenResult.email,
			userId: newUserId,
			appleRefreshToken: tokenResult.appleRefreshToken,
			attribution,
			signupOAuthClientId,
			locale: readerLocaleCookie.read(req),
		});
		if (!created.ok) {
			const lookup = await deps.findUserByEmail(tokenResult.email);
			if (lookup) {
				await deps.saveAppleRefreshToken({
					email: tokenResult.email,
					appleRefreshToken: tokenResult.appleRefreshToken,
				});
				if (!lookup.emailVerified) {
					await deps.markEmailVerified(tokenResult.email);
				}
				const sessionIdRace = await deps.createSession({ userId: lookup.userId, emailVerified: true });
				signIn(sessionIdRace);
				res.redirect(303, parseReturnUrl({ return: safeReturnUrl }));
				return;
			}
			renderError({ message: t("oauthCallback.accountCreationFailed") });
			return;
		}

		const trialEndsAt = trialEndsAtFromNow(deps.now());
		await startTrial({
			mode: "signup",
			userId: created.userId,
			trialEndsAt,
			now: deps.now(),
			upsertTrialing: deps.upsertTrialing,
			trialScheduler: deps.trialScheduler,
			logError: deps.logError,
		});

		const sessionId = await deps.createSession({ userId: created.userId, emailVerified: true });
		signIn(sessionId);
		clearPendingSave();
		await sendWelcomeEmail({ email: tokenResult.email, userId: created.userId, signupClient: await welcomeSignupClient(), tier: "trial", trialEndsAt, locale: currentReaderLocale() });
		deps.recordConversionEvent(
			req,
			buildUserCreatedEvent(
				{ now: deps.now },
				{
					userId: created.userId,
					email: tokenResult.email,
					method: "apple",
					tier: "trial",
					...conversionContext,
				},
			),
		);
		res.redirect(303, parseReturnUrl({ return: safeReturnUrl }));
	});

	return router;
};
