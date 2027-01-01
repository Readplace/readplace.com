import assert from "node:assert";
import type { Handler, SQSBatchResponse, SQSEvent } from "aws-lambda";
import { initSqsRecordHandler } from "@packages/infra-components/runtime";
import type { UserId } from "@packages/domain/user";
import type { Logger } from "@packages/logger";
import { DeleteAccountCommand } from "@packages/infra-components";
import type {
	CloseUserAccount,
	DestroyUserSessions,
	FindEmailByUserId,
} from "@packages/provider-contracts/auth";
import type { RevokeAllUserOAuthTokens } from "@packages/provider-contracts/oauth";
import type { DeleteAllUserHighlights } from "@packages/provider-contracts/highlights";
import type { DeleteAllReadingPlaces } from "@packages/provider-contracts/reading-places";
import type {
	DeleteAllUserArticles,
	ListUserArticleUrls,
} from "@packages/provider-contracts/article-store";
import type { DeleteAllTranscriptQuota } from "@packages/provider-contracts/transcript-quota";
import type {
	CountOtherSaversByUrl,
	PurgeArticleContent,
	TombstoneArticle,
} from "@packages/article-store";
import type { DeleteReaderReadyState } from "@packages/provider-contracts/reader-ready-state";
import type { DeleteOnboarding } from "@packages/provider-contracts/onboarding-signals";
import type { EngagementStarterState } from "@packages/provider-contracts/engagement-starter";
import type { DeletePasswordResetTokensByEmail } from "@packages/provider-contracts/password-reset";
import type { DeleteVerificationTokensByUserId } from "@packages/provider-contracts/email-verification";
import type { DeletePendingSignupsByUser } from "@packages/provider-contracts/pending-signup";
import type {
	DeleteSubscription,
	FindSubscriptionByUserId,
} from "@packages/provider-contracts/subscription-providers";
import type { DeleteCustomer } from "@packages/provider-contracts/subscription-billing";
import type {
	DeleteAgeLockDeletionSchedule,
	DeleteChargeReminderSchedule,
	DeleteTrialNudgeSchedule,
	DeleteDeferredCancellationSchedule,
	DeleteTrialEndSchedule,
	DeleteTrialFeedbackEmailSchedule,
	DeleteTrialReminderSchedule,
} from "@packages/provider-contracts/trial-scheduler";
import type {
	GmailHeldMailStore,
	GmailHistoryImportStore,
	GmailMappingStore,
} from "@packages/domain/gmail";
import type { GmailMonitoringStore } from "@packages/provider-contracts/gmail-monitoring";
import type {
	EmailIdentityStore,
	InboxAddressStore,
	InboxEmailLinkStore,
	InboxEmailStore,
	InboxSavedLinkStore,
} from "@packages/domain/inbox";
import type { DeleteUserExports } from "../providers/user-data-export/user-data-export.types";
import type { ReleasePrivateItems } from "../media-release/release-private-items";
import type { RevokeExternalIdpTokens } from "./revoke-external-idp-tokens";
import type { DisconnectGmail } from "../domain/gmail/disconnect-gmail";

