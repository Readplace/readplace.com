import type { UserId } from "@packages/domain/user";
import {
	type RateLimitDecision,
	allowanceNotice,
	fixedWindowRetryAfterSeconds,
	fixedWindowStartSeconds,
} from "@packages/domain/rate-limit";
import {
	type ClaimRateLimitUnits,
	type ConsumeRateLimit,
	type ConsumeRateLimitOnce,
	type DailySaveCharge,
	DailySaveLimitExceeded,
} from "@packages/provider-contracts/rate-limit";

/**
 * Fixed-window counter held in process memory. Same decision semantics as the
 * DynamoDB provider (exactly `limit` requests succeed per window), but only
 * valid where a single process serves all traffic — tests and local dev.
 */
export function initInMemoryRateLimit(deps: { now: () => Date }): {
	consumeRateLimit: ConsumeRateLimit;
	consumeRateLimitOnce: ConsumeRateLimitOnce;
	claimRateLimitUnits: ClaimRateLimitUnits;
	commitDailySave: (userId: UserId, charge: DailySaveCharge) => void;
} {
	const windows = new Map<string, number>();
	const claimed = new Set<string>();

	const commitDailySave = (userId: UserId, charge: DailySaveCharge) => {
		const key = `daily-saves#${userId}#${charge.windowStartSeconds}`;
		const count = windows.get(key) ?? 0;
		if (count >= charge.rule.limit) throw new DailySaveLimitExceeded(charge.retryAfterSeconds);
		windows.set(key, count + 1);
	};

	const claimUnits = ({ bucket, key, requested, rule, preview }: Parameters<ClaimRateLimitUnits>[0]) => {
		const nowMs = deps.now().getTime();
		const windowStartSeconds = fixedWindowStartSeconds({ nowMs, windowSeconds: rule.windowSeconds });
		const retryAfterSeconds = fixedWindowRetryAfterSeconds({ nowMs, windowSeconds: rule.windowSeconds });
		const counterKey = `${bucket}#${key}#${windowStartSeconds}`;
		const count = windows.get(counterKey) ?? 0;
		const granted = Math.max(0, Math.min(requested, rule.limit - count));
		const projectedCount = count + granted;
		if (!preview) windows.set(counterKey, projectedCount);
		return {
			...(requested > 0 ? allowanceNotice({ rule, count: projectedCount, windowStartSeconds }) : {}),
			granted,
			retryAfterSeconds: granted < requested ? retryAfterSeconds : undefined,
			...(preview && { charge: { rule, windowStartSeconds, retryAfterSeconds } }),
		};
	};

	const claimRateLimitUnits: ClaimRateLimitUnits = async (claim) => claimUnits(claim);

	const consumeOne = ({ bucket, key, rule }: Parameters<ConsumeRateLimit>[0]): RateLimitDecision => {
		const claim = claimUnits({ bucket, key, requested: 1, rule });
		if (claim.retryAfterSeconds !== undefined) {
			return { allowed: false, retryAfterSeconds: claim.retryAfterSeconds };
		}
		return { allowed: true };
	};

	const consumeRateLimit: ConsumeRateLimit = async (params) => consumeOne(params);

	const consumeRateLimitOnce: ConsumeRateLimitOnce = async ({ claimId, ...params }) => {
		const claimKey = `${params.bucket}-claim#${params.key}#${claimId}`;
		if (claimed.has(claimKey)) return { allowed: true };
		const decision = consumeOne(params);
		if (decision.allowed) claimed.add(claimKey);
		return decision;
	};

	return { consumeRateLimit, consumeRateLimitOnce, claimRateLimitUnits, commitDailySave };
}
