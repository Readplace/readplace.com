import { READPLACE_SENDER, REPLY_TO } from "../email-senders";
import type {
	Handler,
	SQSBatchResponse,
	SQSEvent,
} from "aws-lambda";
import type { UserId } from "@packages/domain/user";
import { initSqsRecordHandler } from "@packages/infra-components/runtime";
import { SendTrialFeedbackEmailCommand, type SendTrialFeedbackEmailDetail } from "@packages/infra-components";
import type { Logger } from "@packages/logger";
import type { FindUserContactByUserId } from "@packages/provider-contracts/auth";
import type { FindArticlesByUser } from "@packages/provider-contracts/article-store";
import {
	EmailKeyReusedError,
	type EmailMessage,
	type SendEmail,
} from "@packages/provider-contracts/email";
import type { FindOpenInvoiceFailure } from "@packages/provider-contracts/subscription-billing";
import type {
	ClaimTrialNudge,
	ReleaseTrialNudge,
	FindSubscriptionByUserId,
	MarkAutomationSavesHeldEmailSent,
	MarkPaymentFailedEmailSent,
	MarkTrialFeedbackEmailSent,
	MarkTrialReminderEmailSent,
} from "@packages/provider-contracts/subscription-providers";
import { isAddedByReadplace } from "../domain/engagement/intentional-save";
import { readSaves } from "./send-trial-nudge";
import { sendTrialDay3Email } from "./send-trial-day3-email";
import { sendTrialDay7Email } from "./send-trial-day7-email";
import { hasPaidFeatures, resolveEffectiveAccess } from "@packages/subscription-access";
import {
	CUSTOM_EMAILS_PATH,
	buildInboxHighlightUrl,
} from "@packages/domain/inbox";
import {
	TRIAL_FEEDBACK_UTM_SOURCE,
	TrialFeedbackEmail,
} from "../web/auth/trial-feedback-email";
import {
	TrialReminderEmail,
	trialReminderEmailSubject,
} from "../web/auth/trial-reminder-email";
import { ChargeReminderEmail } from "../web/auth/charge-reminder-email";
import {
	PaymentFailedEmail,
	paymentFailedEmailSubject,
} from "../web/auth/payment-failed-email";
import {
	AutomationSavesHeldEmail,
	automationSavesHeldEmailSubject,
} from "../web/auth/automation-saves-held-email";
import { emailLocaleOf } from "@packages/translations/locale";
import { trialDayOf } from "../domain/trial/trial-day";
import type { LoadNextCharge } from "../domain/subscription/next-charge";
import type { EmitLifecycleEmailSent } from "../observability/lifecycle-email-events";
import { emailTrackedUrl } from "@packages/web-analytics";

const EMAIL_BCC = "readplace+trial_feedback@readplace.com";
const REMINDER_EMAIL_BCC = "readplace+trial_reminder@readplace.com";
const CHARGE_REMINDER_EMAIL_BCC = "readplace+charge_reminder@readplace.com";
const PAYMENT_FAILED_EMAIL_BCC = "readplace+payment_failed@readplace.com";
const AUTOMATION_SAVES_HELD_EMAIL_BCC = "readplace+automation_saves_held@readplace.com";

export interface SendTrialFeedbackEmailDeps {
	findSubscriptionByUserId: FindSubscriptionByUserId;
	findArticlesByUser: FindArticlesByUser;
	markTrialFeedbackEmailSent: MarkTrialFeedbackEmailSent;
	markTrialReminderEmailSent: MarkTrialReminderEmailSent;
	markAutomationSavesHeldEmailSent: MarkAutomationSavesHeldEmailSent;
	markPaymentFailedEmailSent: MarkPaymentFailedEmailSent;
	findOpenInvoiceFailure: FindOpenInvoiceFailure;
	claimTrialNudge: ClaimTrialNudge;
	releaseTrialNudge: ReleaseTrialNudge;
	loadNextCharge: LoadNextCharge;
	findUserContactByUserId: FindUserContactByUserId;
	signUnsubscribeToken: (userId: UserId) => string;
	sendEmail: SendEmail;
	founderAvatarUrl: string;
	appOrigin: string;
	now: () => Date;
	logger: Logger;
	emitLifecycleEmailSent: EmitLifecycleEmailSent;
}

