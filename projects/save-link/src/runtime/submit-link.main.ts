import { setTimeout as sleep } from "node:timers/promises";
import { initStagePdfToS3 } from "./domain/article-parser/init-stage-pdf-to-s3";
import { initSourceIdentityDepBundle } from "./dep-bundles/source-identity";
import { S3Client } from "@aws-sdk/client-s3";
import { SQSClient } from "@aws-sdk/client-sqs";
import { consoleLogger } from "@packages/logger";
import { EventBridgeClient, initHandleByDetailType } from "@packages/infra-components/runtime";
import { EmailLinkPreviewAttemptClaimedEvent, ResolveArticleOnViewCommand, StaleCheckRequestedEvent, SubmitLinkCommand } from "@packages/infra-components";
import { createDynamoDocumentClient } from "@packages/storage-client";
import { readEnv } from "@packages/require-env";
import { SUBMIT_LINK_ENV } from "./submit-link.env";
import { isBlockedIpAddress, validateSaveableUrl, parseCoverageRuleModes } from "@packages/domain/article";
import { CRAWL_PERSONAS, DEFAULT_CRAWL_HEADERS, initCrawlFetch, initResolveThroughUnlocker } from "@packages/crawl-article";
import {
	initCanonicalAliasStore,
	initDynamoDbArticleCrawl,
	initDynamoDbGeneratedSummary,
	initDynamoDbSavedArticleStore,
} from "@packages/article-store";
import { initSubmitLinkCommandHandler } from "./domain/submit-link/submit-link-command-handler";
import { initResolveArticleOnViewHandler } from "./domain/resolve-on-view/resolve-article-on-view-handler";
import { initRunCrawlFromTier1 } from "./domain/save-link/run-crawl-from-tier1";
import {
	initResolveSaveIdentity,
	initSubmitFreshness,
	type ResolveWrapperTarget,
} from "@packages/save-article";
import { initOnboardingSignals } from "@packages/onboarding-signals";
import { initDynamoDbIsAccountLive } from "@packages/account-liveness";
import { initResolveSubmitterStanding } from "./domain/submit-link/resolve-submitter-standing";
import { initObservabilityDepBundle } from "./dep-bundles/observability";
import { initParserDepBundle } from "./dep-bundles/parser";
import { initArticleStoreDepBundle } from "./dep-bundles/article-store";
import { initMediaDepBundle } from "./dep-bundles/media";
import { initCrawlAndFinalizeDepBundle } from "./dep-bundles/crawl-and-finalize";
import { initEmitSimpleCrawlUnsupported, initEventsDepBundle } from "./dep-bundles/events";
import { initArticleAggregateDepBundle } from "./dep-bundles/article-aggregate";
import { initArticleCrawlDepBundle } from "./dep-bundles/article-crawl";
import { initAdoptCanonicalIdentity } from "./domain/save-link/adopt-canonical-identity";
import { initDynamoDbInboxEmailLink } from "@packages/inbox-store";
import { hasPaidFeatures, initDynamoDbSubscriptionRead, resolveEffectiveAccess } from "@packages/subscription-access";
import { initEmailLinkPreviewTier1Handler } from "./domain/email-link-preview/email-link-preview-tier1-handler";
import { initLoadPreviewAttempt } from "./domain/email-link-preview/load-preview-attempt";
import { initSettlePreviewAttempt } from "./domain/email-link-preview/settle-preview-attempt";

const env = readEnv(SUBMIT_LINK_ENV);
const coverageRuleModes = parseCoverageRuleModes(env.COVERAGE_RULE_MODES);

const articlesTable = env.DYNAMODB_ARTICLES_TABLE;
const userArticlesTable = env.DYNAMODB_USER_ARTICLES_TABLE;
const onboardingTable = env.DYNAMODB_ONBOARDING_TABLE;
const contentBucketName = env.CONTENT_BUCKET_NAME;
const eventBusName = env.EVENT_BUS_NAME;
const imagesCdnBaseUrl = env.IMAGES_CDN_BASE_URL;
const generateSummaryQueueUrl = env.GENERATE_SUMMARY_QUEUE_URL;
const crawlEgressProxyUrl = env.CRAWL_EGRESS_PROXY_URL;
const usersTable = env.DYNAMODB_USERS_TABLE;
const inboxEmailLinksTable = env.DYNAMODB_INBOX_EMAIL_LINKS_TABLE;
const subscriptionProvidersTable = env.DYNAMODB_SUBSCRIPTION_PROVIDERS_TABLE;

