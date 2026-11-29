import { initResumeAcceptedGmailEmail } from "./domain/inbox/resume-accepted-gmail-email";
import { S3Client } from "@aws-sdk/client-s3";
import { SendMessageCommand, SQSClient } from "@aws-sdk/client-sqs";
import {
	assertCurlImpersonateAvailable,
	CRAWL_PERSONAS,
	defaultCurlImpersonateProbe,
	initCrawlFetch,
} from "@packages/crawl-article";
import { isBlockedIpAddress } from "@packages/domain/article";
import { parseEmail } from "@packages/domain/inbox";
import { ConfirmGmailForwardingCommand } from "@packages/infra-components";
import {
	EventBridgeClient,
	initEventBridgePublisher,
} from "@packages/infra-components/runtime";
import { consoleLogger, Logger } from "@packages/logger";
import { createDynamoDocumentClient } from "@packages/storage-client";
import {
	initDynamoDbEmailIdentity,
	initDynamoDbEmailImportCompletion,
	initDynamoDbGmailConnection,
	initDynamoDbGmailHeldMail,
	initDynamoDbGmailMapping,
	initDynamoDbGmailSender,
	initDynamoDbInboxAddress,
	initDynamoDbInboxEmail,
	initDynamoDbInboxEmailLink,
	initS3ReadRawEmail,
	initS3WriteEmailContent,
} from "@packages/inbox-store";
import { getEnv, readEnv } from "@packages/require-env";
import { RECEIVE_EMAIL_ENV } from "./receive-email.env";
import { initRouteGmailForwardedEmail } from "./domain/gmail/route-gmail-forwarded-email";
import { initEvaluateGmailImportCompletion } from "./domain/gmail-import-completion/evaluate-gmail-import-completion";
import { initRecordDuplicateGmailOrigin } from "./domain/gmail-import-completion/record-gmail-origin";
import { initDownloadEmailImages } from "./domain/inbox/download-email-images";
import { initIngestParsedEmail } from "./domain/inbox/ingest-parsed-email";
import { initInterceptGmailConfirmation } from "./domain/inbox/intercept-gmail-confirmation";
import { initReceiveEmailHandler } from "./domain/inbox/receive-email-handler";
import { initResolveEmailIdentity } from "./domain/inbox/resolve-email-identity";
import { initSettleExtractedEmail } from "./domain/inbox/settle-extracted-email";
import { initStoreEmailBody } from "./domain/inbox/store-email-body";
import { initS3PutImageObject } from "./providers/article-image/s3-put-image-object";

const env = readEnv(RECEIVE_EMAIL_ENV);

const inboxEmailsTable = env.DYNAMODB_INBOX_EMAILS_TABLE;
const inboxEmailLinksTable = env.DYNAMODB_INBOX_EMAIL_LINKS_TABLE;
const inboxAddressesTable = env.DYNAMODB_INBOX_ADDRESSES_TABLE;
const gmailSendersTable = env.DYNAMODB_GMAIL_SENDERS_TABLE;
const gmailConnectionsTable = env.DYNAMODB_GMAIL_CONNECTIONS_TABLE;
const gmailMappingsTable = env.DYNAMODB_GMAIL_MAPPINGS_TABLE;
const gmailHeldMailTable = env.DYNAMODB_GMAIL_HELD_MAIL_TABLE;
const emailIdentitiesTable = env.DYNAMODB_INBOX_EMAIL_IDENTITIES_TABLE;
const rawEmailBucketName = env.RAW_EMAIL_BUCKET_NAME;
const contentBucketName = env.CONTENT_BUCKET_NAME;
const eventBusName = env.EVENT_BUS_NAME;
const imagesCdnBaseUrl = env.IMAGES_CDN_BASE_URL;
const maxEmailBytes = Number.parseInt(env.INBOX_MAX_EMAIL_BYTES, 10);

const s3Client = new S3Client({});
const sqsClient = new SQSClient({});
const imageOverflowQueueUrl = env.INBOX_IMAGE_OVERFLOW_QUEUE_URL;
const dynamoClient = createDynamoDocumentClient();
const eventBridgeClient = new EventBridgeClient({});
const logger = Logger.from(consoleLogger);