function dispatchKind(
	input: { detail: SendTrialFeedbackEmailDetail; messageId: string },
	deps: SendTrialFeedbackEmailDeps,
): Promise<void> {
	const { detail, messageId } = input;
	const { userId } = detail;
	switch (detail.kind) {
		case undefined:
		case "feedback":
			return processCommand(userId, deps);
		case "reminder":
			return processReminder(userId, deps);
		case "charge_reminder":
			return processChargeReminder(userId, detail.chargeAt, deps);
		case "payment_failed":
			return processPaymentFailed(userId, deps);
		case "automation_saves_held":
			return processAutomationSavesHeld(
				userId,
				{ receivedAtMessageId: detail.receivedAtMessageId, inboxAddress: detail.inboxAddress },
				deps,
			);
		case "trial_day3":
			return sendTrialDay3Email({ userId, messageId }, deps);
		case "trial_day7":
			return sendTrialDay7Email({ userId, messageId }, deps);
	}
}

export function initSendTrialFeedbackEmailHandler(
	deps: SendTrialFeedbackEmailDeps,
): Handler<SQSEvent, SQSBatchResponse> {
	return initSqsRecordHandler({
		definition: SendTrialFeedbackEmailCommand,
		logger: deps.logger,
		failure: { message: "[send-trial-feedback-email] record failed" },
		malformed: { policy: "retry" },
		handle: (detail, record) => dispatchKind({ detail, messageId: record.messageId }, deps),
	});
}

async function sendUnlessKeyReused(
	message: EmailMessage,
	deps: SendTrialFeedbackEmailDeps,
): Promise<void> {
	try {
		await deps.sendEmail(message);
	} catch (error) {
		if (!(error instanceof EmailKeyReusedError)) throw error;
		deps.logger.warn(
			"[send-trial-feedback-email] idempotency key already used with another payload — counted as sent",
			{ idempotencyKey: message.idempotencyKey },
		);
	}
}

async function countReadersOwnSaves(
	userId: UserId,
	deps: { findArticlesByUser: FindArticlesByUser },
): Promise<number> {
	const saves = await readSaves({ userId, order: "desc", keepReading: () => true }, deps);
	return saves.filter((save) => !isAddedByReadplace(save)).length;
}

async function processCommand(
	userId: UserId,
	deps: SendTrialFeedbackEmailDeps,
): Promise<void> {
	const row = await deps.findSubscriptionByUserId(userId);
	if (!row) {
		deps.logger.info(
			"[send-trial-feedback-email] no subscription row — noop",
			{ userId },
		);
		return;
	}
	if (row.status !== "cancelled") {
		deps.logger.info(
			"[send-trial-feedback-email] user reactivated during delay window — noop",
			{ userId, status: row.status },
		);
		return;
	}
	if (row.trialFeedbackEmailSentAt) {
		deps.logger.info(
			"[send-trial-feedback-email] already sent — noop",
			{ userId, sentAt: row.trialFeedbackEmailSentAt },
		);
		return;
	}

	if (row.founderNoteSentAt) {
		deps.logger.info(
			"[send-trial-feedback-email] founder already wrote — noop",
			{ userId, founderNoteSentAt: row.founderNoteSentAt },
		);
		return;
	}

	const contact = await deps.findUserContactByUserId(userId);
	if (!contact) {
		deps.logger.info(
			"[send-trial-feedback-email] no email on file — noop",
			{ userId },
		);
		return;
	}
	if (contact.queueDigestOptOutAt !== undefined) {
		deps.logger.info(
			"[send-trial-feedback-email] reader opted out of check-in emails — noop",
			{ userId, optedOutAt: contact.queueDigestOptOutAt },
		);
		return;
	}

	const savedArticlesCount = await countReadersOwnSaves(userId, deps);

	const component = TrialFeedbackEmail({
		locale: emailLocaleOf(contact),
		founderAvatarUrl: deps.founderAvatarUrl,
		savedArticlesCount,
		appOrigin: deps.appOrigin,
		unsubscribeToken: deps.signUnsubscribeToken(userId),
	});

	await sendUnlessKeyReused(
		{
			from: READPLACE_SENDER,
			to: contact.email,
			bcc: EMAIL_BCC,
			replyTo: REPLY_TO,
			subject: component.subject,
			html: component.to("text/html"),
			text: component.to("text/plain"),
			headers: component.headers,
			idempotencyKey: `trial-feedback/${userId}`,
		},
		deps,
	);

	deps.emitLifecycleEmailSent({
		userId,
		kind: "trial-feedback",
		trialDay: null,
		utmSource: TRIAL_FEEDBACK_UTM_SOURCE,
		delivery: "automated",
	});

	const sentAt = deps.now().toISOString();
	await deps.markTrialFeedbackEmailSent({ userId, sentAt });
	deps.logger.info("[send-trial-feedback-email] sent", {
		userId,
		savedArticlesCount,
		sentAt,
	});
}

