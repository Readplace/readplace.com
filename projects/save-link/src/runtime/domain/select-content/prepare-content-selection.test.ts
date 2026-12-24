import { createHash } from "node:crypto";
import { SaveAttemptIdSchema, CandidateIdSchema, ALL_COVERAGE_RULES_OFF, type CoverageAssessment, type CoverageRuleModes } from "@packages/domain/article";
import { initSelectMostCompleteContent, type ContentDecision, type SelectMostCompleteContent } from "./select-content";
import { noopLogger } from "@packages/logger";
import { initRunMeteredLeg } from "../metered-leg/run-metered-leg";
import { initInMemoryMeteredLegLedger } from "@packages/test-fixtures/providers/metered-leg-ledger";
import { initJudgeUnderLedger } from "./judge-under-ledger";
import type { Article } from "@packages/domain/article-aggregate";
import { candidateProvenance, type TierSource, type VerifiedTierSource } from "@packages/tier-source";
import { labelForIndex } from "./select-content-prompt";
import { type SelectionMode, initLogContentSelection, initPrepareContentSelection } from "./prepare-content-selection";
import { OWN_CAPTURE_FAILED_METRIC } from "./comparison-log";
import { computeCanonicalContentHash } from "../generate-summary/compute-canonical-content-hash";

const cid = (id: string) => CandidateIdSchema.parse(id);

const URL = "https://example.com/article";
const ARCHIVE = "https://archive.ph/abc12";
const NOW = "2026-10-05T00:00:00.000Z";
const FRESH = SaveAttemptIdSchema.parse("fresh");
const baseMetadata = { title: "Article", siteName: "example.com", excerpt: "Article excerpt", wordCount: 100, estimatedReadTime: 1 };

function source(tier: TierSource["tier"], id: string, overrides: Partial<VerifiedTierSource> = {}): VerifiedTierSource {
	const html = overrides.html ?? "<p>Complete article</p>";
	return {
		tier, html,
		metadata: { ...candidateProvenance({
			metadata: baseMetadata, html, evaluationHtml: overrides.evaluationHtml ?? html, attemptId: FRESH,
			originalUrl: URL, sourceUrl: tier === "tier-2" ? ARCHIVE : URL,
			kind: tier === "tier-2" ? "wrapper" : tier === "tier-0" ? "extension" : "live", fetchedAt: NOW,
		}), id: cid(id) },
		...overrides,
	};
}

function notFoundLive(): VerifiedTierSource {
	const live = source("tier-1", "not-found", { html: "<p>Page not found</p>" });
	live.metadata.httpStatus = 404;
	return live;
}

function blankCapture(): VerifiedTierSource {
	const capture = source("tier-0", "blank", { html: "", evaluationHtml: "<html><body><p>Raw page the parser could not read</p></body></html>" });
	capture.metadata.wordCount = 0;
	return capture;
}

function earlierCapture(): VerifiedTierSource {
	const capture = source("tier-0", "earlier-capture");
	capture.metadata.attemptId = SaveAttemptIdSchema.parse("earlier");
	return capture;
}

function wrapperHostCapture(): VerifiedTierSource {
	const capture = source("tier-0", "archive-capture");
	capture.metadata.sourceUrl = ARCHIVE;
	return capture;
}

function automaticCapture(): VerifiedTierSource {
	const capture = source("tier-0", "automatic-capture");
	capture.metadata.captureTrigger = "automatic";
	return capture;
}

function withWordCount(candidate: VerifiedTierSource, wordCount: number): VerifiedTierSource {
	candidate.metadata.wordCount = wordCount;
	return candidate;
}

function archiveLinkCapture(): VerifiedTierSource {
	const capture = source("tier-0", "archive-link-capture");
	capture.metadata.originalUrl = ARCHIVE;
	capture.metadata.sourceUrl = ARCHIVE;
	return capture;
}

function article(overrides: Partial<Article> = {}): Article {
	return {
		url: URL, metadata: baseMetadata, freshness: { contentFetchedAt: NOW }, estimatedReadTime: 1,
		crawl: { kind: "ready" }, summary: { kind: "ready", summary: "Existing summary" }, summaryAutoHeal: { attempts: 0 }, ...overrides,
	};
}

function judgeReply(decision: ContentDecision, candidates: Parameters<SelectMostCompleteContent>[0]["candidates"]): string {
	const label = (id: string) => labelForIndex(candidates.findIndex((candidate) => candidate.id === id));
	const answer = decision.kind === "winner" ? { kind: decision.kind, candidate: label(decision.candidateId), reason: decision.reason }
		: decision.kind === "tie" ? { kind: decision.kind, candidates: decision.candidateIds.map(label), reason: decision.reason }
		: decision;
	return JSON.stringify({ ...answer, readability: candidates.map((candidate) => ({ candidate: label(candidate.id), readable: decision.kind === "winner" ? candidate.id === decision.candidateId : decision.kind === "tie" && decision.candidateIds.includes(candidate.id) })) });
}
type Dependencies = Omit<Parameters<typeof initPrepareContentSelection>[0], "judge"> & {
	selectMostCompleteContent: (params: Parameters<SelectMostCompleteContent>[0]) => Promise<ContentDecision>;
};
function setup(overrides: Partial<Dependencies> = {}) {
	const deps: Dependencies = {
		coverageRuleModes: ALL_COVERAGE_RULES_OFF,
		readServedBody: async () => undefined,
		readCanonicalContent: async () => undefined, loadArticle: async () => article(), listAvailableTierSources: async () => [],
		selectMostCompleteContent: async () => ({ kind: "none", reason: "No readable article" }),
		resolveOriginalUrl: async () => URL, verifyWrapperSource: async () => ({ originalUrl: URL, sourceUrl: ARCHIVE }),
		...overrides,
	};
	const selectMostCompleteContent: SelectMostCompleteContent = async (params) => {
		const decision = await deps.selectMostCompleteContent(params);
		return initSelectMostCompleteContent({ createChatCompletion: async () => ({ choices: [{ message: { content: judgeReply(decision, params.candidates) } }] }), logger: noopLogger, deepseekCallFailedLog: noopLogger }).selectMostCompleteContent(params);
	};
	const judge = initJudgeUnderLedger({ selectMostCompleteContent, runMeteredLeg: initRunMeteredLeg({ ...initInMemoryMeteredLegLedger({ isMeteredLegsDeferred: () => false, now: () => new Date(NOW) }), logger: noopLogger, now: () => new Date(NOW) }), claimTtlMs: 60_000, heldClaim: "wait-for-holder" });
	const prepare = initPrepareContentSelection({ ...deps, judge });
	return { prepare: (params: Omit<Parameters<typeof prepare>[0], "saveAttemptId" | "claimId" | "mode"> & { mode?: SelectionMode }) => prepare({ mode: "save", ...params, saveAttemptId: FRESH, claimId: "message-1" }), deps };
}

