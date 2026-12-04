import assert from "node:assert";
import type { Article, CrawlState } from "./article.types";
import { ArticleChangedSinceLoadError } from "./article-changed-since-load";
import type { DispatchEffect } from "./effect-dispatcher.types";
import type { ArticleStore } from "./storage.types";
import type { CanonicalCommit, SelectionExpected } from "./content-selection.types";
import { type TransitionResult, settleCrawlAttempt } from "./settle-crawl-attempt";

export type Transition<TInput> = (
	article: Article,
	input: TInput,
) => TransitionResult;

export type TransitionAndPersist = <TInput>(
	transition: Transition<TInput>,
	params: { url: string; input: TInput; canonicalCommit?: CanonicalCommit; selectionExpected?: SelectionExpected },
) => Promise<void>;

export type LogCrawlSettled = (params: {
	startedAt: string;
	outcome: "ready" | "failed" | "unsupported";
}) => void;

const MAX_DECISIONS = 3;

/**
 * Load → transition → save → dispatch orchestrator for the Article aggregate.
 */
export function initTransitionAndPersist(deps: {
	store: ArticleStore;
	dispatchEffect: DispatchEffect;
	logCrawlSettled: LogCrawlSettled;
	now: () => Date;
}): {
	transitionAndPersist: TransitionAndPersist;
} {
	const { store, dispatchEffect, logCrawlSettled } = deps;

	async function persistAndDispatch(params: {
		previousCrawl: CrawlState;
		settled: ReturnType<typeof settleCrawlAttempt>;
		canonicalCommit?: CanonicalCommit;
		selectionExpected?: SelectionExpected;
	}): Promise<void> {
		const { article, effects, writes, unpublishedExpected, operatorRecrawlExpected, resolutionClaimExpected } = params.settled;
		if (writes.length > 0) {
			await store.save({
				article,
				writes,
				canonicalCommit: params.canonicalCommit,
				selectionExpected: params.selectionExpected,
				unpublishedExpected,
				operatorRecrawlExpected,
				resolutionClaimExpected,
			});
			const settled = article.crawl;
			if (
				writes.includes("crawl") &&
				params.previousCrawl.kind === "pending" &&
				params.previousCrawl.startedAt !== undefined &&
				settled.kind !== "pending"
			) {
				logCrawlSettled({ startedAt: params.previousCrawl.startedAt, outcome: settled.kind });
			}
		}
		for (const effect of effects) {
			await dispatchEffect(effect);
		}
	}

	async function persistUnlessChanged(params: Parameters<typeof persistAndDispatch>[0]): Promise<"persisted" | "changed"> {
		try {
			await persistAndDispatch(params);
			return "persisted";
		} catch (error) {
			if (error instanceof ArticleChangedSinceLoadError) return "changed";
			throw error;
		}
	}

	const transitionAndPersist: TransitionAndPersist = async (
		transition,
		params,
	) => {
		for (let decision = 1; decision <= MAX_DECISIONS; decision += 1) {
			const existing = await store.load(params.url);
			assert(existing, `Article aggregate not found for url: ${params.url}`);
			const settled = settleCrawlAttempt({
				existing,
				proposed: transition(existing, params.input),
				now: deps.now().toISOString(),
			});
			const outcome = await persistUnlessChanged({
				previousCrawl: existing.crawl,
				settled,
				canonicalCommit: params.canonicalCommit,
				selectionExpected: params.selectionExpected,
			});
			if (outcome === "persisted") return;
		}
		throw new ArticleChangedSinceLoadError();
	};

	return { transitionAndPersist };
}
