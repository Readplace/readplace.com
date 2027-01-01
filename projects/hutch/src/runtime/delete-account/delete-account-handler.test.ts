import assert from "node:assert/strict";
import { MinutesSchema } from "@packages/domain/article";
import {
	AliasNameSchema,
	DEFAULT_INBOX_ADDRESS_PURPOSE,
	DELETED_ACCOUNT_INBOX_OWNER,
	EmailLinkOrdinalSchema,
	InboxAddressSchema,
	MessageIdSchema,
	emailImageS3KeyPrefix,
	messageIdentityKey,
	normalizeMessageId,
} from "@packages/domain/inbox";
import { DEFAULT_READLIST_SLUG, ReadlistSlugSchema } from "@packages/domain/readlist";
import { KindleAddressSchema, UserIdSchema, type UserId } from "@packages/domain/user";
import { Logger, noopLogger } from "@packages/logger";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-store";
import { initInMemoryHighlights } from "@packages/test-fixtures/providers/highlights";
import { initInMemoryReadingPlaces } from "@packages/test-fixtures/providers/reading-places";
import { HighlightIdSchema } from "@packages/domain/article";
import { initInMemoryAuth } from "@packages/test-fixtures/providers/auth";
import {
	initInMemoryInboxAddress,
} from "@packages/test-fixtures/providers/inbox-address";
import {
	initInMemoryInboxEmail,
	initInMemoryInboxEmailLink,
	initInMemoryInboxSavedLink,
} from "@packages/test-fixtures/providers/inbox-email";
import {
	initInMemoryEngagementStarter,
	initInMemoryOnboardingSignals,
} from "@packages/test-fixtures/providers/onboarding-signals";
import {
	createRevokeAllUserOAuthTokens,
	initInMemoryOAuthModel,
} from "@packages/test-fixtures/providers/oauth";
import { initInMemoryReaderReadyState } from "@packages/test-fixtures/providers/reader-ready-state";
import { initInMemorySubscriptionProviders } from "@packages/test-fixtures/providers/subscription-providers";
import { resolveEffectiveAccess } from "@packages/subscription-access";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { buildSqsEvent } from "@packages/test-fixtures/sqs";
import { initPrivateItemReleaseSteps, initReleasePrivateItem } from "../media-release/private-item-release-steps";
import { type ReleasePrivateItems, initReleasePrivateItems } from "../media-release/release-private-items";
import { initDeleteAccountHandler } from "./delete-account-handler";
import type { GmailMonitoringCheckpoint, GmailMonitoringStore } from "@packages/provider-contracts/gmail-monitoring";
import { initRevokeExternalIdpTokens } from "./revoke-external-idp-tokens";
import { initDisconnectGmail } from "../domain/gmail/disconnect-gmail";
import { initRevokeGmailGrant } from "../providers/gmail-api/gmail-revoke";
import { initInMemoryGmailIntegration } from "@packages/test-fixtures/providers/gmail-integration";
import { GmailAccountEmailSchema, ForwardableSenderSchema, GmailHistoryImportJobIdSchema } from "@packages/domain/gmail";
import { initInMemoryEmailIdentity } from "@packages/test-fixtures/providers/email-identity";
import { initInMemoryGmailHeldMail } from "@packages/test-fixtures/providers/gmail-held-mail";
import {
	initInMemoryTranscriptCharge,
	initInMemoryTranscriptLedger,
	initInMemoryTranscriptQuotaRows,
} from "@packages/test-fixtures/providers/transcript-quota";
import { GMAIL_SCOPES } from "@packages/provider-contracts/gmail-oauth";
import type { TrialNudgeKind } from "@packages/provider-contracts/trial-scheduler";

async function findNotice(
	store: Pick<GmailMonitoringStore, "listNotices">,
	{ userId, senderEmail }: Parameters<GmailMonitoringStore["markNoticeSent"]>[0],
) {
	let pageToken: string | undefined;
	do {
		const page = await store.listNotices({ userId, pageToken });
		const notice = page.notices.find((candidate) => candidate.senderEmail === senderEmail);
		if (notice) return notice;
		pageToken = page.nextPageToken;
	} while (pageToken);
	return undefined;
}

const SEED_NOW = new Date("2026-07-05T00:00:00.000Z");
const COOLDOWN_MS = 1000 * 60 * 60 * 24 * 365;

function bodyFor(userId: string): string {
	return JSON.stringify({ detail: { userId } });
}

function articleMetadata(title: string) {
	return { title, siteName: "example.com", excerpt: "An excerpt", wordCount: 100 };
}

function sorted(values: string[]): string[] {
	return [...values].sort();
}

