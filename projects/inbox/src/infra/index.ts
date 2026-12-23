import { INBOX_MAX_LINKS_PER_EMAIL } from "@packages/domain/inbox";
import * as aws from "@pulumi/aws";
import * as pulumi from "@pulumi/pulumi";
import {
	attachDlqConsumer,
	curlImpersonateLayerArnFromPlatformStack,
	APIGatewayLambdaRoute,
	DynamoDBAccess,
	EventBus,
	Lambda,
	S3ReadWrite,
	SharedDlq,
	Sqs,
	SqsBackedLambda,
	ssrEdgeSecretFromPlatformStack,
} from "@packages/infra-components/infra";
import {
	ConfirmGmailForwardingCommand,
	CrawlEmailLinkPreview,
	EmailLinksFilteredEvent,
	EmailOutputSavedToAllEvent,
	EmailOutputsSelectedEvent,
	EmailLinksFilterFailedEvent,
	EmailReceivedEvent,
	GmailHistoryImportMessageFetchedEvent,
	GMAIL_FORWARDING_CONFIRM_FAILED_EVENT,
	GMAIL_FORWARDING_CONFIRM_FAILED_METRIC,
	GMAIL_METRIC_NAMESPACE,
	INBOX_DLQ_SOURCES,
	LinkDequeuedEvent,
	LinkQueueFailedEvent,
	LinkQueuedEvent,
	RecrawlEmailIssueLinksCommand,
} from "@packages/infra-components";
import { requireEnv } from "@packages/require-env";
import { InboxMail } from "./inbox-mail";
import { InboxStorage } from "./inbox-storage";
import { INBOX_WEB_ENV } from "../runtime/lambda.env";
import { CONFIRM_GMAIL_FORWARDING_ENV } from "../runtime/confirm-gmail-forwarding.env";
import { CRAWL_EMAIL_LINK_PREVIEW_ENV } from "../runtime/crawl-email-link-preview.env";
import { EXTRACT_EMAIL_LINKS_ENV } from "../runtime/extract-email-links.env";
import { GMAIL_RAW_CLEANUP_ENV } from "../runtime/gmail-raw-cleanup.env";
import { GMAIL_IMPORT_COMPLETION_ENV } from "../runtime/gmail-import-completion.env";
import { INBOX_FAILURES_DLQ_ENV } from "../runtime/inbox-failures-dlq.env";
import { INGEST_GMAIL_IMPORT_ENV } from "../runtime/ingest-gmail-import.env";
import { RECEIVE_EMAIL_ENV } from "../runtime/receive-email.env";
import { RECORD_EMAIL_LINKS_FILTERED_ENV } from "../runtime/record-email-links-filtered.env";
import { RECORD_LINK_QUEUED_ENV } from "../runtime/record-link-queued.env";
import { RECRAWL_EMAIL_ISSUE_LINKS_ENV } from "../runtime/recrawl-email-issue-links.env";
import { RECORD_LINK_MAX_RECEIVES } from "../runtime/domain/inbox/max-receive-count";
import { RECRAWL_EMAIL_ISSUE_LINKS_MAX_RECEIVES } from "../runtime/domain/inbox/recrawl-email-issue-links-handler";

/**
 * inbox is deployed as its own Lambda behind hutch's existing API Gateway:
 * more-specific routes (GET /inbox, ANY /inbox/{proxy+}) take precedence over
 * hutch's $default, so readplace.com/inbox is served here while everything else
 * falls through to hutch. The coupling is deploy-time and one-way — this stack
 * reads hutch's API id/exec-arn via a StackReference and attaches its own
 * integration + routes + invoke permission. The inbound-email pipeline
 * (receive → extract links → crawl previews) is re-homed from hutch with
 * `inbox-`-prefixed names throughout: EventBridge PutRule is an upsert and
 * Lambda/SQS physical names are account-scoped, so a same-named resource here
 * would steal hutch's live rule/queue instead of standing up beside it.
 */
const INBOX_FAILURES_DLQ = "inbox-failures";

const config = new pulumi.Config();
const deepseekApiKey = pulumi.secret(requireEnv("DEEPSEEK_API_KEY"));
const nodeEnv = config.require("nodeEnv");
const staticBaseUrl = config.require("staticBaseUrl");
const alertEmail = config.require("alertEmail");
const gmailForwardingConfirmFailedThreshold = config.requireNumber(
	"gmailForwardingConfirmFailedThreshold",
);
const inboxAddressDomain = config.require("inboxAddressDomain");
const rawEmailBucketName = config.require("rawEmailBucketName");
const contentBucketName = config.require("contentBucketName");
const hutchStackName = config.require("hutchStack");
const inboxMailParentZone = config.require("inboxMailParentZone");
const deletionProtection = config.requireBoolean("deletionProtection");

// The content-media CDN over the shared article-content bucket is owned by
// save-link; the link-preview crawler uploads lead images there and needs the
// CDN base URL. That URL is the CDN's custom domain (a config constant), so
// derive it here the way save-link does instead of a cross-stack requireOutput,
// which would couple deploy order (see the infrastructure-design skill).
const imagesCdnBaseUrl = `https://${config.require("contentMediaCdnDomain")}`;

const hutchStack = new pulumi.StackReference(hutchStackName);
const apiGatewayId = hutchStack.requireOutput("apiGatewayId");
const apiGatewayExecutionArn = hutchStack.requireOutput("apiGatewayExecutionArn");
const hutchApiUrl = hutchStack.requireOutput("apiUrl");
// This stack owns the SES receiving pipeline, so the receipt topic is a local
// resource rather than a cross-stack read — one less edge coupling deploy order.
const inboxMail = new InboxMail("inbox-mail", {
	mailDomain: inboxAddressDomain,
	inboxMailParentZone,
	rawEmailBucketName,
});
const inboxNotificationTopicArn = inboxMail.notificationTopicArn;

// Table and bucket names are config constants (identical across deploys), so
// this stack reads them from its own config rather than via a StackReference —
// a cross-stack read of a value you could put in config couples deploy order
// and breaks the first deploy after any new hutch output (infrastructure-design:
// "Don't StackReference a Value You Could Put in Config").
const awsRegion = new pulumi.Config("aws").require("region");
const awsAccountId = pulumi.output(aws.getCallerIdentity({})).accountId;
const tableNames = {
	userArticles: config.require("dynamodbUserArticlesTable"),
	articles: config.require("dynamodbArticlesTable"),
	inboxAddresses: config.require("dynamodbInboxAddressesTable"),
	inboxEmails: config.require("dynamodbInboxEmailsTable"),
	inboxEmailLinks: config.require("dynamodbInboxEmailLinksTable"),
	inboxSavedLinks: config.require("dynamodbInboxSavedLinksTable"),
	gmailSenders: config.require("dynamodbGmailSendersTable"),
	gmailHeldMail: config.require("dynamodbGmailHeldMailTable"),
	sessions: config.require("dynamodbSessionsTable"),
	users: config.require("dynamodbUsersTable"),
	subscriptionProviders: config.require("dynamodbSubscriptionProvidersTable"),
	onboarding: config.require("dynamodbOnboardingTable"),
	emailIdentities: config.require("dynamodbInboxEmailIdentitiesTable"),
	gmailHistoryImports: config.require("dynamodbGmailHistoryImportsTable"),
	gmailConnections: config.require("dynamodbGmailConnectionsTable"),
	gmailMappings: config.require("dynamodbGmailMappingsTable"),
};

