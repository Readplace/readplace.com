import { CandidateIdSchema, SaveAttemptIdSchema, ALL_COVERAGE_RULES_OFF } from "@packages/domain/article";
import type { Article } from "@packages/domain/article-aggregate";
import { noopLogger } from "@packages/logger";
import { initRunMeteredLeg } from "../metered-leg/run-metered-leg";
import { initInMemoryMeteredLegLedger } from "@packages/test-fixtures/providers/metered-leg-ledger";
import { initJudgeUnderLedger } from "./judge-under-ledger";
import { candidateProvenance, type TierSource, type VerifiedTierSource } from "@packages/tier-source";
import { type SelectionMode, initLogContentSelection, initPrepareContentSelection } from "./prepare-content-selection";
import type { SelectMostCompleteContent } from "./select-content";
import { computeCanonicalContentHash } from "../generate-summary/compute-canonical-content-hash";

const URL = "https://example.com/resource";
const ARCHIVE = "https://archive.ph/abc12";
const NOW = "2026-10-22T00:00:00.000Z";
const ATTEMPT = SaveAttemptIdSchema.parse("current-attempt");
const EARLIER = SaveAttemptIdSchema.parse("earlier-attempt");
const METADATA = { title: "Resource", siteName: "example.com", excerpt: "", wordCount: 0, estimatedReadTime: 1 };

const RESOURCE_BODIES = {
	image: '<img src="https://cdn.example/resource.png">',
	"plain-text": "<pre>One short line.</pre>",
	feed: '<div data-feed-links="true">\n<ol>\n<li><a href="https://example.com/1">One</a></li>\n<li><a href="https://example.com/2">Two</a></li>\n<li><a href="https://example.com/3">Three</a></li>\n</ol>\n</div>',
};

function resource(kind: keyof typeof RESOURCE_BODIES, id: string = kind): VerifiedTierSource {
	const html = RESOURCE_BODIES[kind];
	return {
		tier: "tier-1", html,
		metadata: { ...candidateProvenance({
			metadata: { ...METADATA, wordCount: kind === "image" ? 0 : 3, directResourceKind: kind },
			html, evaluationHtml: html, attemptId: ATTEMPT, originalUrl: URL, sourceUrl: URL,
			kind: "live", fetchedAt: NOW, httpStatus: 200,
		}), id: CandidateIdSchema.parse(id) },
	};
}

function article(overrides: Partial<Article> = {}): Article {
	return {
		url: URL, metadata: METADATA, freshness: { contentFetchedAt: NOW }, estimatedReadTime: 1,
		crawl: { kind: "ready" }, summary: { kind: "ready", summary: "Existing summary" }, summaryAutoHeal: { attempts: 0 },
		...overrides,
	};
}

function setup(sources: TierSource[], overrides: Partial<Parameters<typeof initPrepareContentSelection>[0]> = {}) {
	const judge = jest.fn<ReturnType<SelectMostCompleteContent>, Parameters<SelectMostCompleteContent>>()
		.mockImplementation(async ({ candidates }) => ({
			kind: "none", reason: "No prose article",
			readability: candidates.map((candidate) => ({ candidateId: candidate.id, readable: false })),
			audit: { judgedCandidates: [], promptHash: "prompt", responseStatus: "completed" },
		}));
	const prepare = initPrepareContentSelection({
		coverageRuleModes: ALL_COVERAGE_RULES_OFF,
		readServedBody: async () => undefined,
		loadArticle: async () => article(), readCanonicalContent: async () => undefined,
		listAvailableTierSources: async () => sources, judge: initJudgeUnderLedger({ selectMostCompleteContent: judge, runMeteredLeg: initRunMeteredLeg({ ...initInMemoryMeteredLegLedger({ isMeteredLegsDeferred: () => false, now: () => new Date(NOW) }), logger: noopLogger, now: () => new Date(NOW) }), claimTtlMs: 60_000, heldClaim: "wait-for-holder" }),
		resolveOriginalUrl: async () => URL, verifyWrapperSource: async () => ({ originalUrl: URL, sourceUrl: ARCHIVE }),
		...overrides,
	});
	return { prepare: (candidates?: Parameters<typeof prepare>[0]["candidates"], mode: SelectionMode = "save") => prepare({ url: URL, saveAttemptId: ATTEMPT, claimId: "message-1", mode, candidates }), judge };
}

