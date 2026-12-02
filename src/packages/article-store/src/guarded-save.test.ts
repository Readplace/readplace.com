import { SaveAttemptIdSchema } from "@packages/article-state-types";
import { CandidateIdSchema } from "@packages/domain/article";
import { changedSinceLoad, prepareGuards } from "./guarded-save";

const ATTEMPT = SaveAttemptIdSchema.parse("00000000-0000-4000-8000-000000000001");
const COMMITTED = { candidateId: CandidateIdSchema.parse("committed"), contentLocation: "s3://content/committed.html" };

describe("prepareGuards", () => {
	it("adds no condition to an unguarded save", () => {
		expect(prepareGuards({})).toEqual({ conditions: [], values: {} });
	});

	it("lets a withdrawal land only on a row that is not ready and still has no canonical", () => {
		expect(prepareGuards({ unpublishedExpected: { snapshot: undefined } })).toEqual({
			conditions: [
				"(attribute_not_exists(crawlStatus) OR crawlStatus <> :publishedCrawlStatus)",
				"attribute_not_exists(canonicalCandidateId)",
				"attribute_not_exists(contentLocation)",
			],
			values: { ":publishedCrawlStatus": "ready" },
		});
	});

	it("lets a withdrawal land only under the canonical its decision read", () => {
		expect(prepareGuards({ unpublishedExpected: { snapshot: COMMITTED } })).toEqual({
			conditions: [
				"(attribute_not_exists(crawlStatus) OR crawlStatus <> :publishedCrawlStatus)",
				"canonicalCandidateId = :unpublished_canonicalCandidateId",
				"contentLocation = :unpublished_contentLocation",
			],
			values: {
				":publishedCrawlStatus": "ready",
				":unpublished_canonicalCandidateId": "committed",
				":unpublished_contentLocation": "s3://content/committed.html",
			},
		});
	});

	it("lets an attempt be settled only while the row still holds it unsettled", () => {
		expect(prepareGuards({ operatorRecrawlExpected: ATTEMPT })).toEqual({
			conditions: [
				"operatorRecrawlAttemptId = :expectedOperatorRecrawlAttemptId",
				"operatorRecrawlOutcome = :expectedOperatorRecrawlOutcome",
			],
			values: { ":expectedOperatorRecrawlAttemptId": ATTEMPT, ":expectedOperatorRecrawlOutcome": "pending" },
		});
	});
});

describe("changedSinceLoad", () => {
	it.each([
		["the row became ready", { crawlStatus: { S: "ready" } }, { snapshot: undefined }],
		["a first canonical was committed", { crawlStatus: { S: "pending" }, canonicalCandidateId: { S: "committed" }, contentLocation: { S: "s3://content/committed.html" } }, { snapshot: undefined }],
		["the canonical candidate moved", { canonicalCandidateId: { S: "newer" }, contentLocation: { S: "s3://content/committed.html" } }, { snapshot: COMMITTED }],
		["the canonical location moved", { canonicalCandidateId: { S: "committed" }, contentLocation: { S: "s3://content/newer.html" } }, { snapshot: COMMITTED }],
	])("reports a withdrawal overtaken because %s", (_label, oldItem, unpublishedExpected) => {
		expect(changedSinceLoad({ oldItem, unpublishedExpected })).toBe(true);
	});

	it("reports an attempt overtaken by a newer request", () => {
		expect(changedSinceLoad({ oldItem: { operatorRecrawlAttemptId: { S: "00000000-0000-4000-8000-000000000002" } }, operatorRecrawlExpected: ATTEMPT })).toBe(true);
	});

	it("reports an attempt another writer settled first, so its first outcome stands", () => {
		expect(changedSinceLoad({ oldItem: { operatorRecrawlAttemptId: { S: ATTEMPT }, operatorRecrawlOutcome: { S: "failed" } }, operatorRecrawlExpected: ATTEMPT })).toBe(true);
	});

	it("reports an attempt overtaken when the row holds none", () => {
		expect(changedSinceLoad({ oldItem: {}, operatorRecrawlExpected: ATTEMPT })).toBe(true);
	});

	it("reports no change when the refused row still satisfies both guards, so another condition explains the refusal", () => {
		expect(changedSinceLoad({
			oldItem: { crawlStatus: { S: "pending" }, canonicalCandidateId: { S: "committed" }, contentLocation: { S: "s3://content/committed.html" }, operatorRecrawlAttemptId: { S: ATTEMPT }, operatorRecrawlOutcome: { S: "pending" } },
			unpublishedExpected: { snapshot: COMMITTED },
			operatorRecrawlExpected: ATTEMPT,
		})).toBe(false);
	});

	it("reports no change for a save that carried neither guard", () => {
		expect(changedSinceLoad({ oldItem: { crawlStatus: { S: "ready" } } })).toBe(false);
	});
});