function tableArn(tableName: string): pulumi.Output<string> {
	return pulumi.interpolate`arn:aws:dynamodb:${awsRegion}:${awsAccountId}:table/${tableName}`;
}

// The tables this stack owns are referenced through the resources themselves, so
// a worker cannot be created ahead of the table it writes. Only the tables owned
// elsewhere (sessions, users, subscriptions) go through the derived ARN above.
const inboxStorage = new InboxStorage("inbox-storage", {
	deletionProtection,
	tableNames: {
		addresses: tableNames.inboxAddresses,
		emails: tableNames.inboxEmails,
		emailLinks: tableNames.inboxEmailLinks,
		savedLinks: tableNames.inboxSavedLinks,
		gmailSenders: tableNames.gmailSenders,
		gmailHeldMail: tableNames.gmailHeldMail,
		emailIdentities: tableNames.emailIdentities,
	},
});

const eventBus: EventBus = EventBus.fromPlatformStack(config);

// receiveEmailLambda and crawlEmailLinkPreviewLambda both build initCrawlFetch,
// whose last-resort leg spawns curl_chrome131 from this layer. Without it a
// crawl that falls through to curl dies on `spawn curl_chrome131 ENOENT`.
const curlImpersonateLayerArn = curlImpersonateLayerArnFromPlatformStack(config);

// Both crawl Lambdas parse fetched HTML with linkedom, where a 40 MB+ page
// expands 3-5×, and the now-reachable curl fallback can buffer a large body
// before the size cap applies; 1024 MB OOM'd save-link on those, so match its
// crawl Lambdas rather than run tighter here.
const CRAWL_LAMBDA_MEMORY_MB = 3008;

// 20 MiB — half SES's ~40 MB hard inbound cap; bounds parse memory.
const INBOX_MAX_EMAIL_BYTES = String(20 * 1024 * 1024);

// --- Web Lambda (GET /inbox + ANY /inbox/{proxy+}) ---

const webInboxTables = new DynamoDBAccess("inbox-web-inbox-tables", {
	tables: [
		// The addresses userId-index backs the address reverse-lookup per page view.
		{ arn: inboxStorage.addressesTable.arn, includeIndexes: true },
		{ arn: inboxStorage.emailsTable.arn, includeIndexes: false },
		{ arn: inboxStorage.emailLinksTable.arn, includeIndexes: false },
	],
	actions: [
		"dynamodb:GetItem",
		"dynamodb:PutItem",
		"dynamodb:UpdateItem",
		"dynamodb:Query",
	],
});

// GetItem authenticates every request; UpdateItem because verifying an inbox
// address flips the session's email-verified flag (markSessionEmailVerified).
const webSessions = new DynamoDBAccess("inbox-web-sessions", {
	tables: [{ arn: tableArn(tableNames.sessions), includeIndexes: false }],
	actions: ["dynamodb:GetItem", "dynamodb:UpdateItem"],
});

const webUsersRead = new DynamoDBAccess("inbox-web-users-read", {
	tables: [{ arn: tableArn(tableNames.users), includeIndexes: true }],
	actions: ["dynamodb:Query"],
});

const webSubscriptionProvidersRead = new DynamoDBAccess(
	"inbox-web-subscription-providers-read",
	{
		tables: [{ arn: tableArn(tableNames.subscriptionProviders), includeIndexes: false }],
		actions: ["dynamodb:GetItem"],
	},
);

const webSavedLinksRead = new DynamoDBAccess("inbox-web-saved-links-read", {
	tables: [{ arn: inboxStorage.savedLinksTable.arn, includeIndexes: false }],
	actions: ["dynamodb:BatchGetItem"],
});

const webOnboarding = new DynamoDBAccess("inbox-web-onboarding", {
	tables: [{ arn: tableArn(tableNames.onboarding), includeIndexes: false }],
	actions: ["dynamodb:GetItem", "dynamodb:UpdateItem"],
});

const webArticlesRead = new DynamoDBAccess("inbox-web-articles-read", {
	tables: [{ arn: tableArn(tableNames.articles), includeIndexes: true }],
	actions: ["dynamodb:GetItem", "dynamodb:Query", "dynamodb:UpdateItem"],
});

const bookmarkActions = [
	"dynamodb:GetItem", "dynamodb:BatchGetItem", "dynamodb:Query", "dynamodb:PutItem", "dynamodb:DeleteItem",
	"dynamodb:UpdateItem", "dynamodb:ConditionCheckItem",
] as const;

const webUserArticles = new DynamoDBAccess("inbox-web-user-articles", {
	tables: [{ arn: tableArn(tableNames.userArticles), includeIndexes: false }],
	actions: [...bookmarkActions],
});

const webLambda = new Lambda("inbox-web", {
	entryPoint: "./src/runtime/lambda.main.ts",
	outputDir: ".lib/inbox-web",
	assetDir: "./src/runtime",
	memorySize: 1024,
	timeout: 10,
	environmentNames: INBOX_WEB_ENV,
	environment: {
		NODE_ENV: nodeEnv,
		STATIC_BASE_URL: staticBaseUrl,
		INBOX_ADDRESS_DOMAIN: inboxAddressDomain,
		DYNAMODB_INBOX_ADDRESSES_TABLE: tableNames.inboxAddresses,
		DYNAMODB_INBOX_EMAILS_TABLE: tableNames.inboxEmails,
		DYNAMODB_INBOX_EMAIL_LINKS_TABLE: tableNames.inboxEmailLinks,
		DYNAMODB_INBOX_SAVED_LINKS_TABLE: tableNames.inboxSavedLinks,
		DYNAMODB_SESSIONS_TABLE: tableNames.sessions,
		DYNAMODB_USERS_TABLE: tableNames.users,
		DYNAMODB_SUBSCRIPTION_PROVIDERS_TABLE: tableNames.subscriptionProviders,
		DYNAMODB_ONBOARDING_TABLE: tableNames.onboarding,
		DYNAMODB_ARTICLES_TABLE: tableNames.articles,
		DYNAMODB_USER_ARTICLES_TABLE: tableNames.userArticles,
		CONTENT_BUCKET_NAME: contentBucketName,
		// Pinned into the email iframe's CSP so only rehosted image copies load.
		IMAGES_CDN_BASE_URL: imagesCdnBaseUrl,
		EVENT_BUS_NAME: eventBus.eventBusName,
		ANALYTICS_SALT: pulumi.secret(requireEnv("ANALYTICS_SALT")),
		SSR_EDGE_SECRET: ssrEdgeSecretFromPlatformStack(config),
		APP_ORIGIN: hutchApiUrl,
	},
	policies: [
		...webInboxTables.policies,
		...webSessions.policies,
		...webUsersRead.policies,
		...webSubscriptionProvidersRead.policies,
		...webSavedLinksRead.policies,
		...webOnboarding.policies,
		...webArticlesRead.policies,
		...webUserArticles.policies,
		// Reads the sanitized email bodies the receive worker wrote to the shared
		// content bucket.
		...S3ReadWrite.readPoliciesForBucket("inbox-web-content", contentBucketName),
	],
});

eventBus.grantPublish(webLambda);

const inboxRoutes = new APIGatewayLambdaRoute("inbox-web", {
	apiGatewayId,
	apiGatewayExecutionArn,
	lambda: webLambda,
	routeKeys: [
		"GET /inbox",
		"ANY /inbox/{proxy+}",
		"GET /newsletters/custom-emails",
		"ANY /newsletters/custom-emails/{proxy+}",
	],
});