describe("initPrepareContentSelection", () => {
	it("judges the live body and actual wrapper CAPTCHA together before choosing the live article", async () => {
		const live = source("tier-1", "live");
		const wrapper = source("tier-2", "challenge", { html: "", evaluationHtml: "<html>Verify you are human</html>" });
		wrapper.metadata.wordCount = 0;
		wrapper.metadata.httpStatus = 403;
		const select = jest.fn<ReturnType<Dependencies["selectMostCompleteContent"]>, Parameters<Dependencies["selectMostCompleteContent"]>>()
			.mockResolvedValue({ kind: "winner", candidateId: cid("live"), reason: "Challenge is unreadable" });
		const verify = jest.fn<ReturnType<Dependencies["verifyWrapperSource"]>, Parameters<Dependencies["verifyWrapperSource"]>>()
			.mockResolvedValue({ originalUrl: URL, sourceUrl: ARCHIVE });
		const { prepare } = setup({ listAvailableTierSources: async () => [live, wrapper], selectMostCompleteContent: select, verifyWrapperSource: verify });

		const result = await prepare({ url: URL, candidates: [{ tier: "tier-1", id: cid("live") }, { tier: "tier-2", id: cid("challenge") }] });

		expect(select).toHaveBeenCalledWith({ url: URL, candidates: [
			{ id: cid("live"), tier: "tier-1", title: "Article", wordCount: 100, html: live.html, httpStatus: undefined },
			{ id: cid("challenge"), tier: "tier-2", title: "Article", wordCount: 0, html: wrapper.evaluationHtml, httpStatus: 403 },
		] });
		expect(verify).toHaveBeenCalledWith({ articleUrl: URL, sourceUrl: ARCHIVE, claimedOriginalUrl: URL });
		expect(result.selected?.metadata.id).toBe("live");
		expect(result.outcome).toBe("selected");
		expect(result.readableIds).toEqual(new Set(["live"]));
	});

	it("does not promote a solitary unreadable wrapper when the AI returns none", async () => {
		const wrapper = source("tier-2", "challenge", { html: "<p>CAPTCHA challenge</p>" });
		const select = jest.fn<ReturnType<Dependencies["selectMostCompleteContent"]>, Parameters<Dependencies["selectMostCompleteContent"]>>()
			.mockResolvedValue({ kind: "none", reason: "CAPTCHA" });
		const { prepare } = setup({ listAvailableTierSources: async () => [wrapper], selectMostCompleteContent: select });
		const result = await prepare({ url: URL });
		expect(select).toHaveBeenCalledTimes(1);
		expect(result).toMatchObject({ selected: undefined, outcome: "no-readable" });
	});

	it("accepts the same original across the declared Twitter and X host aliases", async () => {
		const live = source("tier-1", "live");
		live.metadata.originalUrl = "https://twitter.com/reader/status/1";
		live.metadata.sourceUrl = "https://twitter.com/reader/status/1";
		const { prepare } = setup({ resolveOriginalUrl: async () => "https://x.com/reader/status/1", listAvailableTierSources: async () => [live], selectMostCompleteContent: async () => ({ kind: "winner", candidateId: cid("live"), reason: "Article" }) });
		expect((await prepare({ url: URL })).selected?.metadata.id).toBe("live");
	});

	it("judges the reader's own capture against a live crawl that was redirected to a login wall", async () => {
		const capture = source("tier-0", "capture");
		capture.metadata.attemptId = SaveAttemptIdSchema.parse("earlier");
		const loginWall = source("tier-1", "login-wall", { html: "<p>Sign in to keep reading</p>" });
		loginWall.metadata.sourceUrl = "https://login.example/wall";
		const select = jest.fn<ReturnType<Dependencies["selectMostCompleteContent"]>, Parameters<Dependencies["selectMostCompleteContent"]>>()
			.mockResolvedValue({ kind: "winner", candidateId: cid("capture"), reason: "The capture is the article" });
		const { prepare } = setup({
			loadArticle: async () => article({ contentSelection: { revision: 1, tier: "tier-0", candidateId: cid("capture") } }),
			listAvailableTierSources: async () => [capture, loginWall],
			selectMostCompleteContent: select,
		});

		const result = await prepare({ url: URL, candidates: [{ tier: "tier-1", id: cid("login-wall") }] });

		expect(select.mock.calls[0]?.[0].candidates.map((candidate) => candidate.id)).toEqual([cid("capture"), cid("login-wall")]);
		expect(result.selected?.metadata.id).toBe("capture");
		expect(result.outcome).toBe("retained");
	});

	it("serves the reader's capture as an article's first content without consulting the judge", async () => {
		const capture = source("tier-0", "capture");
		const select = jest.fn<ReturnType<Dependencies["selectMostCompleteContent"]>, Parameters<Dependencies["selectMostCompleteContent"]>>();
		const { prepare } = setup({ listAvailableTierSources: async () => [capture], selectMostCompleteContent: select });

		const result = await prepare({ url: URL, candidates: [{ tier: "tier-0", id: cid("capture") }] });

		expect(select).not.toHaveBeenCalled();
		expect(result.selected?.metadata.id).toBe("capture");
		expect(result.outcome).toBe("selected");
		expect(result.reason).toBe("the reader's capture is the article's first content");
		expect(result.selectionRule).toBe("first-capture");
		expect(result.readableIds.has(cid("capture"))).toBe(true);
		expect(result.audit).toBeUndefined();
	});

	it.each([
		{ trigger: "no trigger", captureTrigger: undefined },
		{ trigger: "a manual trigger", captureTrigger: "manual" },
	] as const)("a tapped capture with $trigger keeps first-capture", async ({ captureTrigger }) => {
		const capture = source("tier-0", "capture");
		capture.metadata.captureTrigger = captureTrigger;
		const select = jest.fn<ReturnType<Dependencies["selectMostCompleteContent"]>, Parameters<Dependencies["selectMostCompleteContent"]>>();
		const { prepare } = setup({ listAvailableTierSources: async () => [capture], selectMostCompleteContent: select });

		const result = await prepare({ url: URL, candidates: [{ tier: "tier-0", id: cid("capture") }] });

		expect(select).not.toHaveBeenCalled();
		expect(result).toMatchObject({ outcome: "selected", selectionRule: "first-capture" });
	});

	it("serves a rendered audio transcript as its private item's first content without consulting the judge", async () => {
		const audioUrl = "https://uploads.readplace.invalid/fedcba9876543210fedcba9876543210";
		const html = '<h2>00:00</h2><p><a href="?t=0">00:00</a> Welcome to the show.</p><h2>05:00</h2><p><a href="?t=300">05:00</a> Later on.</p>';
		const transcript: VerifiedTierSource = {
			tier: "tier-0", html,
			metadata: candidateProvenance({
				metadata: { title: "episode-12", siteName: "Audio", excerpt: "Welcome to the show.", wordCount: 6, estimatedReadTime: 7 },
				html, evaluationHtml: html, attemptId: FRESH, originalUrl: audioUrl, sourceUrl: audioUrl, kind: "extension", fetchedAt: NOW,
			}),
		};
		const select = jest.fn<ReturnType<Dependencies["selectMostCompleteContent"]>, Parameters<Dependencies["selectMostCompleteContent"]>>();
		const { prepare } = setup({ listAvailableTierSources: async () => [transcript], resolveOriginalUrl: async () => audioUrl, selectMostCompleteContent: select });

		const result = await prepare({ url: audioUrl, candidates: [{ tier: "tier-0", id: transcript.metadata.id }] });

		expect(select).not.toHaveBeenCalled();
		expect(result).toMatchObject({ outcome: "selected", selectionRule: "first-capture" });
		expect(result.selected?.html).toBe(html);
	});

	it.each([
		{ capture: "tap capture taken on a wrapper host", build: wrapperHostCapture },
		{ capture: "automatic capture of the article's own host under 100 words", build: () => withWordCount(automaticCapture(), 99) },
	])("judges a lone $capture instead of serving it as first content", async ({ build }) => {
		const capture = build();
		const select = jest.fn<ReturnType<Dependencies["selectMostCompleteContent"]>, Parameters<Dependencies["selectMostCompleteContent"]>>()
			.mockResolvedValue({ kind: "winner", candidateId: capture.metadata.id, reason: "The capture is the article" });
		const { prepare } = setup({ listAvailableTierSources: async () => [capture], selectMostCompleteContent: select });

		const result = await prepare({ url: URL, candidates: [{ tier: "tier-0", id: capture.metadata.id }] });

		expect(select).toHaveBeenCalledTimes(1);
		expect(result.selected?.metadata.id).toBe(capture.metadata.id);
		expect(result).toMatchObject({ outcome: "selected", selectionRule: "judge" });
	});

	it("does not serve a blank first capture", async () => {
		const blank = source("tier-0", "blank", { html: " " });
		const select = jest.fn<ReturnType<Dependencies["selectMostCompleteContent"]>, Parameters<Dependencies["selectMostCompleteContent"]>>();
		const { prepare } = setup({ listAvailableTierSources: async () => [blank], selectMostCompleteContent: select });

		const result = await prepare({ url: URL, candidates: [{ tier: "tier-0", id: cid("blank") }] });

		expect(select).not.toHaveBeenCalled();
		expect(result.outcome).toBe("no-readable");
	});

	it("still judges a lone capture once the article holds committed content", async () => {
		const capture = source("tier-0", "capture");
		const select = jest.fn<ReturnType<Dependencies["selectMostCompleteContent"]>, Parameters<Dependencies["selectMostCompleteContent"]>>()
			.mockResolvedValue({ kind: "none", reason: "The capture is a challenge page" });
		const { prepare } = setup({
			loadArticle: async () => article({ contentSelection: { revision: 2, tier: "tier-1", candidateId: cid("gone") }, freshness: { contentFetchedAt: NOW, canonicalContentHash: "committed" } }),
			listAvailableTierSources: async () => [capture],
			selectMostCompleteContent: select,
		});

		const result = await prepare({ url: URL, candidates: [{ tier: "tier-0", id: cid("capture") }] });

		expect(select).toHaveBeenCalledTimes(1);
		expect(result.outcome).toBe("no-readable");
	});

	it("selects the reader's fresh capture over a none verdict when the article has no content yet", async () => {
		const capture = source("tier-0", "capture");
		const notFound = notFoundLive();
		const select = jest.fn<ReturnType<Dependencies["selectMostCompleteContent"]>, Parameters<Dependencies["selectMostCompleteContent"]>>()
			.mockResolvedValue({ kind: "none", reason: "Both are error pages" });
		const { prepare } = setup({ listAvailableTierSources: async () => [capture, notFound], selectMostCompleteContent: select });

		const result = await prepare({ url: URL, candidates: [{ tier: "tier-0", id: cid("capture") }, { tier: "tier-1", id: cid("not-found") }] });

		expect(select).toHaveBeenCalledTimes(1);
		expect(result.selected?.metadata.id).toBe("capture");
		expect(result.outcome).toBe("selected");
		expect(result.selectionRule).toBe("own-capture-over-verdict");
		expect(result.reason).toBe("Both are error pages");
		expect(result.readableIds.size).toBe(0);
		expect(result.ownCaptureFailed).toBe(false);
	});

	describe("an article whose committed canonical holds nothing readable", () => {
		const blankCanonical = () => article({
			contentSelection: { revision: 2, tier: "tier-1", candidateId: cid("blank-canonical") },
			freshness: { contentFetchedAt: NOW, canonicalContentHash: computeCanonicalContentHash("") },
		});
		const blankCanonicalSource = () => {
			const blank = source("tier-1", "blank-canonical", { html: "", evaluationHtml: "<html><head><title></title></head><body></body></html>" });
			blank.metadata.wordCount = 0;
			blank.metadata.attemptId = SaveAttemptIdSchema.parse("earlier");
			return blank;
		};

		it("serves the reader's lone capture as the article's first content without consulting the judge", async () => {
			const capture = source("tier-0", "capture");
			const select = jest.fn<ReturnType<Dependencies["selectMostCompleteContent"]>, Parameters<Dependencies["selectMostCompleteContent"]>>();
			const { prepare } = setup({ loadArticle: async () => blankCanonical(), listAvailableTierSources: async () => [capture], selectMostCompleteContent: select });

			const result = await prepare({ url: URL, candidates: [{ tier: "tier-0", id: cid("capture") }] });

			expect(select).not.toHaveBeenCalled();
			expect(result.selected?.metadata.id).toBe("capture");
			expect(result).toMatchObject({ outcome: "selected", selectionRule: "first-capture" });
		});

		it("selects the reader's fresh capture over a none verdict", async () => {
			const capture = source("tier-0", "capture");
			const select = jest.fn<ReturnType<Dependencies["selectMostCompleteContent"]>, Parameters<Dependencies["selectMostCompleteContent"]>>()
				.mockResolvedValue({ kind: "none", reason: "Both are error pages" });
			const { prepare } = setup({ loadArticle: async () => blankCanonical(), listAvailableTierSources: async () => [capture, notFoundLive()], selectMostCompleteContent: select });

			const result = await prepare({ url: URL, candidates: [{ tier: "tier-0", id: cid("capture") }, { tier: "tier-1", id: cid("not-found") }] });

			expect(select).toHaveBeenCalledTimes(1);
			expect(result.selected?.metadata.id).toBe("capture");
			expect(result).toMatchObject({ outcome: "selected", selectionRule: "own-capture-over-verdict" });
		});

		it("selects the reader's fresh capture over a none verdict when the blank canonical is still listed beside it", async () => {
			const capture = source("tier-0", "capture");
			const select = jest.fn<ReturnType<Dependencies["selectMostCompleteContent"]>, Parameters<Dependencies["selectMostCompleteContent"]>>()
				.mockResolvedValue({ kind: "none", reason: "Neither page carries an article" });
			const { prepare } = setup({ loadArticle: async () => blankCanonical(), listAvailableTierSources: async () => [blankCanonicalSource(), capture], selectMostCompleteContent: select });

			const result = await prepare({ url: URL, candidates: [{ tier: "tier-0", id: cid("capture") }] });

			expect(select).toHaveBeenCalledTimes(1);
			expect(select.mock.calls[0]?.[0].candidates.map((candidate) => candidate.id)).toEqual([cid("blank-canonical"), cid("capture")]);
			expect(result.selected?.metadata.id).toBe("capture");
			expect(result).toMatchObject({ outcome: "selected", selectionRule: "own-capture-over-verdict" });
		});

		it("selects the reader's fresh capture over a none verdict on a legacy row whose stored body is the blank canonical", async () => {
			const capture = source("tier-0", "capture");
			const select = jest.fn<ReturnType<Dependencies["selectMostCompleteContent"]>, Parameters<Dependencies["selectMostCompleteContent"]>>()
				.mockResolvedValue({ kind: "none", reason: "Neither page carries an article" });
			const { prepare } = setup({
				loadArticle: async () => article({ contentSelection: { tier: "tier-1" }, freshness: { contentFetchedAt: NOW, canonicalContentHash: computeCanonicalContentHash("") } }),
				readCanonicalContent: async () => ({ content: "" }),
				listAvailableTierSources: async () => [capture],
				selectMostCompleteContent: select,
			});

			const result = await prepare({ url: URL, candidates: [{ tier: "tier-0", id: cid("capture") }] });

			expect(select).toHaveBeenCalledTimes(1);
			expect(select.mock.calls[0]?.[0].candidates.map((candidate) => candidate.html)).toEqual(["<p>Complete article</p>", ""]);
			expect(result.selected?.metadata.id).toBe("capture");
			expect(result).toMatchObject({ outcome: "selected", selectionRule: "own-capture-over-verdict" });
		});

		it("serves the reader's lone capture as first content on a legacy row whose blank stored capture is withheld", async () => {
			const capture = source("tier-0", "capture");
			const select = jest.fn<ReturnType<Dependencies["selectMostCompleteContent"]>, Parameters<Dependencies["selectMostCompleteContent"]>>();
			const { prepare } = setup({
				loadArticle: async () => article({ contentSelection: { tier: "tier-0" }, freshness: { contentFetchedAt: NOW, canonicalContentHash: computeCanonicalContentHash("") } }),
				readCanonicalContent: async () => ({ content: "" }),
				listAvailableTierSources: async () => [capture],
				selectMostCompleteContent: select,
			});

			const result = await prepare({ url: URL, candidates: [{ tier: "tier-0", id: cid("capture") }] });

			expect(select).not.toHaveBeenCalled();
			expect(result.selected?.metadata.id).toBe("capture");
			expect(result).toMatchObject({ outcome: "selected", selectionRule: "first-capture", legacyCanonicalWithheld: true });
		});
	});

	describe("an article whose committed canonical is media-only, so its text hashes like a blank one", () => {
		const mediaOnly = '<figure><img src="https://cdn.example/a.jpg"></figure>';
		const mediaOnlyCanonical = (params: { tier: "tier-0" | "tier-1"; id: string }) => {
			const canonical = source(params.tier, params.id, { html: mediaOnly });
			canonical.metadata.wordCount = 0;
			canonical.metadata.attemptId = SaveAttemptIdSchema.parse("earlier");
			return canonical;
		};
		const holding = (canonical: VerifiedTierSource) => article({
			contentSelection: { revision: 2, tier: canonical.tier, candidateId: canonical.metadata.id },
			freshness: { contentFetchedAt: NOW, canonicalContentHash: computeCanonicalContentHash(mediaOnly) },
		});

		it("hashes like a blank canonical", () => {
			expect(computeCanonicalContentHash(mediaOnly)).toBe(computeCanonicalContentHash(""));
		});

		it("still judges the reader's capture against the canonical", async () => {
			const canonical = mediaOnlyCanonical({ tier: "tier-1", id: "photo-essay" });
			const select = jest.fn<ReturnType<Dependencies["selectMostCompleteContent"]>, Parameters<Dependencies["selectMostCompleteContent"]>>()
				.mockResolvedValue({ kind: "winner", candidateId: cid("photo-essay"), reason: "The photo essay is the article" });
			const { prepare } = setup({ loadArticle: async () => holding(canonical), listAvailableTierSources: async () => [canonical, source("tier-0", "capture")], selectMostCompleteContent: select });

			const result = await prepare({ url: URL, candidates: [{ tier: "tier-0", id: cid("capture") }] });

			expect(select).toHaveBeenCalledTimes(1);
			expect(result.selected?.metadata.id).toBe("photo-essay");
			expect(result).toMatchObject({ outcome: "retained", selectionRule: "judge" });
		});

		it("still judges a lone media-only canonical from an earlier save instead of re-serving it as first content", async () => {
			const canonical = mediaOnlyCanonical({ tier: "tier-0", id: "photo-capture" });
			const select = jest.fn<ReturnType<Dependencies["selectMostCompleteContent"]>, Parameters<Dependencies["selectMostCompleteContent"]>>()
				.mockResolvedValue({ kind: "winner", candidateId: cid("photo-capture"), reason: "The photo is the article" });
			const { prepare } = setup({ loadArticle: async () => holding(canonical), listAvailableTierSources: async () => [canonical], selectMostCompleteContent: select });

			const result = await prepare({ url: URL });

			expect(select).toHaveBeenCalledTimes(1);
			expect(result.selected?.metadata.id).toBe("photo-capture");
			expect(result).toMatchObject({ outcome: "retained", selectionRule: "judge" });
		});
	});

	it.each([
		{ label: "a live-only bot check", sources: () => [withWordCount(source("tier-1", "bot-check", { html: "<p>Verify you are human</p>" }), 99)], loaded: article() },
		{ label: "a blank capture", sources: () => [blankCapture(), notFoundLive()], loaded: article() },
		{ label: "a capture from an earlier attempt", sources: () => [earlierCapture(), notFoundLive()], loaded: article() },
		{ label: "a capture of a wrapper page", sources: () => [wrapperHostCapture(), notFoundLive()], loaded: article() },
		{
			label: "a capture for an article that already holds content", sources: () => [source("tier-0", "capture"), notFoundLive()],
			loaded: article({ contentSelection: { revision: 2, tier: "tier-1", candidateId: cid("gone") }, freshness: { contentFetchedAt: NOW, canonicalContentHash: "committed" } }),
		},
	])("leaves a none verdict over $label unselected", async ({ sources, loaded }) => {
		const { prepare } = setup({ loadArticle: async () => loaded, listAvailableTierSources: async () => sources() });

		const result = await prepare({ url: URL });

		expect(result.outcome).toBe("no-readable");
		expect(result.selectionRule).toBe("judge");
		expect(result.ownCaptureFailed).toBe(false);
	});

	it("retains a readable earlier canonical over the reader's fresh capture when the judge finds neither readable", async () => {
		const previous = source("tier-1", "previous");
		previous.metadata.attemptId = SaveAttemptIdSchema.parse("earlier");
		const { prepare } = setup({
			loadArticle: async () => article({ contentSelection: { revision: 1, tier: "tier-1", candidateId: cid("previous") } }),
			listAvailableTierSources: async () => [previous, source("tier-0", "capture")],
		});

		const result = await prepare({ url: URL, candidates: [{ tier: "tier-0", id: cid("capture") }] });

		expect(result.outcome).toBe("retained");
		expect(result.selected?.metadata.id).toBe("previous");
		expect(result.selectionRule).toBe("judge");
	});

	it("flags the reader's readable capture as failed when the judge's winner is blank", async () => {
		const blankLive = source("tier-1", "blank-live", { html: "<div></div>" });
		blankLive.metadata.wordCount = 0;
		const { prepare } = setup({
			listAvailableTierSources: async () => [source("tier-0", "capture"), blankLive],
			selectMostCompleteContent: async () => ({ kind: "winner", candidateId: cid("blank-live"), reason: "The live page is the article" }),
		});

		const result = await prepare({ url: URL });

		expect(result.outcome).toBe("no-readable");
		expect(result.selectionRule).toBe("judge");
		expect(result.ownCaptureFailed).toBe(true);
	});

	it("an automatic capture never raises ownCaptureFailed", async () => {
		const capture = source("tier-0", "capture");
		capture.metadata.captureTrigger = "automatic";
		const blankLive = source("tier-1", "blank-live", { html: "<div></div>" });
		blankLive.metadata.wordCount = 0;
		const { prepare } = setup({
			listAvailableTierSources: async () => [capture, blankLive],
			selectMostCompleteContent: async () => ({ kind: "winner", candidateId: cid("blank-live"), reason: "The live page is the article" }),
		});

		const result = await prepare({ url: URL });

		expect(result).toMatchObject({ outcome: "no-readable", selectionRule: "judge", ownCaptureFailed: false });
	});

	it("retains a verified earlier canonical when all fresh responses are unreadable", async () => {
		const previous = source("tier-0", "previous");
		previous.metadata.attemptId = SaveAttemptIdSchema.parse("earlier");
		const fresh = source("tier-2", "challenge");
		const expected = { revision: 7, tier: "tier-0" as const, candidateId: cid("previous") };
		const list = jest.fn<ReturnType<Dependencies["listAvailableTierSources"]>, Parameters<Dependencies["listAvailableTierSources"]>>()
			.mockResolvedValue([previous, fresh]);
		const { prepare } = setup({ loadArticle: async () => article({ contentSelection: expected }), listAvailableTierSources: list });
		const candidates = [{ tier: "tier-2" as const, id: cid("challenge") }];
		const result = await prepare({ url: URL, candidates });
		expect(result.selected?.metadata.id).toBe("previous");
		expect(result.outcome).toBe("retained");
		expect(result.article.contentSelection).toBe(expected);
		expect(result.readableIds).toEqual(new Set());
		expect(list).toHaveBeenCalledWith(URL, { candidates, canonical: { id: cid("previous"), tier: "tier-0" } });
	});
	it("retains a prior canonical on redelivery without overriding its current unreadable verdict", async () => {
		const previous = source("tier-2", "same-wrapper");
		const { prepare } = setup({
			loadArticle: async () => article({ contentSelection: { revision: 2, candidateId: previous.metadata.id, tier: "tier-2" } }),
			listAvailableTierSources: async () => [previous],
			selectMostCompleteContent: async () => ({ kind: "none", reason: "The candidate is a challenge page" }),
		});
		const selection = await prepare({ url: URL, candidates: [{ id: previous.metadata.id, tier: "tier-2" }] });
		expect(selection.selected).toEqual(previous);
		expect(selection.outcome).toBe("retained");
		expect(selection.readableIds).toEqual(new Set());
		expect(selection.audit?.responseStatus).toBe("completed");
		const info = jest.fn();
		initLogContentSelection({ logger: { ...noopLogger, info } })({ saveAttemptId: FRESH, selection, liveAttempt: { outcome: "no-body" } });
		expect(info).toHaveBeenCalledWith(expect.stringContaining('"readable":false,"fresh":true'));
		expect(info).toHaveBeenCalledWith(expect.stringContaining('"selectedCandidateId":"same-wrapper","outcome":"retained"'));
	});

	it.each([
		["unknown original", { originalUrl: "https://other.example/article" }],
		["mismatched bytes", { contentHash: "0".repeat(64) }],
		["revoked candidate", { id: "revoked" }],
		["live falsely marked wrapper", { kind: "wrapper" }],
	] as const)("rejects %s before comparison", async (_label, fields) => {
		const invalid = source("tier-1", "invalid");
		Object.assign(invalid.metadata, fields);
		const select = jest.fn();
		const { prepare } = setup({
			loadArticle: async () => article({ contentSelection: { revokedCandidateIds: [cid("revoked")] } }),
			listAvailableTierSources: async () => [invalid], selectMostCompleteContent: select,
		});
		expect((await prepare({ url: URL })).outcome).toBe("no-readable");
		expect(select).not.toHaveBeenCalled();
	});

	it.each(["tier-0", "tier-2"] as const)("rejects a %s candidate carrying live provenance", async (tier) => {
		const invalid = source(tier, "invalid");
		invalid.metadata.kind = "live";
		const { prepare } = setup({ listAvailableTierSources: async () => [invalid] });
		expect((await prepare({ url: URL })).sources).toEqual([]);
	});

	it("rejects wrapper provenance whose original cannot be independently verified", async () => {
		const { prepare } = setup({ listAvailableTierSources: async () => [source("tier-2", "invalid")], verifyWrapperSource: async () => undefined });
		expect((await prepare({ url: URL })).sources).toEqual([]);
	});

	it.each([ARCHIVE, "https://archive.ph/unrecognized/wrapper"])("also independently verifies an extension captured on wrapper host %s", async (sourceUrl) => {
		const extension = source("tier-0", "extension");
		extension.metadata.sourceUrl = sourceUrl;
		const verify = jest.fn<ReturnType<Dependencies["verifyWrapperSource"]>, Parameters<Dependencies["verifyWrapperSource"]>>().mockResolvedValue(undefined);
		const { prepare } = setup({ listAvailableTierSources: async () => [extension], verifyWrapperSource: verify });
		expect((await prepare({ url: URL })).sources).toEqual([]);
		expect(verify).toHaveBeenCalledTimes(1);
	});

	describe("a saved link whose own redirect ends on a Wayback capture of another address", () => {
		const ARCHIVED = "https://news.example/story";
		const CAPTURE = `https://web.archive.org/web/20250925144454/${ARCHIVED}`;
		const FAILED = { kind: "failed", reason: { kind: "not-found", httpStatus: 404 } } as const;
		const failedArticle = (overrides: Partial<Article> = {}) => article({ crawl: FAILED, summary: { kind: "skipped" }, ...overrides });
		const refusingVerifier = () => jest.fn<ReturnType<Dependencies["verifyWrapperSource"]>, Parameters<Dependencies["verifyWrapperSource"]>>().mockResolvedValue(undefined);
		const judgeAnswering = (decision: ContentDecision) => jest.fn<ReturnType<Dependencies["selectMostCompleteContent"]>, Parameters<Dependencies["selectMostCompleteContent"]>>().mockResolvedValue(decision);
		const NONE: ContentDecision = { kind: "none", reason: "Nothing reads as the article" };

		function from(sourceUrl: string, tier: TierSource["tier"] = "tier-1", id = "followed"): VerifiedTierSource {
			const followed = source(tier, id, { html: `<p>Body of ${id}</p>` });
			followed.metadata.sourceUrl = sourceUrl;
			return followed;
		}

		it("lets the judge select the capture as the link's first content", async () => {
			const verify = refusingVerifier();
			const select = judgeAnswering({ kind: "winner", candidateId: cid("followed"), reason: "The archived story" });
			const { prepare } = setup({ loadArticle: async () => failedArticle(), listAvailableTierSources: async () => [from(CAPTURE)], selectMostCompleteContent: select, verifyWrapperSource: verify });

			const result = await prepare({ url: URL, candidates: [{ tier: "tier-1", id: cid("followed") }] });

			expect(select).toHaveBeenCalledTimes(1);
			expect(result).toMatchObject({ outcome: "selected", selectionRule: "judge", originalUrl: URL });
			expect(result.selected?.metadata).toMatchObject({ id: "followed", originalUrl: URL, sourceUrl: CAPTURE });
			expect(verify).not.toHaveBeenCalled();
		});

		it("fails the save when the judge finds the capture unreadable", async () => {
			const select = judgeAnswering(NONE);
			const { prepare } = setup({ loadArticle: async () => failedArticle(), listAvailableTierSources: async () => [from(CAPTURE)], selectMostCompleteContent: select, verifyWrapperSource: refusingVerifier() });

			const result = await prepare({ url: URL });

			expect(select).toHaveBeenCalledTimes(1);
			expect(result).toMatchObject({ outcome: "no-readable", ownCaptureFailed: false });
		});

		it("falls back to the capture when the judge's provider rejects the request", async () => {
			const rejectingJudge = initSelectMostCompleteContent({ createChatCompletion: async () => { throw Object.assign(new Error("bad request"), { status: 400 }); }, logger: noopLogger, deepseekCallFailedLog: noopLogger }).selectMostCompleteContent;
			const prepare = initPrepareContentSelection({
				...setup({ loadArticle: async () => failedArticle(), listAvailableTierSources: async () => [from(CAPTURE)], verifyWrapperSource: refusingVerifier() }).deps,
				judge: initJudgeUnderLedger({ selectMostCompleteContent: rejectingJudge, runMeteredLeg: initRunMeteredLeg({ ...initInMemoryMeteredLegLedger({ isMeteredLegsDeferred: () => false, now: () => new Date(NOW) }), logger: noopLogger, now: () => new Date(NOW) }), claimTtlMs: 60_000, heldClaim: "wait-for-holder" }),
			});

			const result = await prepare({ url: URL, saveAttemptId: FRESH, claimId: "message-1", mode: "save" });

			expect(result).toMatchObject({ outcome: "selected", selectionRule: "provider-rejected-fallback" });
			expect(result.selected?.metadata.id).toBe("followed");
		});

		it.each([
			{ label: "a reader's capture claims the Wayback source", candidate: from(CAPTURE, "tier-0") },
			{ label: "an archive candidate claims the Wayback source", candidate: from(CAPTURE, "tier-2") },
			{ label: "the redirect ended on an archive.today short id", candidate: from(ARCHIVE) },
			{ label: "the redirect ended on an archive.today capture", candidate: from(`https://archive.ph/20250925144454/${ARCHIVED}`) },
			{ label: "the Wayback address names no capture", candidate: from(`https://web.archive.org/web/${ARCHIVED}`) },
			{ label: "the archived address is itself a wrapper", candidate: from("https://web.archive.org/web/20250925144454/https://apple.news/AbxPgQQdpQSy-ERx2g-kQZA") },
			{ label: "the row is pinned to a display address", candidate: from(CAPTURE), row: { contentSelection: { displayUrl: ARCHIVED } } },
			{ label: "the row is pinned to a content source", candidate: from(CAPTURE), row: { contentSelection: { contentSourceUrl: CAPTURE } } },
			{ label: "the row is keyed on another address than its original", candidate: from(CAPTURE), row: { url: "https://example.com/other" } },
			{ label: "the article holds a canonical hash", candidate: from(CAPTURE), row: { freshness: { contentFetchedAt: NOW, canonicalContentHash: "committed-hash" } } },
			{ label: "the article is ready", candidate: from(CAPTURE), row: { crawl: { kind: "ready" } } },
			{ label: "the article holds a content location", candidate: from(CAPTURE), row: { contentSelection: { contentLocation: "s3://content/committed.html" } } },
		] satisfies { label: string; candidate: VerifiedTierSource; row?: Partial<Article> }[])("still asks the verifier, which refuses it, when $label", async ({ candidate, row }) => {
			const verify = refusingVerifier();
			const loaded = failedArticle(row);
			const { prepare } = setup({ loadArticle: async () => loaded, listAvailableTierSources: async () => [candidate], verifyWrapperSource: verify });

			const result = await prepare({ url: loaded.url });

			expect(verify).toHaveBeenCalledTimes(1);
			expect(result).toMatchObject({ sources: [], outcome: "no-readable" });
		});

		it("serves the reader's own capture without the judge when a followed capture is also stored", async () => {
			const select = judgeAnswering(NONE);
			const { prepare } = setup({ loadArticle: async () => failedArticle(), listAvailableTierSources: async () => [from(CAPTURE), source("tier-0", "capture")], selectMostCompleteContent: select, verifyWrapperSource: refusingVerifier() });

			const result = await prepare({ url: URL, candidates: [{ tier: "tier-0", id: cid("capture") }] });

			expect(select).not.toHaveBeenCalled();
			expect(result).toMatchObject({ outcome: "selected", selectionRule: "first-capture" });
			expect(result.selected?.metadata.id).toBe("capture");
		});

		it.each([
			{ label: "blank", capture: blankCapture() },
			{ label: "automatic", capture: automaticCapture() },
		])("keeps the followed capture beside a reader capture that is $label", async ({ capture }) => {
			const { prepare } = setup({ loadArticle: async () => failedArticle(), listAvailableTierSources: async () => [from(CAPTURE), capture], selectMostCompleteContent: judgeAnswering({ kind: "winner", candidateId: cid("followed"), reason: "The archived story" }), verifyWrapperSource: refusingVerifier() });

			const result = await prepare({ url: URL });

			expect(result.outcome).toBe("selected");
			expect(result.selected?.metadata.id).toBe("followed");
		});

		describe("once the capture is shown", () => {
			function shown(): VerifiedTierSource {
				const committed = from(CAPTURE, "tier-1", "shown");
				committed.metadata.attemptId = SaveAttemptIdSchema.parse("earlier");
				return committed;
			}
			const showing = (committed: VerifiedTierSource) => article({
				contentSelection: { revision: 1, tier: committed.tier, candidateId: committed.metadata.id, contentLocation: "s3://content/shown.html" },
				freshness: { contentFetchedAt: NOW, canonicalContentHash: computeCanonicalContentHash(committed.html) },
			});
			const judgePreferring = (id: string) => jest.fn<ReturnType<Dependencies["selectMostCompleteContent"]>, Parameters<Dependencies["selectMostCompleteContent"]>>()
				.mockImplementation(async ({ candidates }) => {
					const chosen = candidates.find((candidate) => candidate.id === id) ?? candidates[0];
					return { kind: "winner", candidateId: cid(chosen.id), reason: "Preferred" };
				});

			it.each([
				{ label: "an ordinary page", mode: "refresh", sourceUrl: "https://elsewhere.example/page", select: judgePreferring("fresh") },
				{ label: "an ordinary page", mode: "recrawl", sourceUrl: "https://elsewhere.example/page", select: judgePreferring("fresh") },
				{ label: "an ordinary page the judge rejects", mode: "refresh", sourceUrl: "https://elsewhere.example/page", select: judgeAnswering(NONE) },
				{ label: "an ordinary page the judge rejects", mode: "recrawl", sourceUrl: "https://elsewhere.example/page", select: judgeAnswering(NONE) },
				{ label: "another capture", mode: "recrawl", sourceUrl: "https://web.archive.org/web/20260101000000/https://elsewhere.example/page", select: judgePreferring("fresh") },
			] as const)("keeps it on a $mode after the link is pointed at $label", async ({ mode, sourceUrl, select }) => {
				const committed = shown();
				const { prepare } = setup({ loadArticle: async () => showing(committed), listAvailableTierSources: async () => [committed, from(sourceUrl, "tier-1", "fresh")], selectMostCompleteContent: select });

				const result = await prepare({ url: URL, mode, candidates: [{ tier: "tier-1", id: cid("fresh") }] });

				expect(result.outcome).toBe("retained");
				expect(result.selected?.metadata.id).toBe("shown");
				expect(result.sources.map((kept) => kept.metadata.id)).toEqual(["shown"]);
			});

			it("reports a recrawl whose fetch answered an error", async () => {
				const committed = shown();
				const { prepare } = setup({ loadArticle: async () => showing(committed), listAvailableTierSources: async () => [committed, notFoundLive()] });

				const result = await prepare({ url: URL, mode: "recrawl", candidates: [{ tier: "tier-1", id: cid("not-found") }] });

				expect(result).toMatchObject({ outcome: "retained", selectionRule: "live-error-retained", liveErrorExcludedIds: ["not-found"] });
				expect(result.selected?.metadata.id).toBe("shown");
			});

			it("still judges a reader's tapped capture against it", async () => {
				const committed = shown();
				const select = judgePreferring("capture");
				const { prepare } = setup({ loadArticle: async () => showing(committed), listAvailableTierSources: async () => [committed, source("tier-0", "capture")], selectMostCompleteContent: select });

				const result = await prepare({ url: URL, candidates: [{ tier: "tier-0", id: cid("capture") }] });

				expect(select.mock.calls[0]?.[0].candidates.map((candidate) => candidate.id)).toEqual(["shown", "capture"]);
				expect(result.outcome).toBe("selected");
				expect(result.selected?.metadata.id).toBe("capture");
			});

			it("still lets a fresh page replace an ordinary archive copy of the row's own address", async () => {
				const committed = from(`https://web.archive.org/web/20250925144454/${URL}`, "tier-2", "archive-copy");
				committed.metadata.attemptId = SaveAttemptIdSchema.parse("earlier");
				const { prepare } = setup({ loadArticle: async () => showing(committed), listAvailableTierSources: async () => [committed, from(URL, "tier-1", "fresh")], selectMostCompleteContent: judgePreferring("fresh") });

				const result = await prepare({ url: URL, mode: "recrawl", candidates: [{ tier: "tier-1", id: cid("fresh") }] });

				expect(result.outcome).toBe("selected");
				expect(result.selected?.metadata.id).toBe("fresh");
			});
		});
	});

	const APPLE = "https://apple.news/AbxPgQQdpQSy-ERx2g-kQZA";

	it("selects a live candidate fetched from an Apple News link that is its own original", async () => {
		const html = "<p>Apple News Format story</p>";
		const anf: VerifiedTierSource = { tier: "tier-1", html, metadata: { ...candidateProvenance({ metadata: baseMetadata, html, evaluationHtml: html, attemptId: FRESH, originalUrl: APPLE, sourceUrl: APPLE, kind: "live", fetchedAt: NOW }), id: cid("anf") } };
		const verify = jest.fn<ReturnType<Dependencies["verifyWrapperSource"]>, Parameters<Dependencies["verifyWrapperSource"]>>().mockResolvedValue(undefined);
		const { prepare } = setup({
			loadArticle: async () => article({ url: APPLE }),
			resolveOriginalUrl: async () => APPLE,
			listAvailableTierSources: async () => [anf],
			verifyWrapperSource: verify,
			selectMostCompleteContent: async () => ({ kind: "winner", candidateId: cid("anf"), reason: "The story" }),
		});
		const result = await prepare({ url: APPLE, candidates: [{ id: cid("anf"), tier: "tier-1" }] });
		expect(result.outcome).toBe("selected");
		expect(result.selected?.metadata.id).toBe("anf");
		expect(verify).not.toHaveBeenCalled();
	});

	it("offers no legacy direct candidate for an article whose original is an Apple News link", async () => {
		const legacy: TierSource = { tier: "tier-1", html: "<p>Legacy Apple News render</p>", metadata: baseMetadata };
		const readCanonicalContent = jest.fn<ReturnType<Dependencies["readCanonicalContent"]>, Parameters<Dependencies["readCanonicalContent"]>>().mockResolvedValue({ content: legacy.html });
		const { prepare } = setup({
			loadArticle: async () => article({ url: APPLE, contentSelection: { tier: "tier-1" }, freshness: { contentFetchedAt: NOW, canonicalContentHash: computeCanonicalContentHash(legacy.html) } }),
			resolveOriginalUrl: async () => APPLE,
			listAvailableTierSources: async () => [legacy],
			readCanonicalContent,
		});
		const result = await prepare({ url: APPLE });
		expect(result.outcome).toBe("no-readable");
		expect(result.sources).toEqual([]);
		expect(readCanonicalContent).not.toHaveBeenCalled();
	});

	describe("an article keyed on an archive.today short link", () => {
		const unverifiable: Dependencies["verifyWrapperSource"] = async () => {
			throw new Error("a capture of the article's own archive link was sent to wrapper verification");
		};

		it("judges a tap capture of an archive short link kept as its own original instead of serving it unseen", async () => {
			const capture = archiveLinkCapture();
			const select = jest.fn<ReturnType<Dependencies["selectMostCompleteContent"]>, Parameters<Dependencies["selectMostCompleteContent"]>>()
				.mockResolvedValue({ kind: "winner", candidateId: capture.metadata.id, reason: "The capture is the snapshot" });
			const { prepare } = setup({
				loadArticle: async () => article({ url: ARCHIVE }),
				resolveOriginalUrl: async () => ARCHIVE,
				listAvailableTierSources: async () => [capture],
				selectMostCompleteContent: select,
				verifyWrapperSource: unverifiable,
			});

			const result = await prepare({ url: ARCHIVE, candidates: [{ tier: "tier-0", id: capture.metadata.id }] });

			expect(select).toHaveBeenCalledTimes(1);
			expect(result.selected?.metadata.id).toBe(capture.metadata.id);
			expect(result).toMatchObject({ outcome: "selected", selectionRule: "judge", ownCaptureFailed: false });
		});

		it("keeps the committed capture admissible after the row's identity is repaired", async () => {
			const capture = archiveLinkCapture();
			capture.metadata.attemptId = SaveAttemptIdSchema.parse("earlier");
			const blankLive = source("tier-1", "blank-live", { html: "<div></div>" });
			blankLive.metadata.wordCount = 0;
			const { prepare } = setup({
				loadArticle: async () => article({
					url: ARCHIVE,
					contentSelection: { revision: 3, tier: "tier-0", candidateId: capture.metadata.id },
					freshness: { contentFetchedAt: NOW, canonicalContentHash: computeCanonicalContentHash(capture.html) },
				}),
				resolveOriginalUrl: async () => URL,
				listAvailableTierSources: async () => [capture, blankLive],
				selectMostCompleteContent: async () => ({ kind: "none", reason: "The live page is blank" }),
				verifyWrapperSource: unverifiable,
			});

			const result = await prepare({ url: ARCHIVE, candidates: [{ tier: "tier-1", id: cid("blank-live") }] });

			expect(result.selected?.metadata.id).toBe(capture.metadata.id);
			expect(result.outcome).toBe("retained");
		});

		it("drops a co-saver's capture recorded under the archive link once the row's identity is repaired", async () => {
			const coSaverCapture = archiveLinkCapture();
			const committed = source("tier-1", "committed");
			committed.metadata.attemptId = SaveAttemptIdSchema.parse("earlier");
			const { prepare } = setup({
				loadArticle: async () => article({
					url: ARCHIVE,
					contentSelection: { revision: 3, tier: "tier-1", candidateId: committed.metadata.id },
					freshness: { contentFetchedAt: NOW, canonicalContentHash: computeCanonicalContentHash(committed.html) },
				}),
				resolveOriginalUrl: async () => URL,
				listAvailableTierSources: async () => [committed, coSaverCapture],
				verifyWrapperSource: unverifiable,
			});

			const result = await prepare({ url: ARCHIVE, candidates: [{ tier: "tier-0", id: coSaverCapture.metadata.id }] });

			expect(result.sources.map((source) => source.metadata.id)).toEqual([committed.metadata.id]);
		});
	});

	it("retains legacy direct canonical bytes only when their hash matches the stored canonical", async () => {
		const legacy: TierSource = { tier: "tier-1", html: "<p>Legacy direct article</p>", metadata: baseMetadata };
		const { prepare } = setup({
			loadArticle: async () => article({ contentSelection: { tier: "tier-1" }, freshness: { contentFetchedAt: NOW, canonicalContentHash: computeCanonicalContentHash(legacy.html) } }),
			listAvailableTierSources: async () => [legacy],
		});
		const result = await prepare({ url: URL });
		expect(result.outcome).toBe("retained");
		expect(result.selected?.metadata).toMatchObject({ attemptId: "legacy-direct-canonical", originalUrl: URL, sourceUrl: URL, kind: "live" });
	});

	it("preserves an attributed legacy direct extension with an explicit matching display and source URL", async () => {
		const legacy: TierSource = { tier: "tier-0", html: "<p>Extension article</p>", evaluationHtml: "<html>Full extension article</html>", metadata: { ...baseMetadata, sourceUrl: URL, authorUserId: "extension-author" } };
		const { prepare } = setup({
			loadArticle: async () => article({ contentSelection: { tier: "tier-0", displayUrl: URL }, freshness: { contentFetchedAt: NOW, canonicalContentHash: computeCanonicalContentHash(legacy.html) } }),
			listAvailableTierSources: async () => [legacy],
		});
		const result = await prepare({ url: URL });
		expect(result.outcome).toBe("retained");
		expect(result.selected?.metadata).toMatchObject({ attemptId: "legacy-direct-canonical", kind: "extension", authorUserId: "extension-author" });
	});

	it.each(["content-too-short", "ai-unavailable"] as const)("preserves summary retry semantics on a prose tie with skipped reason %s", async (reason) => {
		const extension = source("tier-0", "extension");
		const live = source("tier-1", "live", { html: "<p>Complete article, as the live page serves it</p>" });
		const { prepare } = setup({
			loadArticle: async () => article({ contentSelection: { tier: "tier-0", candidateId: cid("extension") }, summary: { kind: "skipped", reason } }),
			listAvailableTierSources: async () => [extension, live],
			selectMostCompleteContent: async () => ({ kind: "tie", candidateIds: [cid("extension"), cid("live")], reason: "Equal prose" }),
		});
		const result = await prepare({ url: URL });
		expect(result.selected?.metadata.id).toBe(reason === "content-too-short" ? "live" : "extension");
		expect(result.outcome).toBe(reason === "content-too-short" ? "selected" : "retained");
	});

	it.each([
		{ tier: "tier-2" as const }, { tier: "tier-1" as const, contentSourceUrl: ARCHIVE },
		{ tier: "tier-1" as const, displayUrl: ARCHIVE }, { tier: "tier-1" as const, sourceUrl: ARCHIVE },
		{ tier: "tier-1" as const, badHash: true },
	])("does not reconstruct unverified wrapper or mismatched legacy canonical provenance: %j", async (options) => {
		const legacy: TierSource = { tier: options.tier, html: "<p>Unverified old content</p>", metadata: { ...baseMetadata, sourceUrl: options.sourceUrl } };
		const { prepare } = setup({
			loadArticle: async () => article({ contentSelection: options, freshness: { contentFetchedAt: NOW, canonicalContentHash: options.badHash ? "wrong" : computeCanonicalContentHash(legacy.html) } }),
			listAvailableTierSources: async () => [legacy],
		});
		expect((await prepare({ url: URL })).sources).toEqual([]);
	});

	it("chooses only AI-tied candidates and switches an archived canonical to an equally complete live body", async () => {
		const extension = source("tier-0", "extension");
		const live = source("tier-1", "live", { html: "<p>Complete article, as the live page serves it</p>" });
		const archive = source("tier-2", "archive", { html: "<p>Complete article, as the archive kept it</p>" });
		const { prepare } = setup({
			loadArticle: async () => article({ contentSelection: { tier: "tier-2", candidateId: cid("archive") } }),
			listAvailableTierSources: async () => [extension, archive, live],
			selectMostCompleteContent: async () => ({ kind: "tie", candidateIds: [cid("archive"), cid("live")], reason: "Equal" }),
		});
		expect((await prepare({ url: URL, candidates: [{ tier: "tier-1", id: cid("live") }] })).selected?.metadata.id).toBe("live");
	});

	it("does not promote blank parsed HTML even if the model names it a winner", async () => {
		const blank = source("tier-1", "blank", { html: " ", evaluationHtml: "<html>CAPTCHA</html>" });
		const live = source("tier-1", "live", { html: "<div></div>" });
		live.metadata.wordCount = 0;
		const { prepare } = setup({ listAvailableTierSources: async () => [blank, live], selectMostCompleteContent: async () => ({ kind: "winner", candidateId: cid("blank"), reason: "Mistake" }) });
		expect(await prepare({ url: URL })).toMatchObject({ outcome: "no-readable", selectionRule: "judge" });
	});

	it("does not promote a lone body of 100 words or more whose parsed HTML is blank", async () => {
		const blank = source("tier-1", "blank", { html: " ", evaluationHtml: "<html>CAPTCHA</html>" });
		const { prepare } = setup({ listAvailableTierSources: async () => [blank] });
		expect(await prepare({ url: URL })).toMatchObject({ outcome: "no-readable", selectionRule: "lone-body", selected: undefined });
	});

	it("promotes a media-only winner that carries no prose", async () => {
		const media = source("tier-1", "media", { html: '<img src="https://example.com/photo.jpg">' });
		media.metadata.wordCount = 0;
		const { prepare } = setup({ listAvailableTierSources: async () => [media], selectMostCompleteContent: async () => ({ kind: "winner", candidateId: cid("media"), reason: "Photo essay" }) });
		expect((await prepare({ url: URL })).outcome).toBe("selected");
	});

	it("does not promote a winner whose markup holds neither prose nor media", async () => {
		const markup = source("tier-1", "markup", { html: "<div></div>" });
		markup.metadata.wordCount = 0;
		const { prepare } = setup({ listAvailableTierSources: async () => [markup], selectMostCompleteContent: async () => ({ kind: "winner", candidateId: cid("markup"), reason: "Mistake" }) });
		expect((await prepare({ url: URL })).outcome).toBe("no-readable");
	});

	it("rejects an invalid judge response so the selection is retried rather than committed as unreadable", async () => {
		const { prepare } = setup({ listAvailableTierSources: async () => [withWordCount(source("tier-1", "live"), 99)], selectMostCompleteContent: async () => { throw new Error("judge returned an invalid response: unknown winner candidate"); } });
		await expect(prepare({ url: URL })).rejects.toThrow("judge returned an invalid response");
	});

	it("falls back on a judge-provider rejection to a readable 2xx body", async () => {
		const live = withWordCount(source("tier-1", "live"), 99);
		live.metadata.httpStatus = 200;
		const rejectingJudge = initSelectMostCompleteContent({ createChatCompletion: async () => { throw Object.assign(new Error("bad request"), { status: 400 }); }, logger: noopLogger, deepseekCallFailedLog: noopLogger }).selectMostCompleteContent;
		const prepare = initPrepareContentSelection({
			readServedBody: async () => undefined,
			coverageRuleModes: ALL_COVERAGE_RULES_OFF,
			readCanonicalContent: async () => undefined, loadArticle: async () => article(), listAvailableTierSources: async () => [live],
			judge: initJudgeUnderLedger({ selectMostCompleteContent: rejectingJudge, runMeteredLeg: initRunMeteredLeg({ ...initInMemoryMeteredLegLedger({ isMeteredLegsDeferred: () => false, now: () => new Date(NOW) }), logger: noopLogger, now: () => new Date(NOW) }), claimTtlMs: 60_000, heldClaim: "wait-for-holder" }), resolveOriginalUrl: async () => URL, verifyWrapperSource: async () => undefined,
		});
		const result = await prepare({ url: URL, saveAttemptId: FRESH, claimId: "message-1", mode: "save", candidates: [{ tier: "tier-1", id: cid("live") }] });
		expect(result.audit?.responseStatus).toBe("rejected");
		expect(result.selectionRule).toBe("provider-rejected-fallback");
		expect(result.outcome).toBe("selected");
		expect(result.selected?.metadata.id).toBe("live");
	});

	it("does not promote an unreadable 2xx body on a judge-provider rejection", async () => {
		const blank = source("tier-1", "blank", { html: "<div></div>" });
		blank.metadata.wordCount = 0;
		blank.metadata.httpStatus = 200;
		const rejectingJudge = initSelectMostCompleteContent({ createChatCompletion: async () => { throw Object.assign(new Error("bad request"), { status: 400 }); }, logger: noopLogger, deepseekCallFailedLog: noopLogger }).selectMostCompleteContent;
		const prepare = initPrepareContentSelection({
			readServedBody: async () => undefined,
			coverageRuleModes: ALL_COVERAGE_RULES_OFF,
			readCanonicalContent: async () => undefined, loadArticle: async () => article(), listAvailableTierSources: async () => [blank],
			judge: initJudgeUnderLedger({ selectMostCompleteContent: rejectingJudge, runMeteredLeg: initRunMeteredLeg({ ...initInMemoryMeteredLegLedger({ isMeteredLegsDeferred: () => false, now: () => new Date(NOW) }), logger: noopLogger, now: () => new Date(NOW) }), claimTtlMs: 60_000, heldClaim: "wait-for-holder" }), resolveOriginalUrl: async () => URL, verifyWrapperSource: async () => undefined,
		});
		expect((await prepare({ url: URL, saveAttemptId: FRESH, claimId: "message-1", mode: "save" })).outcome).toBe("no-readable");
	});

	describe("a lone body on an article with no content yet", () => {
		const judge = () => jest.fn<ReturnType<Dependencies["selectMostCompleteContent"]>, Parameters<Dependencies["selectMostCompleteContent"]>>()
			.mockResolvedValue({ kind: "none", reason: "Not an article" });

		it("accepts a lone body of 100 words or more without the judge", async () => {
			const live = source("tier-1", "live");
			const select = judge();
			const { prepare } = setup({ listAvailableTierSources: async () => [live], selectMostCompleteContent: select });

			const result = await prepare({ url: URL, candidates: [{ tier: "tier-1", id: cid("live") }] });

			expect(select).not.toHaveBeenCalled();
			expect(result).toMatchObject({ outcome: "selected", selectionRule: "lone-body", selected: live, readableIds: new Set(["live"]), audit: undefined, judgedBodies: 0, ownCaptureFailed: false });
		});

		it("judges a lone body under 100 words", async () => {
			const select = judge();
			const { prepare } = setup({ listAvailableTierSources: async () => [withWordCount(source("tier-1", "live"), 99)], selectMostCompleteContent: select });

			const result = await prepare({ url: URL });

			expect(select).toHaveBeenCalledTimes(1);
			expect(result).toMatchObject({ outcome: "no-readable", selectionRule: "judge" });
		});

		it.each([400, 403, 404, 500])("fails a lone body of 100 words or more that answered HTTP %i without the judge", async (httpStatus) => {
			const live = withWordCount(source("tier-1", "live"), 500);
			live.metadata.httpStatus = httpStatus;
			const select = judge();
			const { prepare } = setup({ listAvailableTierSources: async () => [live], selectMostCompleteContent: select });

			const result = await prepare({ url: URL });

			expect(select).not.toHaveBeenCalled();
			expect(result).toMatchObject({ outcome: "no-readable", selectionRule: "lone-error-status", selected: undefined, ownCaptureFailed: false, reason: `the only candidate answered HTTP ${httpStatus}`, readableIds: new Set() });
		});

		it("accepts a lone body of 100 words or more that answered HTTP 200", async () => {
			const live = source("tier-1", "live");
			live.metadata.httpStatus = 200;
			const select = judge();
			const { prepare } = setup({ listAvailableTierSources: async () => [live], selectMostCompleteContent: select });

			expect(await prepare({ url: URL })).toMatchObject({ outcome: "selected", selectionRule: "lone-body" });
			expect(select).not.toHaveBeenCalled();
		});

		it("still judges a lone crawl body once the article holds committed content that is not listed", async () => {
			const select = judge();
			const { prepare } = setup({
				loadArticle: async () => article({ contentSelection: { revision: 2, tier: "tier-1", candidateId: cid("gone") }, freshness: { contentFetchedAt: NOW, canonicalContentHash: "committed" } }),
				listAvailableTierSources: async () => [source("tier-1", "live")],
				selectMostCompleteContent: select,
			});

			const result = await prepare({ url: URL, candidates: [{ tier: "tier-1", id: cid("live") }] });

			expect(select).toHaveBeenCalledTimes(1);
			expect(result).toMatchObject({ outcome: "no-readable", selectionRule: "judge" });
		});

		it("still judges a lone tier-1 body of 100 words or more fetched from a wrapper host", async () => {
			const tracked = source("tier-1", "tracked");
			tracked.metadata.sourceUrl = ARCHIVE;
			const select = judge();
			const { prepare } = setup({ listAvailableTierSources: async () => [tracked], selectMostCompleteContent: select });

			const result = await prepare({ url: URL });

			expect(select).toHaveBeenCalledTimes(1);
			expect(result).toMatchObject({ outcome: "no-readable", selectionRule: "judge" });
		});

		it("selects a lone automatic capture of 100 words or more by the lone-body rule, never a capture rule", async () => {
			const capture = automaticCapture();
			const select = judge();
			const { prepare } = setup({ listAvailableTierSources: async () => [capture], selectMostCompleteContent: select });

			const result = await prepare({ url: URL, candidates: [{ tier: "tier-0", id: capture.metadata.id }] });

			expect(select).not.toHaveBeenCalled();
			expect(result).toMatchObject({ outcome: "selected", selectionRule: "lone-body", selected: capture, ownCaptureFailed: false });
		});

		describe("when a wrapper copy holds the same body as the live fetch", () => {
			it("selects the live copy by the lone-body rule without the judge, whichever is listed first", async () => {
				const live = source("tier-1", "live");
				const select = judge();
				const { prepare } = setup({ listAvailableTierSources: async () => [source("tier-2", "wrapper"), live], selectMostCompleteContent: select });

				const result = await prepare({ url: URL });

				expect(select).not.toHaveBeenCalled();
				expect(result).toMatchObject({ outcome: "selected", selectionRule: "lone-body", selected: live, readableIds: new Set(["wrapper", "live"]), judgedBodies: 0 });
			});

			it("judges the pair when the body is under 100 words", async () => {
				const select = judge();
				const { prepare } = setup({ listAvailableTierSources: async () => [withWordCount(source("tier-1", "live"), 99), withWordCount(source("tier-2", "wrapper"), 99)], selectMostCompleteContent: select });

				const result = await prepare({ url: URL });

				expect(select).toHaveBeenCalledTimes(1);
				expect(result).toMatchObject({ outcome: "no-readable", selectionRule: "judge" });
			});

			it("judges the pair when any copy of the body answered HTTP 400 or more", async () => {
				const wrapper = source("tier-2", "wrapper");
				wrapper.metadata.httpStatus = 403;
				const select = judge();
				const { prepare } = setup({ listAvailableTierSources: async () => [source("tier-1", "live"), wrapper], selectMostCompleteContent: select });

				const result = await prepare({ url: URL });

				expect(select).toHaveBeenCalledTimes(1);
				expect(result).toMatchObject({ outcome: "no-readable", selectionRule: "judge" });
			});

			it("judges the pair when every copy was fetched from a wrapper host", async () => {
				const tracked = source("tier-1", "tracked");
				tracked.metadata.sourceUrl = ARCHIVE;
				const select = judge();
				const { prepare } = setup({ listAvailableTierSources: async () => [source("tier-2", "wrapper"), tracked], selectMostCompleteContent: select });

				const result = await prepare({ url: URL });

				expect(select).toHaveBeenCalledTimes(1);
				expect(result).toMatchObject({ outcome: "no-readable", selectionRule: "judge" });
			});
		});

		it("judges a live body beside a wrapper copy that answered HTTP 403 with a different body", async () => {
			const live = withWordCount(source("tier-1", "live"), 110);
			live.metadata.httpStatus = 200;
			const wrapper = source("tier-2", "wrapper", { html: "<p>Access denied</p>" });
			wrapper.metadata.httpStatus = 403;
			const select = judge();
			const { prepare } = setup({ listAvailableTierSources: async () => [live, wrapper], selectMostCompleteContent: select });

			const result = await prepare({ url: URL });

			expect(select).toHaveBeenCalledTimes(1);
			expect(result).toMatchObject({ outcome: "no-readable", selectionRule: "judge", judgedBodies: 2 });
		});
	});

	it("requires an existing aggregate before evaluating content", async () => {
		const { prepare } = setup({ loadArticle: async () => undefined });
		await expect(prepare({ url: URL })).rejects.toThrow("Article aggregate not found");
	});
});

