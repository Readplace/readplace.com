import { z } from "zod";
import type { SaveAttemptId } from "@packages/article-state-types";
import type { ContentSelectionSnapshot } from "@packages/domain/article-aggregate";

type Guards = {
	unpublishedExpected?: { snapshot: ContentSelectionSnapshot | undefined };
	operatorRecrawlExpected?: SaveAttemptId;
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
		values[":expectedOperatorRecrawlOutcome"] = "pending";
		conditions.push(
			"operatorRecrawlAttemptId = :expectedOperatorRecrawlAttemptId",
			"operatorRecrawlOutcome = :expectedOperatorRecrawlOutcome",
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
	operatorRecrawlOutcome: StringAttribute,
});

export function changedSinceLoad(params: Guards & { oldItem: Record<string, unknown> }): boolean {
	const row = RefusedGuardRow.parse(params.oldItem);
	const { unpublishedExpected, operatorRecrawlExpected } = params;
	const published = unpublishedExpected !== undefined && (
		row.crawlStatus?.S === "ready" ||
		row.canonicalCandidateId?.S !== unpublishedExpected.snapshot?.candidateId ||
		row.contentLocation?.S !== unpublishedExpected.snapshot?.contentLocation
	);
	const overtaken = operatorRecrawlExpected !== undefined && (
		row.operatorRecrawlAttemptId?.S !== operatorRecrawlExpected ||
		row.operatorRecrawlOutcome?.S !== "pending"
	);
	return published || overtaken;
}
