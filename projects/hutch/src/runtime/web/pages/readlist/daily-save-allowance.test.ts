import assert from "node:assert/strict";
import { UserIdSchema } from "@packages/domain/user";
import type { EffectiveAccess } from "@packages/subscription-access";
import { isDailyLimited } from "@packages/subscription-access";
import type { ClaimRateLimitUnits } from "@packages/provider-contracts/rate-limit";
import { initInMemoryRateLimit } from "@packages/test-fixtures/providers/rate-limit";
import { committedSaveNotice, initClaimDailySaves } from "./daily-save-allowance";

const USER = UserIdSchema.parse("00000000000000000000000000000001");
const DAY_RULE = { limit: 28, windowSeconds: 86_400 };
const PAID: EffectiveAccess = { tier: "paid", banner: "none" };
const METERED: EffectiveAccess = {
	tier: "free",
	banner: "free",
	reason: "trial-expired",
};

function urls(count: number, prefix = "new"): string[] {
	return Array.from({ length: count }, (_value, index) => `https://example.com/${prefix}-${index}`);
}

function initMetered(input: { saved?: readonly string[]; claimRateLimitUnits?: ClaimRateLimitUnits }) {
	const limiter = initInMemoryRateLimit({ now: () => new Date(0) });
	const claimRateLimitUnits = input.claimRateLimitUnits ?? limiter.claimRateLimitUnits;
	const saved = new Set(input.saved ?? []);
	const claimDailySaves = initClaimDailySaves({
		getEffectiveAccess: async () => METERED,
		isDailyLimited,
		findSavedUrls: async ({ urls: asked }) => asked.filter((url) => saved.has(url)),
		claimRateLimitUnits,
		rule: DAY_RULE,
	});
	return { claimDailySaves, limiter };
}

