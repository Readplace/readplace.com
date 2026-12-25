import type { SaveAttemptId } from "@packages/domain/article";
import type { Logger } from "@packages/logger";
import type {
	ClaimMeteredLeg,
	MeteredLegCondition,
	PaidLegPermit,
	ReleaseMeteredLeg,
	SettleMeteredLeg,
} from "@packages/provider-contracts/metered-leg-ledger";
import { legInputHash } from "../metered-leg/leg-input-hash";
import { logMeteredLeg, REFUSED_CLAIM_ACTION } from "../metered-leg/metered-leg-line";
import type { ConsumePaidCrawlBudget } from "../comprehensive-crawl/paid-crawl-budget.types";
import { RENDER_CRAWL_TIMEOUTS } from "./timeouts";
import type { RenderLadderLegs, RenderLegClaim, RenderMeteredLeg } from "./render-ladder";

export type RenderLegLedgerDeps = {
	claimMeteredLeg: ClaimMeteredLeg;
	settleMeteredLeg: SettleMeteredLeg;
	releaseMeteredLeg: ReleaseMeteredLeg;
	consumeRenderCrawlBudget: ConsumePaidCrawlBudget;
	now: () => Date;
	logger: Logger;
};

export function initRenderLegLedger(
	deps: RenderLegLedgerDeps,
	scope: { url: string; inputs: readonly string[]; claimId: string },
): Pick<RenderLadderLegs, "claimLeg" | "settleLeg" | "releaseLeg"> & { claimOnViewLeg: (saveAttemptId: SaveAttemptId) => Promise<RenderLegClaim> } {
	const { logger } = deps;
	const { url, claimId } = scope;
	let budgetConsumed = false;

	const claimUnder = async (condition: MeteredLegCondition): Promise<RenderLegClaim> => {
		const { leg } = condition;
		const claim = await deps.claimMeteredLeg({
			...condition,
			url,
			inputHash: legInputHash({ url, leg, inputs: scope.inputs }),
			claimId,
			expiresAt: new Date(deps.now().getTime() + RENDER_CRAWL_TIMEOUTS.sqsVisibilitySeconds * 1000).toISOString(),
		});
		if (claim.kind !== "granted") {
			logMeteredLeg(logger, { url, leg, action: REFUSED_CLAIM_ACTION[claim.kind] });
			return claim;
		}
		if (!budgetConsumed) {
			const budget = await deps.consumeRenderCrawlBudget({ messageId: claimId });
			if (!budget.allowed) {
				await deps.releaseMeteredLeg({ url, permit: claim.permit });
				return { kind: "budget-exhausted" };
			}
			budgetConsumed = true;
		}
		logMeteredLeg(logger, { url, leg, action: "claimed" });
		return claim;
	};

	return {
		claimLeg: (leg: RenderMeteredLeg) => claimUnder({ leg }),
		claimOnViewLeg: (saveAttemptId) => claimUnder({ leg: "render-residential-on-view", saveAttemptId }),
		settleLeg: async ({ permit, candidate }) => {
			await deps.settleMeteredLeg({ url, permit, outcome: JSON.stringify(candidate), settledAt: deps.now().toISOString() });
			logMeteredLeg(logger, { url, leg: permit.leg, action: "settled" });
		},
		releaseLeg: async (permit: PaidLegPermit) => {
			await deps.releaseMeteredLeg({ url, permit });
			logMeteredLeg(logger, { url, leg: permit.leg, action: "released" });
		},
	};
}
