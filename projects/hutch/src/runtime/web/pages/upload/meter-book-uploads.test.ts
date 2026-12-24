import assert from "node:assert/strict";
import type { MediaUploadSession } from "@packages/domain";
import { SaveAttemptIdSchema } from "@packages/domain/article";
import type { RateLimitDecision } from "@packages/domain/rate-limit";
import { UserIdSchema } from "@packages/domain/user";
import { AUDIO, BOOK, UploadIdSchema } from "@packages/media-contracts";
import type { ConsumeRateLimitOnce } from "@packages/provider-contracts/rate-limit";
import type { EffectiveAccess, GetEffectiveAccess } from "@packages/subscription-access";
import { initInMemoryRateLimit } from "@packages/test-fixtures/providers/rate-limit";
import type { SettleReceivedUpload } from "./commit-received-upload";
import { initMeterBookUploads } from "./meter-book-uploads";

const uploadId = UploadIdSchema.parse("0123456789abcdef0123456789abcdef");
const userId = UserIdSchema.parse("00000000000000000000000000000001");
const session: MediaUploadSession = {
	uploadId,
	userId,
	kind: "book",
	saveAttemptId: SaveAttemptIdSchema.parse("attempt-1"),
	status: "staged",
};
const bookParams = { session, kind: BOOK, etag: '"e1"' };
const audioParams = { session: { ...session, kind: "audio" as const }, kind: AUDIO, etag: '"e1"' };
const rule = { limit: 9, windowSeconds: 86_400 };
const now = new Date("2026-11-13T21:30:00.000Z");
const INACTIVE: EffectiveAccess = {
	tier: "free",
	banner: "free",
	reason: "subscription-cancelled",
	plan: undefined,
};
const FOUNDING: EffectiveAccess = { tier: "founding", banner: "none" };

function accessOf(access: EffectiveAccess): GetEffectiveAccess {
	return async () => access;
}

function recordingLimiter(decision: RateLimitDecision) {
	const consumed: Parameters<ConsumeRateLimitOnce>[0][] = [];
	const consumeRateLimitOnce: ConsumeRateLimitOnce = async (params) => {
		consumed.push(params);
		return decision;
	};
	return { consumed, consumeRateLimitOnce };
}

function recordingSettle() {
	const settled: Parameters<SettleReceivedUpload>[0][] = [];
	const settle: SettleReceivedUpload = async (params) => {
		settled.push(params);
		return { outcome: "committed", uploadId };
	};
	return { settled, settle };
}

describe("initMeterBookUploads", () => {
	it("counts a metered account's book against the day and settles it while it fits", async () => {
		const { consumed, consumeRateLimitOnce } = recordingLimiter({ allowed: true });
		const { settled, settle } = recordingSettle();
		const commit = initMeterBookUploads({
			getEffectiveAccess: accessOf(INACTIVE),
			consumeRateLimitOnce,
			rule,
			now: () => now,
			settle,
		});

		assert.deepEqual(await commit(bookParams), { outcome: "committed", uploadId });
		assert.deepEqual(consumed, [{ bucket: "book-upload", key: userId, rule, claimId: uploadId }]);
		assert.deepEqual(settled, [bookParams]);
	});

	it("refuses a metered account's book past the day's limit with the instant it may retry, without settling", async () => {
		const { consumeRateLimitOnce } = recordingLimiter({ allowed: false, retryAfterSeconds: 9000 });
		const { settled, settle } = recordingSettle();
		const commit = initMeterBookUploads({
			getEffectiveAccess: accessOf(INACTIVE),
			consumeRateLimitOnce,
			rule,
			now: () => now,
			settle,
		});

		assert.deepEqual(await commit(bookParams), {
			outcome: "book-quota",
			retryAt: new Date("2026-11-14T00:00:00.000Z"),
		});
		assert.deepEqual(settled, []);
	});

	it("settles a full-access account's book without reading the limiter", async () => {
		const { consumed, consumeRateLimitOnce } = recordingLimiter({ allowed: false, retryAfterSeconds: 9000 });
		const { settled, settle } = recordingSettle();
		const commit = initMeterBookUploads({
			getEffectiveAccess: accessOf(FOUNDING),
			consumeRateLimitOnce,
			rule,
			now: () => now,
			settle,
		});

		assert.deepEqual(await commit(bookParams), { outcome: "committed", uploadId });
		assert.deepEqual(consumed, []);
		assert.deepEqual(settled, [bookParams]);
	});

	it("settles a metered account's audio without counting it as a book", async () => {
		const { consumed, consumeRateLimitOnce } = recordingLimiter({ allowed: false, retryAfterSeconds: 9000 });
		const { settled, settle } = recordingSettle();
		const commit = initMeterBookUploads({
			getEffectiveAccess: accessOf(INACTIVE),
			consumeRateLimitOnce,
			rule,
			now: () => now,
			settle,
		});

		assert.deepEqual(await commit(audioParams), { outcome: "committed", uploadId });
		assert.deepEqual(consumed, []);
		assert.deepEqual(settled, [audioParams]);
	});

	it("counts one upload once when two of its confirms overlap", async () => {
		const limiter = initInMemoryRateLimit({ now: () => now });
		const { settled, settle } = recordingSettle();
		const commit = initMeterBookUploads({
			getEffectiveAccess: accessOf(INACTIVE),
			consumeRateLimitOnce: limiter.consumeRateLimitOnce,
			rule,
			now: () => now,
			settle,
		});

		const outcomes = await Promise.all([commit(bookParams), commit(bookParams)]);

		assert.deepEqual(outcomes, [{ outcome: "committed", uploadId }, { outcome: "committed", uploadId }]);
		assert.deepEqual(settled, [bookParams, bookParams]);
		const left = await limiter.claimRateLimitUnits({ bucket: "book-upload", key: userId, requested: rule.limit, rule, preview: true });
		assert.equal(left.granted, rule.limit - 1);
	});

	it("does not count again when a confirm that failed after counting is repeated", async () => {
		const limiter = initInMemoryRateLimit({ now: () => now });
		const oneBookADay = { ...rule, limit: 1 };
		const { settle } = recordingSettle();
		let settles = 0;
		const commit = initMeterBookUploads({
			getEffectiveAccess: accessOf(INACTIVE),
			consumeRateLimitOnce: limiter.consumeRateLimitOnce,
			rule: oneBookADay,
			now: () => now,
			settle: async (params) => {
				settles += 1;
				if (settles === 1) throw new Error("the bus refused the event");
				return settle(params);
			},
		});
		await assert.rejects(commit(bookParams), /the bus refused the event/);

		assert.deepEqual(await commit(bookParams), { outcome: "committed", uploadId });
	});
});