const s3Client = new S3Client({});
const sqsClient = new SQSClient({});
const dynamoClient = createDynamoDocumentClient();
const eventBridgeClient = new EventBridgeClient({});
const now = () => new Date();

const onboardingSignals = initOnboardingSignals({
	client: dynamoClient,
	onboardingTableName: onboardingTable,
	now,
});

const observability = initObservabilityDepBundle({ logger: consoleLogger, source: "save-link", now });
const canonicalAliasStore = initCanonicalAliasStore({ client: dynamoClient, tableName: articlesTable });
const parser = initParserDepBundle({
	logWarn: observability.logWarn,
	logError: observability.logError,
	logInfo: observability.logInfo,
	logThumbnailNotDelivered: observability.logThumbnailNotDelivered,
	findAdoptedFetchUrl: canonicalAliasStore.findAdoptedFetchUrl,
	coverageRuleModes,
});
const sourceIdentity = initSourceIdentityDepBundle({ findIdentityRow: canonicalAliasStore.findIdentityRow, repairWrapperIdentity: canonicalAliasStore.repairWrapperIdentity, crawlFetch: parser.crawlFetch,
	resolveChallengedTracker: initResolveThroughUnlocker({
		crawlFetch: initCrawlFetch({
			fetch: globalThis.fetch,
			personas: CRAWL_PERSONAS,
			isBlocked: isBlockedIpAddress,
			logInfo: observability.logInfo,
			egress: { kind: "proxy-only", proxyUrl: crawlEgressProxyUrl },
		}),
		headers: DEFAULT_CRAWL_HEADERS,
	}),
	logger: consoleLogger,
});
const articleStore = initArticleStoreDepBundle({ s3Client, dynamoClient, contentBucketName, articlesTable });
const media = initMediaDepBundle({
	parser,
	articleStore,
	logError: observability.logError,
	logImageLeftAtOrigin: observability.logImageLeftAtOrigin,
	imagesCdnBaseUrl,
});
const crawlAndFinalize = initCrawlAndFinalizeDepBundle({
	parser,
	media,
	articleStore,
	imagesCdnBaseUrl,
	logError: observability.logError,
	logInfo: observability.logInfo,
	logThumbnailNotDelivered: observability.logThumbnailNotDelivered,
});
const events = initEventsDepBundle({ eventBridgeClient, eventBusName, sqsClient, generateSummaryQueueUrl });
const articleAggregate = initArticleAggregateDepBundle({
	dynamoClient,
	articlesTable,
	events,
	logCrawlSettled: observability.logCrawlSettled,
	now,
});
const articleCrawl = initArticleCrawlDepBundle({ dynamoClient, articlesTable });
const emitSimpleCrawlUnsupported = initEmitSimpleCrawlUnsupported({
	publishEvent: events.publishEvent,
});
const { stagePdf } = initStagePdfToS3({ client: s3Client, bucketName: contentBucketName, logger: consoleLogger });
const adoptCanonicalIdentity = initAdoptCanonicalIdentity({
	adoptDestination: canonicalAliasStore.adoptDestination,
	reconcileStubMetadata: canonicalAliasStore.reconcileStubMetadata,
	isSiteRuleUrl: parser.isSiteRuleUrl,
	now,
	logger: consoleLogger,
});

const savedArticleStore = initDynamoDbSavedArticleStore({
	client: dynamoClient,
	tableName: articlesTable,
	userArticlesTableName: userArticlesTable,
	logger: observability.logger,
	now: () => new Date(),
});
const crawlStore = initDynamoDbArticleCrawl({ client: dynamoClient, tableName: articlesTable, now });
const summaryStore = initDynamoDbGeneratedSummary({ client: dynamoClient, tableName: articlesTable, now });
const saveIdentityDeps = {
	validateUrl: validateSaveableUrl,
	findIdentityRow: canonicalAliasStore.findIdentityRow,
	claimAlias: canonicalAliasStore.claimAlias,
	now,
};
const submitFreshnessDeps = {
	deferUntilSaved: true,
	findArticleByUrl: savedArticleStore.findArticleByUrl,
	findArticleCrawlStatus: crawlStore.findArticleCrawlStatus,
	requestStaleCheck: ({ url }: { url: string }) => events.publishEvent(StaleCheckRequestedEvent, { url }),
};
const sourceIdentityFor = (resolveWrapperTarget: ResolveWrapperTarget) => ({
	...sourceIdentity.resolvingWith(resolveWrapperTarget),
	...initSubmitFreshness({
		...submitFreshnessDeps,
		resolveSaveIdentity: initResolveSaveIdentity({ ...saveIdentityDeps, resolveWrapperTarget }),
	}),
});

