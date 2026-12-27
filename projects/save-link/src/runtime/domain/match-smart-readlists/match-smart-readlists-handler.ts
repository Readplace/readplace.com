import assert from "node:assert";
import {
	type DeepseekCallFailedLogLine,
	deepseekCallFailedLogLine,
	describeAiProviderError,
} from "@packages/ai-message";
import { isNonArticleHost, ReaderArticleHashId, type SavedArticle } from "@packages/domain/article";
import type { UserId } from "@packages/domain/user";
import {
	MatchSmartReadlistsCommand,
	SmartReadlistsMatchedEvent,
	type SmartReadlistsMatchedDetail,
} from "@packages/infra-components";
import { initSqsRecordHandler, type PublishEvent } from "@packages/infra-components/runtime";
import type { Logger } from "@packages/logger";
import type { FindArticleCrawlStatus } from "@packages/provider-contracts/article-crawl";
import type {
	AcceptedSmartFiling,
	CompleteSmartReadlistFiling,
	FileSmartReadlistMatch,
	FindArticleById,
	FindSmartMatchRevisions,
	ListReadlistDefinitions,
	ListReadlistFitOverrides,
	RecordSmartMatchRevision,
} from "@packages/provider-contracts/article-store";
import type { FindSubscriptionByUserId } from "@packages/provider-contracts/subscription-providers";
import type { DecideReadlistFit } from "@packages/readlist-fit";
import { resolvePlanAccess } from "@packages/subscription-access";
import type { SQSBatchResponse, SQSEvent, Handler } from "aws-lambda";
import { initDecideSmartMatch, isSmart, type SmartDefinition } from "./decide-smart-match";
import { acceptedFilingFor, initSettleSmartMatch, type MatchedReadlist } from "./settle-smart-match";
import type { SmartReadlistMatchDecidedLine } from "./smart-readlist-match-log-lines.types";
import { MATCH_SMART_READLISTS_MAX_RECEIVE_COUNT } from "./timeouts";

export class SmartMatchMetadataPendingError extends Error {
	constructor(storedKey: string) {
		super(`[match-smart-readlists] crawl of ${storedKey} is still pending`);
		this.name = "SmartMatchMetadataPendingError";
	}
}