// --- Inbound email receive worker Lambda ---
// Drains the SES→SNS receipt notifications: fetches the raw .eml from the raw
// bucket, resolves each recipient, parses the body, rehosts its remote images to
// the content bucket (served via the content-media CDN), sanitizes the body into
// the content bucket, writes a row per recipient, and publishes
// EmailReceivedEvent. Expected
// catch-all-MX conditions (unknown or disabled recipient) record an audit row and
// ACK — never paging. Oversize / unparseable mail also records an audit row, but
// only pages (fails to the DLQ so the SqsBackedLambda alarm fires) when a
// real, enabled recipient is affected; junk to guessed addresses just ACKs. The
// immutable raw .eml is kept forever as the audit trail (★15 degrade-with-alert).
const receiveEmailDynamodb = new DynamoDBAccess("inbox-receive-email-dynamodb", {
	tables: [
		{ arn: inboxStorage.emailsTable.arn, includeIndexes: false },
		{ arn: inboxStorage.addressesTable.arn, includeIndexes: false },
		{ arn: inboxStorage.gmailSendersTable.arn, includeIndexes: false },
		{ arn: inboxStorage.gmailHeldMailTable.arn, includeIndexes: false },
	],
	actions: ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem"],
});

const receiveEmailGmailMappings = new DynamoDBAccess("inbox-receive-email-gmail-mappings", {
	tables: [
		{ arn: tableArn(tableNames.gmailConnections), includeIndexes: false },
		{ arn: tableArn(tableNames.gmailMappings), includeIndexes: false },
	],
	actions: ["dynamodb:GetItem"],
});

const receiveEmailIdentities = new DynamoDBAccess("inbox-receive-email-identities", {
	tables: [{ arn: inboxStorage.emailIdentitiesTable.arn, includeIndexes: false }],
	actions: ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem"],
});

const receiveEmailLinksRead = new DynamoDBAccess("inbox-receive-email-links-read", {
	tables: [{ arn: inboxStorage.emailLinksTable.arn, includeIndexes: false }],
	actions: ["dynamodb:GetItem"],
});

const receiveEmailByMessageId = new DynamoDBAccess("inbox-receive-email-by-message-id", {
	tables: [{ arn: inboxStorage.emailsTable.arn, includeIndexes: true }],
	actions: ["dynamodb:Query"],
});

const imageOverflowDlq = new SharedDlq("inbox-email-image-overflow", {
	alertEmailDLQEntry: alertEmail,
});

new aws.cloudwatch.MetricAlarm("inbox-email-image-overflow-alarm", {
	name: "inbox-email-image-overflow-alarm",
	comparisonOperator: "GreaterThanOrEqualToThreshold",
	evaluationPeriods: 1,
	metricName: "ApproximateNumberOfMessagesVisible",
	namespace: "AWS/SQS",
	period: 60,
	statistic: "Maximum",
	threshold: 1,
	treatMissingData: "notBreaching",
	alarmDescription:
		"An email held more images than ingest saves. Each message names the email; the images past the cap were left unsaved.",
	dimensions: { QueueName: imageOverflowDlq.name },
	alarmActions: [imageOverflowDlq.alarmTopicArn],
});

const imageOverflowSendPolicy = (name: string) => ({
	name,
	policy: imageOverflowDlq.arn.apply((arn) =>
		JSON.stringify({
			Version: "2012-10-17",
			Statement: [{ Effect: "Allow", Action: ["sqs:SendMessage"], Resource: [arn] }],
		}),
	),
});

const receiveEmailQueue = new Sqs("inbox-receive-email", {
	// Worker timeout plus a receive-to-invoke buffer (matching the extract
	// queue's guard): image rehosting can push a multi-recipient parse near the
	// timeout, and visibility expiring mid-flight would redeliver it.
	visibilityTimeoutSeconds: 120 + 60,
});

const receiveEmailLambda = new Lambda("inbox-receive-email", {
	entryPoint: "./src/runtime/receive-email.main.ts",
	outputDir: ".lib/inbox-receive-email",
	assetDir: "./src/runtime",
	memorySize: CRAWL_LAMBDA_MEMORY_MB,
	timeout: 120,
	layers: [curlImpersonateLayerArn],
	environmentNames: RECEIVE_EMAIL_ENV,
	environment: {
		DYNAMODB_INBOX_EMAILS_TABLE: inboxStorage.emailsTable.name,
		DYNAMODB_INBOX_EMAIL_LINKS_TABLE: tableNames.inboxEmailLinks,
		DYNAMODB_INBOX_ADDRESSES_TABLE: tableNames.inboxAddresses,
		DYNAMODB_GMAIL_SENDERS_TABLE: tableNames.gmailSenders,
		DYNAMODB_GMAIL_CONNECTIONS_TABLE: tableNames.gmailConnections,
		DYNAMODB_GMAIL_MAPPINGS_TABLE: tableNames.gmailMappings,
		DYNAMODB_GMAIL_HELD_MAIL_TABLE: tableNames.gmailHeldMail,
		DYNAMODB_INBOX_EMAIL_IDENTITIES_TABLE: inboxStorage.emailIdentitiesTable.name,
		RAW_EMAIL_BUCKET_NAME: rawEmailBucketName,
		CONTENT_BUCKET_NAME: contentBucketName,
		EVENT_BUS_NAME: eventBus.eventBusName,
		// Rehosted image srcs are rewritten to this CDN origin at ingest.
		IMAGES_CDN_BASE_URL: imagesCdnBaseUrl,
		INBOX_MAX_EMAIL_BYTES,
		INBOX_IMAGE_OVERFLOW_QUEUE_URL: imageOverflowDlq.url,
	},
	policies: [
		imageOverflowSendPolicy("inbox-receive-email-image-overflow-send"),
		...receiveEmailDynamodb.policies,
		...receiveEmailGmailMappings.policies,
		...receiveEmailIdentities.policies,
		...receiveEmailLinksRead.policies,
		...receiveEmailByMessageId.policies,
		// Reads the raw bucket (the .eml) and only writes the content bucket (the
		// sanitized body and the rehosted images) — no content-bucket read.
		...S3ReadWrite.readPoliciesForBucket("inbox-receive-email-raw-read", rawEmailBucketName),
		...S3ReadWrite.writePoliciesForBucket(
			"inbox-receive-email-content-write",
			contentBucketName,
		),
	],
});

eventBus.grantPublish(receiveEmailLambda);