describe("initLogContentSelection", () => {
	it("reports the near-identical-refresh rule with no audit", async () => {
		const facts = (count: number) => Array.from({ length: count }, (_, index) => `<p>Fact ${index + 1} holds.</p>`).join("");
		const canonical = source("tier-1", "canonical", { html: facts(200) });
		canonical.metadata.attemptId = SaveAttemptIdSchema.parse("earlier");
		const fresh = source("tier-1", "fresh", { html: `${facts(199)}<p>Fact 200 holds today.</p>` });
		const { prepare } = setup({
			loadArticle: async () => article({ contentSelection: { revision: 1, candidateId: canonical.metadata.id, tier: "tier-1" }, freshness: { contentFetchedAt: NOW, canonicalContentHash: computeCanonicalContentHash(canonical.html) } }),
			listAvailableTierSources: async () => [canonical, fresh],
		});
		const info = jest.fn();

		initLogContentSelection({ logger: { ...noopLogger, info } })({ saveAttemptId: FRESH, selection: await prepare({ url: URL, mode: "refresh", refresh: { contentFetchedAt: NOW }, candidates: [{ id: cid("fresh"), tier: "tier-1" }] }) });

		const logged = JSON.parse(String(info.mock.calls[0]?.[0]).split("comparison completed ")[1]);
		expect(logged).toMatchObject({ selectedCandidateId: "fresh", outcome: "selected", selectionRule: "near-identical-refresh", judgedBodies: 0 });
		expect(logged.audit).toBeUndefined();
		expect(logged.candidates).toMatchObject([{ id: "canonical", readable: true }, { id: "fresh", readable: true }]);
	});

	it("reports the lone-body rule with no audit", async () => {
		const { prepare } = setup({ listAvailableTierSources: async () => [source("tier-1", "live")] });
		const info = jest.fn();

		initLogContentSelection({ logger: { ...noopLogger, info } })({ saveAttemptId: FRESH, selection: await prepare({ url: URL }) });

		const logged = JSON.parse(String(info.mock.calls[0]?.[0]).split("comparison completed ")[1]);
		expect(logged).toMatchObject({ selectedCandidateId: "live", outcome: "selected", selectionRule: "lone-body", judgedBodies: 0, reason: "the only candidate holds 100 words or more and the article has no content yet" });
		expect(logged.audit).toBeUndefined();
		expect(logged.candidates).toMatchObject([{ id: "live", readable: true }]);
	});

	it("reports the selection rule, the judge's reason and an honest readability for a capture selected over a none verdict", async () => {
		const capture = source("tier-0", "capture");
		const { prepare } = setup({ listAvailableTierSources: async () => [capture, notFoundLive()] });
		const selection = await prepare({ url: URL });
		const info = jest.fn();

		initLogContentSelection({ logger: { ...noopLogger, info } })({ saveAttemptId: FRESH, selection });

		const logged = JSON.parse(String(info.mock.calls[0]?.[0]).split("comparison completed ")[1]);
		expect(logged).toMatchObject({ selectedCandidateId: "capture", outcome: "selected", selectionRule: "own-capture-over-verdict", reason: "No readable article", ownCaptureFailed: false });
		expect(logged.candidates.find((candidate: { id: string }) => candidate.id === "capture")).toMatchObject({ readable: false, fresh: true });
	});

	it("reports a reader's readable capture that selection failed", async () => {
		const blankLive = source("tier-1", "blank-live", { html: "<div></div>" });
		blankLive.metadata.wordCount = 0;
		const { prepare } = setup({
			listAvailableTierSources: async () => [source("tier-0", "capture"), blankLive],
			selectMostCompleteContent: async () => ({ kind: "winner", candidateId: cid("blank-live"), reason: "The live page is the article" }),
		});
		const info = jest.fn();

		initLogContentSelection({ logger: { ...noopLogger, info } })({ saveAttemptId: FRESH, selection: await prepare({ url: URL }) });

		expect(info).toHaveBeenCalledWith(expect.stringContaining('"outcome":"no-readable","selectionRule":"judge","judgedBodies":2,"reason":"The live page is the article","ownCaptureFailed":true'));
	});

	it("writes a breach line that every term of the own-capture alarm's filter matches", async () => {
		const blankLive = source("tier-1", "blank-live", { html: "<div></div>" });
		blankLive.metadata.wordCount = 0;
		const { prepare } = setup({
			listAvailableTierSources: async () => [source("tier-0", "capture"), blankLive],
			selectMostCompleteContent: async () => ({ kind: "winner", candidateId: cid("blank-live"), reason: "The live page is the article" }),
		});
		const info = jest.fn();

		initLogContentSelection({ logger: { ...noopLogger, info } })({ saveAttemptId: FRESH, selection: await prepare({ url: URL }) });

		const line = String(info.mock.calls[0]?.[0]);
		expect(OWN_CAPTURE_FAILED_METRIC.terms.filter((term) => !line.includes(term))).toEqual([]);
		expect(OWN_CAPTURE_FAILED_METRIC.filterPattern).toBe('"[ArchiveSaveAttempt] comparison completed" "\\"ownCaptureFailed\\":true"');
	});

	it("correlates the exact fresh CAPTCHA and retained prior winner without claiming challenge readability", async () => {
		const previous = source("tier-0", "previous");
		previous.metadata.attemptId = SaveAttemptIdSchema.parse("earlier");
		const wrapper = source("tier-2", "captcha", { evaluationHtml: "<html>Verify you are human</html>" });
		wrapper.metadata.evaluationLocation = "articles/example/sources/tier-2.html.candidates/hash/evaluation.html";
		wrapper.metadata.httpStatus = 403;
		const { prepare } = setup({ loadArticle: async () => article({ contentSelection: { tier: "tier-0", candidateId: cid("previous") } }), listAvailableTierSources: async () => [previous, wrapper] });
		const selection = await prepare({ url: URL });
		const info = jest.fn();
		initLogContentSelection({ logger: { ...noopLogger, info } })({ saveAttemptId: FRESH, selection, liveAttempt: { outcome: "no-body" } });
		expect(info).toHaveBeenCalledWith(expect.stringContaining(JSON.stringify({ id: "captcha", kind: "wrapper", originalUrl: URL, sourceUrl: ARCHIVE, contentHash: wrapper.metadata.contentHash, httpStatus: 403, readable: false, fresh: true, fetchedAt: NOW, evaluationLocation: wrapper.metadata.evaluationLocation })));
		expect(info).toHaveBeenCalledWith(expect.stringContaining('"selectedCandidateId":"previous","outcome":"retained"'));
	});
	it("retains the stored legacy canonical after a fresh tier-1 slot replaces its sidecar", async () => {
		const html = "<p>A complete earlier article with useful content</p>";
		const fresh = source("tier-1", "challenge", { html: "<p>Verify you are human</p>" });
		const { prepare } = setup({ loadArticle: async () => article({ contentSelection: { tier: "tier-1" }, freshness: { contentFetchedAt: NOW, canonicalContentHash: computeCanonicalContentHash(html) } }), listAvailableTierSources: async () => [fresh], readCanonicalContent: async () => ({ content: html }) });
		const result = await prepare({ url: URL, candidates: [{ id: cid("challenge"), tier: "tier-1" }] });
		expect(result.outcome).toBe("retained");
		expect(result.selected?.html).toBe(html);
		expect(result.selected?.metadata).toMatchObject({ attemptId: "legacy-direct-canonical", authorUserId: undefined });
		expect(result.sources).toHaveLength(2);
	});

	it("attributes a stored legacy capture to the author of the unreplaced legacy tier-0 sidecar", async () => {
		const html = "<p>The canonical reader built from the earlier capture.</p>";
		const sidecar: TierSource = { tier: "tier-0", html: "<p>The raw earlier capture.</p>", metadata: { ...baseMetadata, authorUserId: "alice" } };
		const { prepare } = setup({ loadArticle: async () => article({ contentSelection: { tier: "tier-0" }, freshness: { contentFetchedAt: NOW, canonicalContentHash: computeCanonicalContentHash(html) } }), listAvailableTierSources: async () => [sidecar], readCanonicalContent: async () => ({ content: html }) });
		const result = await prepare({ url: URL });
		expect(result.selected?.html).toBe(html);
		expect(result.selected?.metadata).toMatchObject({ attemptId: "legacy-direct-canonical", kind: "extension", authorUserId: "alice" });
	});

	it("does not build the stored legacy capture under a co-saver whose candidate replaced the tier-0 pointer", async () => {
		const html = "<p>The first author's capture stored before candidates existed.</p>";
		const coSaver = source("tier-0", "bob-capture", { html: "<p>Verify you are human</p>" });
		coSaver.metadata.authorUserId = "bob";
		const { prepare } = setup({ loadArticle: async () => article({ contentSelection: { tier: "tier-0" }, freshness: { contentFetchedAt: NOW, canonicalContentHash: computeCanonicalContentHash(html) } }), listAvailableTierSources: async () => [coSaver], readCanonicalContent: async () => ({ content: html }) });
		const result = await prepare({ url: URL, candidates: [{ id: cid("bob-capture"), tier: "tier-0" }] });
		expect(result.sources.map((candidate) => candidate.metadata.id)).toEqual([cid("bob-capture")]);
		expect(result.outcome).toBe("no-readable");
		expect(result.legacyCanonicalWithheld).toBe(true);
	});

	it("leaves an erased legacy capture out once its removal cleared the stored hash", async () => {
		const erased = "<p>The extension capture its author asked to remove.</p>";
		const survivingCrawl: TierSource = { tier: "tier-1", html: "<p>The crawl stored before candidates carried provenance.</p>", metadata: baseMetadata };
		const readCanonicalContent = jest.fn(async () => ({ content: erased }));
		const { prepare } = setup({
			loadArticle: async () => article({ contentSelection: { tier: "tier-0" }, freshness: { contentFetchedAt: NOW, canonicalContentHash: undefined } }),
			listAvailableTierSources: async () => [survivingCrawl], readCanonicalContent,
		});
		const result = await prepare({ url: URL });
		expect(readCanonicalContent).toHaveBeenCalledTimes(0);
		expect(result.sources).toEqual([]);
		expect(result.outcome).toBe("no-readable");
	});

	it.each([undefined, { content: "<p>An unrelated body with a different hash</p>" }])("refuses absent or hash-mismatched legacy canonical bytes: %j", async (persisted) => {
		const { prepare } = setup({ loadArticle: async () => article({ contentSelection: { tier: "tier-1" }, freshness: { contentFetchedAt: NOW, canonicalContentHash: "expected-hash" } }), readCanonicalContent: async () => persisted });
		expect((await prepare({ url: URL })).outcome).toBe("no-readable");
	});

	it("retains the hash-matched direct legacy reader when its display URL is a publisher URL", async () => {
		const html = "<p>The complete reader survives the overwritten source slot.</p>";
		const fresh = source("tier-1", "challenge", { html: "<p>Verify you are human</p>" });
		const readCanonicalContent = jest.fn(async () => ({ content: html }));
		const { prepare } = setup({
			loadArticle: async () => article({ contentSelection: { tier: "tier-1", displayUrl: `${URL}?edition=print` }, freshness: { contentFetchedAt: NOW, canonicalContentHash: computeCanonicalContentHash(html) } }),
			listAvailableTierSources: async () => [fresh], readCanonicalContent,
		});
		const result = await prepare({ url: URL, candidates: [{ id: cid("challenge"), tier: "tier-1" }] });
		expect(readCanonicalContent).toHaveBeenCalledWith(URL);
		expect(result.outcome).toBe("retained");
		expect(result.selected?.html).toBe(html);
		expect(result.selected?.metadata).toMatchObject({ attemptId: "legacy-direct-canonical", originalUrl: URL, sourceUrl: URL, kind: "live" });
	});

	it("retains a legacy direct canonical pinned to a wrapper afterwards when both fresh candidates are unreadable", async () => {
		const html = "<p>The complete direct article stored before the wrapper was pinned.</p>";
		const live = source("tier-1", "dead-origin", { html: "<p>Not found</p>" });
		const wrapper = source("tier-2", "challenge", { html: "<p>Verify you are human</p>" });
		const { prepare } = setup({
			loadArticle: async () => article({ contentSelection: { tier: "tier-1", contentSourceUrl: ARCHIVE, sourceOriginalUrl: URL, directContentBeforePin: true }, freshness: { contentFetchedAt: NOW, canonicalContentHash: computeCanonicalContentHash(html) } }),
			listAvailableTierSources: async () => [live, wrapper], readCanonicalContent: async () => ({ content: html }),
		});
		const result = await prepare({ url: URL, candidates: [{ id: cid("dead-origin"), tier: "tier-1" }, { id: cid("challenge"), tier: "tier-2" }] });
		expect(result.outcome).toBe("retained");
		expect(result.selected?.html).toBe(html);
		expect(result.selected?.metadata).toMatchObject({ attemptId: "legacy-direct-canonical", originalUrl: URL, sourceUrl: URL, kind: "live" });
		expect(result.sources).toHaveLength(3);
	});

	it("retains a listed legacy direct canonical that was pinned to a wrapper afterwards", async () => {
		const legacy: TierSource = { tier: "tier-1", html: "<p>Legacy direct article</p>", metadata: baseMetadata };
		const { prepare } = setup({
			loadArticle: async () => article({ contentSelection: { tier: "tier-1", contentSourceUrl: ARCHIVE, sourceOriginalUrl: URL, directContentBeforePin: true }, freshness: { contentFetchedAt: NOW, canonicalContentHash: computeCanonicalContentHash(legacy.html) } }),
			listAvailableTierSources: async () => [legacy],
		});
		const result = await prepare({ url: URL });
		expect(result.outcome).toBe("retained");
		expect(result.selected?.metadata).toMatchObject({ attemptId: "legacy-direct-canonical", originalUrl: URL, sourceUrl: URL, kind: "live" });
	});

	it("still refuses the stored bytes of a row that carried a wrapper pin before content provenance existed", async () => {
		const legacy: TierSource = { tier: "tier-1", html: "<p>Possibly archive bytes stored as live</p>", metadata: baseMetadata };
		const readCanonicalContent = jest.fn(async () => ({ content: legacy.html }));
		const { prepare } = setup({
			loadArticle: async () => article({ contentSelection: { tier: "tier-1", contentSourceUrl: ARCHIVE, sourceOriginalUrl: URL }, freshness: { contentFetchedAt: NOW, canonicalContentHash: computeCanonicalContentHash(legacy.html) } }),
			listAvailableTierSources: async () => [legacy], readCanonicalContent,
		});
		const result = await prepare({ url: URL });
		expect(result.outcome).toBe("no-readable");
		expect(result.sources).toEqual([]);
		expect(readCanonicalContent).not.toHaveBeenCalled();
	});

	it("keeps the committed wrapper canonical when its source cannot be re-resolved", async () => {
		const committed = source("tier-2", "committed-archive");
		committed.metadata.attemptId = SaveAttemptIdSchema.parse("earlier");
		const fresh = source("tier-1", "challenge", { html: "<p>Verify you are human</p>" });
		const verify = jest.fn<ReturnType<Dependencies["verifyWrapperSource"]>, Parameters<Dependencies["verifyWrapperSource"]>>().mockResolvedValue(undefined);
		const { prepare } = setup({
			loadArticle: async () => article({ contentSelection: { revision: 3, candidateId: cid("committed-archive"), tier: "tier-2" } }),
			listAvailableTierSources: async () => [committed, fresh], verifyWrapperSource: verify,
		});
		const result = await prepare({ url: URL, candidates: [{ id: cid("challenge"), tier: "tier-1" }] });
		expect(result.outcome).toBe("retained");
		expect(result.selected).toEqual(committed);
		expect(verify).not.toHaveBeenCalled();
	});

	it("does not promote an old archive-bearing sidecar through the legacy canonical fallback", async () => {
		const legacy: TierSource = { tier: "tier-1", html: "<p>Old archive copy</p>", metadata: { ...baseMetadata, sourceUrl: ARCHIVE } };
		const readCanonicalContent = jest.fn(async () => ({ content: legacy.html }));
		const { prepare } = setup({ loadArticle: async () => article({ contentSelection: { tier: "tier-1" }, freshness: { contentFetchedAt: NOW, canonicalContentHash: computeCanonicalContentHash(legacy.html) } }), listAvailableTierSources: async () => [legacy], readCanonicalContent });
		expect((await prepare({ url: URL })).outcome).toBe("no-readable");
		expect(readCanonicalContent).not.toHaveBeenCalled();
	});


	describe("when every candidate's prose matches the stored canonical", () => {
		const prose = "<p>Airmanship is the skill and knowledge applied by aviators.</p>";
		const legacyArticle = (html: string) => article({ contentSelection: { tier: "tier-1" }, freshness: { contentFetchedAt: NOW, canonicalContentHash: computeCanonicalContentHash(html) } });

		it("keeps the canonical without asking the judge", async () => {
			const fresh = source("tier-1", "fresh", { html: prose });
			const select = jest.fn<ReturnType<Dependencies["selectMostCompleteContent"]>, Parameters<Dependencies["selectMostCompleteContent"]>>();
			const { prepare } = setup({ loadArticle: async () => legacyArticle(prose), listAvailableTierSources: async () => [fresh], readCanonicalContent: async () => ({ content: prose }), selectMostCompleteContent: select });

			const result = await prepare({ url: URL, candidates: [{ id: cid("fresh"), tier: "tier-1" }] });

			expect(select).not.toHaveBeenCalled();
			expect(result).toMatchObject({ outcome: "retained", selectionRule: "unchanged-content", reason: "prose unchanged from the canonical", audit: undefined });
			expect(result.selected?.metadata.attemptId).toBe("legacy-direct-canonical");
			expect(result.readableIds).toEqual(new Set(result.sources.map((candidate) => candidate.metadata.id)));
		});

		it("selects the fresh candidate without asking the judge when its media differ", async () => {
			const fresh = source("tier-1", "fresh", { html: `${prose}<img src="https://upload.example/new.jpg">` });
			const select = jest.fn<ReturnType<Dependencies["selectMostCompleteContent"]>, Parameters<Dependencies["selectMostCompleteContent"]>>();
			const stored = `${prose}<img src="https://upload.example/old.jpg">`;
			const { prepare } = setup({ loadArticle: async () => legacyArticle(stored), listAvailableTierSources: async () => [fresh], readCanonicalContent: async () => ({ content: stored }), selectMostCompleteContent: select });

			const result = await prepare({ url: URL, candidates: [{ id: cid("fresh"), tier: "tier-1" }] });

			expect(select).not.toHaveBeenCalled();
			expect(result).toMatchObject({ outcome: "selected", selectionRule: "unchanged-content" });
			expect(result.selected?.metadata.id).toBe("fresh");
		});

		it("keeps the canonical when a re-save stored the same images under its own attempt path", async () => {
			const withImage = (attempt: string) => `${prose}<img src="https://cdn.test/content/article-id/images/attempts/${attempt.repeat(32)}/${"c".repeat(32)}.png">`;
			const canonical = source("tier-1", "canonical", { html: withImage("a") });
			const fresh = source("tier-1", "fresh", { html: withImage("b") });
			const select = jest.fn<ReturnType<Dependencies["selectMostCompleteContent"]>, Parameters<Dependencies["selectMostCompleteContent"]>>();
			const { prepare } = setup({
				loadArticle: async () => article({ contentSelection: { revision: 1, candidateId: canonical.metadata.id, tier: "tier-1" }, freshness: { contentFetchedAt: NOW, canonicalContentHash: computeCanonicalContentHash(canonical.html) } }),
				listAvailableTierSources: async () => [canonical, fresh],
				selectMostCompleteContent: select,
			});

			const result = await prepare({ url: URL, candidates: [{ id: cid("fresh"), tier: "tier-1" }] });

			expect(select).not.toHaveBeenCalled();
			expect(result).toMatchObject({ outcome: "retained", selectionRule: "unchanged-content" });
			expect(result.selected?.metadata.id).toBe("canonical");
		});
	});

	describe("a recrawl that adds a PDF page image", () => {
		const text = "<p>5 min Ø 30 min- 3 hr</p>";
		const page = `<section><figure><img src="https://cdn.example.com/content/article/images/attempts/abc/one.jpg" alt="PDF · 1"><figcaption>PDF · 1</figcaption></figure>${text}</section>`;

		it.each([
			{ name: "the OCR changed", before: text, after: page.replace(text, "<p>A different page.</p>") },
			{ name: "the caption names another page", before: text, after: page.replace(">PDF · 1<", ">PDF · 2<") },
			{ name: "the caption is prose", before: text, after: page.replace(">PDF · 1<", ">Map legend<") },
			{ name: "the image lacks a crawl attempt path", before: text, after: page.replace("/images/attempts/", "/photos/") },
			{ name: "an existing figure would disappear", before: `<img src="https://example.com/old.jpg">${text}`, after: page },
		])("still asks the judge when $name", async ({ before, after }) => {
			const previous = source("tier-1", "previous", { html: before });
			previous.metadata.attemptId = SaveAttemptIdSchema.parse("earlier");
			const fresh = source("tier-1", "fresh", { html: after });
			const { prepare } = setup({
				loadArticle: async () => article({
					contentSelection: { revision: 1, candidateId: previous.metadata.id, tier: previous.tier },
					freshness: { contentFetchedAt: NOW, canonicalContentHash: computeCanonicalContentHash(before) },
				}),
				listAvailableTierSources: async () => [previous, fresh],
			});

			const result = await prepare({ url: URL, mode: "recrawl", candidates: [{ id: fresh.metadata.id, tier: fresh.tier }] });

			expect(result).toMatchObject({ outcome: "retained", selectionRule: "judge", judgedBodies: 2 });
		});
	});

	describe("a refresh whose fresh body is near-identical to the canonical", () => {
		const facts = (count: number) => Array.from({ length: count }, (_, index) => `<p>Fact ${index + 1} holds.</p>`).join("");
		const storedBody = facts(200);
		const editedBody = `${facts(199)}<p>Fact 200 holds today.</p>`;
		const judgeFake = () => jest.fn<ReturnType<Dependencies["selectMostCompleteContent"]>, Parameters<Dependencies["selectMostCompleteContent"]>>();
		const storedCanonical = (tier: VerifiedTierSource["tier"] = "tier-1") => {
			const canonical = source(tier, "canonical", { html: storedBody });
			canonical.metadata.attemptId = SaveAttemptIdSchema.parse("earlier");
			return canonical;
		};
		const rowFor = (canonical: VerifiedTierSource) => article({ contentSelection: { revision: 1, candidateId: canonical.metadata.id, tier: canonical.tier }, freshness: { contentFetchedAt: NOW, canonicalContentHash: computeCanonicalContentHash(canonical.html) } });
		const refreshOf = (candidate: string) => ({ url: URL, mode: "refresh" as const, refresh: { contentFetchedAt: NOW }, candidates: [{ id: cid(candidate), tier: "tier-1" as const }] });

		it("takes the fresh body without asking the judge", async () => {
			const canonical = storedCanonical();
			const select = judgeFake();
			const { prepare } = setup({ loadArticle: async () => rowFor(canonical), listAvailableTierSources: async () => [canonical, source("tier-1", "fresh", { html: editedBody })], selectMostCompleteContent: select });

			const result = await prepare(refreshOf("fresh"));

			expect(select).not.toHaveBeenCalled();
			expect(result).toMatchObject({ outcome: "selected", selectionRule: "near-identical-refresh", reason: "the refreshed body is near-identical to the canonical", judgedBodies: 0, audit: undefined });
			expect(result.selected?.metadata.id).toBe("fresh");
			expect(result.readableIds).toEqual(new Set([cid("canonical"), cid("fresh")]));
		});

		it.each(["save", "recrawl"] as const)("asks the judge for the same pair on a %s", async (mode) => {
			const canonical = storedCanonical();
			const select = judgeFake().mockResolvedValue({ kind: "winner", candidateId: cid("fresh"), reason: "Judged" });
			const { prepare } = setup({ loadArticle: async () => rowFor(canonical), listAvailableTierSources: async () => [canonical, source("tier-1", "fresh", { html: editedBody })], selectMostCompleteContent: select });

			const result = await prepare({ url: URL, mode, candidates: [{ id: cid("fresh"), tier: "tier-1" }] });

			expect(select).toHaveBeenCalledTimes(1);
			expect(result.selectionRule).toBe("judge");
		});

		it.each([
			{ beside: "a tapped capture", third: () => source("tier-0", "capture") },
			{ beside: "an automatic capture", third: automaticCapture },
			{ beside: "an archive copy", third: () => source("tier-2", "archive") },
		])("asks the judge when $beside is beside the pair", async ({ third }) => {
			const canonical = storedCanonical();
			const select = judgeFake().mockResolvedValue({ kind: "winner", candidateId: cid("fresh"), reason: "Judged" });
			const { prepare } = setup({ loadArticle: async () => rowFor(canonical), listAvailableTierSources: async () => [canonical, source("tier-1", "fresh", { html: editedBody }), third()], selectMostCompleteContent: select });

			const result = await prepare(refreshOf("fresh"));

			expect(select).toHaveBeenCalledTimes(1);
			expect(result.selectionRule).toBe("judge");
		});

		it.each([
			{ when: "the canonical is a capture", arrange: () => { const canonical = storedCanonical("tier-0"); return { canonical, sources: [canonical, source("tier-1", "fresh", { html: editedBody })], candidate: "fresh" }; } },
			{ when: "the only source beside the canonical is a capture", arrange: () => { const canonical = storedCanonical(); return { canonical, sources: [canonical, source("tier-0", "capture", { html: editedBody })], candidate: "canonical" }; } },
		])("asks the judge when $when", async ({ arrange }) => {
			const { canonical, sources, candidate } = arrange();
			const select = judgeFake().mockResolvedValue({ kind: "winner", candidateId: cid("canonical"), reason: "Judged" });
			const { prepare } = setup({ loadArticle: async () => rowFor(canonical), listAvailableTierSources: async () => sources, selectMostCompleteContent: select });

			const result = await prepare(refreshOf(candidate));

			expect(select).toHaveBeenCalledTimes(1);
			expect(result.selectionRule).toBe("judge");
		});

		it.each(["canonical", "fresh"] as const)("asks the judge when the %s body is of a wrapper host", async (wrapped) => {
			const canonical = storedCanonical();
			const fresh = source("tier-1", "fresh", { html: editedBody });
			(wrapped === "canonical" ? canonical : fresh).metadata.sourceUrl = ARCHIVE;
			const select = judgeFake().mockResolvedValue({ kind: "winner", candidateId: cid("fresh"), reason: "Judged" });
			const { prepare } = setup({ loadArticle: async () => rowFor(canonical), listAvailableTierSources: async () => [canonical, fresh], selectMostCompleteContent: select });

			const result = await prepare(refreshOf("fresh"));

			expect(select).toHaveBeenCalledTimes(1);
			expect(result.selectionRule).toBe("judge");
		});

		it("asks the judge when the fresh body has no readable words", async () => {
			const canonical = storedCanonical();
			const select = judgeFake().mockResolvedValue({ kind: "winner", candidateId: cid("canonical"), reason: "Judged" });
			const { prepare } = setup({ loadArticle: async () => rowFor(canonical), listAvailableTierSources: async () => [canonical, withWordCount(source("tier-1", "fresh", { html: editedBody }), 0)], selectMostCompleteContent: select });

			const result = await prepare(refreshOf("fresh"));

			expect(select).toHaveBeenCalledTimes(1);
			expect(result.selectionRule).toBe("judge");
		});

		it("asks the judge when fewer than 0.99 of the sentences are shared", async () => {
			const canonical = storedCanonical();
			const rewritten = `${facts(196)}<p>Fact 197 holds today.</p><p>Fact 198 holds today.</p><p>Fact 199 holds today.</p><p>Fact 200 holds today.</p>`;
			const select = judgeFake().mockResolvedValue({ kind: "winner", candidateId: cid("fresh"), reason: "Judged" });
			const { prepare } = setup({ loadArticle: async () => rowFor(canonical), listAvailableTierSources: async () => [canonical, source("tier-1", "fresh", { html: rewritten })], selectMostCompleteContent: select });

			const result = await prepare(refreshOf("fresh"));

			expect(select).toHaveBeenCalledTimes(1);
			expect(result.selectionRule).toBe("judge");
		});

	});

	it("asks the judge when any candidate's prose differs from the stored canonical", async () => {
		const fresh = source("tier-1", "fresh", { html: "<p>Airmanship, revised with a new section on crew resource management.</p>" });
		const stored = "<p>Airmanship is the skill and knowledge applied by aviators.</p>";
		const select = jest.fn<ReturnType<Dependencies["selectMostCompleteContent"]>, Parameters<Dependencies["selectMostCompleteContent"]>>()
			.mockResolvedValue({ kind: "winner", candidateId: cid("fresh"), reason: "Adds a section" });
		const { prepare } = setup({
			loadArticle: async () => article({ contentSelection: { tier: "tier-1" }, freshness: { contentFetchedAt: NOW, canonicalContentHash: computeCanonicalContentHash(stored) } }),
			listAvailableTierSources: async () => [fresh], readCanonicalContent: async () => ({ content: stored }), selectMostCompleteContent: select,
		});

		const result = await prepare({ url: URL, candidates: [{ id: cid("fresh"), tier: "tier-1" }] });

		expect(select).toHaveBeenCalledTimes(1);
		expect(result).toMatchObject({ outcome: "selected", selectionRule: "judge" });
	});
});