export function initMatchSmartReadlistsHandler(deps: {
	findSubscriptionByUserId: FindSubscriptionByUserId;
	findSmartMatchRevisions: FindSmartMatchRevisions;
	recordSmartMatchRevision: RecordSmartMatchRevision;
	listReadlistDefinitions: ListReadlistDefinitions;
	listReadlistFitOverrides: ListReadlistFitOverrides;
	findArticleById: FindArticleById;
	findArticleCrawlStatus: FindArticleCrawlStatus;
	fileSmartReadlistMatch: FileSmartReadlistMatch;
	completeSmartReadlistFiling: CompleteSmartReadlistFiling;
	decideReadlistFit: DecideReadlistFit;
	publishEvent: PublishEvent;
	logger: Logger;
	decisionLog: Logger.Typed<SmartReadlistMatchDecidedLine>;
	deepseekCallFailedLog: Logger.Typed<DeepseekCallFailedLogLine>;
	now: () => Date;
}): Handler<SQSEvent, SQSBatchResponse> {
	const { logger, publishEvent } = deps;

	const decideSmartMatch = initDecideSmartMatch({
		listReadlistFitOverrides: deps.listReadlistFitOverrides,
		decideReadlistFit: deps.decideReadlistFit,
	});
	const { settleDecision, resumeAcceptedFiling } = initSettleSmartMatch({
		fileSmartReadlistMatch: deps.fileSmartReadlistMatch,
		completeSmartReadlistFiling: deps.completeSmartReadlistFiling,
		recordSmartMatchRevision: deps.recordSmartMatchRevision,
		logger,
		decisionLog: deps.decisionLog,
		logPrefix: "[match-smart-readlists]",
	});

	const matchOne = async (params: {
		userId: UserId;
		storedKey: string;
		definition: SmartDefinition;
		article: SavedArticle;
		savedAt: Date;
		accepted: AcceptedSmartFiling | undefined;
	}): Promise<MatchedReadlist> => {
		const { userId, storedKey, definition, article, savedAt, accepted } = params;
		if (accepted !== undefined) {
			return resumeAcceptedFiling({ userId, storedKey, readlist: definition.slug, article, filing: accepted });
		}
		const decision = await decideSmartMatch({ userId, definition, article });
		return settleDecision({
			userId,
			storedKey,
			definition,
			article,
			decision,
			dates: { requestedAt: savedAt, rowSavedAt: article.savedAt, sharedSavedAt: deps.now() },
			source: "new-save",
		});
	};

	const finish = (detail: Omit<SmartReadlistsMatchedDetail, "readlists"> & { readlists?: MatchedReadlist[] }) =>
		publishEvent(SmartReadlistsMatchedEvent, { ...detail, readlists: detail.readlists ?? [] });

	return initSqsRecordHandler({
		definition: MatchSmartReadlistsCommand,
		logger,
		malformed: { policy: "retry" },
		failure: {
			report: async ({ record, error, detail }) => {
				const { messageId, receiveCount } = record;
				if (error instanceof SmartMatchMetadataPendingError) {
					if (receiveCount >= MATCH_SMART_READLISTS_MAX_RECEIVE_COUNT) {
						logger.error("[match-smart-readlists] dead-lettered while the crawl is still pending", { messageId, receiveCount, error });
						return;
					}
					logger.info("[match-smart-readlists] waiting for the crawl", { messageId, receiveCount });
					return;
				}
				logger.error("[match-smart-readlists] record failed", { messageId, error });
				const failure = describeAiProviderError(error);
				if (failure.kind !== "unknown") {
					assert(detail, "a provider error comes only after the record parsed");
					deps.deepseekCallFailedLog.error(
						deepseekCallFailedLogLine({
							feature: "match-smart-readlists",
							failure,
							receiveCount,
							messageId,
							ids: { userId: detail.userId },
						}),
					);
				}
			},
		},
		handle: async (detail) => {
			const { userId, storedKey } = detail;
			const savedAt = new Date(detail.savedAt);
			if (resolvePlanAccess(await deps.findSubscriptionByUserId(userId), deps.now()) === "free") {
				logger.info("[match-smart-readlists] free plan", { userId });
				await finish({ userId, storedKey, outcome: "paid-plan-required" });
				return;
			}
			const matched = await deps.findSmartMatchRevisions({ userId, storedKey });
			if (matched.kind === "not-in-all") {
				await finish({ userId, storedKey, outcome: "not-in-all" });
				return;
			}
			const definitions = await deps.listReadlistDefinitions(userId);
			const eligible = definitions
				.filter(isSmart)
				.filter(
					(definition) =>
						definition.filing.effectiveAt <= savedAt &&
						(matched.revisions.get(definition.slug) ?? 0) < definition.filing.revision,
				);
			if (eligible.length === 0) {
				await finish({ userId, storedKey, outcome: "nothing-to-match" });
				return;
			}
			const article = await deps.findArticleById(ReaderArticleHashId.fromResourceUniqueId(storedKey), userId);
			assert(article, "a save in All always has an article row");
			if (isNonArticleHost(article.url)) {
				await finish({ userId, storedKey, outcome: "not-an-article" });
				return;
			}
			const crawl = await deps.findArticleCrawlStatus(article.url);
			if (crawl?.status === "pending") throw new SmartMatchMetadataPendingError(storedKey);
			const settled = await Promise.allSettled(
				eligible.map((definition) =>
					matchOne({
						userId,
						storedKey,
						definition,
						article,
						savedAt,
						accepted: acceptedFilingFor({
							filings: matched.filings,
							readlist: definition.slug,
							revision: definition.filing.revision,
							requestedAt: savedAt,
						}),
					}),
				),
			);
			const readlists = settled.map((outcome) => {
				if (outcome.status === "rejected") throw outcome.reason;
				return outcome.value;
			});
			await finish({ userId, storedKey, outcome: "matched", readlists });
		},
	});
}
