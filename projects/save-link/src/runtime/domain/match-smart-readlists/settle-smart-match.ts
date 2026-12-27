import type { SavedArticle } from "@packages/domain/article";
import type { ReadlistSlug } from "@packages/domain/readlist";
import type { UserId } from "@packages/domain/user";
import type { SmartReadlistsMatchedDetail } from "@packages/infra-components";
import type { Logger } from "@packages/logger";
import type {
	AcceptedSmartFiling,
	CompleteSmartReadlistFiling,
	FileSmartReadlistMatch,
	RecordSmartMatchRevision,
} from "@packages/provider-contracts/article-store";
import type { SmartDefinition, SmartMatchDecision } from "./decide-smart-match";
import type { SmartReadlistMatchDecidedLine } from "./smart-readlist-match-log-lines.types";

export type MatchedReadlist = SmartReadlistsMatchedDetail["readlists"][number];
type SmartFilingDates = Omit<AcceptedSmartFiling, "revision">;

export function acceptedFilingFor(params: {
	filings: ReadonlyMap<ReadlistSlug, AcceptedSmartFiling>;
	readlist: ReadlistSlug;
	revision: number;
	requestedAt: Date;
}): AcceptedSmartFiling | undefined {
	const filing = params.filings.get(params.readlist);
	if (filing?.revision !== params.revision) return undefined;
	if (filing.requestedAt.getTime() !== params.requestedAt.getTime()) return undefined;
	return filing;
}

export function initSettleSmartMatch(deps: {
	fileSmartReadlistMatch: FileSmartReadlistMatch;
	completeSmartReadlistFiling: CompleteSmartReadlistFiling;
	recordSmartMatchRevision: RecordSmartMatchRevision;
	logger: Logger;
	decisionLog: Logger.Typed<SmartReadlistMatchDecidedLine>;
	logPrefix: string;
}) {
	const { logger, logPrefix } = deps;

	const completeFiling = async (params: {
		userId: UserId;
		storedKey: string;
		readlist: ReadlistSlug;
		url: string;
		filing: AcceptedSmartFiling;
	}): Promise<NonNullable<MatchedReadlist["filing"]>> => {
		const { userId, storedKey, readlist, url, filing } = params;
		const completed = await deps.completeSmartReadlistFiling({ userId, readlist, url, filing });
		logger.info(`${logPrefix} accepted filing completed`, {
			userId,
			storedKey,
			readlist,
			revision: filing.revision,
			...completed,
		});
		return completed.outcome;
	};

	const resumeAcceptedFiling = async (params: {
		userId: UserId;
		storedKey: string;
		readlist: ReadlistSlug;
		article: SavedArticle;
		filing: AcceptedSmartFiling;
	}): Promise<MatchedReadlist> => {
		const { userId, storedKey, readlist, article, filing } = params;
		logger.info(`${logPrefix} resuming an accepted filing without a new decision`, {
			userId,
			storedKey,
			readlist,
			revision: filing.revision,
		});
		const outcome = await completeFiling({ userId, storedKey, readlist, url: article.url, filing });
		await deps.recordSmartMatchRevision({ userId, storedKey, readlist, revision: filing.revision });
		return { readlist, revision: filing.revision, verdict: "keep", filing: outcome };
	};

	const fileKept = async (params: {
		userId: UserId;
		storedKey: string;
		definition: SmartDefinition;
		article: SavedArticle;
		dates: SmartFilingDates;
	}): Promise<NonNullable<MatchedReadlist["filing"]>> => {
		const { userId, storedKey, definition, article, dates } = params;
		const readlist = definition.slug;
		const provenance = article.provenance ?? { kind: "web" };
		const readAt = article.readAt;
		const landsAs =
			readAt !== undefined && readAt >= dates.requestedAt
				? { status: "read" as const, readAt }
				: { status: "unread" as const };
		const filing: AcceptedSmartFiling = { revision: definition.filing.revision, ...dates };
		const filed = await deps.fileSmartReadlistMatch({ userId, readlist, url: article.url, provenance, landsAs, filing });
		if (filed.outcome !== "filed") return filed.outcome;
		return completeFiling({ userId, storedKey, readlist, url: article.url, filing: filed.filing });
	};

	const settleDecision = async (params: {
		userId: UserId;
		storedKey: string;
		definition: SmartDefinition;
		article: SavedArticle;
		decision: SmartMatchDecision;
		dates: SmartFilingDates;
		source: SmartReadlistMatchDecidedLine["source"];
	}): Promise<MatchedReadlist> => {
		const { userId, storedKey, definition, article, decision, dates, source } = params;
		const readlist = definition.slug;
		const revision = definition.filing.revision;
		const { verdict, reason, engine, model, purposeVersion, usage } = decision;
		const filing =
			verdict === "keep" ? await fileKept({ userId, storedKey, definition, article, dates }) : undefined;
		await deps.recordSmartMatchRevision({ userId, storedKey, readlist, revision });
		deps.decisionLog.info({
			level: "INFO",
			event: "smart-readlist-match-decided",
			source,
			userId,
			readlist,
			storedKey,
			revision,
			verdict,
			reason,
			...(filing === undefined ? {} : { filing }),
			engine,
			model,
			purposeVersion,
			...usage,
		});
		return { readlist, revision, verdict, ...(filing === undefined ? {} : { filing }) };
	};

	return { settleDecision, resumeAcceptedFiling };
}
