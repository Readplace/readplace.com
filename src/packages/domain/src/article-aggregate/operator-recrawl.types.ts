import type { CrawlFailureReason, CrawlUnsupportedReason, SaveAttemptId } from "@packages/article-state-types";

export type CrawlAttemptOutcome =
	| { kind: "replaced" }
	| { kind: "kept"; comparison: "compared" | "uncomparable" }
	| { kind: "failed"; reason: CrawlFailureReason }
	| { kind: "unsupported"; reason: CrawlUnsupportedReason };

export interface CrawlAttemptEnd {
	saveAttemptId: SaveAttemptId | undefined;
	outcome: CrawlAttemptOutcome;
	withdrawal?: "unless-published" | "verified-unpublished";
}

type SettledOperatorRecrawl = (CrawlAttemptOutcome | { kind: "dispatch-failed" }) & { settledAt: string };

export interface OperatorRecrawlAttempt {
	attemptId: SaveAttemptId;
	requestedAt: string;
	outcome: { kind: "pending" } | SettledOperatorRecrawl;
}
