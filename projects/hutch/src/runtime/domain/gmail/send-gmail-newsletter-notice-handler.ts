import { READPLACE_SENDER, REPLY_TO } from "../../email-senders";
import assert from "node:assert";
import { createHash } from "node:crypto";
import { type ForwardableSender, type GmailConnectionStore, type GmailMappingStore, liveGmailConnection, sameGmailAccount } from "@packages/domain/gmail";
import type { DetectNewsletters } from "@packages/domain/newsletter-catalog";
import type { UserId } from "@packages/domain/user";
import { SendGmailNewsletterNoticeCommand, GmailNewsletterNoticeProcessedEvent } from "@packages/infra-components";
import { initSqsRecordHandler, type PublishEvent } from "@packages/infra-components/runtime";
import type { Logger } from "@packages/logger";
import type { ListReadlistDefinitions } from "@packages/provider-contracts/article-store";
import type { FindUserContactByUserId, UserContact } from "@packages/provider-contracts/auth";
import type { EmailMessage, SendEmail } from "@packages/provider-contracts/email";
import type { GmailMonitoringStore, GmailNewsletterNotice, GmailNewsletterNoticeBatch } from "@packages/provider-contracts/gmail-monitoring";
import { type GetEffectiveAccess, hasPaidFeatures } from "@packages/subscription-access";
import type { Handler, SQSEvent, SQSBatchResponse } from "aws-lambda";
import { GMAIL_NEWSLETTER_NOTICE_INTERVAL_DAYS } from "./gmail-newsletter-notice-cadence";
import { selectGmailNewsletterNotices } from "./gmail-newsletter-notice-selection";
import { emailTrackedUrl } from "@packages/web-analytics";
import { type SupportedLocale, supportedLocaleOrDefault } from "@packages/translations/locale";

class NoticeLeaseHeld extends Error {}

const RETRY_WINDOW_MS = 24 * 60 * 60 * 1_000 - 5 * 60 * 1_000;
const NOTICE_INTERVAL_MS = GMAIL_NEWSLETTER_NOTICE_INTERVAL_DAYS * 24 * 60 * 60 * 1_000;

export type RenderedNotice = { subject: string; to: (mediaType: "text/html" | "text/plain") => string };

export type RenderNewsletterNotice = (input: { locale: SupportedLocale; founderAvatarUrl: string; newsletters: readonly { newsletterName: string | undefined; senderEmail: string; choiceUrl: string }[]; gmailUrl: string; waiting: number }) => RenderedNotice;

type EligibleNewsletter = { senderEmail: ForwardableSender; newsletterName: string | undefined; pendingSince: number | undefined };