describe("candidates sharing a content hash", () => {
	const judgeFake = () => jest.fn<ReturnType<Dependencies["selectMostCompleteContent"]>, Parameters<Dependencies["selectMostCompleteContent"]>>();
	const logged = (selection: Awaited<ReturnType<ReturnType<typeof setup>["prepare"]>>) => {
		const info = jest.fn();
		initLogContentSelection({ logger: { ...noopLogger, info } })({ saveAttemptId: FRESH, selection });
		return JSON.parse(String(info.mock.calls[0]?.[0]).split("comparison completed ")[1]);
	};

	it("sends the live copy's body once for byte-identical candidates and ties them on the judge's winner", async () => {
		const live = source("tier-1", "live");
		const select = judgeFake().mockResolvedValue({ kind: "winner", candidateId: cid("live"), reason: "Same article" });
		const { prepare } = setup({ listAvailableTierSources: async () => [source("tier-0", "extension"), live], selectMostCompleteContent: select });

		const result = await prepare({ url: URL, candidates: [{ id: cid("extension"), tier: "tier-0" }, { id: cid("live"), tier: "tier-1" }] });

		expect(select.mock.calls).toEqual([[{ url: URL, candidates: [{ id: cid("live"), tier: "tier-1", title: "Article", wordCount: 100, html: live.html, httpStatus: undefined }] }]]);
		expect(result).toMatchObject({ selectionRule: "judge", outcome: "selected", judgedBodies: 1 });
		expect(result.selected?.metadata.id).toBe("live");
		expect(result.readableIds).toEqual(new Set(["extension", "live"]));
	});

	it("judges the live copy in place of a byte-identical wrapper copy listed before it", async () => {
		const select = judgeFake().mockResolvedValue({ kind: "winner", candidateId: cid("live"), reason: "Same article" });
		const { prepare } = setup({ listAvailableTierSources: async () => [source("tier-2", "wrapper"), withWordCount(source("tier-1", "live"), 99)], selectMostCompleteContent: select });

		const result = await prepare({ url: URL });

		expect(select.mock.calls.map(([params]) => params.candidates.map((candidate) => candidate.id))).toEqual([["live"]]);
		expect(result.selected?.metadata.id).toBe("live");
		expect(result.readableIds).toEqual(new Set(["wrapper", "live"]));
	});

	it("keeps the judge's rejection of a byte-identical wrapper and live pair", async () => {
		const { prepare } = setup({ listAvailableTierSources: async () => [source("tier-2", "wrapper"), withWordCount(source("tier-1", "live"), 99)] });

		const result = await prepare({ url: URL });

		expect(result).toMatchObject({ selected: undefined, outcome: "no-readable", selectionRule: "judge", judgedBodies: 1 });
		expect(result.readableIds.size).toBe(0);
	});

	it("selects the reader's capture over a none verdict on the live copy that shares its bytes", async () => {
		const { prepare } = setup({ listAvailableTierSources: async () => [source("tier-0", "capture"), source("tier-1", "live")] });

		const result = await prepare({ url: URL, candidates: [{ id: cid("capture"), tier: "tier-0" }, { id: cid("live"), tier: "tier-1" }] });

		expect(result).toMatchObject({ outcome: "selected", selectionRule: "own-capture-over-verdict", ownCaptureFailed: false, judgedBodies: 1 });
		expect(result.selected?.metadata.id).toBe("capture");
	});

	it("never trades the reader's readable capture for a live copy whose parsed body is blank", async () => {
		const page = "<html><body><p>Complete article</p></body></html>";
		const blankLive = source("tier-1", "live", { html: "", evaluationHtml: page });
		blankLive.metadata.wordCount = 0;
		const select = judgeFake().mockResolvedValue({ kind: "winner", candidateId: cid("live"), reason: "The page is the article" });
		const { prepare } = setup({ listAvailableTierSources: async () => [source("tier-0", "capture", { evaluationHtml: page }), blankLive], selectMostCompleteContent: select });

		const result = await prepare({ url: URL, candidates: [{ id: cid("capture"), tier: "tier-0" }, { id: cid("live"), tier: "tier-1" }] });

		expect(select.mock.calls.map(([params]) => params.candidates.map((candidate) => candidate.id))).toEqual([["live"]]);
		expect(result).toMatchObject({ outcome: "selected", selectionRule: "judge", ownCaptureFailed: false, judgedBodies: 1 });
		expect(result.selected?.metadata.id).toBe("capture");
	});

	describe("beside a candidate with different bytes", () => {
		const sources = () => [source("tier-0", "extension"), source("tier-1", "live"), source("tier-1", "other", { html: "<p>A different article body</p>" })];

		it("sends one body per distinct hash in listed order and expands a tie to every member", async () => {
			const select = judgeFake().mockResolvedValue({ kind: "tie", candidateIds: [cid("live"), cid("other")], reason: "Equal" });
			const { prepare } = setup({ listAvailableTierSources: async () => sources(), selectMostCompleteContent: select });

			const result = await prepare({ url: URL });

			expect(select.mock.calls.map(([params]) => params.candidates.map((candidate) => candidate.id))).toEqual([["live", "other"]]);
			expect(result).toMatchObject({ selectionRule: "judge", judgedBodies: 2 });
			expect(result.readableIds).toEqual(new Set(["extension", "live", "other"]));
		});

		it("keeps a winner on the different body a winner", async () => {
			const { prepare } = setup({ listAvailableTierSources: async () => sources(), selectMostCompleteContent: async () => ({ kind: "winner", candidateId: cid("other"), reason: "More complete" }) });

			const result = await prepare({ url: URL });

			expect(result.selected?.metadata.id).toBe("other");
			expect(result.readableIds).toEqual(new Set(["other"]));
		});
	});

	it("logs one judged body for a byte-identical pair", async () => {
		const { prepare } = setup({ listAvailableTierSources: async () => [source("tier-2", "wrapper"), withWordCount(source("tier-1", "live"), 99)] });

		expect(logged(await prepare({ url: URL }))).toMatchObject({ selectionRule: "judge", judgedBodies: 1 });
	});

	it("logs no judged body for a first capture served without the judge", async () => {
		const { prepare } = setup({ listAvailableTierSources: async () => [source("tier-0", "capture")] });

		expect(logged(await prepare({ url: URL }))).toMatchObject({ selectionRule: "first-capture", judgedBodies: 0 });
	});
});