function trackedUrl(input: { appOrigin: string; path: string; content: string }): string {
	return emailTrackedUrl({
		url: new URL(input.path, input.appOrigin),
		source: "automation-saves-held",
		campaign: "lapsed-inbox-save",
		content: input.content,
	});
}

async function processAutomationSavesHeld(
	userId: UserId,
	arrival: { receivedAtMessageId: string | undefined; inboxAddress: string | undefined },
	deps: SendTrialFeedbackEmailDeps,
): Promise<void> {
	const row = await deps.findSubscriptionByUserId(userId);
	if (hasPaidFeatures(resolveEffectiveAccess(row, deps.now()))) {
		deps.logger.info(
			"[send-trial-feedback-email] automation-saves-held: reader has paid features again — noop",
			{ userId, status: row?.status },
		);
		return;
	}
	if (row?.automationSavesHeldEmailSentAt) {
		deps.logger.info(
			"[send-trial-feedback-email] automation-saves-held: already sent — noop",
			{ userId, sentAt: row.automationSavesHeldEmailSentAt },
		);
		return;
	}

	const contact = await deps.findUserContactByUserId(userId);
	if (!contact) {
		deps.logger.info(
			"[send-trial-feedback-email] automation-saves-held: no email on file — noop",
			{ userId },
		);
		return;
	}
	const email = contact.email;
	const locale = emailLocaleOf(contact);

	const sentAt = deps.now().toISOString();
	const claim = await deps.markAutomationSavesHeldEmailSent({ userId, sentAt });
	if (claim === "already-sent") {
		deps.logger.info(
			"[send-trial-feedback-email] automation-saves-held: another delivery sent it — noop",
			{ userId },
		);
		return;
	}

	const component = AutomationSavesHeldEmail({
		locale,
		founderAvatarUrl: deps.founderAvatarUrl,
		inboxAddress: arrival.inboxAddress,
		inboxUrl: trackedUrl({
			appOrigin: deps.appOrigin,
			path: buildInboxHighlightUrl({ receivedAtMessageId: arrival.receivedAtMessageId }),
			content: "open-inbox",
		}),
		reactivateUrl: trackedUrl({
			appOrigin: deps.appOrigin,
			path: "/account",
			content: "reactivate",
		}),
		manageAddressesUrl: trackedUrl({
			appOrigin: deps.appOrigin,
			path: CUSTOM_EMAILS_PATH,
			content: "manage-addresses",
		}),
	});

	await deps.sendEmail({
		from: READPLACE_SENDER,
		to: email,
		bcc: AUTOMATION_SAVES_HELD_EMAIL_BCC,
		replyTo: REPLY_TO,
		subject: automationSavesHeldEmailSubject({ locale }),
		html: component.to("text/html"),
		text: component.to("text/plain"),
	});

	deps.logger.info("[send-trial-feedback-email] automation-saves-held sent", {
		userId,
		sentAt,
	});
}

