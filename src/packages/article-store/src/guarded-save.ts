import { z } from "zod";
import type { SaveAttemptId } from "@packages/article-state-types";
import type { ContentSelectionSnapshot } from "@packages/domain/article-aggregate";

type Guards = {
	unpublishedExpected?: { snapshot: ContentSelectionSnapshot | undefined };
	operatorRecrawlExpected?: SaveAttemptId;
	resolutionClaimExpected?: string;
};

function expectCanonical(name: "canonicalCandidateId" | "contentLocation", expected: string | undefined, values: Record<string, unknown>): string {
	if (expected === undefined) return `attribute_not_exists(${name})`;
	values[`:unpublished_${name}`] = expected;
	return `${name} = :unpublished_${name}`;
}

export function prepareGuards(guards: Guards): { conditions: string[]; values: Record<string, unknown> } {
	const conditions: string[] = [];
	const values: Record<string, unknown> = {};
	if (guards.unpublishedExpected !== undefined) {
		const { snapshot } = guards.unpublishedExpected;
		values[":publishedCrawlStatus"] = "ready";
		conditions.push(
			"(attribute_not_exists(crawlStatus) OR crawlStatus <> :publishedCrawlStatus)",
			expectCanonical("canonicalCandidateId", snapshot?.candidateId, values),
			expectCanonical("contentLocation", snapshot?.contentLocation, values),
		);
	}
	if (guards.operatorRecrawlExpected !== undefined) {
		values[":expectedOperatorRecrawlAttemptId"] = guards.operatorRecrawlExpected;
		conditions.push("operatorRecrawlAttemptId = :expectedOperatorRecrawlAttemptId");
	}
	if (guards.resolutionClaimExpected !== undefined) {
		values[":claimPendingStatus"] = "pending";
		values[":expectedResolutionClaimedAt"] = guards.resolutionClaimExpected;
		conditions.push(
			"crawlStatus = :claimPendingStatus",
			"summaryStatus = :claimPendingStatus",
			"resolutionOnViewClaimedAt = :expectedResolutionClaimedAt",
			"crawlPendingSince = :expectedResolutionClaimedAt",
			"summaryPendingSince = :expectedResolutionClaimedAt",
		);
	}
	return { conditions, values };
}

const StringAttribute = z.object({ S: z.string() }).optional();
const RefusedGuardRow = z.object({
	crawlStatus: StringAttribute,
	canonicalCandidateId: StringAttribute,
	contentLocation: StringAttribute,
	operatorRecrawlAttemptId: StringAttribute,
	summaryStatus: StringAttribute,
	resolutionOnViewClaimedAt: StringAttribute,
	crawlPendingSince: StringAttribute,
	summaryPendingSince: StringAttribute,
});

function stillHoldsClaim(row: z.infer<typeof RefusedGuardRow>, claimedAt: string): boolean {
	return row.crawlStatus?.S === "pending" &&
		row.summaryStatus?.S === "pending" &&
		row.resolutionOnViewClaimedAt?.S === claimedAt &&
		row.crawlPendingSince?.S === claimedAt &&
		row.summaryPendingSince?.S === claimedAt;
}

export function changedSinceLoad(params: Guards & { oldItem: Record<string, unknown> }): boolean {
	const row = RefusedGuardRow.parse(params.oldItem);
	const { unpublishedExpected, operatorRecrawlExpected, resolutionClaimExpected } = params;
	const published = unpublishedExpected !== undefined && (
		row.crawlStatus?.S === "ready" ||
		row.canonicalCandidateId?.S !== unpublishedExpected.snapshot?.candidateId ||
		row.contentLocation?.S !== unpublishedExpected.snapshot?.contentLocation
	);
	const overtaken = operatorRecrawlExpected !== undefined && row.operatorRecrawlAttemptId?.S !== operatorRecrawlExpected;
	const claimReleased = resolutionClaimExpected !== undefined && !stillHoldsClaim(row, resolutionClaimExpected);
	return published || overtaken || claimReleased;
}