function buildSubject(
	overrides: { releasePrivateItemsFor?: (articleStore: ReturnType<typeof initInMemoryArticleStore>) => ReleasePrivateItems } = {},
) {
	const auth = initInMemoryAuth({
		hashPassword: async (password) => `hashed:${password}`,
		verifyPassword: async (password, stored) => stored === `hashed:${password}`,
		now: () => new Date(),
	});
	const oauthDeps = initInMemoryOAuthModel();
	const articleStore = initInMemoryArticleStore();
	const highlights = initInMemoryHighlights();
	const readingPlaces = initInMemoryReadingPlaces();
	const readerReady = initInMemoryReaderReadyState();
	const onboarding = initInMemoryOnboardingSignals({ now: () => SEED_NOW });
	const engagement = initInMemoryEngagementStarter({ library: articleStore });
	const subs = initInMemorySubscriptionProviders({ now: () => SEED_NOW });
	const inboxEmail = initInMemoryInboxEmail();
	const inboxLink = initInMemoryInboxEmailLink();
	const inboxSavedLink = initInMemoryInboxSavedLink();
	const inboxAddress = initInMemoryInboxAddress({ now: () => SEED_NOW });
	const gmail = initInMemoryGmailIntegration({ grant: { ok: false, reason: "exchange-failed", status: 400, error: undefined, errorDescription: undefined }, addresses: initInMemoryInboxAddress({ now: () => new Date() }) });
	const identities = initInMemoryEmailIdentity();
	const gmailHeldMail = initInMemoryGmailHeldMail();
	const transcriptQuotaRows = initInMemoryTranscriptQuotaRows();

	const deleteCustomerCalls: Array<{ customerId: string }> = [];
	const deleteSubscriptionCalls: UserId[] = [];
	const trialEndCalls: UserId[] = [];
	const deferredCancelCalls: UserId[] = [];
	const trialFeedbackCalls: UserId[] = [];
	const trialReminderCalls: UserId[] = [];
	const chargeReminderCalls: UserId[] = [];
	const ageLockDeletionCalls: UserId[] = [];
	const trialNudgeCalls: { userId: UserId; kind: TrialNudgeKind }[] = [];
	const rawEmailDeleteArgs: string[][] = [];
	const rawEmailPrefixDeleteArgs: string[][] = [];
	const bodyEmailDeleteArgs: string[][] = [];
	const emailImageDeleteArgs: string[][] = [];
	const parsedPdfDeleteArgs: string[][] = [];
	const deleteExportsCalls: UserId[] = [];
	const passwordResetCalls: string[] = [];
	const verificationTokenDeleteCalls: UserId[] = [];
	const pendingSignupDeleteCalls: Array<{ userId: UserId; email: string | null }> = [];
	const revokeIdpCalls: UserId[] = [];
	const oauthRevocations: Array<{ userId: UserId; cause: string }> = [];

	// The real revoker runs against the in-memory auth store and a fake Apple
	// endpoint, so the scrub tests prove revocation happens while the auth row
	// (and its stored refresh token) still exists.
	const appleRevokeCalls: string[] = [];
	const revokeIdpTokens = initRevokeExternalIdpTokens({
		findAppleRefreshTokenByUserId: auth.findAppleRefreshTokenByUserId,
		appleClientId: "com.readplace.web",
		createAppleClientSecret: () => "minted-client-secret-jwt",
		fetch: async (_input, init) => {
			const body = init?.body;
			assert(typeof body === "string", "Apple revocation must send a form-encoded body");
			appleRevokeCalls.push(new URLSearchParams(body).get("token") ?? "");
			return new Response(null, { status: 200 });
		},
		logger: Logger.from(noopLogger),
	});

	const rewriteCalls: UserId[] = [];
	const teardownOrder: string[] = [];
	const gmailRevokeTokens: string[] = [];
	let failGmailRevokeOnce = false;
	const disconnectGmail = initDisconnectGmail({
		connections: gmail.bundle.gmailConnectionStore,
		credentials: gmail.bundle.gmailCredentialsStore,
		senders: gmail.bundle.gmailSenderStore,
		discovery: gmail.bundle.gmailDiscoveryStore,
		monitoring: gmail.bundle.gmailMonitoringStore,
		addresses: gmail.addresses,
		removeGmailFilter: async ({ userId }) => {
			rewriteCalls.push(userId);
			teardownOrder.push("rewrite");
			return { ok: true, filterCount: 0, senderCount: 0 };
		},
		revokeGmailGrant: initRevokeGmailGrant({
			fetch: async (_input, init) => {
				const body = init?.body;
				assert(typeof body === "string", "Gmail revocation must send a form-encoded body");
				gmailRevokeTokens.push(new URLSearchParams(body).get("token") ?? "");
				if (failGmailRevokeOnce) {
					failGmailRevokeOnce = false;
					return new Response(null, { status: 503 });
				}
				return new Response(null, { status: 200 });
			},
		}),
		cancelGmailHistoryImports: gmail.bundle.cancelGmailHistoryImports,
		historyImports: gmail.bundle.gmailHistoryImportStore,
		logger: Logger.from(noopLogger),
	});

	// Test-only failure injection: the article-store fake throws for any user id
	// added here, so a batch can carry one poisoned record beside a healthy one.
	const articleDeleteThrowIds = new Set<string>();
	let afterUserArticlesDeleted: (userId: UserId) => Promise<void> = async () => {};

	// Content-purge captures. `otherSaversByUrl` lets a test declare a URL still
	// saved by someone else, so the purge is skipped for it.
	const purgeContentCalls: string[] = [];
	const tombstoneCalls: Array<{ url: string; at: Date }> = [];
	const otherSaversByUrl = new Map<string, number>();
	const privateItemReleases: Array<{ userId: UserId; urls: readonly string[]; listedAtRelease: string[] }> = [];

	// Test-only one-shot failures: each flag makes its step throw exactly once
	// (self-clearing), so the record fails on the first delivery and its redrive
	// then runs clean — the interleavings that exercise idempotency on retry.
	const injectedFailures = { deleteSubscriptionOnce: false, deleteRawEmailOnce: false, purgeContentOnce: false };
	let failRawEmailDeleteForKeyOnce: string | undefined;

	const handler = initDeleteAccountHandler({
		findEmailByUserId: auth.findEmailByUserId,
		findSubscriptionByUserId: subs.findByUserId,
		deleteBillingCustomer: async ({ customerId }: { customerId: string }) => {
			deleteCustomerCalls.push({ customerId });
		},
		deleteSubscription: async ({ userId }: { userId: UserId }) => {
			if (injectedFailures.deleteSubscriptionOnce) {
				injectedFailures.deleteSubscriptionOnce = false;
				throw new Error("simulated deleteSubscription failure");
			}
			deleteSubscriptionCalls.push(userId);
			await subs.deleteSubscription({ userId });
		},
		deleteTrialEndSchedule: async ({ userId }: { userId: UserId }) => {
			trialEndCalls.push(userId);
		},
		deleteDeferredCancellationSchedule: async ({ userId }: { userId: UserId }) => {
			deferredCancelCalls.push(userId);
		},
		deleteTrialFeedbackEmailSchedule: async ({ userId }: { userId: UserId }) => {
			trialFeedbackCalls.push(userId);
		},
		deleteTrialReminderSchedule: async ({ userId }: { userId: UserId }) => {
			trialReminderCalls.push(userId);
		},
		deleteChargeReminderSchedule: async ({ userId }: { userId: UserId }) => {
			chargeReminderCalls.push(userId);
		},
		deleteTrialNudgeSchedule: async (input: { userId: UserId; kind: TrialNudgeKind }) => {
			trialNudgeCalls.push(input);
		},
		deleteAgeLockDeletionSchedule: async ({ userId }: { userId: UserId }) => {
			ageLockDeletionCalls.push(userId);
		},
		listInboxDeletionReferences: inboxEmail.listDeletionReferencesByUserId,
		deleteAllInboxEmails: inboxEmail.deleteAllEmailsByUserId,
		deleteAllInboxLinks: inboxLink.deleteAllLinksByUserId,
		deleteAllInboxSavedLinks: async (userId: UserId) => {
			teardownOrder.push("saved-links");
			await inboxSavedLink.deleteAllByUserId(userId);
		},
		tombstoneInboxAddresses: async (userId: UserId) => {
			teardownOrder.push("tombstone");
			await inboxAddress.tombstoneUserAddresses(userId);
		},
		deleteReadlistAddressClaims: async (userId: UserId) => {
			teardownOrder.push("readlist-claims");
			await gmail.addresses.deleteReadlistAddressClaims(userId);
		},
		deleteAllGmailHistoryImports: async (userId: UserId) => {
			teardownOrder.push("imports");
			await gmail.bundle.gmailHistoryImportStore.deleteAllByUserId(userId);
		},
		deleteAllGmailMonitoring: gmail.bundle.gmailMonitoringStore.deleteAllByUserId,
		deleteAllGmailMappings: gmail.bundle.gmailMappingStore.deleteAllByUserId,
		listGmailHeldMail: gmailHeldMail.listHeldMailByUserId,
		deleteAllGmailHeldMail: async (userId: UserId) => {
			teardownOrder.push("held-mail");
			await gmailHeldMail.deleteAllHeldMailByUserId(userId);
		},
		deleteAllEmailIdentities: async (userId: UserId) => {
			teardownOrder.push("identities");
			await identities.deleteAllByUserId(userId);
		},
		disconnectGmail,
		deleteRawEmailObjects: async (keys: string[]) => {
			if (injectedFailures.deleteRawEmailOnce) {
				injectedFailures.deleteRawEmailOnce = false;
				throw new Error("simulated deleteRawEmailObjects failure");
			}
			if (failRawEmailDeleteForKeyOnce !== undefined && keys.includes(failRawEmailDeleteForKeyOnce)) {
				failRawEmailDeleteForKeyOnce = undefined;
				throw new Error("simulated held-mail deleteRawEmailObjects failure");
			}
			teardownOrder.push("raw-email");
			rawEmailDeleteArgs.push(keys);
		},
		deleteRawEmailObjectsByPrefix: async (prefixes: string[]) => {
			teardownOrder.push("imported-raw-email");
			rawEmailPrefixDeleteArgs.push(prefixes);
		},
		deleteEmailContentObjects: async (keys: string[]) => {
			bodyEmailDeleteArgs.push(keys);
		},
		deleteEmailImageObjects: async (prefixes: string[]) => {
			emailImageDeleteArgs.push(prefixes);
		},
		deleteParsedPdfObjects: async (prefixes: string[]) => {
			parsedPdfDeleteArgs.push(prefixes);
		},
		deleteAllUserArticles: async (userId: UserId) => {
			if (articleDeleteThrowIds.has(userId)) {
				throw new Error("simulated deleteAllUserArticles failure");
			}
			await articleStore.deleteAllUserArticles(userId);
			teardownOrder.push("user-articles");
			await afterUserArticlesDeleted(userId);
		},
		deleteAllTranscriptQuota: initInMemoryTranscriptLedger({ rows: transcriptQuotaRows }).deleteAllTranscriptQuota,
		deleteAllUserHighlights: highlights.deleteAllUserHighlights,
		deleteAllReadingPlaces: readingPlaces.deleteAllReadingPlaces,
		listUserArticleUrls: articleStore.listUserArticleUrls,
		countOtherSaversByUrl: async ({ url }: { url: string; excludeUserId: string }) =>
			otherSaversByUrl.get(url) ?? 0,
		purgeArticleContent: async (url: string) => {
			if (injectedFailures.purgeContentOnce) {
				injectedFailures.purgeContentOnce = false;
				throw new Error("simulated purgeArticleContent failure");
			}
			purgeContentCalls.push(url);
		},
		tombstoneArticle: async ({ url, at }: { url: string; at: Date }) => {
			tombstoneCalls.push({ url, at });
		},
		releasePrivateItems:
			overrides.releasePrivateItemsFor?.(articleStore) ??
			(async ({ userId, urls }) => {
				privateItemReleases.push({ userId, urls, listedAtRelease: await articleStore.listUserArticleUrls(userId) });
			}),
		now: () => SEED_NOW,
		withdrawStarterAssignment: engagement.withdrawStarterAssignment,
		deleteReaderReadyState: readerReady.deleteReaderReadyState,
		deleteOnboarding: onboarding.deleteOnboarding,
		deleteUserExports: async (userId: UserId) => {
			deleteExportsCalls.push(userId);
		},
		deletePasswordResetTokensByEmail: async (email: string) => {
			passwordResetCalls.push(email);
		},
		deleteVerificationTokensByUserId: async (userId: UserId) => {
			verificationTokenDeleteCalls.push(userId);
		},
		deletePendingSignupsByUser: async ({ userId, email }: { userId: UserId; email: string | null }) => {
			pendingSignupDeleteCalls.push({ userId, email });
		},
		revokeExternalIdpTokens: async (userId: UserId) => {
			revokeIdpCalls.push(userId);
			await revokeIdpTokens(userId);
		},
		revokeAllUserOAuthTokens: async (userId, cause) => {
			oauthRevocations.push({ userId, cause });
			await createRevokeAllUserOAuthTokens(oauthDeps)(userId, cause);
		},
		destroyUserSessions: auth.destroyUserSessions,
		closeUserAccount: auth.closeUserAccount,
		logger: Logger.from(noopLogger),
	});

	return {
		handler,
		auth,
		oauthDeps,
		articleStore,
		highlights,
		readingPlaces,
		readerReady,
		onboarding,
		engagement,
		subs,
		inboxEmail,
		inboxLink,
		inboxAddress,
		gmail,
		identities,
		gmailHeldMail,
		transcriptQuotaRows,
		deleteCustomerCalls,
		deleteSubscriptionCalls,
		trialEndCalls,
		deferredCancelCalls,
		trialFeedbackCalls,
		trialReminderCalls,
		chargeReminderCalls,
		ageLockDeletionCalls,
		trialNudgeCalls,
		rawEmailDeleteArgs,
		rawEmailPrefixDeleteArgs,
		bodyEmailDeleteArgs,
		emailImageDeleteArgs,
		parsedPdfDeleteArgs,
		deleteExportsCalls,
		passwordResetCalls,
		verificationTokenDeleteCalls,
		pendingSignupDeleteCalls,
		revokeIdpCalls,
		oauthRevocations,
		appleRevokeCalls,
		rewriteCalls,
		teardownOrder,
		inboxSavedLink,
		onUserArticlesDeleted: (hook: (userId: UserId) => Promise<void>): void => {
			afterUserArticlesDeleted = hook;
		},
		gmailRevokeTokens,
		purgeContentCalls,
		tombstoneCalls,
		privateItemReleases,
		setOtherSavers: (url: string, count: number): void => {
			otherSaversByUrl.set(url, count);
		},
		failGmailRevokeOnce: (): void => {
			failGmailRevokeOnce = true;
		},
		failArticleDeleteFor: (userId: UserId): void => {
			articleDeleteThrowIds.add(userId);
		},
		failDeleteSubscriptionOnce: (): void => {
			injectedFailures.deleteSubscriptionOnce = true;
		},
		failRawEmailDeleteOnce: (): void => {
			injectedFailures.deleteRawEmailOnce = true;
		},
		failRawEmailDeleteOnceFor: (key: string): void => {
			failRawEmailDeleteForKeyOnce = key;
		},
		failPurgeContentOnce: (): void => {
			injectedFailures.purgeContentOnce = true;
		},
	};
}

