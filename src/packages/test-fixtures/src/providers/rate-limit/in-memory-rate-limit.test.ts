import assert from "node:assert/strict";
import { UserIdSchema } from "@packages/domain/user";
import { DailySaveLimitExceeded } from "@packages/provider-contracts/rate-limit";
import { initInMemoryRateLimit } from "./in-memory-rate-limit";

const HOUR_RULE = { limit: 2, windowSeconds: 3600 };

function createMutableClock(startMs: number) {
	let nowMs = startMs;
	return {
		now: () => new Date(nowMs),
		advanceSeconds: (seconds: number) => {
			nowMs += seconds * 1000;
		},
	};
}

describe("initInMemoryRateLimit", () => {
	it("allows requests up to the limit within one window", async () => {
		const clock = createMutableClock(0);
		const { consumeRateLimit } = initInMemoryRateLimit({ now: clock.now });

		const first = await consumeRateLimit({ bucket: "login", key: "1.2.3.4", rule: HOUR_RULE });
		const second = await consumeRateLimit({ bucket: "login", key: "1.2.3.4", rule: HOUR_RULE });

		assert.deepEqual(first, { allowed: true });
		assert.deepEqual(second, { allowed: true });
	});

	it("denies the request past the limit and reports seconds until the window resets", async () => {
		const clock = createMutableClock(0);
		const { consumeRateLimit } = initInMemoryRateLimit({ now: clock.now });
		await consumeRateLimit({ bucket: "login", key: "1.2.3.4", rule: HOUR_RULE });
		await consumeRateLimit({ bucket: "login", key: "1.2.3.4", rule: HOUR_RULE });

		clock.advanceSeconds(600);
		const denied = await consumeRateLimit({ bucket: "login", key: "1.2.3.4", rule: HOUR_RULE });

		assert.deepEqual(denied, { allowed: false, retryAfterSeconds: 3000 });
	});

	it("starts a fresh count once the window rolls over", async () => {
		const clock = createMutableClock(0);
		const { consumeRateLimit } = initInMemoryRateLimit({ now: clock.now });
		await consumeRateLimit({ bucket: "login", key: "1.2.3.4", rule: HOUR_RULE });
		await consumeRateLimit({ bucket: "login", key: "1.2.3.4", rule: HOUR_RULE });

		clock.advanceSeconds(HOUR_RULE.windowSeconds);
		const afterReset = await consumeRateLimit({ bucket: "login", key: "1.2.3.4", rule: HOUR_RULE });

		assert.deepEqual(afterReset, { allowed: true });
	});

	it("counts each client key independently", async () => {
		const clock = createMutableClock(0);
		const { consumeRateLimit } = initInMemoryRateLimit({ now: clock.now });
		const exhaustedKey = "1.2.3.4";
		await consumeRateLimit({ bucket: "login", key: exhaustedKey, rule: HOUR_RULE });
		await consumeRateLimit({ bucket: "login", key: exhaustedKey, rule: HOUR_RULE });

		const otherClient = await consumeRateLimit({ bucket: "login", key: "5.6.7.8", rule: HOUR_RULE });

		assert.deepEqual(otherClient, { allowed: true });
	});

	it("counts each bucket independently for the same client key", async () => {
		const clock = createMutableClock(0);
		const { consumeRateLimit } = initInMemoryRateLimit({ now: clock.now });
		await consumeRateLimit({ bucket: "login", key: "1.2.3.4", rule: HOUR_RULE });
		await consumeRateLimit({ bucket: "login", key: "1.2.3.4", rule: HOUR_RULE });

		const otherBucket = await consumeRateLimit({ bucket: "signup", key: "1.2.3.4", rule: HOUR_RULE });

		assert.deepEqual(otherBucket, { allowed: true });
	});
});

describe("initInMemoryRateLimit consumeRateLimitOnce", () => {
	const upload = { bucket: "book-upload", key: "reader-1", rule: { limit: 1, windowSeconds: 3600 } } as const;

	it("counts overlapping requests for one claim once", async () => {
		const { consumeRateLimitOnce } = initInMemoryRateLimit({ now: () => new Date(0) });

		const decisions = await Promise.all([
			consumeRateLimitOnce({ ...upload, claimId: "upload-1" }),
			consumeRateLimitOnce({ ...upload, claimId: "upload-1" }),
		]);

		assert.deepEqual(decisions, [{ allowed: true }, { allowed: true }]);
	});

	it("does not count a claim again in a later window", async () => {
		const clock = createMutableClock(0);
		const { consumeRateLimitOnce } = initInMemoryRateLimit({ now: clock.now });
		await consumeRateLimitOnce({ ...upload, claimId: "upload-1" });
		clock.advanceSeconds(3600);

		const repeated = await consumeRateLimitOnce({ ...upload, claimId: "upload-1" });
		const other = await consumeRateLimitOnce({ ...upload, claimId: "upload-2" });

		assert.deepEqual([repeated, other], [{ allowed: true }, { allowed: true }]);
	});

	it("keeps no claim for a request the limit refuses", async () => {
		const clock = createMutableClock(0);
		const { consumeRateLimitOnce } = initInMemoryRateLimit({ now: clock.now });
		await consumeRateLimitOnce({ ...upload, claimId: "upload-1" });

		const refused = await consumeRateLimitOnce({ ...upload, claimId: "upload-2" });
		const repeated = await consumeRateLimitOnce({ ...upload, claimId: "upload-2" });

		assert.deepEqual([refused, repeated], [
			{ allowed: false, retryAfterSeconds: 3600 },
			{ allowed: false, retryAfterSeconds: 3600 },
		]);
	});
});

