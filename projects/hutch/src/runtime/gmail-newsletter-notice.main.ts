import { S3Client } from "@aws-sdk/client-s3";
import { initDynamoDbReadlistDefinitions } from "@packages/article-store";
import { initCatalogNewsletterDetector } from "@packages/domain/newsletter-catalog";
import { EventBridgeClient, initEventBridgePublisher } from "@packages/infra-components/runtime";
import { Logger, consoleLogger } from "@packages/logger";
import { createDynamoDocumentClient } from "@packages/storage-client";
import { initDynamoDbGmailConnection, initDynamoDbGmailMapping, initDynamoDbGmailMonitoring } from "@packages/inbox-store";
import { readEnv } from "@packages/require-env";
import { initDynamoDbSubscriptionRead, initGetEffectiveAccess } from "@packages/subscription-access";
import { initSendGmailNewsletterNoticeHandler } from "./domain/gmail/send-gmail-newsletter-notice-handler";
import { GmailNewsletterNoticeEmail } from "./web/auth/gmail-newsletter-notice-email";
import { GMAIL_PATH } from "./web/pages/integrations/gmail.url";
import { initDynamoDbUserContact } from "./providers/auth/dynamodb-auth";
import { initResendEmail } from "./providers/email/resend-email";
import { initSkipReservedDomain } from "./providers/email/skip-reserved-domain";
import { initS3NewsletterCatalog } from "./providers/newsletter-catalog/s3-newsletter-catalog";
import { GMAIL_NEWSLETTER_NOTICE_ENV } from "./gmail-newsletter-notice.env";

const client = createDynamoDocumentClient();
const now = () => new Date();
const logger = Logger.from(consoleLogger);
const env = readEnv(GMAIL_NEWSLETTER_NOTICE_ENV);
const { publishEvent } = initEventBridgePublisher({ client: new EventBridgeClient({}), eventBusName: env.EVENT_BUS_NAME });
const monitoring = initDynamoDbGmailMonitoring({ client, tableName: env.DYNAMODB_GMAIL_MONITORING_TABLE, now });
const connections = initDynamoDbGmailConnection({ client, tableName: env.DYNAMODB_GMAIL_CONNECTIONS_TABLE, now });
const mappings = initDynamoDbGmailMapping({ client, tableName: env.DYNAMODB_GMAIL_MAPPINGS_TABLE, now });
const catalog = initS3NewsletterCatalog({ client: new S3Client({}), bucketName: env.NEWSLETTER_CATALOG_BUCKET_NAME, logger });
const auth = initDynamoDbUserContact({ client, usersTableName: env.DYNAMODB_USERS_TABLE });
const { sendEmail } = initSkipReservedDomain({ ...initResendEmail(env.RESEND_API_KEY), logger });

export const handler = initSendGmailNewsletterNoticeHandler({
	monitoring,
	connections,
	mappings,
	detectNewsletters: initCatalogNewsletterDetector(catalog),
	listReadlistDefinitions: initDynamoDbReadlistDefinitions({ client, userArticlesTableName: env.DYNAMODB_USER_ARTICLES_TABLE }).listReadlistDefinitions,
	findUserContactByUserId: auth.findUserContactByUserId,
	getEffectiveAccess: initGetEffectiveAccess({
		findSubscriptionByUserId: initDynamoDbSubscriptionRead({ client, tableName: env.DYNAMODB_SUBSCRIPTION_PROVIDERS_TABLE }).findByUserId,
		now,
	}),
	sendEmail,
	founderAvatarUrl: `${env.STATIC_BASE_URL}/fayner-brack.jpg`,
	gmailPageUrl: new URL(GMAIL_PATH, env.APP_ORIGIN).toString(),
	renderNewsletterNotice: GmailNewsletterNoticeEmail,
	now,
	publishEvent,
	logger,
});