export interface DeleteAccountHandlerDependencies {
	findEmailByUserId: FindEmailByUserId;
	findSubscriptionByUserId: FindSubscriptionByUserId;
	deleteBillingCustomer: DeleteCustomer;
	deleteSubscription: DeleteSubscription;
	deleteTrialEndSchedule: DeleteTrialEndSchedule;
	deleteDeferredCancellationSchedule: DeleteDeferredCancellationSchedule;
	deleteTrialFeedbackEmailSchedule: DeleteTrialFeedbackEmailSchedule;
	deleteTrialReminderSchedule: DeleteTrialReminderSchedule;
	deleteChargeReminderSchedule: DeleteChargeReminderSchedule;
	deleteTrialNudgeSchedule: DeleteTrialNudgeSchedule;
	deleteAgeLockDeletionSchedule: DeleteAgeLockDeletionSchedule;
	listInboxDeletionReferences: InboxEmailStore["listDeletionReferencesByUserId"];
	deleteAllInboxEmails: InboxEmailStore["deleteAllEmailsByUserId"];
	deleteAllInboxLinks: InboxEmailLinkStore["deleteAllLinksByUserId"];
	deleteAllInboxSavedLinks: InboxSavedLinkStore["deleteAllByUserId"];
	tombstoneInboxAddresses: InboxAddressStore["tombstoneUserAddresses"];
	deleteReadlistAddressClaims: InboxAddressStore["deleteReadlistAddressClaims"];
	deleteAllGmailHistoryImports: GmailHistoryImportStore["deleteAllByUserId"];
	deleteAllGmailMonitoring: GmailMonitoringStore["deleteAllByUserId"];
	deleteAllGmailMappings: GmailMappingStore["deleteAllByUserId"];
	listGmailHeldMail: GmailHeldMailStore["listHeldMailByUserId"];
	deleteAllGmailHeldMail: GmailHeldMailStore["deleteAllHeldMailByUserId"];
	deleteAllEmailIdentities: EmailIdentityStore["deleteAllByUserId"];
	disconnectGmail: DisconnectGmail;
	deleteRawEmailObjects: (keys: string[]) => Promise<void>;
	deleteRawEmailObjectsByPrefix: (prefixes: string[]) => Promise<void>;
	deleteEmailContentObjects: (keys: string[]) => Promise<void>;
	deleteEmailImageObjects: (prefixes: string[]) => Promise<void>;
	deleteParsedPdfObjects: (prefixes: string[]) => Promise<void>;
	deleteAllUserArticles: DeleteAllUserArticles;
	deleteAllTranscriptQuota: DeleteAllTranscriptQuota;
	deleteAllUserHighlights: DeleteAllUserHighlights;
	deleteAllReadingPlaces: DeleteAllReadingPlaces;
	listUserArticleUrls: ListUserArticleUrls;
	countOtherSaversByUrl: CountOtherSaversByUrl;
	purgeArticleContent: PurgeArticleContent;
	tombstoneArticle: TombstoneArticle;
	releasePrivateItems: ReleasePrivateItems;
	now: () => Date;
	withdrawStarterAssignment: EngagementStarterState["withdrawStarterAssignment"];
	deleteReaderReadyState: DeleteReaderReadyState;
	deleteOnboarding: DeleteOnboarding;
	deleteUserExports: DeleteUserExports;
	deletePasswordResetTokensByEmail: DeletePasswordResetTokensByEmail;
	deleteVerificationTokensByUserId: DeleteVerificationTokensByUserId;
	deletePendingSignupsByUser: DeletePendingSignupsByUser;
	revokeExternalIdpTokens: RevokeExternalIdpTokens;
	revokeAllUserOAuthTokens: RevokeAllUserOAuthTokens;
	destroyUserSessions: DestroyUserSessions;
	closeUserAccount: CloseUserAccount;
	logger: Logger;
}

/** Erase every user-owned store for a deleted account. Each step is idempotent
 * because the queue is at-least-once (a double-confirm enqueues twice) and a
 * step that throws redrives the whole record — so re-running against a partially
 * scrubbed account must converge, never throw on already-absent data. */
