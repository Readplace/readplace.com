import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import type { OperatorRecrawlAttempt } from "@packages/domain/article-aggregate";
import type { SaveAttemptId } from "@packages/domain/article";
import type {
	ArticleCrawl,
	FailOperatorRecrawlDispatch,
	FindArticleCrawlStatus,
	FindOperatorRecrawl,
	InMemoryForceMarkCrawlPending,
	InMemoryMarkCrawlFailed,
	InMemoryMarkCrawlReady,
	InMemoryMarkCrawlStage,
	InMemoryMarkCrawlUnsupported,
	InMemorySettleOperatorRecrawl,
	MarkCrawlPending,
	StartOperatorRecrawl,
} from "@packages/provider-contracts/article-crawl";

export type {
	InMemoryMarkCrawlFailed,
	InMemoryMarkCrawlReady,
	InMemoryMarkCrawlStage,
	InMemoryMarkCrawlUnsupported,
};

export function initInMemoryArticleCrawl(deps: { now: () => Date }): {
	findArticleCrawlStatus: FindArticleCrawlStatus;
	markCrawlPending: MarkCrawlPending;
	forceMarkCrawlPending: InMemoryForceMarkCrawlPending;
	startOperatorRecrawl: StartOperatorRecrawl;
	findOperatorRecrawl: FindOperatorRecrawl;
	failOperatorRecrawlDispatch: FailOperatorRecrawlDispatch;
	settleOperatorRecrawl: InMemorySettleOperatorRecrawl;
	markCrawlReady: InMemoryMarkCrawlReady;
	markCrawlFailed: InMemoryMarkCrawlFailed;
	markCrawlUnsupported: InMemoryMarkCrawlUnsupported;
	markCrawlStage: InMemoryMarkCrawlStage;
	isMeteredLegsDeferred: (url: string) => boolean;
	crawlStateOf: (url: string) => ArticleCrawl | undefined;
	resumeMeteredLegs: (url: string) => void;
	fullCrawlRequestedAt: (url: string) => string | undefined;
	stampResolutionOnViewClaim: (params: { url: string; claimedAt: string; readerOpenedAttemptId: SaveAttemptId | undefined }) => void;
	readerOpenedAttemptId: (url: string) => SaveAttemptId | undefined;
} {
	const fullCrawlRequests = new Map<string, string>();
	const states = new Map<string, ArticleCrawl>();
	const meteredLegsDeferred = new Set<string>();
	const outcomeRevisions = new Map<string, number>();
	const resolutionOnViewClaims = new Map<string, string>();
	const readerOpenedAttempts = new Map<string, SaveAttemptId>();
	const operatorRecrawls = new Map<string, OperatorRecrawlAttempt>();

	const withClaimStamp = (key: string, crawl: ArticleCrawl | undefined): ArticleCrawl | undefined => {
		const claimedAt = resolutionOnViewClaims.get(key);
		if (crawl === undefined || claimedAt === undefined) return crawl;
		return { ...crawl, resolutionOnViewClaimedAt: claimedAt };
	};

	const startedAtOf = (current: ArticleCrawl | undefined): string =>
		current?.status === "pending" ? current.startedAt : deps.now().toISOString();

	function bumpOutcomeRevision(key: string): number {
		const next = (outcomeRevisions.get(key) ?? 0) + 1;
		outcomeRevisions.set(key, next);
		return next;
	}

	const findArticleCrawlStatus: FindArticleCrawlStatus = async (url) => {
		const id = ArticleResourceUniqueId.parse(url);
		return withClaimStamp(id.value, states.get(id.value));
	};

	const markCrawlPending: MarkCrawlPending = async ({ url, meteredLegs }) => {
		const id = ArticleResourceUniqueId.parse(url);
		const current = states.get(id.value);
		if (meteredLegs === "deferred") {
			if (current?.status === "pending" || current?.status === "ready") {
				return { kind: "refused", crawlStatus: current.status, carriedMarker: meteredLegsDeferred.has(id.value) };
			}
			meteredLegsDeferred.add(id.value);
			fullCrawlRequests.delete(id.value);
			states.set(id.value, { status: "pending", startedAt: startedAtOf(current) });
			return { kind: "marked" };
		}
		const carriedMarker = meteredLegsDeferred.has(id.value);
		meteredLegsDeferred.delete(id.value);
		if (current?.status === "ready") return { kind: "refused", crawlStatus: "ready", carriedMarker };
		fullCrawlRequests.set(id.value, deps.now().toISOString());
		// Preserve any previously recorded stage when re-marking pending so the
		// progress indicator does not reset.
		const existingStage =
			current?.status === "pending" ? current.stage : undefined;
		const startedAt = startedAtOf(current);
		states.set(
			id.value,
			existingStage
				? { status: "pending", startedAt, stage: existingStage }
				: { status: "pending", startedAt },
		);
		return { kind: "marked" };
	};

	const forceMarkCrawlPending: InMemoryForceMarkCrawlPending = async ({ url }) => {
		const id = ArticleResourceUniqueId.parse(url);
		meteredLegsDeferred.delete(id.value);
		fullCrawlRequests.set(id.value, deps.now().toISOString());
		states.set(id.value, { status: "pending", startedAt: deps.now().toISOString() });
	};

	const startOperatorRecrawl: StartOperatorRecrawl = async ({ url, attemptId }) => {
		const id = ArticleResourceUniqueId.parse(url);
		const requestedAt = deps.now().toISOString();
		meteredLegsDeferred.delete(id.value);
		fullCrawlRequests.set(id.value, requestedAt);
		operatorRecrawls.set(id.value, { attemptId, requestedAt, outcome: { kind: "pending" } });
		if (states.get(id.value)?.status !== "ready") states.set(id.value, { status: "pending", startedAt: requestedAt });
	};

	const findOperatorRecrawl: FindOperatorRecrawl = async (url) =>
		operatorRecrawls.get(ArticleResourceUniqueId.parse(url).value);

	const settlePendingOperatorRecrawl = (params: { url: string; attemptId: SaveAttemptId; outcome: Exclude<OperatorRecrawlAttempt["outcome"], { kind: "pending" }> }): void => {
		const id = ArticleResourceUniqueId.parse(params.url);
		const latest = operatorRecrawls.get(id.value);
		if (latest?.attemptId !== params.attemptId || latest.outcome.kind !== "pending") return;
		operatorRecrawls.set(id.value, { ...latest, outcome: params.outcome });
	};

	const failOperatorRecrawlDispatch: FailOperatorRecrawlDispatch = async ({ url, attemptId }) =>
		settlePendingOperatorRecrawl({ url, attemptId, outcome: { kind: "dispatch-failed", settledAt: deps.now().toISOString() } });

	const settleOperatorRecrawl: InMemorySettleOperatorRecrawl = (params) =>
		settlePendingOperatorRecrawl({ ...params, outcome: { ...params.outcome, settledAt: deps.now().toISOString() } });

	const markCrawlReady: InMemoryMarkCrawlReady = async ({ url }) => {
		const id = ArticleResourceUniqueId.parse(url);
		bumpOutcomeRevision(id.value);
		states.set(id.value, { status: "ready" });
	};

	const markCrawlFailed: InMemoryMarkCrawlFailed = async ({ url, reason }) => {
		const id = ArticleResourceUniqueId.parse(url);
		const current = states.get(id.value);
		if (current?.status === "ready") return;
		states.set(id.value, { status: "failed", reason, outcomeRevision: bumpOutcomeRevision(id.value) });
	};

	const markCrawlUnsupported: InMemoryMarkCrawlUnsupported = async ({ url, reason }) => {
		const id = ArticleResourceUniqueId.parse(url);
		const current = states.get(id.value);
		if (current?.status === "ready") return;
		bumpOutcomeRevision(id.value);
		states.set(id.value, { status: "unsupported", reason });
	};

	const markCrawlStage: InMemoryMarkCrawlStage = async ({ url, stage }) => {
		const id = ArticleResourceUniqueId.parse(url);
		const current = states.get(id.value);
		// Stage only meaningful while pending — once a row reaches a terminal
		// state (ready/failed/unsupported) the worker may still emit a final
		// stage but we must not regress to pending.
		if (
			current?.status === "ready" ||
			current?.status === "failed" ||
			current?.status === "unsupported"
		)
			return;
		states.set(id.value, { status: "pending", startedAt: startedAtOf(current), stage });
	};

	const isMeteredLegsDeferred = (url: string): boolean =>
		meteredLegsDeferred.has(ArticleResourceUniqueId.parse(url).value);

	const crawlStateOf = (url: string): ArticleCrawl | undefined => {
		const key = ArticleResourceUniqueId.parse(url).value;
		return withClaimStamp(key, states.get(key));
	};

	const resumeMeteredLegs = (url: string): void => {
		meteredLegsDeferred.delete(ArticleResourceUniqueId.parse(url).value);
	};

	const stampResolutionOnViewClaim = ({ url, claimedAt, readerOpenedAttemptId }: { url: string; claimedAt: string; readerOpenedAttemptId: SaveAttemptId | undefined }): void => {
		resolutionOnViewClaims.set(ArticleResourceUniqueId.parse(url).value, claimedAt);
		if (readerOpenedAttemptId !== undefined) readerOpenedAttempts.set(ArticleResourceUniqueId.parse(url).value, readerOpenedAttemptId);
		fullCrawlRequests.set(ArticleResourceUniqueId.parse(url).value, claimedAt);
	};

	return {
		fullCrawlRequestedAt: (url) => fullCrawlRequests.get(ArticleResourceUniqueId.parse(url).value),
		stampResolutionOnViewClaim,
		readerOpenedAttemptId: (url) => readerOpenedAttempts.get(ArticleResourceUniqueId.parse(url).value),
		isMeteredLegsDeferred,
		crawlStateOf,
		resumeMeteredLegs,
		findArticleCrawlStatus,
		markCrawlPending,
		forceMarkCrawlPending,
		startOperatorRecrawl,
		findOperatorRecrawl,
		failOperatorRecrawlDispatch,
		settleOperatorRecrawl,
		markCrawlReady,
		markCrawlFailed,
		markCrawlUnsupported,
		markCrawlStage,
	};
}