describe("initInMemoryRateLimit claimRateLimitUnits", () => {
	const DAY_RULE = { limit: 28, windowSeconds: 86_400 };

	it("omits feedback when asked for no units", async () => {
		const { claimRateLimitUnits } = initInMemoryRateLimit({ now: () => new Date(0) });
		assert.deepEqual(await claimRateLimitUnits({ bucket: "daily-saves", key: "u", requested: 0, rule: DAY_RULE }),
			{ granted: 0, retryAfterSeconds: undefined });
	});

	it("grants every requested unit that fits under the limit", async () => {
		const clock = createMutableClock(0);
		const { claimRateLimitUnits } = initInMemoryRateLimit({ now: clock.now });

		const claim = await claimRateLimitUnits({ bucket: "daily-saves", key: "user-1", requested: 5, rule: DAY_RULE });

		assert.deepEqual(claim, { granted: 5, retryAfterSeconds: undefined });
	});

	it("reports the same low balance on preview and on spending the requested units", async () => {
		const { claimRateLimitUnits } = initInMemoryRateLimit({ now: () => new Date(0) });
		const input = { bucket: "daily-saves", key: "user-1", requested: 22, rule: DAY_RULE } as const;
		const preview = await claimRateLimitUnits({ ...input, preview: true });
		const spent = await claimRateLimitUnits(input);
		assert.deepEqual(preview.notice, { remaining: 6, resetsAt: "1970-01-02T00:00:00.000Z" });
		assert.equal(spent.granted, 22);
		assert.deepEqual(spent.notice, preview.notice);
	});

	it("grants only the remainder and reports seconds until the window resets", async () => {
		const clock = createMutableClock(0);
		const { claimRateLimitUnits } = initInMemoryRateLimit({ now: clock.now });
		await claimRateLimitUnits({ bucket: "daily-saves", key: "user-1", requested: 25, rule: DAY_RULE });

		clock.advanceSeconds(600);
		const claim = await claimRateLimitUnits({ bucket: "daily-saves", key: "user-1", requested: 5, rule: DAY_RULE });

		assert.deepEqual(claim, { granted: 3, retryAfterSeconds: 86_400 - 600, notice: { remaining: 0, resetsAt: "1970-01-02T00:00:00.000Z" } });
	});

	it("grants nothing from a spent window", async () => {
		const clock = createMutableClock(0);
		const { claimRateLimitUnits } = initInMemoryRateLimit({ now: clock.now });
		await claimRateLimitUnits({ bucket: "daily-saves", key: "user-1", requested: 28, rule: DAY_RULE });

		const claim = await claimRateLimitUnits({ bucket: "daily-saves", key: "user-1", requested: 1, rule: DAY_RULE });

		assert.deepEqual(claim, { granted: 0, retryAfterSeconds: 86_400, notice: { remaining: 0, resetsAt: "1970-01-02T00:00:00.000Z" } });
	});

	it("shares the counter that consumeRateLimit spends", async () => {
		const clock = createMutableClock(0);
		const { claimRateLimitUnits, consumeRateLimit } = initInMemoryRateLimit({ now: clock.now });
		await claimRateLimitUnits({ bucket: "login", key: "1.2.3.4", requested: 2, rule: HOUR_RULE });

		const denied = await consumeRateLimit({ bucket: "login", key: "1.2.3.4", rule: HOUR_RULE });

		assert.deepEqual(denied, { allowed: false, retryAfterSeconds: 3600 });
	});

	it("starts a fresh count once the window rolls over", async () => {
		const clock = createMutableClock(0);
		const { claimRateLimitUnits } = initInMemoryRateLimit({ now: clock.now });
		await claimRateLimitUnits({ bucket: "daily-saves", key: "user-1", requested: 28, rule: DAY_RULE });

		clock.advanceSeconds(DAY_RULE.windowSeconds);
		const claim = await claimRateLimitUnits({ bucket: "daily-saves", key: "user-1", requested: 2, rule: DAY_RULE });

		assert.deepEqual(claim, { granted: 2, retryAfterSeconds: undefined });
	});
});

it("previews capacity without spending and checks the same window again when a save commits", async () => {
	const clock = createMutableClock(0);
	const { claimRateLimitUnits, commitDailySave } = initInMemoryRateLimit({ now: clock.now });
	const userId = UserIdSchema.parse("reader");
	const rule = { limit: 1, windowSeconds: 3600 };
	const preview = () => claimRateLimitUnits({ bucket: "daily-saves", key: userId, rule, requested: 1, preview: true });
	const first = await preview();
	const notice = { remaining: 0, resetsAt: "1970-01-01T01:00:00.000Z" };
	assert.deepEqual(first, {
		granted: 1, notice, retryAfterSeconds: undefined, charge: { rule, windowStartSeconds: 0, retryAfterSeconds: 3600 },
	});
	clock.advanceSeconds(20);
	const next = await preview();
	assert.equal(next.granted, 1);
	assert(first.charge);
	const charge = next.charge;
	assert(charge);
	commitDailySave(userId, first.charge);
	assert.throws(() => commitDailySave(userId, charge), (error: unknown) => error instanceof DailySaveLimitExceeded && error.retryAfterSeconds === 3580);
	assert.deepEqual(await preview(), { granted: 0, notice, retryAfterSeconds: 3580, charge });
	clock.advanceSeconds(3580);
	const fresh = await preview();
	assert.equal(fresh.granted, 1);
	assert.deepEqual(fresh.notice, { remaining: 0, resetsAt: "1970-01-01T02:00:00.000Z" });
	assert(fresh.charge);
	commitDailySave(userId, fresh.charge);
	assert.throws(() => commitDailySave(userId, charge), DailySaveLimitExceeded);
	assert.equal((await preview()).granted, 0);
});
