import assert from "node:assert/strict";
import { CandidateIdSchema } from "@packages/domain/article";
import { renderInChromeWhenUnopened } from "./render-in-chrome-when-unopened";
import type { RenderCommit, RenderLadderResult } from "./render-ladder";
import type { RenderOutcome } from "./render-page.types";

const URL = "https://example-news.test/story";
const CHROME_THRESHOLD = 30_000 + 25_000 + 30_000;
const candidate = { id: CandidateIdSchema.parse("candidate-1"), tier: "tier-1" as const };
const evidence = {
	requests: {
		proxiedRequestLimit: 40,
		continued: 1,
		continuedProxied: 0,
		continuedDirect: 1,
		continuedNavigations: 1,
		abortedByBudget: 0,
		abortedByType: 0,
		abortedBy: { type: 0, address: 0, budget: 0 },
		continuedByResourceType: { document: 1 },
	},
	resourceHosts: { initialSite: "example-news.test", finalSite: "example-news.test", buckets: [], overflowedRequests: 0 },
	botChecks: { met: 1, pressed: 1 },
};
const refused = { kind: "blocked", httpStatus: 403, ...evidence } as const;
const rendered: RenderOutcome = { kind: "rendered", html: "<p>Body</p>", finalUrl: URL, httpStatus: 200, ...evidence };
const refusedEverywhere = {
	kind: "unrendered",
	direct: refused,
	residential: { kind: "skipped", reason: "block-evidence" },
	webUnlockerFetch: { kind: "no-body", outcome: "blocked" },
	webUnlockerRender: { ...refused, httpStatus: 502 },
} as const;
const refusedResidentiallyToo = { ...refusedEverywhere, residential: refused } as const;
const waitingForAReader = {
	...refusedEverywhere,
	webUnlockerFetch: { kind: "skipped", reason: "deferred" },
	webUnlockerRender: { kind: "skipped", reason: "deferred" },
} as const;
const waitingForAResidentialRender = { kind: "deferred", awaiting: "render-residential-per-gb", direct: refused } as const;

function inChrome(script: { render?: RenderOutcome; commit?: RenderCommit; remaining?: number }) {
	const steps: string[] = [];
	const notExpected = (step: string) => () => assert.fail(`the ${step} was not expected to run`);
	const run = (ladder: RenderLadderResult) =>
		renderInChromeWhenUnopened(ladder, {
			url: URL,
			unsupportedReason: "javascript-required",
			renderPage: async ({ url, egress, navigationTimeoutMilliseconds }) => {
				assert.equal(url, URL);
				steps.push(`render ${egress.kind} ${navigationTimeoutMilliseconds}`);
				assert(script.render, "Chrome was not expected to run");
				return script.render;
			},
			commitRender: async ({ renderedThrough }, escalation) => {
				steps.push(`commit ${renderedThrough} ${escalation}`);
				assert(script.commit, "nothing was expected to be committed");
				return script.commit;
			},
			residentialEgress: notExpected("residential egress"),
			webUnlockerEgress: notExpected("web unlocker"),
			fetchThroughWebUnlocker: notExpected("web unlocker fetch"),
			settleLeg: notExpected("settling of a paid leg"),
			releaseLeg: notExpected("release of a paid leg"),
			remainingMilliseconds: () => script.remaining ?? CHROME_THRESHOLD,
		});
	return { run, steps };
}

describe("renderInChromeWhenUnopened", () => {
	it.each([
		{ left: "refused by every leg", ladder: refusedEverywhere, residentialSkipped: true },
		{ left: "refused by every leg, the residential one included", ladder: refusedResidentiallyToo, residentialSkipped: false },
		{ left: "waiting for a reader to open it", ladder: waitingForAReader, residentialSkipped: true },
		{ left: "waiting for a residential render", ladder: waitingForAResidentialRender, residentialSkipped: true },
	])("commits the page Chrome read from our own address when it was left $left", async ({ ladder, residentialSkipped }) => {
		const { run, steps } = inChrome({ render: rendered, commit: { kind: "committed", candidate } });

		assert.deepEqual(await run(ladder), { kind: "settled", settledThrough: "direct-chrome", residentialSkipped });
		assert.deepEqual(steps, ["render direct 30000", "commit direct-egress available"]);
	});

	it.each([
		{ ended: "was refused", render: refused, commit: undefined, chrome: refused },
		{
			ended: "read no article",
			render: rendered,
			commit: { kind: "unreadable" as const, detail: "no readable content" },
			chrome: { kind: "failed" as const, detail: "no readable content", httpStatus: 200, ...evidence },
		},
	])("leaves the ladder as it ended and reports Chrome beside it when Chrome $ended", async ({ render, commit, chrome }) => {
		for (const ladder of [refusedEverywhere, waitingForAResidentialRender]) {
			const { run } = inChrome({ render, commit });

			assert.deepEqual(await run(ladder), { ...ladder, chrome });
		}
	});

	it("does not open Chrome when its render would not finish in the time left", async () => {
		const { run, steps } = inChrome({ remaining: CHROME_THRESHOLD - 1 });

		assert.deepEqual(await run(refusedEverywhere), { ...refusedEverywhere, chrome: { kind: "skipped", reason: "time-exhausted" } });
		assert.deepEqual(steps, []);
	});

	it.each<RenderLadderResult>([
		{ kind: "settled", settledThrough: "web-unlocker-fetch", residentialSkipped: true },
		{ kind: "recorded", leg: "render-web-unlocker-fetch", outcome: "recorded-candidate" },
		{ kind: "in-flight", leg: "render-web-unlocker-fetch" },
		{ kind: "budget-exhausted", gate: "web-unlocker-fetch", direct: refused },
	])("never opens Chrome for a ladder that ended $kind", async (ladder) => {
		const { run, steps } = inChrome({});

		assert.equal(await run(ladder), ladder);
		assert.deepEqual(steps, []);
	});
});
