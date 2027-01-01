import assert from "node:assert";
import {
	type DeepseekCallFailedLogLine,
	deepseekCallFailedLogLine,
	describeAiProviderError,
} from "@packages/ai-message";
import { ReaderArticleHashId, type SavedArticle } from "@packages/domain/article";
import {
	UNREAD_CHECK_RULE,
	type UnreadCheck,
	type UnreadCheckRunId,
	type UnreadCheckState,
	type UnreadCheckStep,
	type UnreadSavesCursor,
	unreadCheckDay,
	unreadChecksUsed,
} from "@packages/domain/readlist";
import type { UserId } from "@packages/domain/user";
import type { Logger } from "@packages/logger";
import type {
	FindArticleById,
	FindUnreadCheck,
	ListReadlistDefinitions,
	RecordSmartMatchRevision,
	RecordUnreadCheckStep,
	StopUnreadCheck,
} from "@packages/provider-contracts/article-store";
import type { FindSubscriptionByUserId } from "@packages/provider-contracts/subscription-providers";
import { resolvePlanAccess } from "@packages/subscription-access";
import {
	type initDecideSmartMatch,
	isSmart,
	type SmartDefinition,
	type SmartMatchDecision,
} from "../match-smart-readlists/decide-smart-match";
import type { initSettleSmartMatch, MatchedReadlist } from "../match-smart-readlists/settle-smart-match";
import type { ArticleToCheck, CountArticlesToCheck, FindArticlesToCheck } from "./find-articles-to-check";

const ASKS_PER_STEP = 10;

export interface CheckUnreadSavesMessage {
	userId: UserId;
	runId: UnreadCheckRunId;
	generation: number;
}

interface Receipt {
	messageId: string;
	receiveCount: number;
}

type Counts = Pick<UnreadCheckStep, "checked" | "added" | "unchecked">;
type Judged = { article: SavedArticle; decision: SmartMatchDecision };
type EndedState = Exclude<UnreadCheckState, "running">;

const NOT_COUNTED: Counts = { checked: 0, added: 0, unchecked: 0 };
const CHECKED: Counts = { ...NOT_COUNTED, checked: 1 };
const UNCHECKED: Counts = { ...NOT_COUNTED, unchecked: 1 };

function countsOf({ filing }: MatchedReadlist): Counts {
	return { ...CHECKED, added: filing === "filed" ? 1 : 0 };
}

function takeArticles(params: {
	articles: ArticleToCheck[];
	nextCursor: UnreadSavesCursor | undefined;
	usedToday: number;
}): { taken: ArticleToCheck[]; state: UnreadCheckState; cursor: UnreadSavesCursor | undefined } {
	const { articles, nextCursor, usedToday } = params;
	const taken: ArticleToCheck[] = [];
	let asks = 0;
	for (const article of articles) {
		if (article.kind === "ask") {
			const cursor = taken.at(-1)?.cursor;
			if (usedToday + asks >= UNREAD_CHECK_RULE.limit) return { taken, state: "limit", cursor };
			if (asks === ASKS_PER_STEP) return { taken, state: "running", cursor };
			asks += 1;
		}
		taken.push(article);
	}
	return { taken, state: nextCursor ? "running" : "done", cursor: nextCursor };
}