new SqsBackedLambda("inbox-receive-email", {
	lambda: receiveEmailLambda,
	queue: receiveEmailQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

// SES → SNS → SQS bridge: SES cannot target SQS directly, so the receipt rule
// publishes to this stack's inbox-mail topic and
// the receive queue subscribes here with raw message delivery, so the SQS body
// is the SES notification JSON the handler parses. The queue policy lets only
// that topic enqueue.
const receiveEmailQueuePolicy = new aws.sqs.QueuePolicy("inbox-receive-email-sns-policy", {
	queueUrl: receiveEmailQueue.queueUrl,
	policy: pulumi
		.all([receiveEmailQueue.queueArn, inboxNotificationTopicArn])
		.apply(([queueArn, topicArn]) =>
			JSON.stringify({
				Version: "2012-10-17",
				Statement: [
					{
						Effect: "Allow",
						Principal: { Service: "sns.amazonaws.com" },
						Action: "sqs:SendMessage",
						Resource: queueArn,
						Condition: { ArnEquals: { "aws:SourceArn": topicArn } },
					},
				],
			}),
		),
});

new aws.sns.TopicSubscription(
	"inbox-receive-email-subscription",
	{
		topic: inboxNotificationTopicArn,
		protocol: "sqs",
		endpoint: receiveEmailQueue.queueArn,
		rawMessageDelivery: true,
	},
	{ dependsOn: [receiveEmailQueuePolicy] },
);

const extractEmailLinksDynamodb = new DynamoDBAccess("inbox-extract-email-links-dynamodb", {
	tables: [
		{ arn: inboxStorage.emailsTable.arn, includeIndexes: false },
		{ arn: inboxStorage.emailLinksTable.arn, includeIndexes: false },
	],
	actions: ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem"],
});

const extractEmailLinksPreviousExtraction = new DynamoDBAccess("inbox-extract-email-links-previous-extraction", {
	tables: [{ arn: inboxStorage.emailLinksTable.arn, includeIndexes: false }],
	actions: ["dynamodb:Query"],
});

const EXTRACT_EMAIL_LINKS_TIMEOUT_SECONDS = 180;
/** SQS starts the visibility clock at receive, before the Lambda invocation
 * begins, so visibility must outlive the worker timeout by the receive-to-invoke
 * gap or a still-running extraction gets redelivered in its final seconds. */
const RECEIVE_TO_INVOKE_GUARD_SECONDS = 60;

const failuresDlq = new SharedDlq(INBOX_FAILURES_DLQ, {
	alertEmailDLQEntry: alertEmail,
});

const extractEmailLinksQueue = new Sqs(INBOX_DLQ_SOURCES.extractEmailLinks, {
	visibilityTimeoutSeconds: EXTRACT_EMAIL_LINKS_TIMEOUT_SECONDS + RECEIVE_TO_INVOKE_GUARD_SECONDS,
	sharedDlq: failuresDlq,
});

// Reuse the retained queue and its confirmed operations subscription. Native
// dead-lettering attaches the source ARN needed by SQS redrive.
const truncationDlq = new aws.sqs.Queue("inbox-extract-email-links-truncated-alert", {
	name: "inbox-extract-email-links-truncated-alert",
	messageRetentionSeconds: 1209600,
});
const recoveryQueue = new Sqs("inbox-extract-email-links-recovery", {
	visibilityTimeoutSeconds: EXTRACT_EMAIL_LINKS_TIMEOUT_SECONDS + RECEIVE_TO_INVOKE_GUARD_SECONDS,
	dlqMaxReceiveCount: 1,
	sharedDlq: truncationDlq,
});

const truncationAlertTopic = new aws.sns.Topic("inbox-extract-email-links-truncated-alert-topic", {
	name: "inbox-extract-email-links-truncated-alert-topic",
});

new aws.sns.TopicSubscription("inbox-extract-email-links-truncated-alert-email", {
	topic: truncationAlertTopic.arn,
	protocol: "email",
	endpoint: alertEmail,
});

// SQS automatic dead-letter transfers do not increment NumberOfMessagesSent.
new aws.cloudwatch.MetricAlarm("inbox-extract-email-links-truncated-alarm", {
	name: "inbox-extract-email-links-truncated-alarm",
	comparisonOperator: "GreaterThanOrEqualToThreshold",
	evaluationPeriods: 1,
	metricName: "ApproximateNumberOfMessagesVisible",
	namespace: "AWS/SQS",
	period: 60,
	statistic: "Maximum",
	threshold: 1,
	treatMissingData: "notBreaching",
	alarmDescription:
		"An email has links awaiting a higher extraction limit. Redrive the retained continuation after deployment.",
	dimensions: { QueueName: truncationDlq.name },
	alarmActions: [truncationAlertTopic.arn],
});

const extractEmailLinksSubscriptionProvidersRead = new DynamoDBAccess(
	"inbox-extract-email-links-subscription-providers-read",
	{
		tables: [{ arn: tableArn(tableNames.subscriptionProviders), includeIndexes: false }],
		actions: ["dynamodb:GetItem"],
	},
);

const extractEmailLinksAddressesRead = new DynamoDBAccess(
	"inbox-extract-email-links-addresses-read",
	{
		tables: [{ arn: inboxStorage.addressesTable.arn, includeIndexes: false }],
		actions: ["dynamodb:GetItem"],
	},
);

const emailSaveAccess = (name: string) => [
	...new DynamoDBAccess(`${name}-account-standing`, {
		tables: [{ arn: tableArn(tableNames.users), includeIndexes: true }],
		actions: ["dynamodb:GetItem", "dynamodb:Query"],
	}).policies,
	...new DynamoDBAccess(`${name}-readlist-definitions-read`, {
		tables: [{ arn: tableArn(tableNames.userArticles), includeIndexes: false }],
		actions: [...bookmarkActions],
	}).policies,
	...new DynamoDBAccess(`${name}-article-identity`, {
		tables: [{ arn: tableArn(tableNames.articles), includeIndexes: true }],
		actions: ["dynamodb:GetItem", "dynamodb:Query", "dynamodb:UpdateItem"],
	}).policies,
];

const extractEmailLinksLambda = new Lambda("inbox-extract-email-links", {
	entryPoint: "./src/runtime/extract-email-links.main.ts",
	outputDir: ".lib/inbox-extract-email-links",
	assetDir: "./src/runtime",
	memorySize: 1024,
	// Headroom for the bounded LLM triage attempts on top of the parse and the
	// per-link write fan-out.
	timeout: EXTRACT_EMAIL_LINKS_TIMEOUT_SECONDS,
	environmentNames: EXTRACT_EMAIL_LINKS_ENV,
	environment: {
		DYNAMODB_USERS_TABLE: tableNames.users,
		DYNAMODB_ARTICLES_TABLE: tableNames.articles,
		DYNAMODB_INBOX_ADDRESSES_TABLE: tableNames.inboxAddresses,
		DYNAMODB_INBOX_EMAILS_TABLE: tableNames.inboxEmails,
		DYNAMODB_INBOX_EMAIL_LINKS_TABLE: tableNames.inboxEmailLinks,
		DYNAMODB_USER_ARTICLES_TABLE: tableNames.userArticles,
		RAW_EMAIL_BUCKET_NAME: rawEmailBucketName,
		EVENT_BUS_NAME: eventBus.eventBusName,
		DEEPSEEK_API_KEY: deepseekApiKey,
		// A production email carried 205 links on 2026-11-06 and truncated at the
		// old 200 cap; 300 leaves headroom, and a longer email still ships its first 300.
		INBOX_MAX_LINKS_PER_EMAIL: String(INBOX_MAX_LINKS_PER_EMAIL),
		EXTRACT_LINKS_RECOVERY_QUEUE_URL: recoveryQueue.queueUrl,
		DYNAMODB_SUBSCRIPTION_PROVIDERS_TABLE: tableNames.subscriptionProviders,
		APP_ORIGIN: hutchApiUrl,
	},
	policies: [
		...extractEmailLinksDynamodb.policies,
		...extractEmailLinksPreviousExtraction.policies,
		...extractEmailLinksSubscriptionProvidersRead.policies,
		...extractEmailLinksAddressesRead.policies,
		...emailSaveAccess("inbox-extract-email-links"),
		// Reads the raw .eml to re-derive the body; never writes any bucket.
		...S3ReadWrite.readPoliciesForBucket(
			"inbox-extract-email-links-raw-read",
			rawEmailBucketName,
		),
		...recoveryQueue.policies,
	],
});

eventBus.grantPublish(extractEmailLinksLambda);

const extractEmailLinksWithSQS = new SqsBackedLambda("inbox-extract-email-links", {
	lambda: extractEmailLinksLambda,
	queue: extractEmailLinksQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

new SqsBackedLambda("inbox-extract-email-links-recovery", {
	lambda: extractEmailLinksLambda,
	queue: recoveryQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

// The explicit rule name keeps this subscription distinct from the rule hutch's
// stack still owns for the same event — PutRule is an upsert, so a same-named
// rule would steal hutch's live subscription instead of adding one.
eventBus.subscribe(EmailReceivedEvent, extractEmailLinksWithSQS, {
	name: "inbox-extract-email-links",
});

// Without this the panel has no terminal state to reach: it polls "Looking for
// links…" until the reader's budget runs out. The handler writes the meta
// barrier itself, flagged as a give-up, so the panel stops and says the scan
// failed rather than reporting an email nobody read as having no links.
const failuresDlqDynamodb = new DynamoDBAccess(`${INBOX_FAILURES_DLQ}-dlq-dynamodb`, {
	tables: [{ arn: inboxStorage.emailLinksTable.arn, includeIndexes: false }],
	actions: ["dynamodb:PutItem", "dynamodb:UpdateItem"],
});

const failuresDlqEmailsDynamodb = new DynamoDBAccess(`${INBOX_FAILURES_DLQ}-dlq-emails-dynamodb`, {
	tables: [{ arn: inboxStorage.emailsTable.arn, includeIndexes: false }],
	actions: ["dynamodb:UpdateItem"],
});

const failuresDlqLambda = new Lambda(`${INBOX_FAILURES_DLQ}-dlq`, {
	entryPoint: `./src/runtime/${INBOX_FAILURES_DLQ}-dlq.main.ts`,
	outputDir: `.lib/${INBOX_FAILURES_DLQ}-dlq`,
	assetDir: "./src/runtime",
	memorySize: 256,
	timeout: 30,
	environmentNames: INBOX_FAILURES_DLQ_ENV,
	environment: {
		DYNAMODB_INBOX_EMAILS_TABLE: tableNames.inboxEmails,
		DYNAMODB_INBOX_EMAIL_LINKS_TABLE: tableNames.inboxEmailLinks,
		EVENT_BUS_NAME: eventBus.eventBusName,
	},
	policies: [...failuresDlqDynamodb.policies, ...failuresDlqEmailsDynamodb.policies],
});

eventBus.grantPublish(failuresDlqLambda);

attachDlqConsumer(`${INBOX_FAILURES_DLQ}-dlq`, {
	deadLetterQueue: failuresDlq,
	lambda: failuresDlqLambda,
	batchSize: 1,
});

const ingestGmailImportDynamodb = new DynamoDBAccess("inbox-ingest-gmail-import-dynamodb", {
	tables: [{ arn: inboxStorage.emailsTable.arn, includeIndexes: true }],
	actions: ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:Query"],
});

const ingestGmailImportIdentities = new DynamoDBAccess("inbox-ingest-gmail-import-identities", {
	tables: [{ arn: inboxStorage.emailIdentitiesTable.arn, includeIndexes: false }],
	actions: ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem"],
});

const ingestGmailImportLookups = new DynamoDBAccess("inbox-ingest-gmail-import-lookups", {
	tables: [
		{ arn: inboxStorage.addressesTable.arn, includeIndexes: false },
		{ arn: tableArn(tableNames.gmailHistoryImports), includeIndexes: false },
	],
	actions: ["dynamodb:GetItem"],
});

const INGEST_GMAIL_IMPORT_TIMEOUT_SECONDS = 120;

const ingestGmailImportQueue = new Sqs(INBOX_DLQ_SOURCES.ingestGmailImport, {
	visibilityTimeoutSeconds: INGEST_GMAIL_IMPORT_TIMEOUT_SECONDS + RECEIVE_TO_INVOKE_GUARD_SECONDS,
	sharedDlq: failuresDlq,
});

const ingestGmailImportLambda = new Lambda("inbox-ingest-gmail-import", {
	entryPoint: "./src/runtime/ingest-gmail-import.main.ts",
	outputDir: ".lib/inbox-ingest-gmail-import",
	assetDir: "./src/runtime",
	memorySize: CRAWL_LAMBDA_MEMORY_MB,
	timeout: INGEST_GMAIL_IMPORT_TIMEOUT_SECONDS,
	layers: [curlImpersonateLayerArn],
	environmentNames: INGEST_GMAIL_IMPORT_ENV,
	environment: {
		DYNAMODB_INBOX_EMAILS_TABLE: inboxStorage.emailsTable.name,
		DYNAMODB_INBOX_ADDRESSES_TABLE: tableNames.inboxAddresses,
		DYNAMODB_INBOX_EMAIL_IDENTITIES_TABLE: inboxStorage.emailIdentitiesTable.name,
		DYNAMODB_GMAIL_HISTORY_IMPORTS_TABLE: tableNames.gmailHistoryImports,
		RAW_EMAIL_BUCKET_NAME: rawEmailBucketName,
		CONTENT_BUCKET_NAME: contentBucketName,
		EVENT_BUS_NAME: eventBus.eventBusName,
		IMAGES_CDN_BASE_URL: imagesCdnBaseUrl,
		INBOX_MAX_EMAIL_BYTES,
		INBOX_IMAGE_OVERFLOW_QUEUE_URL: imageOverflowDlq.url,
	},
	policies: [
		imageOverflowSendPolicy("inbox-ingest-gmail-import-image-overflow-send"),
		...ingestGmailImportDynamodb.policies,
		...ingestGmailImportIdentities.policies,
		...ingestGmailImportLookups.policies,
		...S3ReadWrite.readPoliciesForBucket("inbox-ingest-gmail-import-raw-read", rawEmailBucketName),
		{
			name: "inbox-ingest-gmail-import-raw-delete",
			policy: JSON.stringify({
				Version: "2012-10-17",
				Statement: [{ Effect: "Allow", Action: ["s3:DeleteObject"], Resource: `arn:aws:s3:::${rawEmailBucketName}/gmail-import/*` }],
			}),
		},
		...S3ReadWrite.writePoliciesForBucket("inbox-ingest-gmail-import-content-write", contentBucketName),
	],
});

eventBus.grantPublish(ingestGmailImportLambda);

const ingestGmailImportWithSQS = new SqsBackedLambda("inbox-ingest-gmail-import", {
	lambda: ingestGmailImportLambda,
	queue: ingestGmailImportQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribe(GmailHistoryImportMessageFetchedEvent, ingestGmailImportWithSQS, {
	name: "inbox-ingest-gmail-import",
});

const crawlEmailLinkPreviewDynamodb = new DynamoDBAccess(
	"inbox-crawl-email-link-preview-dynamodb",
	{
		tables: [{ arn: inboxStorage.emailLinksTable.arn, includeIndexes: false }],
		actions: ["dynamodb:UpdateItem", "dynamodb:GetItem"],
	},
);

const crawlEmailLinkPreviewQueue = new Sqs(INBOX_DLQ_SOURCES.crawlEmailLinkPreview, {
	// A single dead/slow origin retries and DLQs in isolation; matches the worker
	// timeout so an in-flight crawl cannot be redelivered.
	visibilityTimeoutSeconds: 120,
	sharedDlq: failuresDlq,
});

const crawlEmailLinkPreviewLambda = new Lambda("inbox-crawl-email-link-preview", {
	entryPoint: "./src/runtime/crawl-email-link-preview.main.ts",
	outputDir: ".lib/inbox-crawl-email-link-preview",
	assetDir: "./src/runtime",
	memorySize: CRAWL_LAMBDA_MEMORY_MB,
	timeout: 120,
	layers: [curlImpersonateLayerArn],
	environmentNames: CRAWL_EMAIL_LINK_PREVIEW_ENV,
	environment: {
		DYNAMODB_INBOX_EMAIL_LINKS_TABLE: tableNames.inboxEmailLinks,
		// Uploads each lead image to the shared content bucket, fronted by the
		// save-link content-media CDN (derived from config above).
		CONTENT_BUCKET_NAME: contentBucketName,
		IMAGES_CDN_BASE_URL: imagesCdnBaseUrl,
		CRAWL_EMAIL_LINK_PREVIEW_QUEUE_URL: crawlEmailLinkPreviewQueue.queueUrl,
	},
	policies: [
		...crawlEmailLinkPreviewDynamodb.policies,
		{
			name: "inbox-crawl-email-link-preview-change-visibility",
			policy: pulumi.output(crawlEmailLinkPreviewQueue.queueArn).apply((arn) =>
				JSON.stringify({
					Version: "2012-10-17",
					Statement: [{ Effect: "Allow", Action: ["sqs:ChangeMessageVisibility"], Resource: [arn] }],
				}),
			),
		},
		// Only writes the content bucket (the lead-image thumbnail) — no read, and
		// no access to the articles/user-articles tables (the preview itself
		// saves nothing to /queue; the queue save rides SubmitLinkCommand from
		// the extract Lambda into save-link's subscriber).
		...S3ReadWrite.writePoliciesForBucket(
			"inbox-crawl-email-link-preview-content-write",
			contentBucketName,
		),
	],
});

const crawlEmailLinkPreviewWithSQS = new SqsBackedLambda("inbox-crawl-email-link-preview", {
	lambda: crawlEmailLinkPreviewLambda,
	queue: crawlEmailLinkPreviewQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribe(CrawlEmailLinkPreview, crawlEmailLinkPreviewWithSQS, {
	name: "inbox-crawl-email-link-preview",
});

const recrawlEmailIssueLinksEmails = new DynamoDBAccess("inbox-recrawl-email-issue-links-emails", {
	tables: [{ arn: inboxStorage.emailsTable.arn, includeIndexes: false }],
	actions: ["dynamodb:GetItem", "dynamodb:UpdateItem"],
});

const recrawlEmailIssueLinksLinks = new DynamoDBAccess("inbox-recrawl-email-issue-links-links", {
	tables: [{ arn: inboxStorage.emailLinksTable.arn, includeIndexes: false }],
	actions: ["dynamodb:Query", "dynamodb:GetItem", "dynamodb:UpdateItem"],
});

const recrawlEmailIssueLinksSubscriptionProvidersRead = new DynamoDBAccess(
	"inbox-recrawl-email-issue-links-subscription-providers-read",
	{
		tables: [{ arn: tableArn(tableNames.subscriptionProviders), includeIndexes: false }],
		actions: ["dynamodb:GetItem"],
	},
);

const recrawlEmailIssueLinksQueue = new Sqs(INBOX_DLQ_SOURCES.recrawlEmailIssueLinks, {
	visibilityTimeoutSeconds: 60,
	dlqMaxReceiveCount: RECRAWL_EMAIL_ISSUE_LINKS_MAX_RECEIVES,
	sharedDlq: failuresDlq,
});

const recrawlEmailIssueLinksLambda = new Lambda("inbox-recrawl-email-issue-links", {
	entryPoint: "./src/runtime/recrawl-email-issue-links.main.ts",
	outputDir: ".lib/inbox-recrawl-email-issue-links",
	assetDir: "./src/runtime",
	memorySize: 256,
	timeout: 60,
	environmentNames: RECRAWL_EMAIL_ISSUE_LINKS_ENV,
	environment: {
		DYNAMODB_INBOX_EMAILS_TABLE: tableNames.inboxEmails,
		DYNAMODB_INBOX_EMAIL_LINKS_TABLE: tableNames.inboxEmailLinks,
		DYNAMODB_SUBSCRIPTION_PROVIDERS_TABLE: tableNames.subscriptionProviders,
		EVENT_BUS_NAME: eventBus.eventBusName,
		RECRAWL_EMAIL_ISSUE_LINKS_QUEUE_URL: recrawlEmailIssueLinksQueue.queueUrl,
	},
	policies: [
		...recrawlEmailIssueLinksEmails.policies,
		...recrawlEmailIssueLinksLinks.policies,
		...recrawlEmailIssueLinksSubscriptionProvidersRead.policies,
		{
			name: "inbox-recrawl-email-issue-links-change-visibility",
			policy: pulumi.output(recrawlEmailIssueLinksQueue.queueArn).apply((arn) =>
				JSON.stringify({
					Version: "2012-10-17",
					Statement: [{ Effect: "Allow", Action: ["sqs:ChangeMessageVisibility"], Resource: [arn] }],
				}),
			),
		},
	],
});

eventBus.grantPublish(recrawlEmailIssueLinksLambda);

const recrawlEmailIssueLinksWithSQS = new SqsBackedLambda("inbox-recrawl-email-issue-links", {
	lambda: recrawlEmailIssueLinksLambda,
	queue: recrawlEmailIssueLinksQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribe(RecrawlEmailIssueLinksCommand, recrawlEmailIssueLinksWithSQS, {
	name: "inbox-recrawl-email-issue-links",
});

const confirmGmailForwardingQueue = new Sqs(INBOX_DLQ_SOURCES.confirmGmailForwarding, {
	visibilityTimeoutSeconds: 60,
	sharedDlq: failuresDlq,
});

const confirmGmailForwardingLambda = new Lambda("inbox-confirm-gmail-forwarding", {
	entryPoint: "./src/runtime/confirm-gmail-forwarding.main.ts",
	outputDir: ".lib/inbox-confirm-gmail-forwarding",
	assetDir: "./src/runtime",
	memorySize: 256,
	timeout: 30,
	environmentNames: CONFIRM_GMAIL_FORWARDING_ENV,
	environment: {
		EVENT_BUS_NAME: eventBus.eventBusName,
	},
	policies: [],
});
eventBus.grantPublish(confirmGmailForwardingLambda);

const confirmGmailForwardingWithSQS = new SqsBackedLambda("inbox-confirm-gmail-forwarding", {
	lambda: confirmGmailForwardingLambda,
	queue: confirmGmailForwardingQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribe(ConfirmGmailForwardingCommand, confirmGmailForwardingWithSQS, {
	name: "inbox-confirm-gmail-forwarding",
});

new aws.cloudwatch.LogMetricFilter("inbox-gmail-forwarding-confirm-failed-filter", {
	name: "inbox-gmail-forwarding-confirm-failed",
	logGroupName: confirmGmailForwardingLambda.logGroupName,
	pattern: `{ $.event = "${GMAIL_FORWARDING_CONFIRM_FAILED_EVENT}" }`,
	metricTransformation: {
		name: GMAIL_FORWARDING_CONFIRM_FAILED_METRIC,
		namespace: GMAIL_METRIC_NAMESPACE,
		value: "1",
		defaultValue: "0",
		unit: "Count",
	},
});

const gmailForwardingConfirmFailedTopic = new aws.sns.Topic(
	"inbox-gmail-forwarding-confirm-failed-topic",
	{ name: "inbox-gmail-forwarding-confirm-failed-topic" },
);

new aws.sns.TopicSubscription("inbox-gmail-forwarding-confirm-failed-alert-email", {
	topic: gmailForwardingConfirmFailedTopic.arn,
	protocol: "email",
	endpoint: alertEmail,
});

new aws.cloudwatch.MetricAlarm("inbox-gmail-forwarding-confirm-failed-alarm", {
	name: "inbox-gmail-forwarding-confirm-failed-alarm",
	comparisonOperator: "GreaterThanOrEqualToThreshold",
	evaluationPeriods: 1,
	metricName: GMAIL_FORWARDING_CONFIRM_FAILED_METRIC,
	namespace: GMAIL_METRIC_NAMESPACE,
	period: 3600,
	statistic: "Sum",
	threshold: gmailForwardingConfirmFailedThreshold,
	treatMissingData: "notBreaching",
	alarmDescription: "A Gmail forwarding confirmation did not complete",
	alarmActions: [gmailForwardingConfirmFailedTopic.arn],
});

const recordLinkQueuedDynamodb = new DynamoDBAccess("inbox-record-link-queued-dynamodb", {
	tables: [{ arn: inboxStorage.savedLinksTable.arn, includeIndexes: false }],
	actions: ["dynamodb:PutItem", "dynamodb:DeleteItem"],
});

const recordLinkQueuedQueueRowsRead = new DynamoDBAccess("inbox-record-link-queued-queue-rows-read", {
	tables: [{ arn: tableArn(tableNames.userArticles), includeIndexes: false }],
	actions: ["dynamodb:Query", "dynamodb:BatchGetItem", "dynamodb:ConditionCheckItem"],
});

const recordLinkQueuedUsersRead = new DynamoDBAccess("inbox-record-link-queued-users-read", {
	tables: [{ arn: tableArn(tableNames.users), includeIndexes: true }],
	actions: ["dynamodb:Query", "dynamodb:GetItem"],
});

const recordLinkQueuedArticlesRead = new DynamoDBAccess("inbox-record-link-queued-articles-read", {
	tables: [{ arn: tableArn(tableNames.articles), includeIndexes: false }],
	actions: ["dynamodb:GetItem"],
});

const RECORD_LINK_QUEUED_TIMEOUT_SECONDS = 30;

const recordLinkQueuedLambda = new Lambda("inbox-record-link-queued", {
	entryPoint: "./src/runtime/record-link-queued.main.ts",
	outputDir: ".lib/inbox-record-link-queued",
	assetDir: "./src/runtime",
	memorySize: 256,
	timeout: RECORD_LINK_QUEUED_TIMEOUT_SECONDS,
	environmentNames: RECORD_LINK_QUEUED_ENV,
	environment: {
		DYNAMODB_INBOX_SAVED_LINKS_TABLE: tableNames.inboxSavedLinks,
		DYNAMODB_USER_ARTICLES_TABLE: tableNames.userArticles,
		DYNAMODB_USERS_TABLE: tableNames.users,
		DYNAMODB_ARTICLES_TABLE: tableNames.articles,
	},
	policies: [
		...recordLinkQueuedDynamodb.policies,
		...recordLinkQueuedQueueRowsRead.policies,
		...recordLinkQueuedUsersRead.policies,
		...recordLinkQueuedArticlesRead.policies,
	],
});

// One rule per queue: eventBus.subscribe creates a QueuePolicy per call, and
// two rules pointing at one queue would fight over that single physical policy.
// Each fact therefore gets its own queue, all feeding this Lambda.
const recordLinkQueuedQueue = new Sqs("inbox-record-link-queued", {
	dlqMaxReceiveCount: RECORD_LINK_MAX_RECEIVES,
	visibilityTimeoutSeconds:
		RECORD_LINK_QUEUED_TIMEOUT_SECONDS + RECEIVE_TO_INVOKE_GUARD_SECONDS,
});

const recordLinkQueuedWithSQS = new SqsBackedLambda("inbox-record-link-queued", {
	lambda: recordLinkQueuedLambda,
	queue: recordLinkQueuedQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

// Explicit rule names: the default is derived from the event, and save-link
// already owns rules for its own subscriptions — PutRule is an upsert, so a
// colliding default name would silently retarget someone else's rule.
eventBus.subscribe(LinkQueuedEvent, recordLinkQueuedWithSQS, {
	name: "inbox-record-link-queued",
});

const recordLinkQueueFailedQueue = new Sqs("inbox-record-link-queue-failed", {
	dlqMaxReceiveCount: RECORD_LINK_MAX_RECEIVES,
	visibilityTimeoutSeconds:
		RECORD_LINK_QUEUED_TIMEOUT_SECONDS + RECEIVE_TO_INVOKE_GUARD_SECONDS,
});

const recordLinkQueueFailedWithSQS = new SqsBackedLambda("inbox-record-link-queue-failed", {
	lambda: recordLinkQueuedLambda,
	queue: recordLinkQueueFailedQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribe(LinkQueueFailedEvent, recordLinkQueueFailedWithSQS, {
	name: "inbox-record-link-queue-failed",
});

const recordLinkDequeuedQueue = new Sqs("inbox-record-link-dequeued", {
	dlqMaxReceiveCount: RECORD_LINK_MAX_RECEIVES,
	visibilityTimeoutSeconds:
		RECORD_LINK_QUEUED_TIMEOUT_SECONDS + RECEIVE_TO_INVOKE_GUARD_SECONDS,
});

const recordLinkDequeuedWithSQS = new SqsBackedLambda("inbox-record-link-dequeued", {
	lambda: recordLinkQueuedLambda,
	queue: recordLinkDequeuedQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribe(LinkDequeuedEvent, recordLinkDequeuedWithSQS, {
	name: "inbox-record-link-dequeued",
});

const recordEmailLinksFilteredDynamodb = new DynamoDBAccess(
	"inbox-record-email-links-filtered-dynamodb",
	{
		tables: [inboxStorage.emailLinksTable, inboxStorage.emailsTable].map((table) => ({ arn: table.arn, includeIndexes: false })),
		actions: ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:Query"],
	},
);

const RECORD_EMAIL_LINKS_FILTERED_TIMEOUT_SECONDS = 30;

const recordEmailLinksFilteredLambda = new Lambda("inbox-record-email-links-filtered", {
	entryPoint: "./src/runtime/record-email-links-filtered.main.ts",
	outputDir: ".lib/inbox-record-email-links-filtered",
	assetDir: "./src/runtime",
	memorySize: 256,
	timeout: RECORD_EMAIL_LINKS_FILTERED_TIMEOUT_SECONDS,
	environmentNames: RECORD_EMAIL_LINKS_FILTERED_ENV,
	environment: {
		DYNAMODB_USERS_TABLE: tableNames.users,
		DYNAMODB_ARTICLES_TABLE: tableNames.articles,
		DYNAMODB_USER_ARTICLES_TABLE: tableNames.userArticles,
		DYNAMODB_INBOX_EMAIL_LINKS_TABLE: tableNames.inboxEmailLinks,
		DYNAMODB_INBOX_EMAILS_TABLE: tableNames.inboxEmails,
		EVENT_BUS_NAME: eventBus.eventBusName,
	},
	policies: [...recordEmailLinksFilteredDynamodb.policies, ...emailSaveAccess("inbox-record-email-links-filtered")],
});

eventBus.grantPublish(recordEmailLinksFilteredLambda);

const recordEmailLinksFilteredQueue = new Sqs("inbox-record-email-links-filtered", {
	visibilityTimeoutSeconds:
		RECORD_EMAIL_LINKS_FILTERED_TIMEOUT_SECONDS + RECEIVE_TO_INVOKE_GUARD_SECONDS,
});

const recordEmailLinksFilteredWithSQS = new SqsBackedLambda(
	"inbox-record-email-links-filtered",
	{
		lambda: recordEmailLinksFilteredLambda,
		queue: recordEmailLinksFilteredQueue,
		alertEmailDLQEntry: alertEmail,
		batchSize: 1,
	},
);

eventBus.subscribeAll(
	[
		{ ...EmailLinksFilteredEvent, name: "inbox-record-email-links-filtered" },
		{ ...EmailLinksFilterFailedEvent, name: "inbox-record-email-links-filter-failed" },
	],
	recordEmailLinksFilteredWithSQS,
	{ name: "inbox-record-email-links-filtered" },
);

const gmailImportCompletionDynamodb = new DynamoDBAccess("inbox-gmail-import-completion-dynamodb", {
	tables: [{ arn: inboxStorage.emailsTable.arn, includeIndexes: false }],
	actions: ["dynamodb:GetItem", "dynamodb:UpdateItem"],
});

const GMAIL_IMPORT_COMPLETION_TIMEOUT_SECONDS = 30;

const gmailImportCompletionLambda = new Lambda("inbox-gmail-import-completion", {
	entryPoint: "./src/runtime/gmail-import-completion.main.ts",
	outputDir: ".lib/inbox-gmail-import-completion",
	assetDir: "./src/runtime",
	memorySize: 256,
	timeout: GMAIL_IMPORT_COMPLETION_TIMEOUT_SECONDS,
	environmentNames: GMAIL_IMPORT_COMPLETION_ENV,
	environment: {
		DYNAMODB_INBOX_EMAILS_TABLE: tableNames.inboxEmails,
		EVENT_BUS_NAME: eventBus.eventBusName,
	},
	policies: [...gmailImportCompletionDynamodb.policies],
});

eventBus.grantPublish(gmailImportCompletionLambda);

const gmailImportCompletionQueue = new Sqs("inbox-gmail-import-completion", {
	visibilityTimeoutSeconds: GMAIL_IMPORT_COMPLETION_TIMEOUT_SECONDS + RECEIVE_TO_INVOKE_GUARD_SECONDS,
});

const gmailImportCompletionWithSQS = new SqsBackedLambda("inbox-gmail-import-completion", {
	lambda: gmailImportCompletionLambda,
	queue: gmailImportCompletionQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribeAll(
	[
		{ ...EmailOutputsSelectedEvent, name: "inbox-gmail-import-outputs-selected" },
		{ ...EmailOutputSavedToAllEvent, name: "inbox-gmail-import-output-saved-to-all" },
	],
	gmailImportCompletionWithSQS,
	{ name: "inbox-gmail-import-completion" },
);

const cleanupName = "inbox-gmail-raw-cleanup";
const cleanupTables = new DynamoDBAccess(`${cleanupName}-clock`, {
	tables: [{ arn: tableArn(tableNames.gmailHistoryImports), includeIndexes: false }],
	actions: ["dynamodb:BatchGetItem"],
});
const cleanup = new Lambda(cleanupName, {
	entryPoint: "./src/runtime/gmail-raw-cleanup.main.ts",
	outputDir: ".lib/inbox-gmail-raw-cleanup",
	assetDir: "./src/runtime",
	memorySize: 256,
	timeout: 900,
	environmentNames: GMAIL_RAW_CLEANUP_ENV,
	environment: { RAW_EMAIL_BUCKET_NAME: rawEmailBucketName, DYNAMODB_GMAIL_HISTORY_IMPORTS_TABLE: tableNames.gmailHistoryImports },
	policies: [...cleanupTables.policies, {
		name: `${cleanupName}-s3`,
		policy: JSON.stringify({
			Version: "2012-10-17",
			Statement: [
				{ Effect: "Allow", Action: "s3:ListBucket", Resource: `arn:aws:s3:::${rawEmailBucketName}`, Condition: { StringEquals: { "s3:prefix": "gmail-import/" } } },
				{ Effect: "Allow", Action: "s3:DeleteObject", Resource: `arn:aws:s3:::${rawEmailBucketName}/gmail-import/*` },
			],
		}),
	}],
});
const cleanupSchedule = new aws.cloudwatch.EventRule(cleanupName, { scheduleExpression: "rate(1 hour)" });
const allowCleanup = new aws.lambda.Permission(cleanupName, {
	action: "lambda:InvokeFunction", function: cleanup.functionName, principal: "events.amazonaws.com", sourceArn: cleanupSchedule.arn,
});
new aws.cloudwatch.EventTarget(cleanupName, { rule: cleanupSchedule.name, arn: cleanup.arn }, { dependsOn: [allowCleanup] });

const cleanupTopic = new aws.sns.Topic(`${cleanupName}-alerts`);
new aws.sns.TopicSubscription(`${cleanupName}-email`, { topic: cleanupTopic.arn, protocol: "email", endpoint: alertEmail });
new aws.cloudwatch.MetricAlarm(`${cleanupName}-errors`, {
	namespace: "AWS/Lambda", metricName: "Errors", dimensions: { FunctionName: cleanup.functionName },
	statistic: "Sum", period: 300, evaluationPeriods: 1, comparisonOperator: "GreaterThanOrEqualToThreshold", threshold: 1,
	treatMissingData: "notBreaching", alarmActions: [cleanupTopic.arn],
	alarmDescription: "An hourly Gmail raw cleanup failed. Inspect permissions and retry before the 31-day deadline.",
});
const cleanupHeartbeat = new aws.cloudwatch.LogMetricFilter(`${cleanupName}-heartbeat`, {
	logGroupName: cleanup.logGroupName, pattern: '"gmail-raw-cleanup-completed"',
	metricTransformation: { namespace: "Readplace/Gmail", name: "RawCleanupCompleted", value: "1" },
});
new aws.cloudwatch.MetricAlarm(`${cleanupName}-missed`, {
	namespace: "Readplace/Gmail", metricName: "RawCleanupCompleted", statistic: "Sum", period: 3600, evaluationPeriods: 3,
	comparisonOperator: "LessThanThreshold", threshold: 1, treatMissingData: "breaching", alarmActions: [cleanupTopic.arn],
	alarmDescription: "No completed Gmail raw cleanup in three hourly periods. Restore the schedule and run cleanup before day 31.",
}, { dependsOn: [cleanupHeartbeat] });

export const routeKeys = inboxRoutes.routes.map((route) => route.routeKey);

/** The inbox web Lambda has no URL of its own — it answers on hutch's API
 * Gateway under /inbox. Re-export hutch's apiUrl so post-deploy can smoke-test
 * the live routes without a second StackReference at verification time. */
export const apiUrl = hutchApiUrl;
