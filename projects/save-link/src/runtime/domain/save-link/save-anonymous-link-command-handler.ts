import type { StagePdfToS3 } from "../article-parser/pdf-page-ocr-invoker.types";
import type { Handler, SQSBatchResponse, SQSEvent } from "aws-lambda";
import type { Logger } from "@packages/logger";
import { initSqsRecordHandler, type PublishEvent } from "@packages/infra-components/runtime";
import type { TransitionAndPersist } from "@packages/domain/article-aggregate";
import { markCrawlExhausted } from "@packages/domain/article-aggregate";
import {
	SaveAnonymousLinkCommand,
	TierContentExtractedEvent,
} from "@packages/infra-components";
import type { MarkCrawlStage } from "../../domain/crawl-article-state/crawl-stage.types";
import type { UpdateFetchTimestamp } from "./update-fetch-timestamp-handler";
import type { LogCrawlOutcome, LogParseError } from "@packages/infra-components";
import type { ReadTierSnapshot } from "../crawl-article-state/read-tier-snapshot";
import { ClassifiedCrawlError, initSaveLinkWork, logRecordFailure } from "./save-link-work";
import { initCrawlArchiveCapture } from "./crawl-archive-capture";
import { withRefusedConnectionRetry } from "./retry-refused-connection";
import { initCrawlSaveCandidates } from "./crawl-save-candidates";
import type { PrepareArticleIdentity, VerifyWrapperSource } from "@packages/save-article";
import type { AdoptCanonicalIdentity } from "./adopt-canonical-identity";
import type { CrawlAndFinalizeArticle } from "@packages/finalize-article";
import type { PutTierSource } from "@packages/tier-source";
import type { EmitSimpleCrawlUnsupported } from "../../dep-bundles/events";
import { settlesArticleIdentityRefusals, verifiedArticleIdentity } from "./article-identity-policy";
import { CRAWL_COMMAND_MAX_RECEIVE_COUNT } from "./max-receive-count";

