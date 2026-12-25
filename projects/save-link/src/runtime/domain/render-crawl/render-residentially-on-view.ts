import type { ChromeLadderResult } from "./render-in-chrome-when-unopened";
import {
	DEFERRED,
	initLegRun,
	type RenderLadderLegs,
	type RenderLegClaim,
	type RenderLegReport,
	renderAllowance,
	type SkippedLeg,
	TIME_EXHAUSTED,
} from "./render-ladder";
import { RENDER_CRAWL_TIMEOUTS } from "./timeouts";

type UnrenderedInChrome = Extract<ChromeLadderResult, { kind: "unrendered" }>;
export type OnViewLadderResult =
	| Exclude<ChromeLadderResult, UnrenderedInChrome>
	| (UnrenderedInChrome & { residentialOnView: RenderLegReport });

const ALREADY_TRIED: SkippedLeg = { kind: "skipped", reason: "already-tried" };

export async function renderResidentiallyOnView(
	ladder: ChromeLadderResult,
	legs: Omit<RenderLadderLegs, "claimLeg"> & { claimOnViewLeg: () => Promise<RenderLegClaim> },
): Promise<OnViewLadderResult> {
	if (ladder.kind !== "unrendered") return ladder;
	if (ladder.residential.kind !== "skipped") return { ...ladder, residentialOnView: ALREADY_TRIED };
	if (ladder.residential.reason !== "block-evidence") return { ...ladder, residentialOnView: ladder.residential };
	const { fitsInTime, renderLeg, underPermit, stopped } = initLegRun(legs);
	if (!fitsInTime(renderAllowance(RENDER_CRAWL_TIMEOUTS.residentialOnViewNavigationMs))) return { ...ladder, residentialOnView: TIME_EXHAUSTED };
	const claim = await legs.claimOnViewLeg();
	if (claim.kind === "deferred") return { ...ladder, residentialOnView: DEFERRED };
	if (claim.kind !== "granted") return stopped("render-residential-on-view", claim, ladder.direct);
	const residential = await underPermit(claim.permit, () =>
		renderLeg({
			egress: legs.residentialEgress(claim.permit),
			navigationTimeoutMilliseconds: RENDER_CRAWL_TIMEOUTS.residentialOnViewNavigationMs,
			renderedThrough: "residential-per-gb",
			escalation: "available",
		}),
	);
	if (residential.kind === "continue") return { ...ladder, residentialOnView: residential.report };
	return { kind: "settled", settledThrough: "residential-on-view", residentialSkipped: true };
}