export function initCheckUnreadSavesStep(deps: {
	findUnreadCheck: FindUnreadCheck;
	recordUnreadCheckStep: RecordUnreadCheckStep;
	stopUnreadCheck: StopUnreadCheck;
	countArticlesToCheck: CountArticlesToCheck;
	findArticlesToCheck: FindArticlesToCheck;
	decideSmartMatch: ReturnType<typeof initDecideSmartMatch>;
	settleDecision: ReturnType<typeof initSettleSmartMatch>["settleDecision"];
	resumeAcceptedFiling: ReturnType<typeof initSettleSmartMatch>["resumeAcceptedFiling"];
	findSubscriptionByUserId: FindSubscriptionByUserId;
	listReadlistDefinitions: ListReadlistDefinitions;
	findArticleById: FindArticleById;
	recordSmartMatchRevision: RecordSmartMatchRevision;
	publishStep: (message: CheckUnreadSavesMessage) => Promise<void>;
	publishEnded: (fact: { userId: UserId; runId: UnreadCheckRunId; state: EndedState }) => Promise<void>;
	logger: Logger;
	deepseekCallFailedLog: Logger.Typed<DeepseekCallFailedLogLine>;
	now: () => Date;
}): {
	runStep: (message: CheckUnreadSavesMessage, receipt: Receipt) => Promise<void>;
	stopRun: (message: CheckUnreadSavesMessage) => Promise<void>;
} {
	const { logger } = deps;

	const readArticle = async (params: { userId: UserId; storedKey: string }): Promise<SavedArticle> => {
		const article = await deps.findArticleById(ReaderArticleHashId.fromResourceUniqueId(params.storedKey), params.userId);
		assert(article, "an unread save always has an article row");
		return article;
	};

	const findDefinition = async (params: { check: UnreadCheck; userId: UserId; now: Date }) => {
		const { check, userId, now } = params;
		if (resolvePlanAccess(await deps.findSubscriptionByUserId(userId), now) === "free") return undefined;
		const definitions = await deps.listReadlistDefinitions(userId);
		return definitions
			.filter(isSmart)
			.find(({ slug, filing }) => slug === check.readlist && filing.revision === check.revision);
	};

	const judge = async (params: {
		message: CheckUnreadSavesMessage;
		receipt: Receipt;
		definition: SmartDefinition;
		asks: ArticleToCheck[];
	}): Promise<Map<string, Judged>> => {
		const { message, receipt, definition, asks } = params;
		const { userId, runId } = message;
		const judged = new Map<string, Judged>();
		const answers = await Promise.allSettled(
			asks.map(async ({ storedKey }) => {
				const article = await readArticle({ userId, storedKey });
				const decision = await deps.decideSmartMatch({ userId, definition, article });
				judged.set(storedKey, { article, decision });
			}),
		);
		let providerFailures = 0;
		for (const answer of answers) {
			if (answer.status === "fulfilled") continue;
			const failure = describeAiProviderError(answer.reason);
			const ids = { userId, readlist: definition.slug };
			if (failure.kind === "unknown") {
				logger.error("[check-unread-saves] article not checked", { ...ids, runId, ...receipt, error: answer.reason });
				continue;
			}
			deps.deepseekCallFailedLog.error(
				deepseekCallFailedLogLine({ feature: "check-unread-saves", failure, ...receipt, ids }),
			);
			if (failure.status !== 400) providerFailures += 1;
		}
		if (asks.length > 0 && providerFailures === asks.length) {
			throw new Error(`[check-unread-saves] the model answered none of the step's ${asks.length} calls`);
		}
		return judged;
	};

	const settle = async (params: {
		userId: UserId;
		definition: SmartDefinition;
		article: ArticleToCheck;
		judged: Judged | undefined;
	}): Promise<Counts> => {
		const { userId, definition, article, judged } = params;
		const { storedKey, savedAt } = article;
		const readlist = definition.slug;
		switch (article.kind) {
			case "newsletter-link":
			case "passed-over":
				return NOT_COUNTED;
			case "unchecked":
				return UNCHECKED;
			case "settled":
				await deps.recordSmartMatchRevision({ userId, storedKey, readlist, revision: definition.filing.revision });
				return CHECKED;
			case "half-filed": {
				const saved = await readArticle({ userId, storedKey });
				return countsOf(
					await deps.resumeAcceptedFiling({ userId, storedKey, readlist, article: saved, filing: article.filing }),
				);
			}
			case "ask":
				if (judged === undefined) return UNCHECKED;
				return countsOf(
					await deps.settleDecision({
						userId,
						storedKey,
						definition,
						...judged,
						dates: { requestedAt: savedAt, rowSavedAt: savedAt, sharedSavedAt: savedAt },
						source: "unread-check",
					}),
				);
		}
	};

	const checkArticles = async (params: {
		message: CheckUnreadSavesMessage;
		receipt: Receipt;
		check: UnreadCheck;
		definition: SmartDefinition;
		usedToday: number;
	}): Promise<Counts & Pick<UnreadCheckStep, "state" | "cursor" | "checksUsed">> => {
		const { message, receipt, check, definition, usedToday } = params;
		const { userId, runId } = message;
		const page = await deps.findArticlesToCheck({
			userId,
			readlist: check.readlist,
			revision: check.revision,
			savedAtOrBefore: check.pressedAt,
			cursor: check.cursor,
		});
		const { taken, state, cursor } = takeArticles({ ...page, usedToday });
		const asks = taken.filter(({ kind }) => kind === "ask");
		const judged = await judge({ message, receipt, definition, asks });
		let { checked, added, unchecked } = check;
		for (const article of taken) {
			let counts = UNCHECKED;
			try {
				counts = await settle({ userId, definition, article, judged: judged.get(article.storedKey) });
			} catch (error) {
				logger.error("[check-unread-saves] article not settled", {
					userId,
					readlist: check.readlist,
					runId,
					...receipt,
					error,
				});
			}
			checked += counts.checked;
			added += counts.added;
			unchecked += counts.unchecked;
		}
		return { state, cursor, checked, added, unchecked, checksUsed: usedToday + asks.length };
	};

	const nextStep = async (params: {
		message: CheckUnreadSavesMessage;
		receipt: Receipt;
		check: UnreadCheck;
	}): Promise<UnreadCheckStep> => {
		const { message, check } = params;
		const { userId } = message;
		const now = deps.now();
		const { total, leftOut, checked, added, unchecked } = check;
		const usedToday = unreadChecksUsed({ check, now });
		const unmoved: UnreadCheckStep = {
			state: "running",
			total,
			leftOut,
			checked,
			added,
			unchecked,
			checksDay: unreadCheckDay(now),
			checksUsed: usedToday,
		};
		const definition = await findDefinition({ check, userId, now });
		if (definition === undefined) return { ...unmoved, state: "stopped" };
		if (total === undefined) {
			const counted = await deps.countArticlesToCheck({
				userId,
				readlist: check.readlist,
				revision: check.revision,
				savedAtOrBefore: check.pressedAt,
			});
			return { ...unmoved, ...counted };
		}
		return { ...unmoved, ...(await checkArticles({ ...params, definition, usedToday })) };
	};

	return {
		runStep: async (message, receipt) => {
			const { userId, runId, generation } = message;
			const check = await deps.findUnreadCheck({ userId });
			if (check?.runId !== runId) return;
			if (check.state === "done" || check.state === "limit") return;
			if (check.generation === generation + 1) {
				await deps.publishStep({ userId, runId, generation: check.generation });
				return;
			}
			if (check.generation !== generation) return;
			const step = await nextStep({ message, receipt, check });
			const written = await deps.recordUnreadCheckStep({ userId, runId, generation, at: deps.now(), step });
			if (written.outcome === "stale") return;
			const { state, total, leftOut, checked, added, unchecked } = step;
			if (state === "running") {
				await deps.publishStep({ userId, runId, generation: generation + 1 });
				return;
			}
			await deps.publishEnded({ userId, runId, state });
			logger.info("[check-unread-saves] check ended", {
				userId,
				runId,
				readlist: check.readlist,
				state,
				total,
				leftOut,
				checked,
				added,
				unchecked,
			});
		},
		stopRun: async ({ userId, runId, generation }) => {
			const stopped = await deps.stopUnreadCheck({ userId, runId, generation });
			if (stopped.outcome === "stale") return;
			await deps.publishEnded({ userId, runId, state: "stopped" });
			logger.info("[check-unread-saves] check stopped", { userId, runId, generation, state: "stopped" });
		},
	};
}