describe("candidates whose prose is identical", () => {
	const judgeFake = () => jest.fn<ReturnType<Dependencies["selectMostCompleteContent"]>, Parameters<Dependencies["selectMostCompleteContent"]>>();
	const judgedIds = (select: ReturnType<typeof judgeFake>) => select.mock.calls.map(([params]) => params.candidates.map((candidate) => candidate.id));
	const tracker = (id: string, html = "<div><p>Complete article</p></div>") => source("tier-2", id, { html });

	it("sends the judge one body for a live copy and a tracker copy of the same prose in different markup", async () => {
		const select = judgeFake().mockResolvedValue({ kind: "winner", candidateId: cid("live"), reason: "The article" });
		const { prepare } = setup({ listAvailableTierSources: async () => [withWordCount(source("tier-1", "live"), 99), tracker("wrapper")], selectMostCompleteContent: select });

		const result = await prepare({ url: URL });

		expect(judgedIds(select)).toEqual([["live"]]);
		expect(result).toMatchObject({ outcome: "selected", selectionRule: "judge", judgedBodies: 1 });
		expect(result.selected?.metadata.id).toBe("live");
		expect(result.readableIds).toEqual(new Set(["live", "wrapper"]));
	});

	it("keeps the judge's rejection of a live copy and a tracker copy of the same prose", async () => {
		const { prepare } = setup({ listAvailableTierSources: async () => [withWordCount(source("tier-1", "live"), 99), tracker("wrapper")] });

		const result = await prepare({ url: URL });

		expect(result).toMatchObject({ selected: undefined, outcome: "no-readable", selectionRule: "judge", judgedBodies: 1 });
		expect(result.readableIds.size).toBe(0);
	});

	it("selects the fresh live copy over a canonical with other prose and other media when the judge ties them", async () => {
		const canonical = source("tier-1", "canonical", { html: '<p>The first edition</p><img src="https://cdn.example/old.jpg">' });
		canonical.metadata.attemptId = SaveAttemptIdSchema.parse("earlier");
		const select = judgeFake().mockResolvedValue({ kind: "tie", candidateIds: [cid("canonical"), cid("live")], reason: "Equal" });
		const { prepare } = setup({
			loadArticle: async () => article({ contentSelection: { revision: 2, tier: "tier-1", candidateId: cid("canonical") }, freshness: { contentFetchedAt: NOW, canonicalContentHash: computeCanonicalContentHash(canonical.html) } }),
			listAvailableTierSources: async () => [
				canonical,
				source("tier-1", "live", { html: '<p>The second edition</p><img src="https://cdn.example/new.jpg">' }),
				tracker("wrapper", '<div><p>The second edition</p><img src="https://archive.ph/new.jpg"></div>'),
			],
			selectMostCompleteContent: select,
		});

		const result = await prepare({ url: URL, candidates: [{ id: cid("live"), tier: "tier-1" }, { id: cid("wrapper"), tier: "tier-2" }] });

		expect(judgedIds(select)).toEqual([["canonical", "live"]]);
		expect(result.readableIds).toEqual(new Set(["canonical", "live", "wrapper"]));
		expect(result).toMatchObject({ outcome: "selected", selectionRule: "judge", judgedBodies: 2 });
		expect(result.selected?.metadata.id).toBe("live");
	});

	it("selects the reader's capture over a none verdict judged on a tracker copy listed before it", async () => {
		const select = judgeFake().mockResolvedValue({ kind: "none", reason: "No readable article" });
		const { prepare } = setup({ listAvailableTierSources: async () => [tracker("wrapper"), source("tier-0", "capture")], selectMostCompleteContent: select });

		const result = await prepare({ url: URL, candidates: [{ id: cid("wrapper"), tier: "tier-2" }, { id: cid("capture"), tier: "tier-0" }] });

		expect(judgedIds(select)).toEqual([["wrapper"]]);
		expect(result).toMatchObject({ outcome: "selected", selectionRule: "own-capture-over-verdict", ownCaptureFailed: false });
		expect(result.selected?.metadata.id).toBe("capture");
	});

	it("expands a tie on two judged bodies to the three candidates behind them", async () => {
		const select = judgeFake().mockResolvedValue({ kind: "tie", candidateIds: [cid("live"), cid("other")], reason: "Equal" });
		const { prepare } = setup({
			listAvailableTierSources: async () => [tracker("wrapper"), source("tier-1", "live"), source("tier-1", "other", { html: "<p>A different article body</p>" })],
			selectMostCompleteContent: select,
		});

		const result = await prepare({ url: URL });

		expect(judgedIds(select)).toEqual([["live", "other"]]);
		expect(result.readableIds).toEqual(new Set(["wrapper", "live", "other"]));
		expect(result).toMatchObject({ selectionRule: "judge", judgedBodies: 2 });
	});

	it("judges a blank capture and a media-only body apart although neither holds prose", async () => {
		const mediaOnly = source("tier-1", "photo-essay", { html: '<figure><img src="https://cdn.example/a.jpg"></figure>' });
		mediaOnly.metadata.wordCount = 0;
		const select = judgeFake().mockResolvedValue({ kind: "winner", candidateId: cid("photo-essay"), reason: "The photo essay is the article" });
		const { prepare } = setup({ listAvailableTierSources: async () => [blankCapture(), mediaOnly], selectMostCompleteContent: select });

		const result = await prepare({ url: URL });

		expect(judgedIds(select)).toEqual([["blank", "photo-essay"]]);
		expect(result).toMatchObject({ selectionRule: "judge", judgedBodies: 2 });
		expect(result.selected?.metadata.id).toBe("photo-essay");
	});

	it("sends one body for byte-identical copies that hold no prose", async () => {
		const blankTwin = blankCapture();
		blankTwin.metadata.id = cid("blank-twin");
		const select = judgeFake().mockResolvedValue({ kind: "none", reason: "No readable article" });
		const { prepare } = setup({ listAvailableTierSources: async () => [blankCapture(), blankTwin], selectMostCompleteContent: select });

		const result = await prepare({ url: URL });

		expect(judgedIds(select)).toEqual([["blank"]]);
		expect(result).toMatchObject({ outcome: "no-readable", judgedBodies: 1 });
	});

	it("sends one body for a blank live copy, the reader's capture of the same bytes and a tracker copy of the capture's prose", async () => {
		const page = "<html><body><p>Complete article</p></body></html>";
		const blankLive = source("tier-1", "live", { html: "", evaluationHtml: page });
		blankLive.metadata.wordCount = 0;
		const select = judgeFake().mockResolvedValue({ kind: "winner", candidateId: cid("live"), reason: "The page is the article" });
		const { prepare } = setup({ listAvailableTierSources: async () => [tracker("wrapper"), source("tier-0", "capture", { evaluationHtml: page }), blankLive], selectMostCompleteContent: select });

		const result = await prepare({ url: URL, candidates: [{ id: cid("wrapper"), tier: "tier-2" }, { id: cid("capture"), tier: "tier-0" }, { id: cid("live"), tier: "tier-1" }] });

		expect(judgedIds(select)).toEqual([["live"]]);
		expect(result.readableIds).toEqual(new Set(["wrapper", "capture", "live"]));
		expect(result).toMatchObject({ outcome: "selected", selectionRule: "judge", ownCaptureFailed: false, judgedBodies: 1 });
		expect(result.selected?.metadata.id).toBe("capture");
	});

	it("logs one judged body for a prose-identical pair", async () => {
		const { prepare } = setup({ listAvailableTierSources: async () => [withWordCount(source("tier-1", "live"), 99), tracker("wrapper")] });
		const info = jest.fn();

		initLogContentSelection({ logger: { ...noopLogger, info } })({ saveAttemptId: FRESH, selection: await prepare({ url: URL }) });

		expect(JSON.parse(String(info.mock.calls[0]?.[0]).split("comparison completed ")[1])).toMatchObject({ selectionRule: "judge", judgedBodies: 1 });
	});
});