type Subject = ReturnType<typeof buildSubject>;

interface SeededAccount {
	userId: UserId;
	email: string;
	address: string;
	ramA: string;
	ramB: string;
	rawKeys: string[];
	bodyKeys: string[];
	sessionId: string;
}

async function seedAccount(
	s: Subject,
	opts: {
		label: string;
		email: string;
		subscription: "active" | "trialing" | "none";
	},
): Promise<SeededAccount> {
	const { label, email, subscription } = opts;
	const subscriptionId = `sub_${label}`;
	const customerId = `cus_${label}`;

	const created = await s.auth.createUser({ email, password: "password-123" });
	assert(created.ok, "expected the seeded user to be created");
	const userId = created.userId;
	const storedEmail = await s.auth.findEmailByUserId(userId);
	assert(storedEmail !== null, "expected the seeded user to resolve an email");
	const sessionId = await s.auth.createSession({ userId, emailVerified: true });
	const gatewayAddress = await s.gmail.bundle.mintGatewayAddress({ userId });
	await s.gmail.bundle.gmailConnectionStore.createConnection({ userId, gatewayAddress });
	await s.gmail.bundle.gmailCredentialsStore.saveCredentials({ userId, refreshToken: `gmail-${label}`, grantedScope: GMAIL_SCOPES });
	await s.gmail.bundle.gmailSenderStore.recordSenderSeen({ userId, senderEmail: ForwardableSenderSchema.parse("newsletter@example.com"), subject: "Issue 1" });
	await s.gmail.bundle.gmailDiscoveryStore.startDiscovery({ checkedMessageCount: 0, userId, accountEmail: GmailAccountEmailSchema.parse(email), gatewayAddress, generation: label, mode: "profile", historyId: undefined });

	await s.articleStore.saveArticle({
		userId,
		url: `https://example.com/${label}/article`,
		metadata: articleMetadata(`${label} article`),
		estimatedReadTime: MinutesSchema.parse(4),
		provenance: { kind: "web" },
		savedAt: new Date(),
		saveTrigger: "manual",
	});

	const claim = await s.readerReady.claimReaderReadyEmailSlot({
		userId,
		now: SEED_NOW,
		cooldownMs: COOLDOWN_MS,
		messageId: "seed",
		urls: [],
	});
	assert(claim.claimed, "expected the reader-ready slot to seed as claimed");

	await s.onboarding.recordNativeAppSavedArticle({ userId, platform: "ios" });
	await s.onboarding.recordSmartReadlistMinimumReached({ userId });
	await s.onboarding.recordNextReadMinimumReached({ userId });
	await s.onboarding.recordInboxArticleQueued({ userId });
	await s.onboarding.recordEmailStepMarkedDone({ userId });
	await s.onboarding.recordGmailStepDismissed({ userId });
	await s.onboarding.recordOnboardingOutstandingVersion({ userId, version: "seeded-version" });
	await s.onboarding.recordDeleteArticleAcknowledged({ userId, scope: "all-readlists" });

	if (subscription === "active") {
		await s.subs.upsertActive({ userId, subscriptionId, customerId });
	} else if (subscription === "trialing") {
		await s.subs.upsertTrialing({ userId, trialEndsAt: "2026-08-01T00:00:00.000Z" });
	}

	const ramA = `2026-07-05T00:00:00.000Z#<${label}-a@x>`;
	const ramB = `2026-07-04T00:00:00.000Z#<${label}-b@x>`;
	const rawKeyA = `inbound/${label}-a`;
	const rawKeyB = `inbound/${label}-b`;
	const bodyKeyA = `content/${label}-a.html`;
	const recipientAddress = InboxAddressSchema.parse("in-3f9a2c@read.place");

	await s.inboxEmail.putEmail({
		userId,
		receivedAtMessageId: ramA,
		messageId: MessageIdSchema.parse(`<${label}-a@x>`),
		recipientAddress,
		senderEmail: "news@example.com",
		subject: "Received newsletter",
		status: "received",
		receivedAt: "2026-07-05T00:00:00.000Z",
		rawEmailS3Key: rawKeyA,
		bodyS3Key: bodyKeyA,
		linkCounts: undefined,
	});
	await s.inboxEmail.putEmail({
		userId,
		receivedAtMessageId: ramB,
		messageId: MessageIdSchema.parse(`<${label}-b@x>`),
		recipientAddress,
		senderEmail: "spam@example.com",
		subject: "Rejected message",
		status: "rejected",
		receivedAt: "2026-07-04T00:00:00.000Z",
		rawEmailS3Key: rawKeyB,
		bodyS3Key: undefined,
		linkCounts: undefined,
	});

	await s.inboxLink.putLink({
		userId,
		receivedAtMessageId: ramA,
		ordinal: EmailLinkOrdinalSchema.parse("0000"),
		url: `https://example.com/${label}/link`,
		resolvedUrl: undefined,
		status: "pending",
		title: undefined,
		excerpt: undefined,
		siteName: undefined,
		imageUrl: undefined,
		failureReason: undefined,
		skipReason: undefined,
		anchorText: undefined,
	});
	await s.inboxLink.putLinksMeta({
		userId,
		receivedAtMessageId: ramA,
		meta: { truncated: true, extractionFailed: false },
	});

	const addressEntry = await s.inboxAddress.createAddress({
		userId,
		domain: "read.place",
		name: AliasNameSchema.parse("news"),
		purpose: DEFAULT_INBOX_ADDRESS_PURPOSE,
		deliveryMode: "issue",
	});

	s.oauthDeps.userIdIndex.set(userId, new Set([`at-${label}`]));

	return {
		userId,
		email: storedEmail,
		address: addressEntry.address,
		ramA,
		ramB,
		rawKeys: [rawKeyA, rawKeyB],
		bodyKeys: [bodyKeyA],
		sessionId,
	};
}

/** A present reader-ready slot blocks a same-instant claim from a different
 * message; an absent slot allows it. This is the only readable signal the
 * fixture exposes, so deletion is inferred from a now-allowed claim. */
async function readerReadySlotPresent(s: Subject, userId: UserId): Promise<boolean> {
	const claim = await s.readerReady.claimReaderReadyEmailSlot({
		userId,
		now: SEED_NOW,
		cooldownMs: COOLDOWN_MS,
		messageId: "probe",
		urls: [],
	});
	return !claim.claimed;
}