async function processCommand(
	userId: UserId,
	deps: DeleteAccountHandlerDependencies,
): Promise<void> {
	// Capture the delivery email before the user row is deleted — password-reset
	// tokens are keyed by email, and closeUserAccount removes the row that
	// findEmailByUserId reads.
	const email = await deps.findEmailByUserId(userId);

	// Billing first: delete the Stripe customer — which immediately cancels any
	// live subscription and detaches every card. Deleting the customer is the
	// ONLY Stripe write: Stripe cascades the cancellation and then blocks further
	// operations on the customer, so a separate immediate-cancel would be
	// redundant and, on an at-least-once redrive, a non-idempotent re-cancel of an
	// already-cancelled subscription that throws and poisons the queue into the
	// DLQ. deleteCustomer instead treats an already-gone customer as success, so a
	// redrive converges. Founding members have no row; trialing users have a row
	// but no customerId (a local trial with no Stripe object).
	const subscription = await deps.findSubscriptionByUserId(userId);
	if (subscription?.customerId) {
		await deps.deleteBillingCustomer({ customerId: subscription.customerId });
	}

	// Delete every per-user schedule so a later fire can't dispatch a command at
	// a deleted account. All are ResourceNotFound-idempotent.
	await deps.deleteTrialEndSchedule({ userId });
	await deps.deleteDeferredCancellationSchedule({ userId });
	await deps.deleteTrialFeedbackEmailSchedule({ userId });
	await deps.deleteTrialReminderSchedule({ userId });
	await deps.deleteChargeReminderSchedule({ userId });
	await deps.deleteTrialNudgeSchedule({ userId, kind: "trial_day3" });
	await deps.deleteTrialNudgeSchedule({ userId, kind: "trial_day7" });
	await deps.deleteAgeLockDeletionSchedule({ userId });

	// Inbox: read the pointers the email rows hold (S3 keys + link message-ids)
	// while the rows still exist, then delete the S3 objects and link rows, and
	// only then the email rows themselves. The rows are the sole index for those
	// S3 objects (whose keys carry no userId) and link rows (no userId index), so
	// deleting the rows last lets an at-least-once redrive re-derive the pointers
	// from the still-present rows instead of orphaning the raw `.eml`/body objects
	// in S3. Finally tombstone the forwarding addresses (kept reserved, PII
	// stripped, so a freed hash can never be re-minted to leak another user's
	// mail).
	const { receivedAtMessageIds, rawEmailS3Keys, bodyS3Keys, emailImageS3KeyPrefixes } =
		await deps.listInboxDeletionReferences(userId);
	await deps.deleteRawEmailObjects(rawEmailS3Keys);
	await deps.deleteEmailContentObjects(bodyS3Keys);
	await deps.deleteEmailImageObjects(emailImageS3KeyPrefixes);
	await deps.deleteAllInboxLinks(userId, receivedAtMessageIds);
	await deps.deleteAllInboxEmails(userId);
	const heldMail = await deps.listGmailHeldMail(userId);
	await deps.deleteRawEmailObjects(heldMail.map((held) => held.rawEmailS3Key));
	await deps.deleteAllGmailHeldMail(userId);
	await deps.deleteRawEmailObjectsByPrefix([`gmail-import/${userId}`]);
	await deps.deleteParsedPdfObjects([`pdf-extract/account/${userId}/`]);
	await deps.deleteAllGmailHistoryImports(userId);
	await deps.deleteAllGmailMonitoring(userId);
	await deps.deleteAllEmailIdentities(userId);
	const gmailTeardown = await deps.disconnectGmail({ userId });
	await deps.deleteAllGmailMappings(userId);
	assert(
		gmailTeardown.ok || gmailTeardown.reason === "not-connected",
		"Gmail teardown must remove the filter and revoke the grant before the account is erased",
	);
	await deps.deleteReadlistAddressClaims(userId);
	await deps.tombstoneInboxAddresses(userId);

	// Saved articles: purge every URL the user was the last saver of BEFORE
	// dropping the per-user rows, so a crash mid-purge re-lists the same URLs on
	// redrive and converges instead of stranding un-purged single-saver content
	// (the rows are the sole index those URLs are re-derived from). countOther-
	// SaversByUrl already excludes this user, so the still-present own rows don't
	// inflate the count. Content another user still saves is left untouched.
	const savedUrls = await deps.listUserArticleUrls(userId);
	for (const url of savedUrls) {
		const otherSavers = await deps.countOtherSaversByUrl({ url, excludeUserId: userId });
		if (otherSavers === 0) {
			await deps.purgeArticleContent(url);
			await deps.tombstoneArticle({ url, at: deps.now() });
		}
	}
	await deps.releasePrivateItems({ userId, urls: savedUrls });
	await deps.deleteAllUserArticles(userId);
	await deps.deleteAllInboxSavedLinks(userId);
	await deps.deleteAllTranscriptQuota({ userId });
	await deps.deleteAllUserHighlights(userId);
	await deps.deleteAllReadingPlaces(userId);
	await deps.withdrawStarterAssignment(userId);
	await deps.deleteReaderReadyState(userId);
	await deps.deleteOnboarding({ userId });
	await deps.deleteUserExports(userId);
	if (email !== null) {
		await deps.deletePasswordResetTokensByEmail(email);
	}

	// Signup/verification remnants (all scanned, all no-op when absent): the
	// email-verification token (a `{userId, email}` row the TTL would otherwise
	// keep for the verification window, scrubbed by userId) and any abandoned-
	// checkout pending-signup rows (that table has no TTL, so they'd keep
	// `{email, userId}` forever — scrubbed by userId OR the captured email, since
	// legacy pre-userId rows carry only the email). Import sessions are
	// deliberately NOT scrubbed: their `{userId, urls}` rows self-expire via that
	// table's 24h TTL, so no scan is spent on them.
	await deps.deleteVerificationTokensByUserId(userId);
	await deps.deletePendingSignupsByUser({ userId, email });

	// Credentials last: revoke external IdP tokens, kill OAuth grants and every
	// session, then delete the identity row (and its Gmail uniqueness claim).
	await deps.revokeExternalIdpTokens(userId);
	await deps.revokeAllUserOAuthTokens(userId, "account-deletion");
	await deps.destroyUserSessions(userId);
	await deps.closeUserAccount(userId);

	if (subscription) {
		await deps.deleteSubscription({ userId });
	}

	deps.logger.info("[delete-account] completed", { userId });
}

export function initDeleteAccountHandler(
	deps: DeleteAccountHandlerDependencies,
): Handler<SQSEvent, SQSBatchResponse> {
	return initSqsRecordHandler({
		definition: DeleteAccountCommand,
		logger: deps.logger,
		failure: { message: "[delete-account] record failed" },
		malformed: { policy: "retry" },
		handle: (detail) => processCommand(detail.userId, deps),
	});
}
