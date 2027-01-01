import { initInMemoryIsAccountLive } from "@packages/test-fixtures/providers/auth";
import { initSaveInboxLink } from "./domain/inbox/save-inbox-link";
import assert from "node:assert";
import { randomUUID } from "node:crypto";
import {
	AliasNameSchema,
	EmailLinkOrdinalSchema,
	InboxAddressSchema,
	MessageIdSchema,
} from "@packages/domain/inbox";
import type { InboxEmailEntry } from "@packages/domain/inbox";
import { type ReadlistFitOverriddenLogLine, ReadlistSlugSchema } from "@packages/domain/readlist";
import { initFindSavedArticleForLink } from "@packages/article-store";
import { initReplaySaveIdentity, initResolveCanonicalIdentity } from "@packages/save-article";
import type { UserId } from "@packages/domain/user";
import { Logger, consoleLogger, formatErrorLogLine } from "@packages/logger";
import { SESSION_COOKIE_NAME, initResolveLogin } from "@packages/web-session";
import type { ResolveLogin } from "@packages/web-session";
import {
	TEST_APP_ORIGIN,
	createDefaultTestAppFixture,
} from "@packages/test-fixtures";
import { MAX_PORT_ATTEMPTS, findAvailablePort } from "@packages/find-available-port";
import { type AnalyticsEvent, isHttpsOrigin } from "@packages/web-analytics";
import { requireEnv } from "@packages/require-env";
import { createInboxApp, PORT } from "./app";
import { initFindSavedTrackerDestination } from "./domain/inbox/find-saved-tracker-destination";
import { initInMemoryRemovedLinks } from "@packages/test-fixtures/providers/article-store";

const logger = Logger.from(consoleLogger);

/** Local dev needs no AWS: in-memory stores seeded with a fixed dev user and a
 * couple of example newsletters, and a resolveLogin pinned to that user so
 * every request lands signed in (there is no /login here — hutch owns it). */
const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);

const RECIPIENT = InboxAddressSchema.parse("in-3f9a2c@read.place");

function emailEntry(
	userId: UserId,
	input: { messageId: string; receivedAt: string; senderEmail: string; subject: string },
): InboxEmailEntry {
	const messageId = MessageIdSchema.parse(input.messageId);
	return {
		userId,
		recipientAddress: RECIPIENT,
		senderEmail: input.senderEmail,
		subject: input.subject,
		status: "received",
		rawEmailS3Key: `inbound/${messageId}`,
		bodyS3Key: `content/${messageId}/content.html`,
		linkCounts: undefined,
		messageId,
		receivedAt: input.receivedAt,
		receivedAtMessageId: `${input.receivedAt}#${messageId}`,
	};
}