async function seedGmailImport(s: Subject, account: SeededAccount) {
	const sender = ForwardableSenderSchema.parse("newsletter@example.com");
	const destination = await s.gmail.bundle.getOrCreateReadlistAddress({ userId: account.userId, readlist: ReadlistSlugSchema.parse("work") });
	await s.gmail.bundle.getOrCreateReadlistAddress({ userId: account.userId, readlist: DEFAULT_READLIST_SLUG });
	const connection = await s.gmail.bundle.gmailConnectionStore.findConnectionByUserId(account.userId);
	assert(connection, "the seeded account is connected to Gmail");
	await s.gmail.bundle.gmailHistoryImportStore.createJob({
		userId: account.userId,
		jobId: GmailHistoryImportJobIdSchema.parse("c".repeat(32)),
		senderEmail: sender,
		destinationAddresses: [destination.address],
		connection: { gatewayAddress: connection.gatewayAddress, accountEmail: GmailAccountEmailSchema.parse(account.email) },
		window: undefined,
		generation: "generation-1",
		page: 0,
		pageToken: undefined,
		listingCompletedAt: undefined,
		state: "awaiting-permission",
		counts: { listed: 0, imported: 0, alreadyImported: 0, skippedNoMessageId: 0, skippedSenderMismatch: 0, failed: 0, cancelled: 0 },
		failureReason: undefined,
		cancelReason: undefined,
		createdAt: SEED_NOW.toISOString(),
		updatedAt: SEED_NOW.toISOString(),
		completedAt: undefined,
	});
	const messageId = normalizeMessageId(MessageIdSchema.parse(`<${account.userId}-issue@example.com>`));
	assert(messageId, "the seeded Message-ID normalizes");
	const identityKey = messageIdentityKey({ userId: account.userId, sender, messageId });
	await s.identities.claim({
		key: identityKey,
		userId: account.userId,
		receivedAtMessageId: account.ramA,
		attempt: { origin: "receive", sesMessageId: `ses-${account.userId}` },
		now: SEED_NOW,
	});
	return { identityKey };
}

async function seedHeldMail(
	s: Subject,
	{ userId, label }: { userId: UserId; label: string },
): Promise<string[]> {
	const keys = [`inbound/${label}-held-a`, `inbound/${label}-held-b`];
	for (const [index, rawEmailS3Key] of keys.entries()) {
		const receivedAt = `2026-07-0${index + 1}T00:00:00.000Z`;
		await s.gmailHeldMail.holdMail({
			userId,
			receivedAtMessageId: `${receivedAt}#<${label}-${index}@sender.example>`,
			senderEmail: ForwardableSenderSchema.parse(`news-${index}@sender.example`),
			subject: `Issue ${index}`,
			receivedAt,
			rawEmailS3Key,
			recipientAddress: InboxAddressSchema.parse("gmail-a7b2c9@read.place"),
		});
	}
	return keys;
}

async function run(s: Subject, records: Array<{ messageId: string; body: string }>) {
	const result = await s.handler(buildSqsEvent(records), buildLambdaContext(), () => {});
	assert(result, "handler must return an SQSBatchResponse");
	return result;
}

