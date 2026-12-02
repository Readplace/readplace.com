import { CrawlFailureReasonSchema, CrawlUnsupportedReasonSchema, SaveAttemptIdSchema } from "@packages/article-state-types";
import type { OperatorRecrawlAttempt } from "@packages/domain/article-aggregate";
import { dynamoField } from "@packages/storage-client";
import { z } from "zod";

const OperatorRecrawlOutcomeColumn = z.enum(["pending", "replaced", "kept", "failed", "unsupported", "dispatch-failed"]);
const OperatorRecrawlComparisonColumn = z.enum(["compared", "uncomparable"]);

export const OperatorRecrawlFields = {
	operatorRecrawlAttemptId: dynamoField(SaveAttemptIdSchema),
	operatorRecrawlRequestedAt: dynamoField(z.string()),
	operatorRecrawlOutcome: dynamoField(OperatorRecrawlOutcomeColumn),
	operatorRecrawlComparison: dynamoField(OperatorRecrawlComparisonColumn),
	operatorRecrawlFailureReason: dynamoField(z.string()),
	operatorRecrawlSettledAt: dynamoField(z.string()),
};

const StartedAttempt = { operatorRecrawlAttemptId: SaveAttemptIdSchema, operatorRecrawlRequestedAt: z.string() };
const SettledAttempt = { ...StartedAttempt, operatorRecrawlSettledAt: z.string() };
const reasonJson = z.string().transform((raw): unknown => JSON.parse(raw));

const OperatorRecrawlColumns = z.discriminatedUnion("operatorRecrawlOutcome", [
	z.object({ operatorRecrawlOutcome: z.literal("pending"), ...StartedAttempt }),
	z.object({ operatorRecrawlOutcome: z.enum(["replaced", "dispatch-failed"]), ...SettledAttempt }),
	z.object({ operatorRecrawlOutcome: z.literal("kept"), operatorRecrawlComparison: OperatorRecrawlComparisonColumn, ...SettledAttempt }),
	z.object({ operatorRecrawlOutcome: z.literal("failed"), operatorRecrawlFailureReason: reasonJson.pipe(CrawlFailureReasonSchema), ...SettledAttempt }),
	z.object({ operatorRecrawlOutcome: z.literal("unsupported"), operatorRecrawlFailureReason: reasonJson.pipe(CrawlUnsupportedReasonSchema), ...SettledAttempt }),
]);

function settledOutcomeOf(columns: Exclude<z.infer<typeof OperatorRecrawlColumns>, { operatorRecrawlOutcome: "pending" }>): Exclude<OperatorRecrawlAttempt["outcome"], { kind: "pending" }> {
	const settledAt = columns.operatorRecrawlSettledAt;
	switch (columns.operatorRecrawlOutcome) {
		case "kept":
			return { kind: "kept", comparison: columns.operatorRecrawlComparison, settledAt };
		case "failed":
			return { kind: "failed", reason: columns.operatorRecrawlFailureReason, settledAt };
		case "unsupported":
			return { kind: "unsupported", reason: columns.operatorRecrawlFailureReason, settledAt };
		default:
			return { kind: columns.operatorRecrawlOutcome, settledAt };
	}
}

export function operatorRecrawlOf(row: { [K in keyof typeof OperatorRecrawlFields]?: z.infer<(typeof OperatorRecrawlFields)[K]> }): OperatorRecrawlAttempt | undefined {
	if (row.operatorRecrawlAttemptId === undefined) return undefined;
	const columns = OperatorRecrawlColumns.parse(row);
	return {
		attemptId: columns.operatorRecrawlAttemptId,
		requestedAt: columns.operatorRecrawlRequestedAt,
		outcome: columns.operatorRecrawlOutcome === "pending" ? { kind: "pending" } : settledOutcomeOf(columns),
	};
}

type SettledColumns = {
	set: { operatorRecrawlOutcome: z.infer<typeof OperatorRecrawlOutcomeColumn>; operatorRecrawlSettledAt: string; operatorRecrawlComparison?: z.infer<typeof OperatorRecrawlComparisonColumn>; operatorRecrawlFailureReason?: string };
	remove: ("operatorRecrawlComparison" | "operatorRecrawlFailureReason")[];
};

export function settledOperatorRecrawlColumns(outcome: Exclude<OperatorRecrawlAttempt["outcome"], { kind: "pending" }>): SettledColumns {
	const set = { operatorRecrawlOutcome: outcome.kind, operatorRecrawlSettledAt: outcome.settledAt };
	if (outcome.kind === "kept") return { set: { ...set, operatorRecrawlComparison: outcome.comparison }, remove: ["operatorRecrawlFailureReason"] };
	if (outcome.kind === "failed" || outcome.kind === "unsupported") return { set: { ...set, operatorRecrawlFailureReason: JSON.stringify(outcome.reason) }, remove: ["operatorRecrawlComparison"] };
	return { set, remove: ["operatorRecrawlComparison", "operatorRecrawlFailureReason"] };
}