async function processReminder(
	userId: UserId,
	deps: SendTrialFeedbackEmailDeps,
): Promise<void> {
	const row = await deps.findSubscriptionByUserId(userId);
	if (!row) {
		deps.logger.info(
			"[send-trial-feedback-email] reminder: no subscription row — noop",
			{ userId },
		);
		return;
	}
	if (row.status !== "trialing") {
		deps.logger.info(
			"[send-trial-feedback-email] reminder: user no longer trialing — noop",
			{ userId, status: row.status },
		);
		return;
	}
	if (!row.trialEndsAt || Date.parse(row.trialEndsAt) <= deps.now().getTime()) {
		deps.logger.info(
			"[send-trial-feedback-email] reminder: trial already ended — noop",
			{ userId },
		);
		return;
	}
	if (row.trialReminderEmailSentAt) {
		deps.logger.info(
			"[send-trial-feedback-email] reminder: already sent — noop",
			{ userId, sentAt: row.trialReminderEmailSentAt },
		);
		return;
	}
	if (row.payDigestEmailSentAt) {
		deps.logger.info(
			"[send-trial-feedback-email] reminder: pay digest already sent — noop",
			{ userId, sentAt: row.payDigestEmailSentAt },
		);
		return;
	}

	const contact = await deps.findUserContactByUserId(userId);
	if (!contact) {
		deps.logger.info(
			"[send-trial-feedback-email] reminder: no email on file — noop",
			{ userId },
		);
		return;
	}
	const email = contact.email;
	const locale = emailLocaleOf(contact);

	const savedArticlesCount = await countReadersOwnSaves(userId, deps);

	const component = TrialReminderEmail({
		locale,
		founderAvatarUrl: deps.founderAvatarUrl,
		savedArticlesCount,
		ctaUrl: emailTrackedUrl({ url: new URL("/account", deps.appOrigin), source: "trial-reminder", campaign: "trial-preexpiry", content: "subscribe" }),
	});

	await sendUnlessKeyReused(
		{
			from: READPLACE_SENDER,
			to: email,
			bcc: REMINDER_EMAIL_BCC,
			replyTo: REPLY_TO,
			subject: trialReminderEmailSubject({ locale }),
			html: component.to("text/html"),
			text: component.to("text/plain"),
			idempotencyKey: `trial-reminder/${userId}/${row.trialEndsAt}`,
		},
		deps,
	);

	deps.emitLifecycleEmailSent({
		userId,
		kind: "trial-reminder",
		trialDay: trialDayOf({ trialEndsAt: row.trialEndsAt, at: deps.now() }),
		utmSource: "trial-reminder",
		delivery: "automated",
	});

	const sentAt = deps.now().toISOString();
	await deps.markTrialReminderEmailSent({ userId, sentAt });
	deps.logger.info("[send-trial-feedback-email] reminder sent", {
		userId,
		savedArticlesCount,
		sentAt,
	});
}

