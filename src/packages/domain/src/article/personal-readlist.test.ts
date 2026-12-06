import { UserIdSchema } from "../user";
import { SaveAttemptIdSchema } from "./article.schema";
import { nextPersonalDecision, personalDecisionKey, personalReadlistOrder, personalReadlistPartition } from "./personal-readlist";
import { ReaderArticleHashId } from "./reader-article-hash-id";

describe("personal readlist storage keys", () => {
	const owner = UserIdSchema.parse("reader");
	const at = "2026-11-24T00:00:00.000Z";

	it("orders simultaneous decisions by their originating attempt", () => {
		const decision = (instant: string, id: string) =>
			personalDecisionKey({ requestedAt: instant, attemptId: SaveAttemptIdSchema.parse(id) });
		expect(decision(at, "a")).toBe(decision("2026-11-24T00:00:00Z", "a"));
		expect([decision(at, "b"), decision(at, "a")].sort()).toEqual([decision(at, "a"), decision(at, "b")]);
	});
	it("partitions by account, classification and reading status", () => {
		expect(personalReadlistPartition(owner, "uncertain", "unread")).toBe("reader#uncertain#unread");
		expect(personalReadlistPartition(owner, "picked", "read")).toBe("reader#picked#read");
	});
	it("breaks article order ties with their canonical reader identity", () => {
		const hash = ReaderArticleHashId.from("https://example.com/article");
		expect(personalReadlistOrder("2026-11-24T11:00:00+11:00", hash)).toBe(`${at}#${hash.value}`);
	});
});

describe("originating reader gestures", () => {
	const requestedAt = "2026-08-01T10:00:00.000Z";
	const attemptId = SaveAttemptIdSchema.parse("tap");
	const request = { requestedAt, attemptId };
	const previous = `${requestedAt}#z`;
	const change = { request, picked: true, currentlyPicked: false, latest: previous };
	it("uses the observed choice for causal ordering", () => {
		const observed = { ...request, observedDecision: previous };
		expect(nextPersonalDecision({ ...change, request: observed })).toBe("2026-08-01T10:00:00.001Z#tap");
		expect(nextPersonalDecision({ ...change, request: { ...request, observedDecision: null } })).toBeUndefined();
		expect(nextPersonalDecision({ ...change, latest: undefined, request: { ...request, observedDecision: null } })).toBe(`${requestedAt}#tap`);
		expect(nextPersonalDecision({ ...change, latest: "legacy", request: { ...request, observedDecision: "legacy" } })).toBe(`${requestedAt}#tap`);
		expect(nextPersonalDecision({ ...change, request: { ...observed, requestedAt: "2027-01-01" } })).toBe("2027-01-01T00:00:00.000Z#tap");
	});
	it("rejects a repeated gesture and keeps a legacy retry from reversing removal", () => {
		for (const latest of [`${requestedAt}#tap`, "2027-01-01T00:00:00.000Z#tap"]) {
			expect(nextPersonalDecision({ ...change, latest, request: { ...request, observedDecision: latest } })).toBeUndefined();
		}
		expect(nextPersonalDecision(change)).toBeUndefined();
		for (const picked of [true, false]) {
			expect(nextPersonalDecision({ ...change, latest: "2025", picked, currentlyPicked: true })).toBe(`${requestedAt}#tap`);
		}
		expect(nextPersonalDecision({ ...change, latest: "2025" })).toBeUndefined();
	});
});
