import { initCanonicalAliasStore, initDynamoDbMeteredLegLedger } from "@packages/article-store";
import { initReadServedBody, type ReadServedBody } from "../providers/article-store/read-served-body";
import { initRunMeteredLeg, type RunMeteredLeg } from "../domain/metered-leg/run-metered-leg";
import { initFetchRedditPostCard, initFetchYouTubeVideoCard, type FetchRedditPostCard, type FetchYouTubeVideoCard } from "@packages/crawl-article";
import { initSelectionSourceIdentity } from "./source-identity";
import { initFindArticleContent, type FindArticleContent } from "../providers/article-store/find-article-content";
import type { VerifyWrapperSource } from "@packages/save-article";
import { RenderCrawlCommand, type RenderCrawlDetail } from "@packages/infra-components";
import type { PublishEvent } from "@packages/infra-components/runtime";
import type { S3Client } from "@aws-sdk/client-s3";
import type { CreateDeepseekChatCompletion, DeepseekCallFailedLogLine } from "@packages/ai-message";
import type { Logger } from "@packages/logger";
import type { CoverageRuleModes } from "@packages/domain/article";
import type { DynamoDBDocumentClient } from "@packages/storage-client";
import {
	initReadTierSource,
	type ReadTierSource,
} from "../providers/article-store/read-tier-source";
import {
	initListAvailableTierSources,
	type ListAvailableTierSources,
} from "../domain/select-content/list-available-tier-sources";
import {
	initSelectMostCompleteContent,
	type SelectMostCompleteContent,
} from "../domain/select-content/select-content";
import {
	initWriteCanonicalContent,
	type WriteCanonicalContent,
} from "../providers/article-store/promote-tier-to-canonical";
import {
	initRecordCrawlVersion,
	type RecordCrawlVersion,
} from "../providers/article-store/record-crawl-version";

import { initPutTierSource, type PutTierSource } from "@packages/tier-source";

export type SelectContentDepBundle = {
	resolveOriginalUrl: (url: string) => Promise<string>;
	verifyWrapperSource: VerifyWrapperSource;
	readTierSource: ReadTierSource;
	listAvailableTierSources: ListAvailableTierSources;
	selectMostCompleteContent: SelectMostCompleteContent;
	runMeteredLeg: RunMeteredLeg;
	writeCanonicalContent: WriteCanonicalContent;
	recordCrawlVersion: RecordCrawlVersion;
	readCanonicalContent: FindArticleContent;
	readServedBody: ReadServedBody;
	deepseekCallFailedLog: Logger.Typed<DeepseekCallFailedLogLine>;
	fetchYouTubeVideoCard: FetchYouTubeVideoCard;
	fetchRedditPostCard: FetchRedditPostCard;
	putTierSource: PutTierSource;
	publishRenderCrawlCommand: (command: RenderCrawlDetail) => Promise<void>;
	coverageRuleModes: CoverageRuleModes;
};

export function initSelectContentDepBundle(deps: {
	s3Client: S3Client;
	dynamoClient: DynamoDBDocumentClient;
	contentBucketName: string;
	articlesTable: string;
	createChatCompletion: CreateDeepseekChatCompletion;
	publishEvent: PublishEvent;
	logger: Logger;
	deepseekCallFailedLog: Logger.Typed<DeepseekCallFailedLogLine>;
	now: () => Date;
	coverageRuleModes: CoverageRuleModes;
}): SelectContentDepBundle {
	const { readTierSource } = initReadTierSource({
		client: deps.s3Client,
		bucketName: deps.contentBucketName,
		logger: deps.logger,
	});
	const { listAvailableTierSources } = initListAvailableTierSources({ readTierSource });
	const { selectMostCompleteContent } = initSelectMostCompleteContent({
		createChatCompletion: deps.createChatCompletion,
		logger: deps.logger,
		deepseekCallFailedLog: deps.deepseekCallFailedLog,
	});
	const { writeCanonicalContent } = initWriteCanonicalContent({
		s3Client: deps.s3Client,
		bucketName: deps.contentBucketName,
	});
	const { recordCrawlVersion } = initRecordCrawlVersion({
		dynamoClient: deps.dynamoClient,
		tableName: deps.articlesTable,
	});
	const ledger = initDynamoDbMeteredLegLedger({ client: deps.dynamoClient, tableName: deps.articlesTable, now: deps.now });
	const runMeteredLeg = initRunMeteredLeg({ ...ledger, logger: deps.logger, now: deps.now });
	const identities = initCanonicalAliasStore({ client: deps.dynamoClient, tableName: deps.articlesTable });
	const sourceIdentity = initSelectionSourceIdentity({ findIdentityRow: identities.findIdentityRow });
	return {
		...sourceIdentity,
		readServedBody: initReadServedBody({ dynamoClient: deps.dynamoClient, s3Client: deps.s3Client, tableName: deps.articlesTable, bucketName: deps.contentBucketName }),
		readCanonicalContent: initFindArticleContent({ dynamoClient: deps.dynamoClient, s3Client: deps.s3Client, tableName: deps.articlesTable }).findArticleContent,
		readTierSource,
		listAvailableTierSources,
		selectMostCompleteContent,
		runMeteredLeg,
		writeCanonicalContent,
		recordCrawlVersion,
		deepseekCallFailedLog: deps.deepseekCallFailedLog,
		fetchYouTubeVideoCard: initFetchYouTubeVideoCard({ fetch: globalThis.fetch, logInfo: deps.logger.info, logError: deps.logger.error.bind(deps.logger) }),
		fetchRedditPostCard: initFetchRedditPostCard({ fetch: globalThis.fetch, logError: deps.logger.error.bind(deps.logger) }),
		putTierSource: initPutTierSource({ client: deps.s3Client, bucketName: deps.contentBucketName }).putTierSource,
		publishRenderCrawlCommand: (command) => deps.publishEvent(RenderCrawlCommand, command),
		coverageRuleModes: deps.coverageRuleModes,
	};
}