describe("initClaimDailySaves", () => {
	it("previews a tracker without using a slot when its write never commits", async () => {
		const { claimDailySaves, limiter } = initMetered({});
		const url = "https://link.mail.beehiiv.com/ss/c/u001.token";
		const input = { userId: USER, urls: [url, `${url}#fragment`] };
		await limiter.claimRateLimitUnits({ bucket: "daily-saves", key: USER, requested: 27, rule: DAY_RULE });
		const claims = await Promise.all([claimDailySaves(input), claimDailySaves(input)]);
		assert.deepEqual(claims.map(claim => claim.granted), [input.urls, input.urls]);
		assert.deepEqual(claims[0].charges?.get(url)?.rule, DAY_RULE);
		assert.equal(committedSaveNotice(claims[0], 0), undefined);
		assert.deepEqual(committedSaveNotice(claims[0], 1), { remaining: 0, resetsAt: "1970-01-02T00:00:00.000Z" });
		const left = await claimDailySaves({ userId: USER, urls: urls(1), reserve: true });
		assert.deepEqual(left, { granted: urls(1), refused: [], notice: { remaining: 0, resetsAt: "1970-01-02T00:00:00.000Z" }, retryAfterSeconds: undefined });
	});

	it("counts one oversized link once when previewing the remaining slots in order", async () => {
		const { claimDailySaves, limiter } = initMetered({});
		const oversized = `https://example.org/${"a".repeat(1050)}`;
		await limiter.claimRateLimitUnits({ bucket: "daily-saves", key: USER, requested: 26, rule: DAY_RULE });
		const [first, second] = urls(2);
		const result = await claimDailySaves({ userId: USER, urls: [first, oversized, second, oversized] });
		assert.deepEqual(result.granted, [first, oversized, oversized]);
		assert.deepEqual(result.refused, [second]);
		assert.equal(committedSaveNotice(result, 1), undefined);
		assert.equal(committedSaveNotice(result, 2)?.remaining, 0);
		assert.equal(result.retryAfterSeconds, 86_400);
	});

	it("only attaches a charge to new grants when the batch also contains a saved tracker and a refused link", async () => {
		const held = "https://link.mail.beehiiv.com/ss/c/u001.held";
		const { claimDailySaves, limiter } = initMetered({ saved: [held] });
		await limiter.claimRateLimitUnits({ bucket: "daily-saves", key: USER, requested: 27, rule: DAY_RULE });
		const [first, second] = urls(2);
		const result = await claimDailySaves({ userId: USER, urls: [held, first, second] });
		assert.deepEqual(result.granted, [held, first]);
		assert.deepEqual(result.refused, [second]);
		assert(result.charges);
		assert.deepEqual([...result.charges.keys()], [first]);
	});

	it("grants a full-access account everything without asking the limiter or the store", async () => {
		const claimDailySaves = initClaimDailySaves({
			getEffectiveAccess: async () => PAID,
			isDailyLimited,
			findSavedUrls: async () => {
				throw new Error("findSavedUrls must not be called for a full-access account");
			},
			claimRateLimitUnits: async () => {
				throw new Error("the limiter must not be called for a full-access account");
			},
			rule: DAY_RULE,
		});

		const claim = await claimDailySaves({ userId: USER, urls: urls(40) });

		assert.deepEqual(claim, { granted: urls(40), refused: [], retryAfterSeconds: undefined });
	});

	it("claims new links from the daily-saves bucket keyed by the user", async () => {
		const claims: Parameters<ClaimRateLimitUnits>[0][] = [];
		const { claimDailySaves } = initMetered({
			claimRateLimitUnits: async (claim) => {
				claims.push(claim);
				return { granted: claim.requested, retryAfterSeconds: undefined };
			},
		});

		await claimDailySaves({ userId: USER, urls: urls(2) });

		assert.deepEqual(claims, [{ bucket: "daily-saves", key: USER, requested: 2, rule: DAY_RULE, preview: true }]);
	});

	it("grants 28 of 30 new links from an unspent day, in input order", async () => {
		const { claimDailySaves } = initMetered({});

		const claim = await claimDailySaves({ userId: USER, urls: urls(30) });

		assert.deepEqual(claim.granted, urls(30).slice(0, 28));
		assert.deepEqual(claim.refused, urls(30).slice(28));
		assert.equal(claim.retryAfterSeconds, 86_400);
	});

	it("never charges a link the account already holds", async () => {
		const alreadySaved = urls(3, "saved");
		const { claimDailySaves, limiter } = initMetered({ saved: alreadySaved });
		await limiter.claimRateLimitUnits({ bucket: "daily-saves", key: USER, requested: 28, rule: DAY_RULE });

		const claim = await claimDailySaves({ userId: USER, urls: [...alreadySaved, ...urls(1)] });

		assert.equal(committedSaveNotice(claim, 0)?.remaining, 0);
		assert.deepEqual(claim, { granted: alreadySaved, refused: urls(1), notice: { remaining: 0, resetsAt: "1970-01-02T00:00:00.000Z" }, retryAfterSeconds: 86_400 });
	});

	it("starts warning strictly below one quarter of the allowance", async () => {
		const { claimDailySaves } = initMetered({});
		assert.equal((await claimDailySaves({ userId: USER, urls: urls(21), reserve: true })).notice, undefined);
		assert.deepEqual((await claimDailySaves({ userId: USER, urls: urls(1, "next") })).notice,
			{ remaining: 6, resetsAt: "1970-01-02T00:00:00.000Z" });
	});

	it("charges a link repeated in one request once", async () => {
		const { claimDailySaves, limiter } = initMetered({});
		const [url] = urls(1);

		const claim = await claimDailySaves({ userId: USER, urls: [url, url], reserve: true });

		assert.deepEqual(claim, { granted: [url, url], refused: [], retryAfterSeconds: undefined });
		const left = await limiter.claimRateLimitUnits({ bucket: "daily-saves", key: USER, requested: 28, rule: DAY_RULE });
		assert.equal(left.granted, 27);
	});

	it("skips the limiter when every link is already saved", async () => {
		const alreadySaved = urls(2, "saved");
		const { claimDailySaves } = initMetered({
			saved: alreadySaved,
			claimRateLimitUnits: async () => {
				throw new Error("the limiter must not be called when nothing new is saved");
			},
		});

		const claim = await claimDailySaves({ userId: USER, urls: alreadySaved });

		assert.deepEqual(claim, { granted: alreadySaved, refused: [], retryAfterSeconds: undefined });
	});
});
