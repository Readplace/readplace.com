import type { CrawlStage, SaveAttemptId } from "@packages/domain/article";
import type { CrawlAttemptOutcome, OperatorRecrawlAttempt } from "@packages/domain/article-aggregate";

export interface CrawlParts {
	current: number;
	total: number;
}

export type ArticleCrawl = (
	| { status: "pending"; startedAt: string; stage?: CrawlStage; parts?: CrawlParts }
	| { status: "ready" }
	| { status: "failed"; reason: string; outcomeRevision: number }
	| { status: "unsupported"; reason: string }
) & { resolutionOnViewClaimedAt?: string };

export type FindArticleCrawlStatus = (
	url: string,
) => Promise<ArticleCrawl | undefined>;

/** Batched form of {@link FindArticleCrawlStatus}. Every input url has an entry
 * in the returned map (value possibly `undefined`), keyed by the url as given. A
 * row missing, unparseable, or failing the strict row schema degrades to
 * `undefined` for that url only; a transport failure rejects the whole call. */
export type FindArticleCrawlStatuses = (
	urls: readonly string[],
) => Promise<ReadonlyMap<string, ArticleCrawl | undefined>>;

export type MeteredLegsMode = "deferred" | "run";

export type CrawlPendingMark =
	| { kind: "marked" }
	| { kind: "refused"; crawlStatus: "pending" | "ready"; carriedMarker: boolean };

export type MarkCrawlPending = (params: { url: string; measured: boolean; meteredLegs: MeteredLegsMode }) => Promise<CrawlPendingMark>;

export type StartOperatorRecrawl = (params: { url: string; attemptId: SaveAttemptId }) => Promise<void>;

export type FindOperatorRecrawl = (url: string) => Promise<OperatorRecrawlAttempt | undefined>;

export type FailOperatorRecrawlDispatch = (params: { url: string; attemptId: SaveAttemptId }) => Promise<void>;

/** Crawl-state write operations that production routes never call — in
 * production the save-link worker owns these transitions. The in-memory
 * fixture exposes them so tests (via hutch's test-app) can drive a row into
 * any crawl state directly. */
export type InMemoryMarkCrawlReady = (params: { url: string }) => Promise<void>;
export type InMemoryForceMarkCrawlPending = (params: { url: string }) => Promise<void>;
export type InMemorySettleOperatorRecrawl = (params: { url: string; attemptId: SaveAttemptId; outcome: CrawlAttemptOutcome }) => void;
export type InMemoryMarkCrawlFailed = (params: {
	url: string;
	reason: string;
}) => Promise<void>;
export type InMemoryMarkCrawlUnsupported = (params: {
	url: string;
	reason: string;
}) => Promise<void>;
export type InMemoryMarkCrawlStage = (params: {
	url: string;
	stage: CrawlStage;
}) => Promise<void>;
