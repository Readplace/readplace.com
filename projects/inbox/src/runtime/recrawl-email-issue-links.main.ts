import { randomUUID } from "node:crypto";
import { SQSClient } from "@aws-sdk/client-sqs";
import { PreviewAttemptIdSchema } from "@packages/domain/inbox";
import { EventBridgeClient, initEventBridgePublisher, initSqsChangeVisibility } from "@packages/infra-components/runtime";
import { consoleLogger, Logger } from "@packages/logger";
import { createDynamoDocumentClient } from "@packages/storage-client";
import { initDynamoDbInboxEmail, initDynamoDbInboxEmailLink } from "@packages/inbox-store";
import { readEnv } from "@packages/require-env";
import { hasPaidFeatures, initDynamoDbSubscriptionRead, resolveEffectiveAccess } from "@packages/subscription-access";
import { initRecrawlEmailIssueLinksHandler } from "./domain/inbox/recrawl-email-issue-links-handler";
import { RECRAWL_EMAIL_ISSUE_LINKS_ENV } from "./recrawl-email-issue-links.env";

const env = readEnv(RECRAWL_EMAIL_ISSUE_LINKS_ENV);

const dynamoClient = createDynamoDocumentClient();
const logger = Logger.from(consoleLogger);
const now = () => new Date();

const inboxEmailStore = initDynamoDbInboxEmail({
	client: dynamoClient,
	tableName: env.DYNAMODB_INBOX_EMAILS_TABLE,
});
const inboxEmailLinkStore = initDynamoDbInboxEmailLink({
	client: dynamoClient,
	tableName: env.DYNAMODB_INBOX_EMAIL_LINKS_TABLE,
});
const { findByUserId } = initDynamoDbSubscriptionRead({
	client: dynamoClient,
	tableName: env.DYNAMODB_SUBSCRIPTION_PROVIDERS_TABLE,
});
const { publishEvent } = initEventBridgePublisher({
	client: new EventBridgeClient({}),
	eventBusName: env.EVENT_BUS_NAME,
});

export const handler = initRecrawlEmailIssueLinksHandler({
	findLinkSweep: inboxEmailStore.findLinkSweep,
	recordLinkSweepCursor: inboxEmailStore.recordLinkSweepCursor,
	completeLinkSweep: inboxEmailStore.completeLinkSweep,
	releaseLinkSweep: inboxEmailStore.releaseLinkSweep,
	findLinksMeta: inboxEmailLinkStore.findLinksMeta,
	listLinksPage: inboxEmailLinkStore.listLinksPage,
	getLink: inboxEmailLinkStore.getLink,
	claimLinkPreviewAttempt: inboxEmailLinkStore.claimLinkPreviewAttempt,
	hasPreviewAccess: async (userId) => hasPaidFeatures(resolveEffectiveAccess(await findByUserId(userId), now())),
	publishEvent,
	newAttemptId: () => PreviewAttemptIdSchema.parse(randomUUID()),
	changeVisibility: initSqsChangeVisibility({
		client: new SQSClient({}),
		queueUrl: env.RECRAWL_EMAIL_ISSUE_LINKS_QUEUE_URL,
	}),
	random: Math.random,
	now,
	logger,
});
