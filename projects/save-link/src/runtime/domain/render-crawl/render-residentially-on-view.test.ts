import assert from "node:assert/strict";
import { CandidateIdSchema } from "@packages/domain/article";
import { type PaidLegPermit, PaidLegPermitSchema } from "@packages/provider-contracts/metered-leg-ledger";
import type { ChromeLadderResult } from "./render-in-chrome-when-unopened";
import type { RenderCommit, RenderLegClaim } from "./render-ladder";
import type { RenderOutcome, ResidentialEgress } from "./render-page.types";
import { renderResidentiallyOnView } from "./render-residentially-on-view";

const URL = "https://example-news.test/story";
const ON_VIEW_THRESHOLD = 60_000 + 25_000 + 30_000;
const permit = PaidLegPermitSchema.parse({ leg: "render-residential-on-view", claimId: "msg-1", inputHash: "hash" });
const candidate = { id: CandidateIdSchema.parse("candidate-1"), tier: "tier-1" as const };
const residentialEgress: ResidentialEgress = {
	kind: "residential",
	proxy: { server: "http://residential.example.test:22225", username: "zone-user-session-1", password: "zone-secret" },
};
const evidence = {
	requests: {
		proxiedRequestLimit: 40,
		continued: 1,
		continuedProxied: 1,
		continuedDirect: 0,
		continuedNavigations: 1,
		abortedByBudget: 0,
		abortedByType: 0,
		abortedBy: { type: 0, address: 0, budget: 0 },
		continuedByResourceType: { document: 1 },
	},
	resourceHosts: { initialSite: "example-news.test", finalSite: "example-news.test", buckets: [], overflowedRequests: 0 },
	botChecks: { met: 1, pressed: 0 },
};
const refusedDirectly = { kind: "blocked", httpStatus: 403, ...evidence } as const;
const refusedEverywhere = {
	kind: "unrendered",
	direct: refusedDirectly,
	residential: { kind: "skipped", reason: "block-evidence" },
	webUnlockerFetch: { kind: "no-body", outcome: "blocked" },
	webUnlockerRender: { kind: "blocked", httpStatus: 502, ...evidence },
	chrome: refusedDirectly,
} as const;

function onView(script: { claim: RenderLegClaim; render?: RenderOutcome; commit?: RenderCommit; remaining?: number }) {
	const steps: string[] = [];
	const notExpected = (step: string) => async () => assert.fail(`the ${step} was not expected to run`);
	const heldBy = (held: PaidLegPermit) => assert.deepEqual(held, permit);
	const run = (ladder: ChromeLadderResult) =>
		renderResidentiallyOnView(ladder, {
			url: URL,
			unsupportedReason: "blocked",
			claimOnViewLeg: async () => {
				steps.push("claim");
				return script.claim;
			},
			renderPage: async ({ url, egress, navigationTimeoutMilliseconds }) => {
				assert.equal(url, URL);
				steps.push(`render ${egress.kind} ${navigationTimeoutMilliseconds}`);
				assert(script.render, "the residential render was not expected to run");
				return script.render;
			},
			residentialEgress: (held) => {
				heldBy(held);
				return residentialEgress;
			},
			commitRender: async ({ renderedThrough }, escalation) => {
				steps.push(`commit ${renderedThrough} ${escalation}`);
				assert(script.commit, "the residential commit was not expected to run");
				return script.commit;
			},
			settleLeg: async ({ permit: held, candidate: settled }) => {
				heldBy(held);
				steps.push(`settle ${settled.id}`);
			},
			releaseLeg: async (held) => {
				heldBy(held);
				steps.push("release");
			},
			webUnlockerEgress: () => assert.fail("the web unlocker was not expected to run"),
			fetchThroughWebUnlocker: notExpected("web unlocker fetch"),
			remainingMilliseconds: () => script.remaining ?? ON_VIEW_THRESHOLD,
		});
	return { run, steps };
}

const granted: RenderLegClaim = { kind: "granted", permit };
const rendered: RenderOutcome = { kind: "rendered", html: "<p>Body</p>", finalUrl: URL, httpStatus: 200, ...evidence };

describe("renderResidentiallyOnView", () => {
	it("commits the page the residential render read once every other leg was refused", async () => {
		const { run, steps } = onView({ claim: granted, render: rendered, commit: { kind: "committed", candidate } });

		assert.deepEqual(await run(refusedEverywhere), { kind: "settled", settledThrough: "residential-on-view", residentialSkipped: true });
		assert.deepEqual(steps, ["claim", "render residential 60000", "commit residential-per-gb available", "settle candidate-1"]);
	});

	it.each([
		{ ended: "refused", render: refusedDirectly, commit: undefined, report: refusedDirectly },
		{
			ended: "unreadable",
			render: rendered,
			commit: { kind: "unreadable" as const, detail: "no readable content" },
			report: { kind: "failed" as const, detail: "no readable content", httpStatus: 200, ...evidence },
		},
	])("releases the claim and reports the leg when its render ends $ended", async ({ render, commit, report }) => {
		const { run, steps } = onView({ claim: granted, render, commit });

		assert.deepEqual(await run(refusedEverywhere), { ...refusedEverywhere, residentialOnView: report });
		assert.equal(steps.at(-1), "release");
	});

	it("spends nothing when no reader's opening started the crawl", async () => {
		const { run, steps } = onView({ claim: { kind: "deferred" } });

		assert.deepEqual(await run(refusedEverywhere), { ...refusedEverywhere, residentialOnView: { kind: "skipped", reason: "deferred" } });
		assert.deepEqual(steps, ["claim"]);
	});

	it.each([
		{ claim: { kind: "settled" as const, outcome: "recorded-candidate" }, result: { kind: "recorded", leg: "render-residential-on-view", outcome: "recorded-candidate" } },
		{ claim: { kind: "in-flight" as const }, result: { kind: "in-flight", leg: "render-residential-on-view" } },
		{ claim: { kind: "budget-exhausted" as const }, result: { kind: "budget-exhausted", gate: "residential-on-view", direct: refusedDirectly } },
	])("stops at a claim that answers $claim.kind", async ({ claim, result }) => {
		const { run, steps } = onView({ claim });

		assert.deepEqual(await run(refusedEverywhere), result);
		assert.deepEqual(steps, ["claim"]);
	});

	it("claims nothing when its render would not finish in the time left", async () => {
		const { run, steps } = onView({ claim: granted, remaining: ON_VIEW_THRESHOLD - 1 });

		assert.deepEqual(await run(refusedEverywhere), { ...refusedEverywhere, residentialOnView: { kind: "skipped", reason: "time-exhausted" } });
		assert.deepEqual(steps, []);
	});

	it.each([
		{ residential: refusedDirectly, reason: "already-tried" },
		{ residential: { kind: "skipped" as const, reason: "direct-only" as const }, reason: "direct-only" },
	])("claims nothing when the ladder's own residential leg leaves nothing to add: $reason", async ({ residential, reason }) => {
		const { run, steps } = onView({ claim: granted });

		assert.deepEqual(await run({ ...refusedEverywhere, residential }), { ...refusedEverywhere, residential, residentialOnView: { kind: "skipped", reason } });
		assert.deepEqual(steps, []);
	});

	it("passes a ladder that ended elsewhere through untouched", async () => {
		const { run, steps } = onView({ claim: granted });
		const settled: ChromeLadderResult = { kind: "settled", settledThrough: "web-unlocker-fetch", residentialSkipped: true };

		assert.equal(await run(settled), settled);
		assert.deepEqual(steps, []);
	});
});