async function main(): Promise<void> {
	const created = await fixture.auth.createUser({
		email: "dev@readplace.com",
		password: "password123",
	});
	assert(created.ok, "seeding the dev user must succeed on a fresh in-memory store");
	const userId = created.userId;

	await fixture.inboxAddress.inboxAddressStore.createAddress({
		userId,
		domain: fixture.inboxAddress.inboxAddressDomain,
		name: AliasNameSchema.parse("dev"),
		purpose: "user-alias",
		deliveryMode: "links",
	});

	const receivedAt = new Date(Date.now() - 3_600_000).toISOString();
	const withLinks = emailEntry(userId, {
		messageId: "<digest@dev>",
		receivedAt,
		senderEmail: "news@example.com",
		subject: "Weekly digest",
	});
	await fixture.inboxEmail.inboxEmailStore.putEmail(withLinks);
	await fixture.inboxEmail.inboxEmailStore.putEmail(
		emailEntry(userId, {
			messageId: "<welcome@dev>",
			receivedAt: new Date(Date.now() - 7_200_000).toISOString(),
			senderEmail: "hello@example.com",
			subject: "Welcome to the newsletter",
		}),
	);
	await fixture.inboxEmail.inboxEmailLinkStore.putLink({
		userId,
		receivedAtMessageId: withLinks.receivedAtMessageId,
		ordinal: EmailLinkOrdinalSchema.parse("0000"),
		url: "https://example.com/first-post",
		resolvedUrl: undefined,
		status: "crawled",
		title: "An example crawled article",
		excerpt: "A short excerpt stored with the crawl outcome.",
		siteName: "Example",
		imageUrl: undefined,
		failureReason: undefined,
		skipReason: undefined,
		anchorText: undefined,
	});
	await fixture.inboxEmail.inboxEmailLinkStore.putLink({
		userId,
		receivedAtMessageId: withLinks.receivedAtMessageId,
		ordinal: EmailLinkOrdinalSchema.parse("0001"),
		url: "https://example.com/second-post",
		resolvedUrl: undefined,
		status: "crawled",
		title: "Another crawled article",
		excerpt: "This article remains in All even when it does not fit Work.",
		siteName: "Example",
		imageUrl: undefined,
		failureReason: undefined,
		skipReason: undefined,
		anchorText: undefined,
	});
	await fixture.inboxEmail.inboxEmailLinkStore.putLink({
		userId,
		receivedAtMessageId: withLinks.receivedAtMessageId,
		ordinal: EmailLinkOrdinalSchema.parse("0002"),
		url: "https://example.com/unsubscribe?token=dev",
		resolvedUrl: undefined,
		status: "skipped",
		title: undefined,
		excerpt: undefined,
		siteName: undefined,
		imageUrl: undefined,
		failureReason: undefined,
		skipReason: "list-unsubscribe",
		anchorText: undefined,
	});
	await fixture.inboxEmail.inboxEmailStore.setEmailLinkCounts({
		userId,
		receivedAtMessageId: withLinks.receivedAtMessageId,
		linkCounts: { kept: 2, skipped: 1, truncated: false },
	});
	await fixture.inboxEmail.inboxEmailLinkStore.putLinksMeta({
		userId,
		receivedAtMessageId: withLinks.receivedAtMessageId,
		meta: {
			truncated: false,
			extractionFailed: false,
			eligibleArticleCount: 2,
			savesHeld: false,
			selectedReadlists: [
				{ readlist: ReadlistSlugSchema.parse("work"), label: "Work" },
				{ readlist: ReadlistSlugSchema.parse("science"), label: "Science" },
				{ readlist: ReadlistSlugSchema.parse("weekend"), label: "Weekend reading" },
			],
		},
	});
	await fixture.inboxEmail.inboxEmailLinkStore.putReadlistOutcome({
		userId,
		receivedAtMessageId: withLinks.receivedAtMessageId,
		outcome: {
			readlist: ReadlistSlugSchema.parse("work"),
			readlistLabel: "Work",
			decision: "filtered",
			fit: [
				{ ordinal: EmailLinkOrdinalSchema.parse("0000"), verdict: "keep", reason: "Engineering practice" },
				{ ordinal: EmailLinkOrdinalSchema.parse("0001"), verdict: "drop", reason: "Outside engineering practice" },
			],
		},
	});
	await fixture.inboxEmail.inboxEmailLinkStore.putReadlistOutcome({
		userId,
		receivedAtMessageId: withLinks.receivedAtMessageId,
		outcome: {
			readlist: ReadlistSlugSchema.parse("science"),
			readlistLabel: "Science",
			decision: "failed",
			fit: [],
		},
	});
	for (const url of ["https://example.com/first-post", "https://example.com/second-post"]) {
		await fixture.inboxEmail.inboxSavedLinkStore.markLinkSaved({ userId, url });
	}

	// The fixed dev login rides the real session boundary: a session minted at
	// boot is resolved on every request as if its cookie were always present, so
	// the principal is branded by the same code path production uses.
	const sessionId = await fixture.auth.createSession({ userId, emailVerified: true });
	const sessionResolveLogin = initResolveLogin({
		getSessionUserId: fixture.auth.getSessionUserId,
		logger,
	});
	const resolveLogin: ResolveLogin = () =>
		sessionResolveLogin(`${SESSION_COOKIE_NAME}=${sessionId}`);

	const app = createInboxApp(
		{
			inboxAddressDomain: fixture.inboxAddress.inboxAddressDomain,
			imagesCdnBaseUrl: "https://cdn.readplace.com",
		},
		{
			resolveLogin,
			findUserById: fixture.auth.findUserById,
			markSessionEmailVerified: fixture.auth.markSessionEmailVerified,
			findSubscriptionByUserId: fixture.subscriptionProviders.findByUserId,
			inboxAddressStore: fixture.inboxAddress.inboxAddressStore,
			inboxEmailStore: fixture.inboxEmail.inboxEmailStore,
			inboxEmailLinkStore: fixture.inboxEmail.inboxEmailLinkStore,
			inboxSavedLinkStore: fixture.inboxEmail.inboxSavedLinkStore,
			readEmailContent: async () => "<p>Example newsletter body for local dev.</p>",
			saveInboxLink: initSaveInboxLink({
				isAccountLive: initInMemoryIsAccountLive({ findUserById: fixture.auth.findUserById }),
				...fixture.articleStore,
				logError: fixture.shared.logError,
				publishLinkQueued: fixture.inboxEmail.inboxSavedLinkStore.markLinkSaved,
				publishEmailOutputSaved: async () => {},
				publishSubmitLink: async (input) => { logger.info("[dev] submit-link", input); },
			}),
			publishFileArticleIntoReadlist: async (detail) => {
				logger.info("[dev] file-article-into-readlist", detail);
			},
			publishCrawlPreview: async (input) => {
				logger.info("[dev] crawl-email-link-preview", input);
			},
			publishSavedLinkTriaged: async (input) => {
				logger.info("[dev] email-links-triaged", input);
			},
			findSavedTrackerDestination: initFindSavedTrackerDestination({
				findIdentityRow: fixture.articleStore.findIdentityRow,
			}),
			findQueueRowKeys: fixture.articleStore.findQueueRowKeys,
			findSavedArticleForLink: initFindSavedArticleForLink({
				replaySaveIdentity: initReplaySaveIdentity({ findIdentityRow: fixture.articleStore.findIdentityRow }),
				resolveCanonicalIdentity: initResolveCanonicalIdentity({
					findIdentityRow: fixture.articleStore.findIdentityRow,
				}),
				findArticleById: fixture.articleStore.findArticleById,
			}),
			listReadlistFitOverrides: fixture.articleStore.listReadlistFitOverrides,
			recordReadlistFitOverride: fixture.articleStore.recordReadlistFitOverride,
			deleteReadlistFitOverride: fixture.articleStore.deleteReadlistFitOverride,
			deleteReadlistArticleByUrl: fixture.articleStore.deleteReadlistArticleByUrl,
			listUserSavesForUrl: fixture.articleStore.listUserSavesForUrl,
			publishLinkDequeued: async (input) => {
				logger.info("[dev] link-dequeued", input);
			},
			fitChoiceLog: Logger.fromJSON<ReadlistFitOverriddenLogLine>(),
			recordEngagementActivity: fixture.engagementStarter.recordEngagementActivity,
			logError: (message, error) =>
				logger.error(formatErrorLogLine({ message, error, now: () => new Date() })),
			now: () => new Date(),
			analyticsLogger: Logger.fromJSON<AnalyticsEvent>(),
			salt: requireEnv("ANALYTICS_SALT"),
			generateVisitorId: randomUUID,
			secureCookies: isHttpsOrigin(requireEnv("APP_ORIGIN")),
			ownHost: new URL(requireEnv("APP_ORIGIN")).hostname,
			appOrigin: requireEnv("APP_ORIGIN"),
			edgeSecret: requireEnv("SSR_EDGE_SECRET"),
		hasNewsletterLink: initInMemoryRemovedLinks({
				readNewsletterLinkRows: fixture.articleStore.readNewsletterLinkRows,
				listAllUserHighlights: async () => [],
			}).hasNewsletterLink,
			hasHeldLinks: fixture.articleStore.hasHeldLinks,
			findSavedLinksJob: fixture.articleStore.findSavedLinksJob,
			requestSavedLinksJob: fixture.articleStore.requestSavedLinksJob,
			withdrawSavedLinksJob: fixture.articleStore.withdrawSavedLinksJob,
			publishRunSavedLinksJob: async (detail) => {
				logger.info(
					`[inbox-dev] RunSavedLinksJobCommand ${detail.job.action} ${detail.jobId}`,
				);
			},
		},
	);

	// Never fight another process for the port: a second checkout of this repo
	// running its own dev server would otherwise keep answering on it, and the
	// browser would show a running app serving that checkout's code.
	const port = await findAvailablePort({ preferredPort: PORT, maxAttempts: MAX_PORT_ATTEMPTS });
	app.listen(port).on("listening", () => {
		logger.info(`inbox is running on http://localhost:${port}/inbox`);
	});
}

void main();