async function processChargeReminder(
	userId: UserId,
	chargeAt: string,
	deps: SendTrialFeedbackEmailDeps,
): Promise<void> {
	const row = await deps.findSubscriptionByUserId(userId);
	if (!row) {
		deps.logger.info(
			"[send-trial-feedback-email] charge-reminder: no subscription row — noop",
			{ userId },
		);
		return;
	}
	if (row.status !== "active") {
		deps.logger.info(
			"[send-trial-feedback-email] charge-reminder: user no longer active — noop",
			{ userId, status: row.status },
		);
		return;
	}
	if (Date.parse(chargeAt) <= deps.now().getTime()) {
		deps.logger.info(
			"[send-trial-feedback-email] charge-reminder: charge instant already passed — noop",
			{ userId, chargeAt },
		);
		return;
	}
	if (row.trialReminderEmailSentAt) {
		deps.logger.info(
			"[send-trial-feedback-email] charge-reminder: reminder already sent — noop",
			{ userId, sentAt: row.trialReminderEmailSentAt },
		);
		return;
	}

	const contact = await deps.findUserContactByUserId(userId);
	if (!contact) {
		deps.logger.info(
			"[send-trial-feedback-email] charge-reminder: no email on file — noop",
			{ userId },
		);
		return;
	}
	const email = contact.email;
	const locale = emailLocaleOf(contact);

	const nextCharge = await deps.loadNextCharge({ userId, row, suppressed: false });

	const component = ChargeReminderEmail({
		locale,
		founderAvatarUrl: deps.founderAvatarUrl,
		chargeAt,
		ctaUrl: emailTrackedUrl({ url: new URL("/account", deps.appOrigin), source: "charge-reminder", campaign: "trial-precharge", content: "manage-subscription" }),
		plan: row.plan,
		charge: nextCharge,
	});

	await sendUnlessKeyReused(
		{
			from: READPLACE_SENDER,
			to: email,
			bcc: CHARGE_REMINDER_EMAIL_BCC,
			replyTo: REPLY_TO,
			subject: component.subject,
			html: component.to("text/html"),
			text: component.to("text/plain"),
			idempotencyKey: `charge-reminder/${userId}/${chargeAt}`,
		},
		deps,
	);

	deps.emitLifecycleEmailSent({
		userId,
		kind: "charge-reminder",
		trialDay: trialDayOf({ trialEndsAt: chargeAt, at: deps.now() }),
		utmSource: "charge-reminder",
		delivery: "automated",
	});

	const sentAt = deps.now().toISOString();
	await deps.markTrialReminderEmailSent({ userId, sentAt });
	deps.logger.info("[send-trial-feedback-email] charge reminder sent", {
		userId,
		chargeAt,
		sentAt,
	});
}

async function processPaymentFailed(
	userId: UserId,
	deps: SendTrialFeedbackEmailDeps,
): Promise<void> {
	const row = await deps.findSubscriptionByUserId(userId);
	if (!row) {
		deps.logger.info(
			"[send-trial-feedback-email] payment-failed: no subscription row — noop",
			{ userId },
		);
		return;
	}
	if (row.status !== "active") {
		deps.logger.info(
			"[send-trial-feedback-email] payment-failed: user no longer active — noop",
			{ userId, status: row.status },
		);
		return;
	}
	if (!row.subscriptionId) {
		deps.logger.info(
			"[send-trial-feedback-email] payment-failed: no subscription id — noop",
			{ userId },
		);
		return;
	}

	const failure = await deps.findOpenInvoiceFailure({ subscriptionId: row.subscriptionId });
	if (!failure) {
		deps.logger.info(
			"[send-trial-feedback-email] payment-failed: no open invoice failure — noop",
			{ userId, subscriptionId: row.subscriptionId },
		);
		return;
	}
	const attempt = `${failure.invoiceId}/${failure.attemptCount}`;
	if (row.paymentFailedEmailAttempt === attempt) {
		deps.logger.info(
			"[send-trial-feedback-email] payment-failed: attempt already emailed — noop",
			{ userId, attempt },
		);
		return;
	}

	const contact = await deps.findUserContactByUserId(userId);
	if (!contact) {
		deps.logger.info(
			"[send-trial-feedback-email] payment-failed: no email on file — noop",
			{ userId },
		);
		return;
	}
	const email = contact.email;
	const locale = emailLocaleOf(contact);

	const component = PaymentFailedEmail({
		locale,
		founderAvatarUrl: deps.founderAvatarUrl,
		ctaUrl: emailTrackedUrl({ url: new URL("/account", deps.appOrigin), source: "payment-failed", campaign: "dunning", content: "update-card" }),
	});

	await sendUnlessKeyReused(
		{
			from: READPLACE_SENDER,
			to: email,
			bcc: PAYMENT_FAILED_EMAIL_BCC,
			replyTo: REPLY_TO,
			subject: paymentFailedEmailSubject({ locale }),
			html: component.to("text/html"),
			text: component.to("text/plain"),
			idempotencyKey: `payment-failed/${attempt}`,
		},
		deps,
	);

	await deps.markPaymentFailedEmailSent({ userId, attempt });
	deps.logger.info("[send-trial-feedback-email] payment-failed email sent", {
		userId,
		attempt,
	});
}
