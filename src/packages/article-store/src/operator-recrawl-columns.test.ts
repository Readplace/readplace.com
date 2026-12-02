import { SaveAttemptIdSchema } from "@packages/article-state-types";
import { operatorRecrawlOf, settledOperatorRecrawlColumns } from "./operator-recrawl-columns";

const ATTEMPT = SaveAttemptIdSchema.parse("00000000-0000-4000-8000-000000000001");
const STARTED = { operatorRecrawlAttemptId: ATTEMPT, operatorRecrawlRequestedAt: "2026-11-30T00:00:00.000Z" };
const SETTLED_AT = "2026-11-30T00:01:00.000Z";

describe("operatorRecrawlOf", () => {
	it("reads no attempt from a row no operator has recrawled", () => {
		expect(operatorRecrawlOf({})).toBeUndefined();
	});

	it("reads a pending attempt", () => {
		expect(operatorRecrawlOf({ ...STARTED, operatorRecrawlOutcome: "pending" })).toEqual({
			attemptId: ATTEMPT,
			requestedAt: "2026-11-30T00:00:00.000Z",
			outcome: { kind: "pending" },
		});
	});

	it.each([
		[{ operatorRecrawlOutcome: "replaced" as const }, { kind: "replaced", settledAt: SETTLED_AT }],
		[{ operatorRecrawlOutcome: "dispatch-failed" as const }, { kind: "dispatch-failed", settledAt: SETTLED_AT }],
		[{ operatorRecrawlOutcome: "kept" as const, operatorRecrawlComparison: "uncomparable" as const }, { kind: "kept", comparison: "uncomparable", settledAt: SETTLED_AT }],
		[
			{ operatorRecrawlOutcome: "failed" as const, operatorRecrawlFailureReason: JSON.stringify({ kind: "not-found", httpStatus: 404 }) },
			{ kind: "failed", reason: { kind: "not-found", httpStatus: 404 }, settledAt: SETTLED_AT },
		],
		[
			{ operatorRecrawlOutcome: "unsupported" as const, operatorRecrawlFailureReason: JSON.stringify({ kind: "content-too-large", bytes: 9 }) },
			{ kind: "unsupported", reason: { kind: "content-too-large", bytes: 9 }, settledAt: SETTLED_AT },
		],
	])("reads the settled outcome of %j", (columns, outcome) => {
		expect(operatorRecrawlOf({ ...STARTED, ...columns, operatorRecrawlSettledAt: SETTLED_AT })?.outcome).toEqual(outcome);
	});

	it("refuses a failed attempt whose reason was not stored", () => {
		expect(() => operatorRecrawlOf({ ...STARTED, operatorRecrawlOutcome: "failed", operatorRecrawlSettledAt: SETTLED_AT })).toThrow();
	});
});

describe("settledOperatorRecrawlColumns", () => {
	it("stores a failure with its reason and clears a comparison left by an earlier outcome", () => {
		expect(settledOperatorRecrawlColumns({ kind: "failed", reason: { kind: "not-found", httpStatus: 410 }, settledAt: SETTLED_AT })).toEqual({
			set: { operatorRecrawlOutcome: "failed", operatorRecrawlSettledAt: SETTLED_AT, operatorRecrawlFailureReason: '{"kind":"not-found","httpStatus":410}' },
			remove: ["operatorRecrawlComparison"],
		});
	});

	it("stores an unsupported outcome with its reason", () => {
		expect(settledOperatorRecrawlColumns({ kind: "unsupported", reason: { kind: "awaiting-reader", deferredLeg: "comprehensive" }, settledAt: SETTLED_AT }).set).toEqual({
			operatorRecrawlOutcome: "unsupported",
			operatorRecrawlSettledAt: SETTLED_AT,
			operatorRecrawlFailureReason: '{"kind":"awaiting-reader","deferredLeg":"comprehensive"}',
		});
	});

	it("stores how a kept copy was compared and clears a failure reason left by an earlier outcome", () => {
		expect(settledOperatorRecrawlColumns({ kind: "kept", comparison: "compared", settledAt: SETTLED_AT })).toEqual({
			set: { operatorRecrawlOutcome: "kept", operatorRecrawlSettledAt: SETTLED_AT, operatorRecrawlComparison: "compared" },
			remove: ["operatorRecrawlFailureReason"],
		});
	});

	it("stores a replacement with neither a comparison nor a failure reason", () => {
		expect(settledOperatorRecrawlColumns({ kind: "replaced", settledAt: SETTLED_AT })).toEqual({
			set: { operatorRecrawlOutcome: "replaced", operatorRecrawlSettledAt: SETTLED_AT },
			remove: ["operatorRecrawlComparison", "operatorRecrawlFailureReason"],
		});
	});
});
