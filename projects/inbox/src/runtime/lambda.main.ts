import { initDynamoDbIsAccountLive } from "@packages/account-liveness";
import { initSaveInboxLinkWithEvents } from "./providers/save-inbox-link";
import { randomUUID } from "node:crypto";
import type { Handler } from "aws-lambda";
import type { Request, Response } from "express";
import express from "express";
import helmet from "helmet";
import compression from "compression";
import serverless from "serverless-http";
import { S3Client } from "@aws-sdk/client-s3";
import { Logger, consoleLogger, formatErrorLogLine } from "@packages/logger";
import { createDynamoDocumentClient } from "@packages/storage-client";
import { initResolveWebsiteLogin } from "@packages/web-session";
import {
	initDynamoDbInboxAddress,
	initDynamoDbInboxEmail,
	initDynamoDbInboxEmailLink,
	initDynamoDbInboxSavedLink,
} from "@packages/inbox-store";
import {
	initCanonicalAliasStore,
	initDynamoDbEngagementActivity,
	initDynamoDbReadlistFitOverrides,
	initDynamoDbFindQueueRowKeys,
	initDynamoDbSavedArticleStore,
	initFindSavedArticleForLink,
	initS3ReadContent,
	initDynamoDbRemovedLinks,
	initDynamoDbSavedLinksJob,
} from "@packages/article-store";
import {
	CrawlEmailLinkPreview,
	EmailLinksTriagedEvent,
	FileArticleIntoReadlistCommand,
	LinkDequeuedEvent,
	RunSavedLinksJobCommand,
} from "@packages/infra-components";
import type { ReadlistFitOverriddenLogLine } from "@packages/domain/readlist";
import { initReplaySaveIdentity, initResolveCanonicalIdentity } from "@packages/save-article";
import { EventBridgeClient, initEventBridgePublisher } from "@packages/infra-components/runtime";
import { initDynamoDbSubscriptionRead } from "@packages/subscription-access";
import { type AnalyticsEvent, isHttpsOrigin } from "@packages/web-analytics";
import { getEnv, requireEnv } from "@packages/require-env";
import { createInboxApp, PORT } from "./app";
import { initFindSavedTrackerDestination } from "./domain/inbox/find-saved-tracker-destination";
import { initDynamoDbUserStanding } from "./providers/user-standing/dynamodb-user-standing";

const lambda = !!getEnv("AWS_LAMBDA_FUNCTION_NAME");

const logger = Logger.from(consoleLogger);

const client = createDynamoDocumentClient();
const s3Client = new S3Client({});

const sessionsTableName = requireEnv("DYNAMODB_SESSIONS_TABLE");

const resolveLogin = initResolveWebsiteLogin({
	client,
	sessionsTableName,
	salt: requireEnv("ANALYTICS_SALT"),
	now: () => new Date(),
	logger,
	journalLogger: Logger.fromJSON<Record<string, unknown>>(),
});

const usersTableName = requireEnv("DYNAMODB_USERS_TABLE");

const userStanding = initDynamoDbUserStanding({
	client,
	tableNames: {
		users: usersTableName,
		sessions: sessionsTableName,
	},
});

const subscriptionRead = initDynamoDbSubscriptionRead({
	client,
	tableName: requireEnv("DYNAMODB_SUBSCRIPTION_PROVIDERS_TABLE"),
});

const { publishEvent } = initEventBridgePublisher({
	client: new EventBridgeClient({}),
	eventBusName: requireEnv("EVENT_BUS_NAME"),
});

const articlesTableName = requireEnv("DYNAMODB_ARTICLES_TABLE");
const userArticlesTableName = requireEnv("DYNAMODB_USER_ARTICLES_TABLE");
const readlistFitOverrides = initDynamoDbReadlistFitOverrides({ client, userArticlesTableName, now: () => new Date() });
const savedArticleStore = initDynamoDbSavedArticleStore({
	client,
	tableName: articlesTableName,
	userArticlesTableName,
	logger,
	now: () => new Date(),
});
const { findIdentityRow } = initCanonicalAliasStore({ client, tableName: articlesTableName });
const savedLinksJob = initDynamoDbSavedLinksJob({
	client,
	userArticlesTableName,
});
const removedLinks = initDynamoDbRemovedLinks({
	client,
	userArticlesTableName,
	articlesTableName,
});
const findSavedArticleForLink = initFindSavedArticleForLink({
	resolveCanonicalIdentity: initResolveCanonicalIdentity({ findIdentityRow }),
	replaySaveIdentity: initReplaySaveIdentity({ findIdentityRow }),
	findArticleById: savedArticleStore.findArticleById,
});