describe("coverage losses in content selection", () => {
	const ENFORCE: CoverageRuleModes = { "section-coverage": "enforce" };
	const SHADOW: CoverageRuleModes = { "section-coverage": "shadow" };
	const verifiedSections = (units: number): CoverageAssessment => ({ ruleId: "section-coverage", ruleVersion: 1, mode: "enforce", repair: "none", outcome: "verified-for-scope", scope: { kind: "article", units }, covered: units });
	const lostSections = (params: { units: number; covered: number }): CoverageAssessment => ({ ruleId: "section-coverage", ruleVersion: 1, mode: "enforce", repair: "none", outcome: "known-partial", scope: { kind: "article", units: params.units }, covered: params.covered, unresolved: params.units - params.covered, reasons: ["missing-section"] });
	const withCoverage = (candidate: VerifiedTierSource, assessments: CoverageAssessment[]): VerifiedTierSource => {
		candidate.metadata.coverage = { schemaVersion: 1, sourceDigest: candidate.metadata.contentHash, outputDigest: createHash("sha256").update(candidate.html).digest("hex"), assessments };
		return candidate;
	};
	const judgeFake = () => jest.fn<ReturnType<Dependencies["selectMostCompleteContent"]>, Parameters<Dependencies["selectMostCompleteContent"]>>();
	const judgedIds = (select: ReturnType<typeof judgeFake>) => select.mock.calls.map(([params]) => params.candidates.map((candidate) => candidate.id));
	const canonicalOf = (assessments: CoverageAssessment[]) => {
		const canonical = withCoverage(source("tier-1", "canonical", { html: "<p>The canonical guide in fourteen sections</p>" }), assessments);
		canonical.metadata.attemptId = SaveAttemptIdSchema.parse("earlier");
		return canonical;
	};
	const rowFor = (canonical: VerifiedTierSource) => article({ contentSelection: { revision: 1, candidateId: canonical.metadata.id, tier: canonical.tier }, freshness: { contentFetchedAt: NOW, canonicalContentHash: computeCanonicalContentHash(canonical.html) } });
	const lossyFresh = () => withCoverage(source("tier-1", "fresh", { html: "<p>The guide with one section left</p>" }), [lostSections({ units: 14, covered: 1 })]);
	const recrawlOf = (candidate: string) => ({ url: URL, mode: "recrawl" as const, candidates: [{ id: cid(candidate), tier: "tier-1" as const }] });

	it("keeps a verified canonical over a recrawled copy that lost its sections without asking the judge", async () => {
		const canonical = canonicalOf([verifiedSections(14)]);
		const select = judgeFake();
		const { prepare } = setup({ coverageRuleModes: ENFORCE, loadArticle: async () => rowFor(canonical), listAvailableTierSources: async () => [canonical, lossyFresh()], selectMostCompleteContent: select });

		const result = await prepare(recrawlOf("fresh"));

		expect(select).not.toHaveBeenCalled();
		expect(result).toMatchObject({ outcome: "retained", selectionRule: "coverage-loss-retained", reason: "every other candidate lost sections its own source holds", judgedBodies: 0 });
		expect(result.selected?.metadata.id).toBe("canonical");
		expect(result.coverage.excludedIds).toEqual([cid("fresh")]);
	});

	it("keeps a lossy canonical when every recrawled candidate was fetched before it", async () => {
		const canonical = canonicalOf([lostSections({ units: 14, covered: 1 })]);
		const stale = withCoverage(source("tier-1", "stale", { html: "<p>An older copy with every section</p>" }), [verifiedSections(14)]);
		stale.metadata.fetchedAt = "2026-10-04T00:00:00.000Z";
		const select = judgeFake();
		const { prepare } = setup({ coverageRuleModes: ENFORCE, loadArticle: async () => rowFor(canonical), listAvailableTierSources: async () => [canonical, stale], selectMostCompleteContent: select });

		const result = await prepare(recrawlOf("stale"));

		expect(select).not.toHaveBeenCalled();
		expect(result).toMatchObject({ outcome: "retained", selectionRule: "superseded-by-canonical" });
		expect(result.selected?.metadata.id).toBe("canonical");
	});

	it("lets a verified fresh copy replace a lossy canonical and shows the judge the coverage note", async () => {
		const canonical = canonicalOf([lostSections({ units: 14, covered: 1 })]);
		const fresh = withCoverage(source("tier-1", "fresh", { html: "<p>The repaired guide with every section</p>" }), [verifiedSections(14)]);
		const select = judgeFake().mockResolvedValue({ kind: "winner", candidateId: cid("fresh"), reason: "Complete" });
		const { prepare } = setup({ coverageRuleModes: ENFORCE, loadArticle: async () => rowFor(canonical), listAvailableTierSources: async () => [canonical, fresh], selectMostCompleteContent: select });

		const result = await prepare(recrawlOf("fresh"));

		expect(judgedIds(select)).toEqual([["fresh"]]);
		expect(select.mock.calls[0]?.[0].candidates[0]).toMatchObject({ coverage: "section-coverage@1 verified-for-scope 14/14" });
		expect(result).toMatchObject({ outcome: "selected", selectionRule: "judge" });
		expect(result.selected?.metadata.id).toBe("fresh");
		expect(result.coverage.excludedIds).toEqual([cid("canonical")]);
	});

	it("excludes the lossy copy before the lone-body shortcut on a first save", async () => {
		const lossy = withCoverage(source("tier-1", "lossy", { html: "<p>The guide with one section left</p>" }), [lostSections({ units: 14, covered: 1 })]);
		const full = withCoverage(source("tier-1", "full", { html: "<p>The guide with every section</p>" }), [verifiedSections(14)]);
		const select = judgeFake();
		const { prepare } = setup({ coverageRuleModes: ENFORCE, listAvailableTierSources: async () => [lossy, full], selectMostCompleteContent: select });

		const result = await prepare({ url: URL, candidates: [{ id: cid("lossy"), tier: "tier-1" }, { id: cid("full"), tier: "tier-1" }] });

		expect(select).not.toHaveBeenCalled();
		expect(result).toMatchObject({ outcome: "selected", selectionRule: "lone-body", judgedBodies: 0 });
		expect(result.selected?.metadata.id).toBe("full");
	});

	it("does not take the near-identical refresh shortcut when the fresh body lost sections", async () => {
		const facts = (count: number) => Array.from({ length: count }, (_, index) => `<p>Fact ${index + 1} holds.</p>`).join("");
		const canonical = withCoverage(source("tier-1", "canonical", { html: facts(200) }), [verifiedSections(14)]);
		canonical.metadata.attemptId = SaveAttemptIdSchema.parse("earlier");
		const fresh = withCoverage(source("tier-1", "fresh", { html: `${facts(199)}<p>Fact 200 holds today.</p>` }), [lostSections({ units: 14, covered: 13 })]);
		const select = judgeFake();
		const { prepare } = setup({ coverageRuleModes: ENFORCE, loadArticle: async () => rowFor(canonical), listAvailableTierSources: async () => [canonical, fresh], selectMostCompleteContent: select });

		const result = await prepare({ url: URL, mode: "refresh", refresh: { contentFetchedAt: NOW }, candidates: [{ id: cid("fresh"), tier: "tier-1" }] });

		expect(select).not.toHaveBeenCalled();
		expect(result).toMatchObject({ outcome: "retained", selectionRule: "coverage-loss-retained" });
		expect(result.selected?.metadata.id).toBe("canonical");
	});

	it("asks the judge about a verified refreshed body instead of taking the near-identical shortcut past a lossy canonical", async () => {
		const facts = (count: number) => Array.from({ length: count }, (_, index) => `<p>Fact ${index + 1} holds.</p>`).join("");
		const canonical = withCoverage(source("tier-1", "canonical", { html: facts(200) }), [lostSections({ units: 14, covered: 1 })]);
		canonical.metadata.attemptId = SaveAttemptIdSchema.parse("earlier");
		const fresh = withCoverage(source("tier-1", "fresh", { html: `${facts(199)}<p>Fact 200 holds today.</p>` }), [verifiedSections(14)]);
		const select = judgeFake().mockResolvedValue({ kind: "winner", candidateId: cid("fresh"), reason: "Complete" });
		const { prepare } = setup({ coverageRuleModes: ENFORCE, loadArticle: async () => rowFor(canonical), listAvailableTierSources: async () => [canonical, fresh], selectMostCompleteContent: select });

		const result = await prepare({ url: URL, mode: "refresh", refresh: { contentFetchedAt: NOW }, candidates: [{ id: cid("fresh"), tier: "tier-1" }] });

		expect(judgedIds(select)).toEqual([["fresh"]]);
		expect(result).toMatchObject({ outcome: "selected", selectionRule: "judge" });
		expect(result.selected?.metadata.id).toBe("fresh");
	});

	it("asks the judge instead of keeping a lossy canonical whose prose a verified copy shares", async () => {
		const prose = "<p>The guide in fourteen sections</p>";
		const lossyCanonical = withCoverage(source("tier-1", "canonical", { html: prose }), [lostSections({ units: 14, covered: 1 })]);
		lossyCanonical.metadata.attemptId = SaveAttemptIdSchema.parse("earlier");
		const fresh = withCoverage(source("tier-1", "fresh", { html: prose }), [verifiedSections(14)]);
		const select = judgeFake().mockResolvedValue({ kind: "winner", candidateId: cid("fresh"), reason: "Complete" });
		const { prepare } = setup({ coverageRuleModes: ENFORCE, loadArticle: async () => rowFor(lossyCanonical), listAvailableTierSources: async () => [lossyCanonical, fresh], selectMostCompleteContent: select });

		const result = await prepare({ url: URL, candidates: [{ id: cid("fresh"), tier: "tier-1" }] });

		expect(judgedIds(select)).toEqual([["fresh"]]);
		expect(result.selectionRule).toBe("judge");
		expect(result.selected?.metadata.id).toBe("fresh");
	});

	it("falls back on a judge-provider rejection to the verified copy, never the lossy one", async () => {
		const lossy = withWordCount(withCoverage(source("tier-1", "lossy", { html: "<p>The guide with one section left</p>" }), [lostSections({ units: 14, covered: 1 })]), 99);
		lossy.metadata.httpStatus = 200;
		const archived = withWordCount(withCoverage(source("tier-2", "archived", { html: "<p>The archived guide with every section</p>" }), [verifiedSections(14)]), 99);
		archived.metadata.httpStatus = 200;
		const rejectingJudge = initSelectMostCompleteContent({ createChatCompletion: async () => { throw Object.assign(new Error("bad request"), { status: 400 }); }, logger: noopLogger, deepseekCallFailedLog: noopLogger }).selectMostCompleteContent;
		const prepare = initPrepareContentSelection({
			readServedBody: async () => undefined,
			coverageRuleModes: ENFORCE,
			readCanonicalContent: async () => undefined, loadArticle: async () => article(), listAvailableTierSources: async () => [lossy, archived],
			judge: initJudgeUnderLedger({ selectMostCompleteContent: rejectingJudge, runMeteredLeg: initRunMeteredLeg({ ...initInMemoryMeteredLegLedger({ isMeteredLegsDeferred: () => false, now: () => new Date(NOW) }), logger: noopLogger, now: () => new Date(NOW) }), claimTtlMs: 60_000, heldClaim: "wait-for-holder" }), resolveOriginalUrl: async () => URL, verifyWrapperSource: async () => ({ originalUrl: URL, sourceUrl: ARCHIVE }),
		});

		const result = await prepare({ url: URL, saveAttemptId: FRESH, claimId: "message-1", mode: "save", candidates: [{ tier: "tier-1", id: cid("lossy") }, { tier: "tier-2", id: cid("archived") }] });

		expect(result.audit?.responseStatus).toBe("rejected");
		expect(result).toMatchObject({ outcome: "selected", selectionRule: "provider-rejected-fallback" });
		expect(result.selected?.metadata.id).toBe("archived");
	});

	it("excludes nothing when the only verified copy answered an error status, and asks the judge about both", async () => {
		const lossy = withWordCount(withCoverage(source("tier-1", "lossy", { html: "<p>The guide with one section left</p>" }), [lostSections({ units: 14, covered: 1 })]), 900);
		lossy.metadata.httpStatus = 200;
		const blocked = withCoverage(source("tier-1", "blocked", { html: "<p>The guide with every section behind a block</p>" }), [verifiedSections(14)]);
		blocked.metadata.httpStatus = 403;
		const select = judgeFake().mockResolvedValue({ kind: "winner", candidateId: cid("lossy"), reason: "Readable" });
		const { prepare } = setup({ coverageRuleModes: ENFORCE, listAvailableTierSources: async () => [lossy, blocked], selectMostCompleteContent: select });

		const result = await prepare({ url: URL, candidates: [{ id: cid("lossy"), tier: "tier-1" }, { id: cid("blocked"), tier: "tier-1" }] });

		expect(judgedIds(select)).toEqual([["lossy", "blocked"]]);
		expect(result.coverage.excludedIds).toEqual([]);
		expect(result).toMatchObject({ outcome: "selected", selectionRule: "judge" });
		expect(result.selected?.metadata.id).toBe("lossy");
	});

	it("selects exactly as with coverage off under shadow, and logs what it would exclude", async () => {
		const canonical = canonicalOf([verifiedSections(14)]);
		const fresh = lossyFresh();
		const run = async (coverageRuleModes: CoverageRuleModes) => {
			const select = judgeFake().mockResolvedValue({ kind: "winner", candidateId: cid("fresh"), reason: "Newer" });
			const { prepare } = setup({ coverageRuleModes, loadArticle: async () => rowFor(canonical), listAvailableTierSources: async () => [canonical, fresh], selectMostCompleteContent: select });
			return { select, result: await prepare(recrawlOf("fresh")) };
		};

		const off = await run(ALL_COVERAGE_RULES_OFF);
		const shadow = await run(SHADOW);

		expect(shadow.select).toHaveBeenCalledTimes(1);
		expect(shadow.select.mock.calls[0]?.[0].candidates.every((candidate) => !("coverage" in candidate))).toBe(true);
		expect({ ...shadow.result, coverage: undefined }).toEqual({ ...off.result, coverage: undefined });
		expect(shadow.result.coverage.wouldExcludeIds).toEqual([cid("fresh")]);
		const info = jest.fn();
		initLogContentSelection({ logger: { ...noopLogger, info } })({ saveAttemptId: FRESH, selection: shadow.result });
		const logged = JSON.parse(String(info.mock.calls[0]?.[0]).split("comparison completed ")[1]);
		expect(logged).toMatchObject({ coverageWouldExcludeIds: ["fresh"] });
		expect(logged.coverageExcludedIds).toBeUndefined();
	});

	it("logs each candidate's coverage and the candidates it excluded under enforce", async () => {
		const canonical = canonicalOf([verifiedSections(14)]);
		const { prepare } = setup({ coverageRuleModes: ENFORCE, loadArticle: async () => rowFor(canonical), listAvailableTierSources: async () => [canonical, lossyFresh()] });
		const info = jest.fn();

		initLogContentSelection({ logger: { ...noopLogger, info } })({ saveAttemptId: FRESH, selection: await prepare(recrawlOf("fresh")) });

		const logged = JSON.parse(String(info.mock.calls[0]?.[0]).split("comparison completed ")[1]);
		expect(logged).toMatchObject({ selectionRule: "coverage-loss-retained", coverageExcludedIds: ["fresh"] });
		expect(logged.coverageWouldExcludeIds).toBeUndefined();
		expect(logged.candidates).toMatchObject([
			{ id: "canonical", coverage: { assessments: [{ outcome: "verified-for-scope" }] } },
			{ id: "fresh", coverage: { assessments: [{ outcome: "known-partial", covered: 1 }] } },
		]);
	});
});
