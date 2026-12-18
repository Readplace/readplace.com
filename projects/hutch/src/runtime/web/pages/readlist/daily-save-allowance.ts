import { bookmarkKey, isWrapperUrl } from "@packages/domain/article";
import type { AllowanceNotice, RateLimitRule } from "@packages/domain/rate-limit";
import type { UserId } from "@packages/domain/user";
import type { FindSavedUrls } from "@packages/provider-contracts/article-store";
import type { ClaimRateLimitUnits, DailySaveCharge } from "@packages/provider-contracts/rate-limit";
import type { EffectiveAccess, GetEffectiveAccess } from "@packages/subscription-access";

type DailySaveClaim<U extends string> = {
	notice?: AllowanceNotice;
	granted: U[];
	refused: U[];
	charges?: ReadonlyMap<string, DailySaveCharge>;
	projectedNewSaves?: number;
	retryAfterSeconds: number | undefined;
};

export type ClaimDailySaves = <U extends string>(input: {
	userId: UserId;
	urls: readonly U[];
	reserve?: true;
}) => Promise<DailySaveClaim<U>>;

export function committedSaveNotice(
	allowance: Pick<DailySaveClaim<string>, "notice" | "projectedNewSaves">,
	createdCount: number,
): AllowanceNotice | undefined {
	return (allowance.projectedNewSaves ?? 0) === createdCount ? allowance.notice : undefined;
}

export async function saveGrantedPages<Page, Result>(
	allowance: Pick<DailySaveClaim<string>, "charges">,
	pages: readonly Page[],
	write: (page: Page, index: number) => Promise<Result>,
): Promise<Result[]> {
	if (!allowance.charges) return Promise.all(pages.map(write));
	const outcomes: Result[] = [];
	for (const [index, page] of pages.entries()) outcomes.push(await write(page, index));
	return outcomes;
}

export function initClaimDailySaves(deps: {
	getEffectiveAccess: GetEffectiveAccess;
	isDailyLimited: (access: EffectiveAccess) => boolean;
	findSavedUrls: FindSavedUrls;
	claimRateLimitUnits: ClaimRateLimitUnits;
	rule: RateLimitRule;
}): ClaimDailySaves {
	return async ({ userId, urls, reserve }) => {
		const access = await deps.getEffectiveAccess(userId);
		if (!deps.isDailyLimited(access)) {
			return { granted: [...urls], refused: [], retryAfterSeconds: undefined };
		}
		const saved = new Set(await deps.findSavedUrls({ userId, urls }));
		const indexes = new Map<string, number>();
		const positions = new Map<string, number>();
		for (const url of urls) {
			if (saved.has(url)) continue;
			const identity = isWrapperUrl(url) ? bookmarkKey(userId, url) : url;
			const index = indexes.get(identity) ?? indexes.size;
			indexes.set(identity, index);
			positions.set(url, index);
		}
		if (!indexes.size) {
			return { granted: [...urls], refused: [], retryAfterSeconds: undefined };
		}
		const claim = await deps.claimRateLimitUnits({
			bucket: "daily-saves",
			key: userId,
			requested: indexes.size,
			rule: deps.rule,
			...(reserve ? {} : { preview: true }),
		});
		const allowed = new Set(saved);
		const charges = new Map<string, DailySaveCharge>();
		for (const [url, index] of positions) {
			if (index >= claim.granted) continue;
			allowed.add(url);
			if (claim.charge) charges.set(url, claim.charge);
		}
		return {
			granted: urls.filter((url) => allowed.has(url)),
			refused: urls.filter((url) => !allowed.has(url)),
			...(claim.notice && { notice: claim.notice }),
			retryAfterSeconds: claim.retryAfterSeconds,
			...(charges.size > 0 ? { charges, projectedNewSaves: claim.granted } : {}),
		};
	};
}
