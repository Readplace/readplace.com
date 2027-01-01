import { type DeepseekCallFailedLogLine, type DeepseekUsageLine, initDeepseekClient } from "@packages/ai-message";
import {
	initDynamoDbArticleCrawl,
	initDynamoDbReadlistDefinitions,
	initDynamoDbReadlistFitOverrides,
	initDynamoDbSavedArticleStore,
	initDynamoDbUnreadCheck,
} from "@packages/article-store";
import { UnreadSavesCheckEndedEvent, UnreadSavesCheckProgressedEvent } from "@packages/infra-components";
import { EventBridgeClient, initEventBridgePublisher } from "@packages/infra-components/runtime";
import { consoleLogger, Logger } from "@packages/logger";
import {
	createAiMessageForEngine,
	initDecideReadlistFitWithDeepseek,
	ReadlistFitEngineSchema,
} from "@packages/readlist-fit";
import { readEnv } from "@packages/require-env";
import { createDynamoDocumentClient } from "@packages/storage-client";
import { initDynamoDbSubscriptionRead } from "@packages/subscription-access";
import { initCheckUnreadSavesHandler } from "./domain/check-unread-saves/check-unread-saves-handler";
import { initCheckUnreadSavesStep } from "./domain/check-unread-saves/check-unread-saves-step";
import { initFindArticlesToCheck } from "./domain/check-unread-saves/find-articles-to-check";
import { CHECK_UNREAD_SAVES_TIMEOUTS } from "./domain/check-unread-saves/timeouts";
import { initDecideSmartMatch } from "./domain/match-smart-readlists/decide-smart-match";
import { initSettleSmartMatch } from "./domain/match-smart-readlists/settle-smart-match";
import type { SmartReadlistMatchDecidedLine } from "./domain/match-smart-readlists/smart-readlist-match-log-lines.types";
import { CHECK_UNREAD_SAVES_ENV } from "./check-unread-saves.env";

const env = readEnv(CHECK_UNREAD_SAVES_ENV);

const articlesTable = env.DYNAMODB_ARTICLES_TABLE;
const userArticlesTable = env.DYNAMODB_USER_ARTICLES_TABLE;
const readlistFitEngine = ReadlistFitEngineSchema.parse(env.READLIST_FIT_ENGINE);

const logger = Logger.from(consoleLogger);
const now = () => new Date();
const dynamoClient = createDynamoDocumentClient();

const deepseekClient = initDeepseekClient({
	apiKey: env.DEEPSEEK_API_KEY,
	timeoutMs: CHECK_UNREAD_SAVES_TIMEOUTS.deepseekTryMs,
	maxRetries: CHECK_UNREAD_SAVES_TIMEOUTS.deepseekMaxRetries,
	logger: consoleLogger,
	logLevel: "warn",
	callTimeoutMs: CHECK_UNREAD_SAVES_TIMEOUTS.deepseekMs,
	fetch: globalThis.fetch,
	logUsage: Logger.fromJSON<DeepseekUsageLine>().info,
	now,
});

const decideReadlistFit = initDecideReadlistFitWithDeepseek({
	createAiMessage: createAiMessageForEngine({ engine: readlistFitEngine, client: deepseekClient }),
	engine: readlistFitEngine,
});

const { listReadlistDefinitions } = initDynamoDbReadlistDefinitions({
	client: dynamoClient,
	userArticlesTableName: userArticlesTable,
});

const { listReadlistFitOverrides } = initDynamoDbReadlistFitOverrides({
	client: dynamoClient,
	userArticlesTableName: userArticlesTable,
	now,
});

const savedArticleStore = initDynamoDbSavedArticleStore({
	client: dynamoClient,
	tableName: articlesTable,
	userArticlesTableName: userArticlesTable,
	logger,
	now,
});

const { findArticleCrawlStatuses } = initDynamoDbArticleCrawl({
	client: dynamoClient,
	tableName: articlesTable,
	now,
});

const { publishEvent } = initEventBridgePublisher({
	client: new EventBridgeClient({}),
	eventBusName: env.EVENT_BUS_NAME,
});

const { settleDecision, resumeAcceptedFiling } = initSettleSmartMatch({
	fileSmartReadlistMatch: savedArticleStore.fileSmartReadlistMatch,
	completeSmartReadlistFiling: savedArticleStore.completeSmartReadlistFiling,
	recordSmartMatchRevision: savedArticleStore.recordSmartMatchRevision,
	logger,
	decisionLog: Logger.fromJSON<SmartReadlistMatchDecidedLine>(),
	logPrefix: "[check-unread-saves]",
});

const { findUnreadCheck, recordUnreadCheckStep, stopUnreadCheck } = initDynamoDbUnreadCheck({
	client: dynamoClient,
	userArticlesTableName: userArticlesTable,
});

export const handler = initCheckUnreadSavesHandler({
	...initCheckUnreadSavesStep({
		findUnreadCheck,
		recordUnreadCheckStep,
		stopUnreadCheck,
		...initFindArticlesToCheck({
			findUnreadSaves: savedArticleStore.findUnreadSaves,
			findReadlistStandings: savedArticleStore.findReadlistStandings,
			findArticleCrawlStatuses,
		}),
		decideSmartMatch: initDecideSmartMatch({ listReadlistFitOverrides, decideReadlistFit }),
		settleDecision,
		resumeAcceptedFiling,
		findSubscriptionByUserId: initDynamoDbSubscriptionRead({
			client: dynamoClient,
			tableName: env.DYNAMODB_SUBSCRIPTION_PROVIDERS_TABLE,
		}).findByUserId,
		listReadlistDefinitions,
		findArticleById: savedArticleStore.findArticleById,
		recordSmartMatchRevision: savedArticleStore.recordSmartMatchRevision,
		publishStep: (message) => publishEvent(UnreadSavesCheckProgressedEvent, message),
		publishEnded: (fact) => publishEvent(UnreadSavesCheckEndedEvent, fact),
		logger,
		deepseekCallFailedLog: Logger.fromJSON<DeepseekCallFailedLogLine>(),
		now,
	}),
	logger,
});
