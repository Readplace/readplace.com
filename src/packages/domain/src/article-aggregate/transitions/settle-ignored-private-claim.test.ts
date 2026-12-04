import assert from "node:assert/strict";
import type { Article } from "../article.types";
import type { SaveArticle } from "../storage.types";
import { initTransitionAndPersist } from "../transition-and-persist";
import { ownedResolutionOnViewClaim, settleIgnoredPrivateClaim } from "./settle-ignored-private-claim";

const URL = "http://localhost:3000/queue";
const CLAIMED_AT = "2026-11-09T22:00:00.000Z";

function claimedArticle(overrides: Partial<Article> = {}): Article {
	return {
		url: URL,
		metadata: { title: "", siteName: "", excerpt: "", wordCount: 0 },
		freshness: { contentFetchedAt: "" },
		estimatedReadTime: 0,
		crawl: { kind: "pending", pendingSince: CLAIMED_AT },
		summary: { kind: "pending", pendingSince: CLAIMED_AT },
		summaryAutoHeal: { attempts: 0 },
		resolutionOnViewClaimedAt: CLAIMED_AT,
		...overrides,
	};
}

describe("ownedResolutionOnViewClaim", () => {
	it("names the claim when both axes went pending at the claim instant", () => {
		assert.equal(ownedResolutionOnViewClaim(claimedArticle()), CLAIMED_AT);
	});

	it.each<[string, Partial<Article>]>([
		["the crawl went pending later", { crawl: { kind: "pending", pendingSince: "2026-11-09T22:05:00.000Z" } }],
		["the summary went pending later", { summary: { kind: "pending", pendingSince: "2026-11-09T22:05:00.000Z" } }],
		["no claim was recorded", { resolutionOnViewClaimedAt: undefined }],
		["the crawl has settled", { crawl: { kind: "failed", reason: { kind: "fetch-failed" } } }],
		["the summary has settled", { summary: { kind: "skipped" } }],
	])("names no claim when %s", (_case, overrides) => {
		assert.equal(ownedResolutionOnViewClaim(claimedArticle(overrides)), undefined);
	});
});

describe("settleIgnoredPrivateClaim", () => {
	it("fails both axes with a private-destination reason, publishes nothing and guards the write on the claim and the canonical", () => {
		const result = settleIgnoredPrivateClaim(claimedArticle(), { claimedAt: CLAIMED_AT });

		assert.deepEqual(result.article.crawl, { kind: "failed", reason: { kind: "fetch-failed", detail: "private-destination" } });
		assert.deepEqual(result.article.summary, { kind: "failed", reason: { kind: "crawl-failed" } });
		assert.deepEqual(result.effects, []);
		assert.deepEqual(result.writes, ["crawl", "summary"]);
		assert.equal(result.resolutionClaimExpected, CLAIMED_AT);
		assert.equal(result.attempt?.withdrawal, "unless-published");
	});

	it("writes nothing when the row no longer holds that claim", () => {
		const newer = claimedArticle({
			crawl: { kind: "pending", pendingSince: "2026-11-10T01:00:00.000Z" },
			summary: { kind: "pending", pendingSince: "2026-11-10T01:00:00.000Z" },
			resolutionOnViewClaimedAt: "2026-11-10T01:00:00.000Z",
		});

		const result = settleIgnoredPrivateClaim(newer, { claimedAt: CLAIMED_AT });

		assert.deepEqual(result, { article: newer, effects: [], writes: [] });
	});

	it("hands the claim and canonical guards to the store through the orchestrator", async () => {
		const saves: Parameters<SaveArticle>[0][] = [];
		const { transitionAndPersist } = initTransitionAndPersist({
			store: {
				load: async () => claimedArticle({ contentSelection: { candidateId: undefined, contentLocation: undefined } }),
				save: async (params) => {
					saves.push(params);
				},
			},
			dispatchEffect: async () => {
				throw new Error("an ignored private claim dispatches no effect");
			},
			logCrawlSettled: () => {},
			now: () => new Date("2026-12-04T00:00:00.000Z"),
		});

		await transitionAndPersist(settleIgnoredPrivateClaim, { url: URL, input: { claimedAt: CLAIMED_AT } });

		assert.equal(saves.length, 1);
		assert.equal(saves[0]?.resolutionClaimExpected, CLAIMED_AT);
		assert.deepEqual(saves[0]?.unpublishedExpected, { snapshot: { candidateId: undefined, contentLocation: undefined } });
	});
});