describe("delete-account handler", () => {
	it("scrubs every user-owned store for the deleted account and leaves a second account untouched", async () => {
		const s = buildSubject();
		const victim = await seedAccount(s, {
			label: "u1",
			email: "u1@example.com",
			subscription: "active",
		});
		const bystander = await seedAccount(s, {
			label: "u2",
			email: "u2@example.com",
			subscription: "active",
		});

		const result = await run(s, [{ messageId: "msg-u1", body: bodyFor(victim.userId) }]);

		assert.deepEqual(result.batchItemFailures, []);
		assert.equal(await s.gmail.bundle.gmailConnectionStore.findConnectionByUserId(victim.userId), undefined);
		assert.equal((await s.gmail.bundle.gmailCredentialsStore.findCredentialsByUserId(victim.userId))?.refreshToken, undefined);
		assert.deepEqual(await s.gmail.bundle.gmailSenderStore.listSendersByUserId(victim.userId), []);
		assert.equal(await s.gmail.bundle.gmailDiscoveryStore.findDiscoveryByUserId(victim.userId), undefined);
		assert.equal((await s.gmail.bundle.gmailDiscoveryStore.findDiscoveryByUserId(bystander.userId))?.generation, "u2");

		assert.deepEqual(s.rewriteCalls, [victim.userId]);
		assert.deepEqual(s.gmailRevokeTokens, ["gmail-u1"]);
		assert.equal((await s.gmail.bundle.gmailCredentialsStore.findCredentialsByUserId(bystander.userId))?.refreshToken, "gmail-u2");

		// Victim: every store now returns empty / none.
		assert.equal((await s.articleStore.findArticlesByUser({ userId: victim.userId, includeTotal: true })).total, 0);
		assert.equal(await readerReadySlotPresent(s, victim.userId), false);
		assert.deepEqual(await s.onboarding.getOnboardingSignals({ userId: victim.userId }), {
			nativeApp: {
				ios: { installed: false, savedArticle: false },
				android: { installed: false, savedArticle: false },
			},
			smartReadlistMinimumReachedAt: undefined,
			nextReadMinimumReachedAt: undefined,
			firstInboxArticleQueuedAt: undefined,
			emailStepMarkedDoneAt: undefined,
			gmailStepDismissedAt: undefined,
			onboardingOutstandingVersion: undefined,
			markReadAcrossQueuesAckedAt: undefined,
			deleteArticleAckedAt: undefined,
			deleteArticleAcrossReadlistsAckedAt: undefined,
		});
		assert.equal(await s.subs.findByUserId(victim.userId), undefined);
		assert.equal(
			(
				await s.inboxEmail.listEmailsByUserId({
					userId: victim.userId,
					cursor: undefined,
					pageSize: 20,
				})
			).emails.length,
			0,
		);
		const victimLinks = await s.inboxLink.listLinksByEmail({
			userId: victim.userId,
			receivedAtMessageId: victim.ramA,
		});
		assert.equal(victimLinks.links.length, 0);
		assert.equal(victimLinks.meta, undefined);

		// Inbox address is tombstoned, not deleted: the row survives under the
		// reserved sentinel owner and no longer resolves for the victim.
		const tombstoned = await s.inboxAddress.findByAddress(InboxAddressSchema.parse(victim.address));
		assert(tombstoned, "expected the tombstoned address row to survive");
		assert.equal(tombstoned.userId, DELETED_ACCOUNT_INBOX_OWNER);
		assert.equal((await s.inboxAddress.listAddressesByUserId(victim.userId)).length, 0);

		// OAuth grants, sessions, and the identity row are gone.
		assert.equal(s.oauthDeps.userIdIndex.has(victim.userId), false);
		assert.equal(await s.auth.getSessionUserId(victim.sessionId), null);
		assert.equal(await s.auth.findEmailByUserId(victim.userId), null);

		// S3 object deletes received exactly the seeded raw + body keys.
		assert.equal(s.rawEmailDeleteArgs.length, 2);
		assert.deepEqual(sorted(s.rawEmailDeleteArgs[0]), sorted(victim.rawKeys));
		assert.deepEqual(s.rawEmailDeleteArgs[1], []);
		assert.equal(s.bodyEmailDeleteArgs.length, 1);
		assert.deepEqual(sorted(s.bodyEmailDeleteArgs[0]), sorted(victim.bodyKeys));
		// Rehosted-image prefixes are recomputed from the rows (bodied or not) and
		// swept, so no image object outlives the account.
		assert.equal(s.emailImageDeleteArgs.length, 1);
		assert.deepEqual(
			sorted(s.emailImageDeleteArgs[0]),
			sorted([
				emailImageS3KeyPrefix({ userId: victim.userId, receivedAtMessageId: victim.ramA }),
				emailImageS3KeyPrefix({ userId: victim.userId, receivedAtMessageId: victim.ramB }),
			]),
		);

		// Password-reset tokens purged by the email captured before deletion.
		assert.deepEqual(s.passwordResetCalls, [victim.email]);

		// Verification tokens and abandoned-checkout pending-signup rows scrubbed —
		// the remnant stores this PR closes. Pending-signups receive the captured
		// email too, so legacy pre-userId rows are reachable by email.
		assert.deepEqual(s.verificationTokenDeleteCalls, [victim.userId]);
		assert.deepEqual(s.pendingSignupDeleteCalls, [
			{ userId: victim.userId, email: victim.email },
		]);

		// Billing side effects fired for the active subscription: deleting the
		// Stripe customer cancels the subscription and detaches the cards.
		assert.deepEqual(s.deleteCustomerCalls, [{ customerId: "cus_u1" }]);
		assert.deepEqual(s.deleteSubscriptionCalls, [victim.userId]);
		assert.deepEqual(s.deleteExportsCalls, [victim.userId]);
		assert.deepEqual(s.revokeIdpCalls, [victim.userId]);
		assert.deepEqual(s.oauthRevocations, [{ userId: victim.userId, cause: "account-deletion" }]);

		// The victim was the only saver of their article, so its global content is
		// purged and the row tombstoned — not just delisted.
		assert.deepEqual(s.purgeContentCalls, ["https://example.com/u1/article"]);
		assert.deepEqual(s.tombstoneCalls, [
			{ url: "https://example.com/u1/article", at: SEED_NOW },
		]);

		// Bystander: everything intact.
		assert.equal((await s.articleStore.findArticlesByUser({ userId: bystander.userId, includeTotal: true })).total, 1);
		assert.equal(await readerReadySlotPresent(s, bystander.userId), true);
		assert.deepEqual(await s.onboarding.getOnboardingSignals({ userId: bystander.userId }), {
			nativeApp: {
				ios: { installed: true, savedArticle: true },
				android: { installed: false, savedArticle: false },
			},
			smartReadlistMinimumReachedAt: SEED_NOW,
			nextReadMinimumReachedAt: SEED_NOW,
			firstInboxArticleQueuedAt: SEED_NOW,
			emailStepMarkedDoneAt: SEED_NOW,
			gmailStepDismissedAt: SEED_NOW,
			onboardingOutstandingVersion: "seeded-version",
			markReadAcrossQueuesAckedAt: undefined,
			deleteArticleAckedAt: undefined,
			deleteArticleAcrossReadlistsAckedAt: SEED_NOW,
		});
		const bystanderSub = await s.subs.findByUserId(bystander.userId);
		assert(bystanderSub, "expected the bystander subscription to survive");
		assert.equal(bystanderSub.status, "active");
		assert.equal(
			(
				await s.inboxEmail.listEmailsByUserId({
					userId: bystander.userId,
					cursor: undefined,
					pageSize: 20,
				})
			).emails.length,
			2,
		);
		assert.equal(
			(
				await s.inboxLink.listLinksByEmail({
					userId: bystander.userId,
					receivedAtMessageId: bystander.ramA,
				})
			).links.length,
			1,
		);
		const bystanderAddress = await s.inboxAddress.findByAddress(
			InboxAddressSchema.parse(bystander.address),
		);
		assert(bystanderAddress, "expected the bystander address to survive");
		assert.equal(bystanderAddress.userId, bystander.userId);
		assert.equal((await s.inboxAddress.listAddressesByUserId(bystander.userId)).length, 1);
		assert.equal(s.oauthDeps.userIdIndex.has(bystander.userId), true);
		assert(await s.auth.getSessionUserId(bystander.sessionId));
		assert.equal(await s.auth.findEmailByUserId(bystander.userId), bystander.email);
	});

	it("converges on redrive when a purge throws mid-loop: the per-user rows are not dropped until every single-saver URL is purged", async () => {
		const s = buildSubject();
		const account = await seedAccount(s, {
			label: "retry",
			email: "retry@example.com",
			subscription: "none",
		});
		s.failPurgeContentOnce();

		// First delivery: purge throws before the rows are deleted, so the record
		// fails and the rows survive for the redrive to re-list.
		const first = await run(s, [{ messageId: "msg", body: bodyFor(account.userId) }]);
		assert.deepEqual(first.batchItemFailures, [{ itemIdentifier: "msg" }]);
		assert.equal((await s.articleStore.findArticlesByUser({ userId: account.userId, includeTotal: true })).total, 1);
		assert.deepEqual(s.purgeContentCalls, []);

		// Redrive: the URL is still listable, so the purge converges and only then
		// are the per-user rows dropped.
		const second = await run(s, [{ messageId: "msg", body: bodyFor(account.userId) }]);
		assert.deepEqual(second.batchItemFailures, []);
		assert.deepEqual(s.purgeContentCalls, ["https://example.com/retry/article"]);
		assert.deepEqual(s.tombstoneCalls, [
			{ url: "https://example.com/retry/article", at: SEED_NOW },
		]);
		assert.equal((await s.articleStore.findArticlesByUser({ userId: account.userId, includeTotal: true })).total, 0);
	});

	it("releases the account's private items while its saved urls are still listed, before dropping its rows", async () => {
		const s = buildSubject();
		const account = await seedAccount(s, {
			label: "release",
			email: "release@example.com",
			subscription: "none",
		});

		const result = await run(s, [{ messageId: "msg", body: bodyFor(account.userId) }]);

		assert.deepEqual(result.batchItemFailures, []);
		assert.deepEqual(s.privateItemReleases, [
			{
				userId: account.userId,
				urls: ["https://example.com/release/article"],
				listedAtRelease: ["https://example.com/release/article"],
			},
		]);
		assert.equal((await s.articleStore.findArticlesByUser({ userId: account.userId, includeTotal: true })).total, 0);
	});

	it("unrefs an audio item's media holdings while the account's saved urls are still listed, before dropping its rows", async () => {
		const audioUploadId = "0123456789abcdef0123456789abcdef";
		const audioUrl = `https://uploads.readplace.invalid/${audioUploadId}`;
		const unrefs: Array<{ uploadId: string; listedAtUnref: string[] }> = [];
		const s = buildSubject({
			releasePrivateItemsFor: (articleStore) => async ({ userId, urls }) =>
				initReleasePrivateItems({
					releasePrivateItem: initReleasePrivateItem({
						findItemOwner: articleStore.findItemOwner,
						steps: initPrivateItemReleaseSteps({
							purgeArticleContent: async () => {},
							deleteMediaObjects: async () => {},
							listMediaKeys: async () => [],
							deleteArticleRow: async () => {},
							mediaObjects: {
								unrefAll: async ({ uploadId }) => {
									unrefs.push({ uploadId, listedAtUnref: (await articleStore.listUserArticleUrls(userId)).sort() });
								},
							},
							deleteUserArticleLinks: async () => {},
							settleStartedCharge: async () => ({ outcome: "not-started" }),
						}),
					}),
				})({ userId, urls }),
		});
		const account = await seedAccount(s, {
			label: "audio",
			email: "audio@example.com",
			subscription: "none",
		});
		await s.articleStore.saveArticle({
			userId: account.userId,
			url: audioUrl,
			metadata: articleMetadata("An uploaded recording"),
			estimatedReadTime: MinutesSchema.parse(47),
			provenance: { kind: "web" },
			savedAt: new Date(),
			saveTrigger: "manual",
		});
		await s.articleStore.recordItemOwner({ url: audioUrl, ownerUserId: account.userId });

		const result = await run(s, [{ messageId: "msg", body: bodyFor(account.userId) }]);

		assert.deepEqual(result.batchItemFailures, []);
		assert.deepEqual(unrefs, [
			{ uploadId: audioUploadId, listedAtUnref: ["https://example.com/audio/article", audioUrl].sort() },
		]);
		assert.equal((await s.articleStore.findArticlesByUser({ userId: account.userId, includeTotal: true })).total, 0);
	});

	it("deletes every highlight of the deleted account and leaves another account's", async () => {
		const s = buildSubject();
		const account = await seedAccount(s, {
			label: "highlighter",
			email: "highlighter@example.com",
			subscription: "none",
		});
		const otherUserId = UserIdSchema.parse("other-highlighter");
		const url = "example.com/highlighted";
		const highlightFor = (highlightId: string) => ({
			exact: "quote",
			prefix: "",
			suffix: "",
			highlightId: HighlightIdSchema.parse(highlightId),
			highlightOf: url,
			start: 0,
			end: 5,
			anchoredContentHash: "hash",
			anchorState: "anchored" as const,
			orderKey: 0,
			createdAt: SEED_NOW,
			updatedAt: SEED_NOW,
			anchorRevision: 0,
		});
		await s.highlights.createHighlight({
			userId: account.userId,
			highlights: [highlightFor("00000000-0000-4000-8000-000000000001")],
			replacedIds: [],
		});
		await s.highlights.createHighlight({
			userId: otherUserId,
			highlights: [highlightFor("00000000-0000-4000-8000-000000000002")],
			replacedIds: [],
		});

		const result = await run(s, [{ messageId: "msg", body: bodyFor(account.userId) }]);

		assert.deepEqual(result.batchItemFailures, []);
		assert.deepEqual(await s.highlights.listArticleHighlights({ userId: account.userId, url }), []);
		assert.equal((await s.highlights.listArticleHighlights({ userId: otherUserId, url })).length, 1);
	});

	it("deletes every reading place of the deleted account and leaves another account's", async () => {
		const s = buildSubject();
		const account = await seedAccount(s, { label: "reader", email: "place-reader@example.com", subscription: "none" });
		const otherUserId = UserIdSchema.parse("other-place-reader");
		const url = "https://example.com/half-read";
		const place = { words: "The paragraph the reader stopped at", block: 4, within: 30 };
		await s.readingPlaces.saveReadingPlace({ userId: account.userId, url, place });
		await s.readingPlaces.saveReadingPlace({ userId: otherUserId, url, place });

		const result = await run(s, [{ messageId: "msg", body: bodyFor(account.userId) }]);

		assert.deepEqual(result.batchItemFailures, []);
		assert.equal((await s.readingPlaces.loadReadingPlaces(account.userId))(url), undefined);
		assert.deepEqual((await s.readingPlaces.loadReadingPlaces(otherUserId))(url), place);
	});

	it("leaves content another user still saves in place — delists the account but never purges a co-saved URL", async () => {
		const s = buildSubject();
		const account = await seedAccount(s, {
			label: "shared",
			email: "shared@example.com",
			subscription: "none",
		});
		// Someone else still has this URL saved.
		s.setOtherSavers("https://example.com/shared/article", 1);

		const result = await run(s, [{ messageId: "msg", body: bodyFor(account.userId) }]);

		assert.deepEqual(result.batchItemFailures, []);
		assert.equal((await s.articleStore.findArticlesByUser({ userId: account.userId, includeTotal: true })).total, 0);
		assert.deepEqual(s.purgeContentCalls, []);
		assert.deepEqual(s.tombstoneCalls, []);
	});

	it("active subscription branch — deletes the Stripe customer (which cancels the sub) and drops the local row", async () => {
		const s = buildSubject();
		const account = await seedAccount(s, {
			label: "active",
			email: "active@example.com",
			subscription: "active",
		});

		const result = await run(s, [{ messageId: "msg", body: bodyFor(account.userId) }]);

		assert.deepEqual(result.batchItemFailures, []);
		assert.deepEqual(s.deleteCustomerCalls, [{ customerId: "cus_active" }]);
		assert.deepEqual(s.deleteSubscriptionCalls, [account.userId]);
		assert.equal(await s.subs.findByUserId(account.userId), undefined);
	});

	it("trialing branch — no Stripe calls, but the row is dropped and all four schedules deleted", async () => {
		const s = buildSubject();
		const account = await seedAccount(s, {
			label: "trial",
			email: "trial@example.com",
			subscription: "trialing",
		});

		const result = await run(s, [{ messageId: "msg", body: bodyFor(account.userId) }]);

		assert.deepEqual(result.batchItemFailures, []);
		assert.deepEqual(s.deleteCustomerCalls, []);
		assert.deepEqual(s.deleteSubscriptionCalls, [account.userId]);
		assert.deepEqual(s.trialEndCalls, [account.userId]);
		assert.deepEqual(s.deferredCancelCalls, [account.userId]);
		assert.deepEqual(s.trialFeedbackCalls, [account.userId]);
		assert.deepEqual(s.trialReminderCalls, [account.userId]);
		assert.deepEqual(s.chargeReminderCalls, [account.userId]);
		assert.deepEqual(s.ageLockDeletionCalls, [account.userId]);
		assert.deepEqual(s.trialNudgeCalls, [
			{ userId: account.userId, kind: "trial_day3" },
			{ userId: account.userId, kind: "trial_day7" },
		]);
	});

	it("founding-member branch — no subscription row, so no billing calls, but the schedules are still deleted", async () => {
		const s = buildSubject();
		const account = await seedAccount(s, {
			label: "founder",
			email: "founder@example.com",
			subscription: "none",
		});

		const result = await run(s, [{ messageId: "msg", body: bodyFor(account.userId) }]);

		assert.deepEqual(result.batchItemFailures, []);
		assert.deepEqual(s.deleteCustomerCalls, []);
		assert.deepEqual(s.deleteSubscriptionCalls, []);
		assert.deepEqual(s.trialEndCalls, [account.userId]);
		assert.deepEqual(s.deferredCancelCalls, [account.userId]);
		assert.deepEqual(s.trialFeedbackCalls, [account.userId]);
		assert.deepEqual(s.trialReminderCalls, [account.userId]);
		assert.deepEqual(s.chargeReminderCalls, [account.userId]);
		assert.deepEqual(s.ageLockDeletionCalls, [account.userId]);
		assert.deepEqual(s.trialNudgeCalls, [
			{ userId: account.userId, kind: "trial_day3" },
			{ userId: account.userId, kind: "trial_day7" },
		]);
	});

	it("a wedge before closeUserAccount keeps the lapsed subscription row, so a still-loginable account is not promoted to founding member", async () => {
		const s = buildSubject();
		const account = await seedAccount(s, {
			label: "lapsed",
			email: "lapsed@example.com",
			subscription: "active",
		});
		await s.subs.markCancelledByUserId({ userId: account.userId });

		// Wedge in the purge loop — after the billing block, before closeUserAccount
		// and the local-row delete.
		s.failPurgeContentOnce();
		const first = await run(s, [{ messageId: "msg-1", body: bodyFor(account.userId) }]);
		assert.deepEqual(first.batchItemFailures, [{ itemIdentifier: "msg-1" }]);

		assert.equal(await s.auth.findEmailByUserId(account.userId), account.email);
		const row = await s.subs.findByUserId(account.userId);
		assert(row, "the lapsed subscription row must survive a wedged scrub");
		assert.equal(resolveEffectiveAccess(row, SEED_NOW).tier, "free");
		assert.deepEqual(s.deleteSubscriptionCalls, []);

		// The redrive completes the scrub: identity gone, then the row dropped.
		const second = await run(s, [{ messageId: "msg-2", body: bodyFor(account.userId) }]);
		assert.deepEqual(second.batchItemFailures, []);
		assert.equal(await s.auth.findEmailByUserId(account.userId), null);
		assert.equal(await s.subs.findByUserId(account.userId), undefined);
		assert.deepEqual(s.deleteSubscriptionCalls, [account.userId]);
	});

	it("is idempotent — a second run against the now-empty account does not throw and reports no failures", async () => {
		const s = buildSubject();
		const account = await seedAccount(s, {
			label: "again",
			email: "again@example.com",
			subscription: "active",
		});

		const first = await run(s, [{ messageId: "msg-1", body: bodyFor(account.userId) }]);
		assert.deepEqual(first.batchItemFailures, []);

		// The identity row is gone, so the second run finds no email (email === null
		// branch) and no subscription — every teardown step is a stable no-op.
		const second = await run(s, [{ messageId: "msg-2", body: bodyFor(account.userId) }]);
		assert.deepEqual(second.batchItemFailures, []);

		// Billing and password-reset only fired on the first, data-bearing run.
		assert.deepEqual(s.deleteCustomerCalls, [{ customerId: "cus_again" }]);
		assert.deepEqual(s.passwordResetCalls, [account.email]);
	});

	it("keeps a deleted account's starter assignment in its original arm, anonymously and once across redeliveries", async () => {
		const s = buildSubject();
		const account = await seedAccount(s, {
			label: "starter",
			email: "starter@example.com",
			subscription: "trialing",
		});
		const assignment = {
			campaignId: "hn-starter-v1",
			arm: "comparison" as const,
			assignedAt: SEED_NOW.toISOString(),
			tier: "trial" as const,
			accountCohort: "existing" as const,
		};
		await s.engagement.assignStarter({
			userId: account.userId,
			revision: 0,
			assignment,
			pack: {
				campaignId: "hn-starter-v1",
				picks: [],
				readlist: ReadlistSlugSchema.parse("hn-picks"),
				readlistLabel: "Hacker News picks",
				selectedAt: SEED_NOW.toISOString(),
				emailStatus: "pending",
			},
		});

		await run(s, [{ messageId: "msg-1", body: bodyFor(account.userId) }]);
		await run(s, [{ messageId: "msg-2", body: bodyFor(account.userId) }]);

		const outcomes = await s.engagement.listStarterObservations("hn-starter-v1");
		expect(outcomes.map((outcome) => outcome.engagement)).toEqual([{ activityRevision: 0, assignment }]);
		expect(outcomes.map((outcome) => outcome.userId)).not.toContain(account.userId);
	});

	it("reports the failing record in batchItemFailures while a second valid record in the same batch still succeeds", async () => {
		const s = buildSubject();
		const poisoned = await seedAccount(s, {
			label: "boom",
			email: "boom@example.com",
			subscription: "active",
		});
		const healthy = await seedAccount(s, {
			label: "ok",
			email: "ok@example.com",
			subscription: "active",
		});
		s.failArticleDeleteFor(poisoned.userId);

		const result = await run(s, [
			{ messageId: "msg-boom", body: bodyFor(poisoned.userId) },
			{ messageId: "msg-ok", body: bodyFor(healthy.userId) },
		]);

		assert.deepEqual(result.batchItemFailures, [{ itemIdentifier: "msg-boom" }]);
		// The healthy record processed to completion despite its sibling failing.
		assert.equal(await s.subs.findByUserId(healthy.userId), undefined);
		assert.equal((await s.articleStore.findArticlesByUser({ userId: healthy.userId, includeTotal: true })).total, 0);
		assert.equal(await s.auth.findEmailByUserId(healthy.userId), null);
	});

	it("invokes revokeExternalIdpTokens exactly once per deletion, without an Apple call for a password account", async () => {
		const s = buildSubject();
		const account = await seedAccount(s, {
			label: "idp",
			email: "idp@example.com",
			subscription: "none",
		});

		await run(s, [{ messageId: "msg", body: bodyFor(account.userId) }]);

		assert.deepEqual(s.revokeIdpCalls, [account.userId]);
		assert.deepEqual(s.appleRevokeCalls, []);
	});

	it("deletes the stored Send to Kindle address with the users row", async () => {
		const s = buildSubject();
		const account = await seedAccount(s, { label: "kindle", email: "kindle@example.com", subscription: "none" });
		await s.auth.setKindleAddress({ userId: account.userId, kindleAddress: KindleAddressSchema.parse("reader@kindle.com") });
		assert.equal((await s.auth.findUserById(account.userId))?.kindleAddress, "reader@kindle.com");

		await run(s, [{ messageId: "msg-kindle", body: bodyFor(account.userId) }]);

		assert.equal(await s.auth.findUserById(account.userId), null);
	});

	it("revokes the Sign in with Apple grant using the refresh token stored on the auth row", async () => {
		const s = buildSubject();
		const created = await s.auth.createAppleUser({
			email: "siwa@example.com",
			userId: UserIdSchema.parse("siwa-user-1"),
			appleRefreshToken: "stored-apple-refresh-token",
			signupOAuthClientId: null,
		});
		assert(created.ok, "expected the Apple user to be created");

		const result = await run(s, [{ messageId: "msg-siwa", body: bodyFor(created.userId) }]);

		assert.deepEqual(result.batchItemFailures, []);
		assert.deepEqual(s.appleRevokeCalls, ["stored-apple-refresh-token"]);
		assert.equal(await s.auth.findUserByEmail("siwa@example.com"), null);
	});

	it("redrive after a failed local subscription delete re-runs the Stripe customer delete idempotently and converges", async () => {
		const s = buildSubject();
		const account = await seedAccount(s, {
			label: "redrive",
			email: "redrive@example.com",
			subscription: "active",
		});

		// First delivery: the Stripe customer delete succeeds, but dropping the
		// local subscription row throws — so the record fails and redrives with the
		// row still present, re-running the billing branch on the retry.
		s.failDeleteSubscriptionOnce();
		const first = await run(s, [{ messageId: "msg-1", body: bodyFor(account.userId) }]);
		assert.deepEqual(first.batchItemFailures, [{ itemIdentifier: "msg-1" }]);

		const second = await run(s, [{ messageId: "msg-2", body: bodyFor(account.userId) }]);
		assert.deepEqual(second.batchItemFailures, []);

		// The customer delete ran on both deliveries; deleting an already-deleted
		// Stripe customer is a 404-idempotent no-op, and there is no separate
		// re-cancel of the already-cancelled subscription — the interleaving that
		// used to throw a non-404 and poison the queue into the DLQ.
		assert.deepEqual(s.deleteCustomerCalls, [
			{ customerId: "cus_redrive" },
			{ customerId: "cus_redrive" },
		]);
		assert.equal(await s.subs.findByUserId(account.userId), undefined);
		assert.equal(await s.auth.findEmailByUserId(account.userId), null);
	});

	it("redrive after a failed raw-email S3 delete re-derives the keys from the surviving rows instead of orphaning them", async () => {
		const s = buildSubject();
		const account = await seedAccount(s, {
			label: "orphan",
			email: "orphan@example.com",
			subscription: "none",
		});

		// First delivery: the raw-email S3 delete throws. The email rows are read
		// (not deleted) before the S3 delete, so they survive the failed record —
		// the keys can be re-derived on the redrive rather than being lost.
		s.failRawEmailDeleteOnce();
		const first = await run(s, [{ messageId: "msg-1", body: bodyFor(account.userId) }]);
		assert.deepEqual(first.batchItemFailures, [{ itemIdentifier: "msg-1" }]);
		assert.deepEqual(s.rawEmailDeleteArgs, []);

		const second = await run(s, [{ messageId: "msg-2", body: bodyFor(account.userId) }]);
		assert.deepEqual(second.batchItemFailures, []);

		// The redrive re-read the surviving rows and re-derived the raw keys, so the
		// .eml objects are deleted rather than left orphaned in S3, and only then
		// were the rows removed.
		assert.equal(s.rawEmailDeleteArgs.length, 2);
		assert.deepEqual(sorted(s.rawEmailDeleteArgs[0]), sorted(account.rawKeys));
		assert.deepEqual(s.rawEmailDeleteArgs[1], []);
		assert.equal(
			(
				await s.inboxEmail.listEmailsByUserId({
					userId: account.userId,
					cursor: undefined,
					pageSize: 20,
				})
			).emails.length,
			0,
		);

		// The per-user schedule deletes run before the injected S3 failure, so the
		// pre-expiry trial-reminder schedule delete fired on both the failed first
		// delivery and the redrive. Being ResourceNotFound-idempotent, the repeat is
		// a no-op — a trialing account that deletes mid-trial leaves no orphaned
		// reminder schedule live at AWS after a redrive.
		assert.deepEqual(s.trialReminderCalls, [account.userId, account.userId]);
		assert.deepEqual(s.chargeReminderCalls, [account.userId, account.userId]);
	});

	it("erases the account's held mail and its raw objects, and leaves another account's", async () => {
		const s = buildSubject();
		const victim = await seedAccount(s, { label: "held-1", email: "held-1@example.com", subscription: "none" });
		const bystander = await seedAccount(s, { label: "held-2", email: "held-2@example.com", subscription: "none" });
		const victimKeys = await seedHeldMail(s, { userId: victim.userId, label: "held-1" });
		await seedHeldMail(s, { userId: bystander.userId, label: "held-2" });

		const result = await run(s, [{ messageId: "msg", body: bodyFor(victim.userId) }]);

		assert.deepEqual(result.batchItemFailures, []);
		assert.deepEqual(sorted(s.rawEmailDeleteArgs[1]), sorted(victimKeys));
		assert.deepEqual(await s.gmailHeldMail.listHeldMailByUserId(victim.userId), []);
		assert.equal((await s.gmailHeldMail.listHeldMailByUserId(bystander.userId)).length, 2);
		assert.ok(s.teardownOrder.lastIndexOf("raw-email") < s.teardownOrder.indexOf("held-mail"));
	});

	it("redrive after a failed held-mail raw delete re-derives the keys from the surviving held-mail rows", async () => {
		const s = buildSubject();
		const account = await seedAccount(s, { label: "held-orphan", email: "held-orphan@example.com", subscription: "none" });
		const heldKeys = await seedHeldMail(s, { userId: account.userId, label: "held-orphan" });

		s.failRawEmailDeleteOnceFor(heldKeys[0]);
		const first = await run(s, [{ messageId: "msg-1", body: bodyFor(account.userId) }]);
		assert.deepEqual(first.batchItemFailures, [{ itemIdentifier: "msg-1" }]);
		assert.equal((await s.gmailHeldMail.listHeldMailByUserId(account.userId)).length, 2);

		const second = await run(s, [{ messageId: "msg-2", body: bodyFor(account.userId) }]);

		assert.deepEqual(second.batchItemFailures, []);
		assert.deepEqual(sorted(s.rawEmailDeleteArgs[s.rawEmailDeleteArgs.length - 1]), sorted(heldKeys));
		assert.deepEqual(await s.gmailHeldMail.listHeldMailByUserId(account.userId), []);
	});

	it("erases the PDF parses kept under the account and no other account's", async () => {
		const s = buildSubject();
		const victim = await seedAccount(s, { label: "pdf-1", email: "pdf-1@example.com", subscription: "none" });
		await seedAccount(s, { label: "pdf-2", email: "pdf-2@example.com", subscription: "none" });

		const result = await run(s, [{ messageId: "msg", body: bodyFor(victim.userId) }]);

		assert.deepEqual(result.batchItemFailures, []);
		assert.deepEqual(s.parsedPdfDeleteArgs, [[`pdf-extract/account/${victim.userId}/`]]);
	});

	it("erases the account's Gmail imports, imported raw mail, message identities and readlist claims, and leaves another account's", async () => {
		const s = buildSubject();
		const victim = await seedAccount(s, { label: "imports-1", email: "imports-1@example.com", subscription: "none" });
		const bystander = await seedAccount(s, { label: "imports-2", email: "imports-2@example.com", subscription: "none" });
		const victimImport = await seedGmailImport(s, victim);
		const bystanderImport = await seedGmailImport(s, bystander);

		const result = await run(s, [{ messageId: "msg", body: bodyFor(victim.userId) }]);

		assert.deepEqual(result.batchItemFailures, []);
		assert.deepEqual(s.rawEmailPrefixDeleteArgs, [[`gmail-import/${victim.userId}`]]);
		assert.deepEqual(await s.gmail.bundle.gmailHistoryImportStore.listJobsByUserId(victim.userId), []);
		assert.equal(await s.identities.find(victimImport.identityKey), undefined);
		assert.equal(await s.gmail.bundle.findReadlistAddress({ userId: victim.userId, readlist: DEFAULT_READLIST_SLUG }), undefined);
		assert.equal(await s.gmail.bundle.findReadlistAddress({ userId: victim.userId, readlist: ReadlistSlugSchema.parse("work") }), undefined);
		assert.equal((await s.gmail.bundle.gmailHistoryImportStore.listJobsByUserId(bystander.userId)).length, 1);
		assert.equal((await s.identities.find(bystanderImport.identityKey))?.userId, bystander.userId);
		assert.equal((await s.gmail.bundle.findReadlistAddress({ userId: bystander.userId, readlist: DEFAULT_READLIST_SLUG }))?.userId, bystander.userId);
	});

	it("erases monitoring checkpoints, mailbox observations and permanent receipts only for the deleted account", async () => {
		const s = buildSubject();
		const victim = await seedAccount(s, { label: "monitor-1", email: "monitor-1@example.com", subscription: "none" });
		const bystander = await seedAccount(s, { label: "monitor-2", email: "monitor-2@example.com", subscription: "none" });
		const monitoring = s.gmail.bundle.gmailMonitoringStore;
		const senderEmail = ForwardableSenderSchema.parse("newsletter@example.com");
		for (const account of [victim, bystander]) {
			const connection = await s.gmail.bundle.gmailConnectionStore.findConnectionByUserId(account.userId);
			assert(connection);
			const checkpoint = {
				userId: account.userId,
				generation: account.userId,
				page: 0,
				mailboxId: account.userId,
				accountEmail: GmailAccountEmailSchema.parse(account.email),
				gatewayAddress: connection.gatewayAddress,
				mode: "complete",
				initializing: false,
				historyId: "100",
				pageToken: undefined,
				scannedCount: 1,
				lastCheckedAt: SEED_NOW.getTime(),
			} satisfies GmailMonitoringCheckpoint;
			assert(await monitoring.startRun({ checkpoint, previous: undefined }));
			assert(await monitoring.observeSender({ checkpoint, observation: { email: senderEmail, name: undefined, approved: true }, notify: true }));
			const notice = await findNotice(monitoring, { userId: account.userId, senderEmail });
			assert(notice);
			assert(await monitoring.claimNotice({ notice, message: { from: "Readplace <hello@readplace.com>", to: account.email, subject: "Choose a readlist", html: "<p>Choose a readlist</p>" } }));
			await monitoring.markNoticeSent({ userId: account.userId, senderEmail });
		}

		assert.deepEqual((await run(s, [{ messageId: "msg", body: bodyFor(victim.userId) }])).batchItemFailures, []);
		assert.equal(await monitoring.findCheckpoint(victim.userId), undefined);
		assert.deepEqual((await monitoring.listObservations({ userId: victim.userId, mailboxId: victim.userId })).observations, []);
		assert.equal(await findNotice(monitoring, { userId: victim.userId, senderEmail }), undefined);
		assert.equal((await monitoring.findCheckpoint(bystander.userId))?.historyId, "100");
		assert.equal((await monitoring.listObservations({ userId: bystander.userId, mailboxId: bystander.userId })).observations.length, 1);
		assert.equal((await findNotice(monitoring, { userId: bystander.userId, senderEmail }))?.status, "sent");
	});

	it("erases the deleted account's transcript allowance day and charge rows and leaves another account's", async () => {
		const s = buildSubject();
		const victim = await seedAccount(s, { label: "quota-1", email: "quota-1@example.com", subscription: "none" });
		const bystander = await seedAccount(s, { label: "quota-2", email: "quota-2@example.com", subscription: "none" });
		const { chargeTranscriptQuota } = initInMemoryTranscriptCharge({
			rows: s.transcriptQuotaRows,
			allowanceSeconds: 1250,
			now: () => SEED_NOW,
		});
		for (const account of [victim, bystander]) {
			await chargeTranscriptQuota({ userId: account.userId, uploadId: "0123456789abcdef0123456789abcdef", attempt: 1, seconds: 600 });
		}
		const rowsOf = (userId: string) =>
			[...s.transcriptQuotaRows.charges, ...s.transcriptQuotaRows.spentSeconds].filter(([key]) => key.startsWith(`${userId}#`));
		const day = SEED_NOW.toISOString().slice(0, 10);

		assert.deepEqual((await run(s, [{ messageId: "msg", body: bodyFor(victim.userId) }])).batchItemFailures, []);

		assert.deepEqual(rowsOf(victim.userId), []);
		assert.deepEqual(rowsOf(bystander.userId), [
			[`${bystander.userId}#0123456789abcdef0123456789abcdef#1`, { seconds: 600, state: "reserved", day }],
			[`${bystander.userId}#${day}`, 600],
		]);
	});

	it("runs the Gmail teardown before the addresses are tombstoned", async () => {
		const s = buildSubject();
		const account = await seedAccount(s, {
			label: "order",
			email: "order@example.com",
			subscription: "none",
		});

		const result = await run(s, [{ messageId: "msg", body: bodyFor(account.userId) }]);

		assert.deepEqual(result.batchItemFailures, []);
		assert.deepEqual(s.teardownOrder, ["raw-email", "raw-email", "held-mail", "imported-raw-email", "imports", "identities", "rewrite", "readlist-claims", "tombstone", "user-articles", "saved-links"]);
	});

	it("sweeps saved links after deleting the user's articles", async () => {
		const s = buildSubject();
		const account = await seedAccount(s, { label: "sweep", email: "sweep@example.com", subscription: "none" });

		await run(s, [{ messageId: "msg", body: bodyFor(account.userId) }]);

		assert.deepEqual(
			s.teardownOrder.filter((step) => step === "user-articles" || step === "saved-links"),
			["user-articles", "saved-links"],
		);
	});

	it("a saved link written between those two steps does not survive", async () => {
		const s = buildSubject();
		const account = await seedAccount(s, { label: "race", email: "race@example.com", subscription: "none" });
		const url = "https://example.com/written-during-erasure";
		s.onUserArticlesDeleted(async (userId) => {
			await s.inboxSavedLink.markLinkSaved({ userId, url });
		});

		const result = await run(s, [{ messageId: "msg", body: bodyFor(account.userId) }]);

		assert.deepEqual(result.batchItemFailures, []);
		assert.equal((await s.inboxSavedLink.findSavedLinks({ userId: account.userId, urls: [url] })).size, 0);
	});

	it("redrives when Google cannot revoke the grant, then completes on the retry", async () => {
		const s = buildSubject();
		const account = await seedAccount(s, {
			label: "revoke-fail",
			email: "revoke-fail@example.com",
			subscription: "none",
		});
		s.failGmailRevokeOnce();

		const first = await run(s, [{ messageId: "msg-1", body: bodyFor(account.userId) }]);
		assert.deepEqual(first.batchItemFailures, [{ itemIdentifier: "msg-1" }]);
		assert.equal(
			(await s.gmail.bundle.gmailCredentialsStore.findCredentialsByUserId(account.userId))?.refreshToken,
			"gmail-revoke-fail",
		);
		assert.equal(await s.auth.findEmailByUserId(account.userId), account.email);

		const second = await run(s, [{ messageId: "msg-2", body: bodyFor(account.userId) }]);
		assert.deepEqual(second.batchItemFailures, []);
		assert.equal(
			(await s.gmail.bundle.gmailCredentialsStore.findCredentialsByUserId(account.userId))?.refreshToken,
			undefined,
		);
		assert.equal(await s.auth.findEmailByUserId(account.userId), null);
	});

	it("erases an account whose earlier Gmail disconnect left only a stray discovery row", async () => {
		const s = buildSubject();
		const account = await seedAccount(s, {
			label: "stray",
			email: "stray@example.com",
			subscription: "none",
		});
		await s.gmail.bundle.gmailConnectionStore.deleteConnection(account.userId);
		await s.gmail.bundle.gmailCredentialsStore.deleteCredentials(account.userId);
		await s.gmail.bundle.gmailSenderStore.deleteAllSendersByUserId(account.userId);
		assert(
			await s.gmail.bundle.gmailDiscoveryStore.findDiscoveryByUserId(account.userId),
			"the stray discovery row must survive the simulated crash",
		);

		const result = await run(s, [{ messageId: "msg", body: bodyFor(account.userId) }]);

		assert.deepEqual(result.batchItemFailures, []);
		assert.equal(await s.gmail.bundle.gmailDiscoveryStore.findDiscoveryByUserId(account.userId), undefined);
		assert.deepEqual(s.rewriteCalls, []);
		assert.deepEqual(s.gmailRevokeTokens, []);
		assert.equal(await s.auth.findEmailByUserId(account.userId), null);
	});

	it("erases the mappings kept for every Gmail account of a reader who had already disconnected, and leaves another reader's", async () => {
		const s = buildSubject();
		const victim = await seedAccount(s, { label: "kept", email: "kept@example.com", subscription: "none" });
		const bystander = await seedAccount(s, { label: "kept-bystander", email: "kept-bystander@example.com", subscription: "none" });
		const mappings = s.gmail.bundle.gmailMappingStore;
		const personal = GmailAccountEmailSchema.parse("kept@gmail.com");
		const work = GmailAccountEmailSchema.parse("kept@work.example");
		const senderEmail = ForwardableSenderSchema.parse("newsletter@example.com");
		await mappings.addSenderToFilter({ userId: victim.userId, accountEmail: personal, senderEmail });
		await mappings.addSenderToFilter({ userId: victim.userId, accountEmail: work, senderEmail });
		await mappings.addSenderToFilter({ userId: bystander.userId, accountEmail: personal, senderEmail });
		await s.gmail.bundle.gmailConnectionStore.deleteConnection(victim.userId);

		const result = await run(s, [{ messageId: "msg", body: bodyFor(victim.userId) }]);

		assert.deepEqual(result.batchItemFailures, []);
		assert.deepEqual(await mappings.listMappingsByUserId(victim.userId), []);
		assert.deepEqual(
			(await mappings.listMappingsByUserId(bystander.userId)).map((mapping) => [mapping.accountEmail, mapping.senderEmail]),
			[[personal, senderEmail]],
		);
	});

	it("erases kept mappings even when the Gmail teardown stalls on Google", async () => {
		const s = buildSubject();
		const account = await seedAccount(s, { label: "kept-stalled", email: "kept-stalled@example.com", subscription: "none" });
		const mappings = s.gmail.bundle.gmailMappingStore;
		await mappings.addSenderToFilter({
			userId: account.userId,
			accountEmail: GmailAccountEmailSchema.parse("kept-stalled@gmail.com"),
			senderEmail: ForwardableSenderSchema.parse("newsletter@example.com"),
		});
		s.failGmailRevokeOnce();

		const result = await run(s, [{ messageId: "msg", body: bodyFor(account.userId) }]);

		assert.deepEqual(result.batchItemFailures, [{ itemIdentifier: "msg" }]);
		assert.deepEqual(await mappings.listMappingsByUserId(account.userId), []);
	});
});