const crawlDeps = {
	...articleStore,
	...sourceIdentity,
	...events,
	...articleAggregate,
	...articleCrawl,
	...observability,
	crawlAndFinalizeArticle: crawlAndFinalize.crawlAndFinalizeArticle,
	delay: (milliseconds: number) => sleep(milliseconds),
	emitSimpleCrawlUnsupported,
	stagePdf,
	adoptCanonicalIdentity,
	isSiteRuleUrl: parser.isSiteRuleUrl,
	now,
};

const submitLinkHandler = initSubmitLinkCommandHandler({
	...crawlDeps,
	validateSaveableUrl,
	saveArticleAsRequested: savedArticleStore.saveArticleAsRequested,
	saveReadlistArticleAsRequested: savedArticleStore.saveReadlistArticleAsRequested,
	updateArticleStatusAcrossReadlists: savedArticleStore.updateArticleStatusAcrossReadlists,
	assignSavedArticleToReadlist: savedArticleStore.assignSavedArticleToReadlist,
	resolveSubmitterStanding: initResolveSubmitterStanding({
		isAccountLive: initDynamoDbIsAccountLive({ client: dynamoClient, usersTableName: usersTable }),
	}),
	allocateSavedAt: savedArticleStore.allocateSavedAt,
	recordInboxArticleQueued: onboardingSignals.recordInboxArticleQueued,
	updateArticleStatus: savedArticleStore.updateArticleStatus,
	markCrawlPending: crawlStore.markCrawlPending,
	markSummaryPending: summaryStore.markSummaryPending,
	publishUpdateFetchTimestamp: articleCrawl.updateFetchTimestamp,
	sourceIdentityFor,
	pinContentSource: canonicalAliasStore.pinContentSource,
});

const resolveArticleOnViewHandler = initResolveArticleOnViewHandler({
	loadArticle: articleAggregate.store.load,
	transitionAndPersist: articleAggregate.transitionAndPersist,
	runCrawlFromTier1: initRunCrawlFromTier1({
		...crawlDeps,
		findContentSourceUrl: canonicalAliasStore.findContentSourceUrl,
		logPrefix: "[ResolveOnView]",
	}),
	publishEvent: events.publishEvent,
	now,
	logger: observability.logger,
});

const inboxEmailLinks = initDynamoDbInboxEmailLink({ client: dynamoClient, tableName: inboxEmailLinksTable });
const subscriptionRead = initDynamoDbSubscriptionRead({ client: dynamoClient, tableName: subscriptionProvidersTable });
const emailLinkPreviewTier1Handler = initEmailLinkPreviewTier1Handler({
	loadPreviewAttempt: initLoadPreviewAttempt({ getLink: inboxEmailLinks.getLink }),
	startLinkPreviewAttempt: inboxEmailLinks.startLinkPreviewAttempt,
	settlePreviewAttempt: initSettlePreviewAttempt({
		settleLinkPreviewAttempt: inboxEmailLinks.settleLinkPreviewAttempt,
		publishEvent: events.publishEvent,
		now,
		logger: observability.logger,
	}),
	hasPreviewAccess: async (userId) => hasPaidFeatures(resolveEffectiveAccess(await subscriptionRead.findByUserId(userId), now())),
	resolveWrapperTarget: sourceIdentity.resolveWrapperTarget,
	crawlAndFinalizeArticle: crawlAndFinalize.crawlAndFinalizeArticle,
	publishEvent: events.publishEvent,
	now,
	logger: observability.logger,
});

export const handler = initHandleByDetailType({
	routes: {
		[SubmitLinkCommand.detailType]: [submitLinkHandler],
		[ResolveArticleOnViewCommand.detailType]: [resolveArticleOnViewHandler],
		[EmailLinkPreviewAttemptClaimedEvent.detailType]: [emailLinkPreviewTier1Handler],
	},
	logger: observability.logger,
});
