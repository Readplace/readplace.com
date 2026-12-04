import type { SaveAttemptId } from "@packages/article-state-types";
import type { Article } from "./article.types";
import type { ContentSelectionSnapshot } from "./content-selection.types";
import type { Effect } from "./effects.types";
import type { CrawlAttemptEnd } from "./operator-recrawl.types";
import type { AggregateField } from "./storage.types";

export type TransitionResult = {
	article: Article;
	effects: readonly Effect[];
	writes: readonly AggregateField[];
	attempt?: CrawlAttemptEnd;
	resolutionClaimExpected?: string;
};

export type AttemptEndingResult = TransitionResult & { attempt: CrawlAttemptEnd };

type SettledSave = {
	article: Article;
	effects: readonly Effect[];
	writes: readonly AggregateField[];
	unpublishedExpected?: { snapshot: ContentSelectionSnapshot | undefined };
	operatorRecrawlExpected?: SaveAttemptId;
	resolutionClaimExpected?: string;
};

export function settleCrawlAttempt(params: { existing: Article; proposed: TransitionResult; now: string }): SettledSave {
	const { existing, proposed, now } = params;
	const { attempt: end, ...proposal } = proposed;
	if (end === undefined) return proposal;
	const guardsPublished = end.withdrawal === "unless-published";
	const preserved = guardsPublished && existing.crawl.kind === "ready";
	const kept: SettledSave = preserved ? { article: existing, effects: [], writes: [] } : proposal;
	const guarded: SettledSave = guardsPublished && !preserved
		? { ...kept, unpublishedExpected: { snapshot: existing.contentSelection } }
		: kept;
	const latest = existing.operatorRecrawl;
	if (latest === undefined || latest.attemptId !== end.saveAttemptId || latest.outcome.kind !== "pending") return guarded;
	return {
		...guarded,
		article: { ...guarded.article, operatorRecrawl: { ...latest, outcome: { ...end.outcome, settledAt: now } } },
		writes: [...guarded.writes, "operatorRecrawl"],
		operatorRecrawlExpected: end.saveAttemptId,
	};
}