export function initSaveAnonymousLinkCommandHandler(deps: {
	crawlAndFinalizeArticle: CrawlAndFinalizeArticle;
	delay: (milliseconds: number) => Promise<unknown>;
	emitSimpleCrawlUnsupported: EmitSimpleCrawlUnsupported;
	putTierSource: PutTierSource;
	updateFetchTimestamp: UpdateFetchTimestamp;
	transitionAndPersist: TransitionAndPersist;
	markCrawlStage: MarkCrawlStage;
	adoptCanonicalIdentity: AdoptCanonicalIdentity;
	isSiteRuleUrl: (url: string) => boolean;
	publishEvent: PublishEvent;
	now: () => Date;
	logger: Logger;
	logParseError: LogParseError;
	logCrawlOutcome: LogCrawlOutcome;
	readTierSnapshot: ReadTierSnapshot;
	resolveOriginalUrl: (url: string) => Promise<string>;
	stagePdf: StagePdfToS3;
	verifyWrapperSource: VerifyWrapperSource;
	prepareArticleIdentity: PrepareArticleIdentity;
}): Handler<SQSEvent, SQSBatchResponse> {
	const { publishEvent, logger } = deps;
	const logPrefix = "[SaveAnonymousLinkCommand]";

	const { saveLinkWork } = initSaveLinkWork({
		crawlAndFinalizeArticle: deps.crawlAndFinalizeArticle,
		emitSimpleCrawlUnsupported: deps.emitSimpleCrawlUnsupported,
		putTierSource: deps.putTierSource,
		publishEvent,
		updateFetchTimestamp: deps.updateFetchTimestamp,
		transitionAndPersist: deps.transitionAndPersist,
		markCrawlStage: deps.markCrawlStage,
		adoptCanonicalIdentity: deps.adoptCanonicalIdentity,
		isSiteRuleUrl: deps.isSiteRuleUrl,
		now: deps.now,
		logger,
		logParseError: deps.logParseError,
		logCrawlOutcome: deps.logCrawlOutcome,
		readTierSnapshot: deps.readTierSnapshot,
		logPrefix,
		resolveOriginalUrl: deps.resolveOriginalUrl,
		stagePdf: deps.stagePdf,
	});

	const crawlArchiveCapture = initCrawlArchiveCapture({
		crawlAndFinalizeArticle: withRefusedConnectionRetry({ crawlAndFinalizeArticle: deps.crawlAndFinalizeArticle, delay: deps.delay, logger }),
		putTierSource: deps.putTierSource,
		readTierSnapshot: deps.readTierSnapshot,
		logCrawlOutcome: deps.logCrawlOutcome,
		publishEvent,
		logger,
		now: deps.now,
		verifyWrapperSource: deps.verifyWrapperSource,
	});

	const crawlSaveCandidates = initCrawlSaveCandidates({ crawlArchiveCapture, saveLinkWork, emitSimpleCrawlUnsupported: deps.emitSimpleCrawlUnsupported, logger, logPrefix });

	return initSqsRecordHandler({
		definition: SaveAnonymousLinkCommand,
		logger,
		failure: { report: ({ record, error }) => logRecordFailure({ logger, logPrefix, record, error }) },
		malformed: { policy: "retry" },
		handle: settlesArticleIdentityRefusals({ transitionAndPersist: deps.transitionAndPersist, logger, logPrefix, maxReceiveCount: CRAWL_COMMAND_MAX_RECEIVE_COUNT }, async (detail, record) => {
			const { saveAttemptId } = detail;
			const identity = verifiedArticleIdentity({ url: detail.url, identity: await deps.prepareArticleIdentity(detail.url) });
			try {
				const captureUrl = detail.captureUrl ?? identity.contentSourceUrl;

				if (captureUrl !== undefined) {
					const result = await crawlSaveCandidates({
						url: detail.url,
						captureUrl,
						saveAttemptId,
						sourceOriginalUrl: detail.sourceOriginalUrl ?? identity.sourceOriginalUrl,
						userId: detail.userId,
					});
					if ("deferredTo" in result) {
						logger.info("[SaveAnonymousLinkCommand] tier-1 deferred to comprehensive Lambda", { url: detail.url, carriedCandidates: result.carriedCandidates });
						return;
					}
					await publishEvent(TierContentExtractedEvent, {
						url: detail.url,
						saveAttemptId,
						...result,
						extractedAt: deps.now().toISOString(),
					});
					return;
				}

				logger.info("[SaveAnonymousLinkCommand] processing", { url: detail.url });

				const result = await saveLinkWork(detail.url, { saveAttemptId, userId: detail.userId });
				if (typeof result === "object" && "deferred" in result) {
					logger.info("[SaveAnonymousLinkCommand] tier-1 deferred to comprehensive Lambda", {
						url: detail.url,
						unsupportedReason: result.deferred,
					});
					return;
				}
				if (result === "tier-1-terminal") {
					logger.info("[SaveAnonymousLinkCommand] tier-1 terminal — origin no longer serves the page", {
						url: detail.url,
					});
					return;
				}

				await publishEvent(TierContentExtractedEvent, {
					url: detail.url,
					saveAttemptId,
					candidates: [result.candidate],
					liveAttempt: { outcome: "body" },
					extractedAt: deps.now().toISOString(),
				});
				logger.info("[SaveAnonymousLinkCommand] emitted TierContentExtractedEvent", {
					url: detail.url,
					tier: "tier-1",
				});
			} catch (error) {
				if (!(error instanceof ClassifiedCrawlError)) throw error;
				logger.warn("[SaveAnonymousLinkCommand] crawl failed — terminalising in-process", {
					url: detail.url,
					error: String(error),
				});
				await deps.transitionAndPersist(markCrawlExhausted, {
					url: detail.url,
					input: {
						reason: error.crawlFailureReason,
						receiveCount: record.receiveCount,
						saveAttemptId,
					},
				});
			}
		}),
	});
}