const contentBucketName = requireEnv("CONTENT_BUCKET_NAME");
const readEmailContent = initS3ReadContent({
	send: (cmd) => s3Client.send(cmd),
	readContentLocation: async (id) => ({ bucket: contentBucketName, key: id.toS3ContentKey() }),
});

const application = express()
	.disable("x-powered-by")
	.use(helmet({ contentSecurityPolicy: false }))
	.use(
		compression({
			filter: (req: Request, res: Response) =>
				lambda ? compression.filter(req, res) : false,
		}),
	)
	.use(
		createInboxApp(
			{
				inboxAddressDomain: requireEnv("INBOX_ADDRESS_DOMAIN"),
				imagesCdnBaseUrl: requireEnv("IMAGES_CDN_BASE_URL"),
			},
			{
				resolveLogin,
				findUserById: userStanding.findUserById,
				markSessionEmailVerified: userStanding.markSessionEmailVerified,
				findSubscriptionByUserId: subscriptionRead.findByUserId,
				inboxAddressStore: initDynamoDbInboxAddress({
					client,
					tableName: requireEnv("DYNAMODB_INBOX_ADDRESSES_TABLE"),
					now: () => new Date(),
				}),
				inboxEmailStore: initDynamoDbInboxEmail({
					client,
					tableName: requireEnv("DYNAMODB_INBOX_EMAILS_TABLE"),
				}),
				inboxEmailLinkStore: initDynamoDbInboxEmailLink({
					client,
					tableName: requireEnv("DYNAMODB_INBOX_EMAIL_LINKS_TABLE"),
				}),
				inboxSavedLinkStore: initDynamoDbInboxSavedLink({
					client,
					tableName: requireEnv("DYNAMODB_INBOX_SAVED_LINKS_TABLE"),
					now: () => new Date(),
				}),
				readEmailContent,
				findSavedTrackerDestination: initFindSavedTrackerDestination({ findIdentityRow }),
				findQueueRowKeys: initDynamoDbFindQueueRowKeys({ client, userArticlesTableName }),
				saveInboxLink: initSaveInboxLinkWithEvents({
					store: savedArticleStore,
					isAccountLive: initDynamoDbIsAccountLive({ client, usersTableName }),
					findIdentityRow,
					logger,
					publishEvent,
				}),
				publishCrawlPreview: (input) => publishEvent(CrawlEmailLinkPreview, input),
				publishSavedLinkTriaged: (input) => publishEvent(EmailLinksTriagedEvent, input),
				publishFileArticleIntoReadlist: (detail) => publishEvent(FileArticleIntoReadlistCommand, detail),
				findSavedArticleForLink,
				listReadlistFitOverrides: readlistFitOverrides.listReadlistFitOverrides,
				recordReadlistFitOverride: readlistFitOverrides.recordReadlistFitOverride,
				deleteReadlistFitOverride: readlistFitOverrides.deleteReadlistFitOverride,
				deleteReadlistArticleByUrl: readlistFitOverrides.deleteReadlistArticleByUrl,
				listUserSavesForUrl: savedArticleStore.listUserSavesForUrl,
				publishLinkDequeued: (input) => publishEvent(LinkDequeuedEvent, input),
				fitChoiceLog: Logger.fromJSON<ReadlistFitOverriddenLogLine>(),
				recordEngagementActivity: initDynamoDbEngagementActivity({
					client,
					onboardingTableName: requireEnv("DYNAMODB_ONBOARDING_TABLE"),
				}).recordEngagementActivity,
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
				hasNewsletterLink: removedLinks.hasNewsletterLink,
				hasHeldLinks: removedLinks.hasHeldLinks,
				findSavedLinksJob: savedLinksJob.findSavedLinksJob,
				requestSavedLinksJob: savedLinksJob.requestSavedLinksJob,
				withdrawSavedLinksJob: savedLinksJob.withdrawSavedLinksJob,
				publishRunSavedLinksJob: (detail) =>
					publishEvent(RunSavedLinksJobCommand, detail),
			},
		),
	);

if (!lambda) {
	application.listen(PORT).on("listening", () => {
		logger.info(`inbox is running on http://localhost:${PORT}`);
	});
}

export const handler: Handler = lambda ? serverless(application) : () => {};
