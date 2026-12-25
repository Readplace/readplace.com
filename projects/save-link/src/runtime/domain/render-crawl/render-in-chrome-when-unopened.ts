import {
	initLegRun,
	type RenderLadderLegs,
	type RenderLadderResult,
	type RenderLegReport,
	renderAllowance,
	TIME_EXHAUSTED,
} from "./render-ladder";
import { RENDER_CRAWL_TIMEOUTS } from "./timeouts";

type UnopenedLadder = Extract<RenderLadderResult, { kind: "unrendered" | "deferred" }>;
export type ChromeLadderResult =
	| Exclude<RenderLadderResult, UnopenedLadder>
	| (UnopenedLadder & { chrome: RenderLegReport });

export async function renderInChromeWhenUnopened(
	ladder: RenderLadderResult,
	legs: Omit<RenderLadderLegs, "claimLeg">,
): Promise<ChromeLadderResult> {
	if (ladder.kind !== "unrendered" && ladder.kind !== "deferred") return ladder;
	const { fitsInTime, renderLeg } = initLegRun(legs);
	if (!fitsInTime(renderAllowance(RENDER_CRAWL_TIMEOUTS.directNavigationMs))) return { ...ladder, chrome: TIME_EXHAUSTED };
	const chrome = await renderLeg({
		egress: { kind: "direct" },
		navigationTimeoutMilliseconds: RENDER_CRAWL_TIMEOUTS.directNavigationMs,
		renderedThrough: "direct-egress",
		escalation: "available",
	});
	if (chrome.kind === "continue") return { ...ladder, chrome: chrome.report };
	return {
		kind: "settled",
		settledThrough: "direct-chrome",
		residentialSkipped: ladder.kind === "deferred" || ladder.residential.kind === "skipped",
	};
}