export function initSendGmailNewsletterNoticeHandler(deps: {
	monitoring: GmailMonitoringStore;
	connections: GmailConnectionStore;
	mappings: Pick<GmailMappingStore, "findMapping">;
	detectNewsletters: DetectNewsletters;
	listReadlistDefinitions: ListReadlistDefinitions;
	findUserContactByUserId: FindUserContactByUserId;
	getEffectiveAccess: GetEffectiveAccess;
	sendEmail: SendEmail;
	founderAvatarUrl: string;
	gmailPageUrl: string;
	renderNewsletterNotice: RenderNewsletterNotice;
	now: () => Date;
	publishEvent: PublishEvent;
	logger: Logger;
}): Handler<SQSEvent, SQSBatchResponse> {
	const publish = (input: { userId: UserId; senderEmail: ForwardableSender; outcome: "sent" | "suppressed" }) => deps.publishEvent(GmailNewsletterNoticeProcessedEvent, input);

	function gmailUrl(senderEmail: ForwardableSender | undefined): string {
		const url = new URL(deps.gmailPageUrl);
		if (senderEmail !== undefined) {
			url.searchParams.set("sender", senderEmail);
			url.searchParams.set("notification", "1");
			url.searchParams.set("readlist_choice_for", senderEmail);
		} else {
			url.searchParams.set("add", "1");
		}
		return emailTrackedUrl({
			url,
			source: "gmail-newsletter-notice",
			campaign: "gmail-newsletter-mapping",
			content: senderEmail === undefined ? "choose-readlists" : "choose-readlist",
		});
	}

	async function listAllNotices(userId: UserId): Promise<GmailNewsletterNotice[]> {
		const all: GmailNewsletterNotice[] = [];
		let pageToken: string | undefined;
		do {
			const page = await deps.monitoring.listNotices({ userId, pageToken });
			all.push(...page.notices);
			pageToken = page.nextPageToken;
		} while (pageToken !== undefined);
		return all;
	}

	function withinRetryWindow(firstAttemptAt: number): boolean {
		return deps.now().getTime() - firstAttemptAt < RETRY_WINDOW_MS;
	}

	function assertWithinRetryWindow(firstAttemptAt: number): void {
		assert(withinRetryWindow(firstAttemptAt), "Gmail newsletter notice delivery is unresolved outside the provider idempotency window; manual review required");
	}

	async function recordDelivered(input: { userId: UserId; senders: ForwardableSender[] }): Promise<void> {
		for (const senderEmail of input.senders) await deps.monitoring.markNoticeSent({ userId: input.userId, senderEmail });
		for (const senderEmail of input.senders) await publish({ userId: input.userId, senderEmail, outcome: "sent" });
		await deps.monitoring.finishNoticeBatch(input.userId);
	}

	async function claimAndDeliver(input: { userId: UserId; senders: ForwardableSender[]; message: EmailMessage }): Promise<void> {
		const batch = await deps.monitoring.claimNoticeBatch({ ...input, lastSentBefore: deps.now().getTime() - NOTICE_INTERVAL_MS });
		if (!batch) throw new NoticeLeaseHeld("Gmail newsletter notice batch already claimed; retry after the lease");
		await deps.sendEmail(batch.message);
		await recordDelivered({ userId: input.userId, senders: batch.senders });
	}

	async function readEligibility(userId: UserId, pending: GmailNewsletterNotice[]): Promise<{ eligible: EligibleNewsletter[]; ineligible: ForwardableSender[]; contact: UserContact | null }> {
		const detection = await deps.detectNewsletters(pending.map((notice) => notice.senderEmail));
		if (detection.status === "unavailable") throw new Error("Newsletter catalog unavailable before notification");
		const [connection, checkpoint, contact, access] = await Promise.all([
			deps.connections.findConnectionByUserId(userId), deps.monitoring.findCheckpoint(userId), deps.findUserContactByUserId(userId), deps.getEffectiveAccess(userId),
		]);
		const paidFeatures = hasPaidFeatures(access);
		const eligible: EligibleNewsletter[] = [];
		const ineligible: ForwardableSender[] = [];
		for (const notice of pending) {
			const mapping = await deps.mappings.findMapping({ userId, accountEmail: notice.accountEmail, senderEmail: notice.senderEmail });
			const matching = liveGmailConnection(connection) && connection.gatewayAddress === notice.gatewayAddress && sameGmailAccount(connection.accountEmail, notice.accountEmail) && checkpoint?.mailboxId === notice.mailboxId;
			const recognition = detection.recognized.get(notice.senderEmail);
			if (!paidFeatures || !matching || mapping?.addedToFilterAt !== undefined || recognition === undefined || contact === null) {
				ineligible.push(notice.senderEmail);
			} else {
				eligible.push({ senderEmail: notice.senderEmail, newsletterName: recognition.name, pendingSince: notice.pendingSince });
			}
		}
		return { eligible, ineligible, contact };
	}

	async function eligibleNewsletters(userId: UserId, pending: GmailNewsletterNotice[]): Promise<{ eligible: EligibleNewsletter[]; contact: UserContact | null }> {
		const { eligible, ineligible, contact } = await readEligibility(userId, pending);
		for (const senderEmail of ineligible) {
			await deps.monitoring.cancelNotice({ userId, senderEmail });
			await publish({ userId, senderEmail, outcome: "suppressed" });
		}
		return { eligible, contact };
	}

	function noticeMessage(input: { userId: UserId; contact: UserContact; eligible: EligibleNewsletter[]; waiting: number }): { senders: ForwardableSender[]; message: EmailMessage } {
		const ordered = [...input.eligible].sort((a, b) => (a.newsletterName ?? a.senderEmail).localeCompare(b.newsletterName ?? b.senderEmail));
		const senders = ordered.map((newsletter) => newsletter.senderEmail);
		const component = deps.renderNewsletterNotice({
			locale: supportedLocaleOrDefault(input.contact.locale),
			founderAvatarUrl: deps.founderAvatarUrl,
			newsletters: ordered.map((newsletter) => ({ ...newsletter, choiceUrl: gmailUrl(newsletter.senderEmail) })),
			gmailUrl: gmailUrl(undefined),
			waiting: input.waiting,
		});
		return {
			senders,
			message: {
				from: READPLACE_SENDER, replyTo: REPLY_TO, to: input.contact.email,
				subject: component.subject,
				html: component.to("text/html"), text: component.to("text/plain"),
				idempotencyKey: `gmail-newsletter/${createHash("sha256").update(JSON.stringify([input.userId, ...senders])).digest("hex")}`,
			},
		};
	}

	async function notifyPending(userId: UserId, notices: GmailNewsletterNotice[], batch: GmailNewsletterNoticeBatch | undefined): Promise<void> {
		if (batch?.status === "sending") {
			const statusOf = (senderEmail: ForwardableSender) => notices.find((notice) => notice.senderEmail === senderEmail)?.status;
			const listedPending = notices.filter((notice) => notice.status === "pending" && batch.senders.includes(notice.senderEmail));
			if (listedPending.length > 0) {
				const resendable = withinRetryWindow(batch.firstAttemptAt) && (await readEligibility(userId, listedPending)).ineligible.length === 0;
				if (resendable) {
					await claimAndDeliver({ userId, senders: batch.senders, message: batch.message });
					return;
				}
				const abandoned = await deps.monitoring.abandonNoticeBatch({ userId, firstAttemptAt: batch.firstAttemptAt });
				if (!abandoned) throw new NoticeLeaseHeld("Gmail newsletter notice batch already claimed; retry after the lease");
				deps.logger.info("[gmail-newsletter-notice] abandoned a stored email that can no longer be sent", { userId, firstAttemptAt: batch.firstAttemptAt, listed: batch.senders.length });
				return notifyPending(userId, notices, { userId, status: "idle", lastSentAt: batch.firstAttemptAt });
			}
			await recordDelivered({ userId, senders: batch.senders.filter((senderEmail) => statusOf(senderEmail) === "sent") });
			return;
		}
		if (batch !== undefined && deps.now().getTime() - batch.lastSentAt < NOTICE_INTERVAL_MS) {
			deps.logger.info("[gmail-newsletter-notice] held until the notice interval passes", { userId, lastSentAt: batch.lastSentAt });
			return;
		}
		const pending = notices.filter((notice) => notice.status === "pending");
		if (pending.length === 0) return;
		if ((await deps.listReadlistDefinitions(userId)).length === 0) {
			deps.logger.info("[gmail-newsletter-notice] held until the reader has a readlist besides All", { userId, pending: pending.length });
			return;
		}
		const { eligible, contact } = await eligibleNewsletters(userId, pending);
		if (eligible.length === 0) return;
		assert(contact !== null, "Eligible Gmail newsletter notices always have an account email");
		const { listed, waiting } = selectGmailNewsletterNotices(eligible);
		await claimAndDeliver({ userId, ...noticeMessage({ userId, contact, eligible: listed, waiting }) });
	}

	async function resendUngroupedClaim(userId: UserId, notice: GmailNewsletterNotice): Promise<void> {
		assert(notice.message, "A claimed Gmail newsletter notice carries its email");
		assert(notice.firstAttemptAt !== undefined, "A claimed Gmail newsletter notice records its first attempt");
		assertWithinRetryWindow(notice.firstAttemptAt);
		const claim = await deps.monitoring.claimNotice({ notice, message: notice.message });
		if (!claim) throw new NoticeLeaseHeld("Gmail newsletter notice already claimed; retry after the lease");
		assert(claim.message, "A claimed Gmail newsletter notice carries its email");
		await deps.sendEmail(claim.message);
		await deps.monitoring.markNoticeSent({ userId, senderEmail: notice.senderEmail });
		await publish({ userId, senderEmail: notice.senderEmail, outcome: "sent" });
	}

	return initSqsRecordHandler({
		definition: SendGmailNewsletterNoticeCommand,
		logger: deps.logger,
		failure: {
			report: ({ record, error }) => {
				if (error instanceof NoticeLeaseHeld) {
					deps.logger.info(JSON.stringify({ level: "INFO", message: error.message, messageId: record.messageId, receiveCount: record.receiveCount }));
				} else {
					deps.logger.error("[gmail-newsletter-notice] record failed", { messageId: record.messageId, error });
				}
			},
		},
		malformed: { policy: "retry" },
		handle: async ({ userId }) => {
			const notices = await listAllNotices(userId);
			await notifyPending(userId, notices, await deps.monitoring.findNoticeBatch(userId));
			for (const notice of notices) {
				if (notice.status === "sending") await resendUngroupedClaim(userId, notice);
			}
		},
	});
}