describe("verified direct resource selection", () => {
	it.each(["image", "plain-text", "feed"] satisfies Array<keyof typeof RESOURCE_BODIES>)("serves a fetched %s resource without asking the prose judge", async (kind) => {
		const source = resource(kind);
		const { prepare, judge } = setup([source]);

		const result = await prepare([{ id: source.metadata.id, tier: source.tier }]);

		expect(judge).toHaveBeenCalledTimes(0);
		expect(result).toMatchObject({ outcome: "selected", selectionRule: "direct-resource", audit: undefined, ownCaptureFailed: false });
		expect(result.selected).toEqual(source);
		expect(result.readableIds).toEqual(new Set([source.metadata.id]));
	});

	const capturedRows: Array<{ row: string; crawl: Article["crawl"]; committed: boolean }> = [
		{ row: "ready", crawl: { kind: "ready" }, committed: true },
		{ row: "unsupported", crawl: { kind: "unsupported", reason: { kind: "non-html-content", contentType: "application/rss+xml" } }, committed: false },
	];
	it.each(
		capturedRows.flatMap((stored) =>
			[EARLIER, ATTEMPT].flatMap((attemptId) => (["save", "refresh"] as const).map((mode) => ({ ...stored, attemptId, mode }))),
		),
	)("prefers a fetched feed over a page a phone captured in $attemptId, on a $row row, on a $mode", async ({ crawl, committed, attemptId, mode }) => {
		const html = "<p>A drawing of the feed's raw XML</p>";
		const capture: VerifiedTierSource = {
			tier: "tier-0", html,
			metadata: { ...candidateProvenance({
				metadata: { ...METADATA, wordCount: 7 }, html, evaluationHtml: html, attemptId, originalUrl: URL, sourceUrl: URL,
				kind: "extension", captureTrigger: "manual", fetchedAt: NOW,
			}), id: CandidateIdSchema.parse("capture") },
		};
		const feed = resource("feed");
		const { prepare, judge } = setup([capture, feed], {
			loadArticle: async () => article(committed
				? { crawl, contentSelection: { candidateId: capture.metadata.id, tier: capture.tier }, freshness: { contentFetchedAt: NOW, canonicalContentHash: computeCanonicalContentHash(html) } }
				: { crawl, freshness: { contentFetchedAt: NOW } }),
		});

		const result = await prepare([{ id: feed.metadata.id, tier: feed.tier }], mode);

		expect(judge).toHaveBeenCalledTimes(0);
		expect(result).toMatchObject({ outcome: "selected", selectionRule: "direct-resource" });
		expect(result.selected).toEqual(feed);
	});

	it("uses the current attempt's resource despite historical candidates and rejected provenance", async () => {
		const old = resource("plain-text", "historical");
		old.metadata.attemptId = EARLIER;
		old.metadata.directResourceKind = undefined;
		const invalid = resource("image", "rejected");
		invalid.metadata.contentHash = "wrong-hash";
		const fresh = resource("image", "fresh");
		const { prepare, judge } = setup([old, invalid, fresh]);

		const result = await prepare([{ id: fresh.metadata.id, tier: fresh.tier }]);

		expect(judge).toHaveBeenCalledTimes(0);
		expect(result.selected?.metadata.id).toBe(fresh.metadata.id);
		expect(result.sources.map((source) => source.metadata.id)).toEqual([old.metadata.id, fresh.metadata.id]);
		expect(result.readableIds).toEqual(new Set([fresh.metadata.id]));
	});

	it("selects a current resource over a different committed canonical during recrawl", async () => {
		const canonical = resource("plain-text", "canonical");
		canonical.metadata.attemptId = EARLIER;
		const fresh = resource("image", "fresh");
		const { prepare, judge } = setup([canonical, fresh], {
			loadArticle: async () => article({
				contentSelection: { candidateId: canonical.metadata.id, tier: canonical.tier },
				freshness: { contentFetchedAt: NOW, canonicalContentHash: computeCanonicalContentHash(canonical.html) },
			}),
		});

		const result = await prepare([{ id: fresh.metadata.id, tier: fresh.tier }], "recrawl");

		expect(judge).toHaveBeenCalledTimes(0);
		expect(result).toMatchObject({ outcome: "selected", selectionRule: "direct-resource" });
		expect(result.selected?.metadata.id).toBe(fresh.metadata.id);
	});

	it("retains a current resource already committed by the same attempt", async () => {
		const canonical = resource("image", "canonical");
		const fresh = resource("image", "fresh");
		const { prepare, judge } = setup([canonical, fresh], {
			loadArticle: async () => article({ contentSelection: { candidateId: canonical.metadata.id, tier: canonical.tier }, freshness: { contentFetchedAt: NOW, canonicalContentHash: computeCanonicalContentHash(canonical.html) } }),
		});

		const result = await prepare([{ id: fresh.metadata.id, tier: fresh.tier }]);

		expect(judge).toHaveBeenCalledTimes(0);
		expect(result).toMatchObject({ outcome: "retained", selectionRule: "direct-resource" });
		expect(result.selected?.metadata.id).toBe(canonical.metadata.id);
		expect(result.readableIds).toEqual(new Set([canonical.metadata.id, fresh.metadata.id]));
	});

	it("uses the existing fresh-candidate tie preference among eligible resources", async () => {
		const first = resource("image", "first");
		const fresh = resource("image", "fresh");
		const { prepare, judge } = setup([first, fresh]);

		const result = await prepare([{ id: fresh.metadata.id, tier: fresh.tier }]);

		expect(judge).toHaveBeenCalledTimes(0);
		expect(result.selected?.metadata.id).toBe(fresh.metadata.id);
		expect(result.readableIds).toEqual(new Set([first.metadata.id, fresh.metadata.id]));
	});

	it("preserves first-capture precedence for a tapped browser capture carrying resource metadata", async () => {
		const capture = resource("image", "capture");
		capture.tier = "tier-0";
		capture.metadata.kind = "extension";
		capture.metadata.captureTrigger = "manual";
		const { prepare, judge } = setup([capture]);

		const result = await prepare([{ id: capture.metadata.id, tier: capture.tier }]);

		expect(judge).toHaveBeenCalledTimes(0);
		expect(result).toMatchObject({ outcome: "selected", selectionRule: "first-capture" });
		expect(result.selected?.metadata.id).toBe(capture.metadata.id);
	});

	const ineligible: Array<{ name: string; change: (source: VerifiedTierSource) => void; verified: boolean }> = [
		{ name: "a historical resource", change: (source) => { source.metadata.attemptId = EARLIER; }, verified: true },
		{ name: "a resource without fetched resource evidence", change: (source) => { source.metadata.directResourceKind = undefined; }, verified: true },
		{ name: "an automatic capture", change: (source) => { source.tier = "tier-0"; source.metadata.kind = "extension"; source.metadata.captureTrigger = "automatic"; }, verified: true },
		{ name: "a wrapper candidate", change: (source) => { source.tier = "tier-2"; source.metadata.kind = "wrapper"; source.metadata.sourceUrl = ARCHIVE; }, verified: true },
		{ name: "a live candidate fetched on a wrapper host", change: (source) => { source.metadata.sourceUrl = ARCHIVE; }, verified: true },
		{ name: "an extension kind in the live tier", change: (source) => { source.metadata.kind = "extension"; }, verified: false },
		{ name: "a live kind in the extension tier", change: (source) => { source.tier = "tier-0"; }, verified: false },
		{ name: "a different original identity", change: (source) => { source.metadata.originalUrl = "https://other.example/resource"; }, verified: false },
		{ name: "an invalid content hash", change: (source) => { source.metadata.contentHash = "invalid"; }, verified: false },
		{ name: "a blank materialized body", change: (source) => { source.evaluationHtml = source.html; source.html = " "; }, verified: true },
		{ name: "a body without words or media", change: (source) => { source.evaluationHtml = source.html; source.html = "<div></div>"; }, verified: true },
	];
	it.each(ineligible)("keeps $name on the existing judge path", async ({ change, verified }) => {
		const source = resource("image");
		change(source);
		const { prepare, judge } = setup([source]);

		const result = await prepare([{ id: source.metadata.id, tier: source.tier }]);

		expect(judge).toHaveBeenCalledTimes(verified ? 1 : 0);
		expect(result).toMatchObject({ outcome: "no-readable", selectionRule: "judge", selected: undefined });
		expect(result.readableIds).toEqual(new Set());
	});

	it("fails a lone resource that answered an HTTP error by its status, off the direct-resource path and without the judge", async () => {
		const source = resource("image");
		source.metadata.httpStatus = 404;
		const { prepare, judge } = setup([source]);

		const result = await prepare([{ id: source.metadata.id, tier: source.tier }]);

		expect(judge).toHaveBeenCalledTimes(0);
		expect(result).toMatchObject({ outcome: "no-readable", selectionRule: "lone-error-status", selected: undefined });
		expect(result.readableIds).toEqual(new Set());
	});

	it("does not trust resource evidence on a manifest missing provenance", async () => {
		const source: TierSource = { tier: "tier-1", html: '<img src="https://example.com/resource.png">', metadata: { ...METADATA, directResourceKind: "image" } };
		const { prepare, judge } = setup([source]);

		const result = await prepare();

		expect(judge).toHaveBeenCalledTimes(0);
		expect(result).toMatchObject({ sources: [], selected: undefined, outcome: "no-readable", selectionRule: "judge" });
	});

	it("continues judging a valid historical manifest that has no resource evidence", async () => {
		const source = resource("plain-text");
		source.metadata.directResourceKind = undefined;
		const { prepare, judge } = setup([source]);

		const result = await prepare();

		expect(judge).toHaveBeenCalledTimes(1);
		expect(result.sources).toEqual([source]);
		expect(result).toMatchObject({ outcome: "no-readable", selectionRule: "judge" });
	});

	it("logs accepted resource candidates and their deterministic selection rule", async () => {
		const resourceSource = resource("image");
		const old = resource("plain-text", "old");
		old.metadata.attemptId = EARLIER;
		const { prepare } = setup([old, resourceSource]);
		const info = jest.fn();

		initLogContentSelection({ logger: { ...noopLogger, info } })({ saveAttemptId: ATTEMPT, selection: await prepare() });

		expect(info).toHaveBeenCalledWith(expect.stringContaining('"selectedCandidateId":"image","outcome":"selected","selectionRule":"direct-resource"'));
		expect(info).toHaveBeenCalledWith(expect.stringContaining('"httpStatus":200,"readable":true,"fresh":true'));
		expect(info).toHaveBeenCalledWith(expect.stringContaining('"httpStatus":200,"readable":false,"fresh":false'));
	});
});
