import { SaveAttemptIdSchema } from "@packages/article-state-types";
import { CandidateIdSchema } from "@packages/domain/article";
import { changedSinceLoad, prepareGuards } from "./guarded-save";

const ATTEMPT = SaveAttemptIdSchema.parse("00000000-0000-4000-8000-000000000001");
const CLAIMED_AT = "2026-11-09T22:00:00.000Z";
const CLAIMED_ROW = {
	crawlStatus: { S: "pending" },
	summaryStatus: { S: "pending" },
	resolutionOnViewClaimedAt: { S: CLAIMED_AT },
	crawlPendingSince: { S: CLAIMED_AT },
	summaryPendingSince: { S: CLAIMED_AT },
};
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

	it("lets an attempt be settled only while the row still holds it", () => {
		expect(prepareGuards({ operatorRecrawlExpected: ATTEMPT })).toEqual({
			conditions: ["operatorRecrawlAttemptId = :expectedOperatorRecrawlAttemptId"],
			values: { ":expectedOperatorRecrawlAttemptId": ATTEMPT },
		});
	});
});

describe("prepareGuards for an ignored private claim", () => {
	it("lets the repair land only while both axes are still pending under that one claim", () => {
		expect(prepareGuards({ resolutionClaimExpected: CLAIMED_AT })).toEqual({
			conditions: [
				"crawlStatus = :claimPendingStatus",
				"summaryStatus = :claimPendingStatus",
				"resolutionOnViewClaimedAt = :expectedResolutionClaimedAt",
				"crawlPendingSince = :expectedResolutionClaimedAt",
				"summaryPendingSince = :expectedResolutionClaimedAt",
			],
			values: { ":claimPendingStatus": "pending", ":expectedResolutionClaimedAt": CLAIMED_AT },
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

	it("reports an attempt overtaken when the row holds none", () => {
		expect(changedSinceLoad({ oldItem: {}, operatorRecrawlExpected: ATTEMPT })).toBe(true);
	});

	it("reports no change when the refused row still satisfies both guards, so another condition explains the refusal", () => {
		expect(changedSinceLoad({
			oldItem: { crawlStatus: { S: "pending" }, canonicalCandidateId: { S: "committed" }, contentLocation: { S: "s3://content/committed.html" }, operatorRecrawlAttemptId: { S: ATTEMPT } },
			unpublishedExpected: { snapshot: COMMITTED },
			operatorRecrawlExpected: ATTEMPT,
		})).toBe(false);
	});

	it.each([
		["the crawl settled", { ...CLAIMED_ROW, crawlStatus: { S: "ready" } }],
		["the summary settled", { ...CLAIMED_ROW, summaryStatus: { S: "failed" } }],
		["a newer claim replaced it", { ...CLAIMED_ROW, resolutionOnViewClaimedAt: { S: "2026-11-10T00:00:00.000Z" } }],
		["the crawl went pending again", { ...CLAIMED_ROW, crawlPendingSince: { S: "2026-11-10T00:00:00.000Z" } }],
		["the summary went pending again", { ...CLAIMED_ROW, summaryPendingSince: { S: "2026-11-10T00:00:00.000Z" } }],
	])("reports a private-claim repair overtaken because %s", (_label, oldItem) => {
		expect(changedSinceLoad({ oldItem, resolutionClaimExpected: CLAIMED_AT })).toBe(true);
	});

	it("reports no change when the row still holds the claim, so another condition explains the refusal", () => {
		expect(changedSinceLoad({ oldItem: CLAIMED_ROW, resolutionClaimExpected: CLAIMED_AT })).toBe(false);
	});

	it("reports no change for a save that carried neither guard", () => {
		expect(changedSinceLoad({ oldItem: { crawlStatus: { S: "ready" } } })).toBe(false);
	});
});