const inboxAddressStore = initDynamoDbInboxAddress({
	client: dynamoClient,
	tableName: inboxAddressesTable,
	now: () => new Date(),
});
const inboxEmailStore = initDynamoDbInboxEmail({
	client: dynamoClient,
	tableName: inboxEmailsTable,
});
const emailImportCompletion = initDynamoDbEmailImportCompletion({
	client: dynamoClient,
	tableName: inboxEmailsTable,
});
const inboxEmailLinkStore = initDynamoDbInboxEmailLink({
	client: dynamoClient,
	tableName: inboxEmailLinksTable,
});
const gmailConnections = initDynamoDbGmailConnection({
	client: dynamoClient,
	tableName: gmailConnectionsTable,
	now: () => new Date(),
});
const { publishEvent } = initEventBridgePublisher({
	client: eventBridgeClient,
	eventBusName,
});
const recordDuplicateGmailOrigin = initRecordDuplicateGmailOrigin({
	findCompletion: emailImportCompletion.findCompletion,
	addGmailOrigins: emailImportCompletion.addGmailOrigins,
	evaluate: initEvaluateGmailImportCompletion({
		findCompletion: emailImportCompletion.findCompletion,
		publishEvent,
	}),
});
// The same SSRF-guarded crawlFetch the link-preview crawler uses: every connect
// and redirect hop runs isBlockedIpAddress, so an image URL that resolves to a
// private or metadata address is refused at connect time.
const crawlFetch = initCrawlFetch({
	fetch: globalThis.fetch,
	personas: CRAWL_PERSONAS,
	isBlocked: isBlockedIpAddress,
	logInfo: (message) => logger.info(message),
	egress: { kind: "direct" },
});
// Fail cold start loudly if the curl-impersonate binary is missing rather than
// let each image download that reaches the curl leg die on a per-URL ENOENT.
// Only in the deployed Lambda — dev/tests have no layer.
if (getEnv("AWS_LAMBDA_FUNCTION_NAME")) {
	assertCurlImpersonateAvailable({ probe: defaultCurlImpersonateProbe });
}
const { putImageObject } = initS3PutImageObject({
	client: s3Client,
	bucketName: contentBucketName,
});
const storeBody = initStoreEmailBody({
	putContent: initS3WriteEmailContent({
		client: s3Client,
		bucketName: contentBucketName,
	}),
	putImageObject,
	imagesCdnBaseUrl,
	logger,
});

export const handler = initReceiveEmailHandler({
	resumeAcceptedGmailEmail: initResumeAcceptedGmailEmail({
		getEmail: inboxEmailStore.getEmail,
		addGmailOrigins: emailImportCompletion.addGmailOrigins,
		publishEvent,
	}),
	recordDuplicateGmailOrigin,
	settleExtractedEmail: initSettleExtractedEmail({
		getEmail: inboxEmailStore.getEmail,
		findLinksMeta: inboxEmailLinkStore.findLinksMeta,
		recordDuplicateGmailOrigin,
	}),
	readRawEmail: initS3ReadRawEmail({
		client: s3Client,
		bucketName: rawEmailBucketName,
	}),
	findByAddress: inboxAddressStore.findByAddress,
	putEmail: inboxEmailStore.putEmail,
	parseEmail,
	downloadEmailImages: initDownloadEmailImages({ crawlFetch, logger }),
	resolveIdentity: initResolveEmailIdentity({
		identities: initDynamoDbEmailIdentity({
			client: dynamoClient,
			tableName: emailIdentitiesTable,
		}),
		findReceivedByMessageId: inboxEmailStore.findReceivedByMessageId,
		getEmail: inboxEmailStore.getEmail,
		now: () => new Date(),
	}),
	ingest: initIngestParsedEmail({
		reportImageOverflow: async (overflow) => {
			await sqsClient.send(new SendMessageCommand({
				QueueUrl: imageOverflowQueueUrl,
				MessageBody: JSON.stringify(overflow),
			}));
		},
		storeBody,
		putEmail: inboxEmailStore.putEmail,
		getEmail: inboxEmailStore.getEmail,
		addGmailOrigins: emailImportCompletion.addGmailOrigins,
		publishEvent,
		logger,
	}),
	interceptGmailConfirmation: initInterceptGmailConfirmation({
		publishConfirmGmailForwarding: (detail) =>
			publishEvent(ConfirmGmailForwardingCommand, detail),
		logger,
	}),
	findConnectedGmailAccount: async (userId) =>
		(await gmailConnections.findConnectionByUserId(userId))?.accountEmail,
	routeGmailForwardedEmail: initRouteGmailForwardedEmail({
		connections: gmailConnections,
		mappings: initDynamoDbGmailMapping({
			client: dynamoClient,
			tableName: gmailMappingsTable,
			now: () => new Date(),
		}),
		senders: initDynamoDbGmailSender({
			client: dynamoClient,
			tableName: gmailSendersTable,
			now: () => new Date(),
		}),
		heldMail: initDynamoDbGmailHeldMail({
			client: dynamoClient,
			tableName: gmailHeldMailTable,
		}),
		logger,
	}),
	logger,
	maxEmailBytes,
});
