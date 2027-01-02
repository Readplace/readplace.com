import { ALL_COVERAGE_RULES_OFF, CandidateIdSchema, SaveAttemptIdSchema } from "@packages/domain/article";
import { type Article, type TransitionAndPersist, markCrawlAwaitingReader, promoteTier } from "@packages/domain/article-aggregate";
import { UserIdSchema } from "@packages/domain/user";
import type { RenderCrawlDetail } from "@packages/infra-components";
import { noopLogger } from "@packages/logger";
import { initInMemoryMeteredLegLedger } from "@packages/test-fixtures/providers/metered-leg-ledger";
import { candidateProvenance, type CandidateProvenance, type VerifiedTierSource } from "@packages/tier-source";
import { computeCanonicalContentHash } from "../generate-summary/compute-canonical-content-hash";
import { initRunMeteredLeg } from "../metered-leg/run-metered-leg";
import { markNoReadableArticle } from "./mark-no-readable-article";
import { initSelectMostCompleteContent } from "./select-content";
import { labelForIndex } from "./select-content-prompt";
import { initSelectContentWork, type SelectContentDependencies, type SelectContentRequest } from "./select-content-work";

const PAGE_URL = "https://pages.example.com/story";
const ARCHIVE_URL = "https://archive.ph/abc12";
const NOW = new Date("2026-12-30T00:00:00.000Z");
const ATTEMPT = SaveAttemptIdSchema.parse("attempt");
const READER = UserIdSchema.parse("reader-1");
const VERDICT = "Only the shell of a page";
const FOOTER_SHELL = {
	html: "<noscript>Please turn on scripts to read this page</noscript><footer><p>About us. Contact the desk. Terms of use. Privacy notice. Careers. Advertise with the paper. Copyright of the example paper, all rights are reserved</p></footer>",
	wordCount: 32,
};
const ICON_SHELL = {
	html: `<p>Loading story</p>${Array.from({ length: 12 }, (_, index) => `<img src="https://pages.example.com/icons/${index}.png" width="96" height="96" alt="">`).join("")}`,
	wordCount: 2,
};

type SourceShape = { body?: { html: string; wordCount: number }; tier?: VerifiedTierSource["tier"]; id?: string } & Partial<Omit<CandidateProvenance, "id" | "wordCount">>;

function source({ body = FOOTER_SHELL, tier = "tier-1", id = "page", ...provenance }: SourceShape = {}): VerifiedTierSource {
	return {
		tier, html: body.html,
		metadata: {
			...candidateProvenance({
				metadata: { title: "Story", siteName: "pages.example.com", excerpt: "", wordCount: body.wordCount, estimatedReadTime: 1 },
				html: body.html, evaluationHtml: body.html, attemptId: ATTEMPT, originalUrl: PAGE_URL, sourceUrl: PAGE_URL, kind: "live", fetchedAt: NOW.toISOString(), httpStatus: 200,
			}),
			...provenance,
			id: CandidateIdSchema.parse(id),
		},
	};
}

function article(overrides: Partial<Article> = {}): Article {
	return {
		url: PAGE_URL, metadata: { title: "Story", siteName: "pages.example.com", excerpt: "", wordCount: 0 }, freshness: { contentFetchedAt: NOW.toISOString() }, estimatedReadTime: 1,
		crawl: { kind: "pending", pendingSince: NOW.toISOString() }, summary: { kind: "pending", pendingSince: NOW.toISOString() }, summaryAutoHeal: { attempts: 0 }, ...overrides,
	};
}

const firstSave: SelectContentRequest = { url: PAGE_URL, saveAttemptId: ATTEMPT, mode: "save", candidates: [{ tier: "tier-1", id: CandidateIdSchema.parse("page") }], liveAttempt: { outcome: "body" }, userId: READER };

async function select(params: { sources: VerifiedTierSource[]; request?: SelectContentRequest; deps?: Partial<SelectContentDependencies>; judgeDeferred?: boolean }) {
	const commands: RenderCrawlDetail[] = [];
	const transitions: { transition: unknown; input: unknown }[] = [];
	const info = jest.fn();
	const transitionAndPersist: TransitionAndPersist = async (transition, { input }) => { transitions.push({ transition, input }); };
	await initSelectContentWork({
		coverageRuleModes: ALL_COVERAGE_RULES_OFF,
		readServedBody: async () => undefined,
		listAvailableTierSources: async () => params.sources,
		selectMostCompleteContent: async (judged) => initSelectMostCompleteContent({
			logger: noopLogger, deepseekCallFailedLog: noopLogger,
			createChatCompletion: async () => ({ choices: [{ message: { content: JSON.stringify({ kind: "none", reason: VERDICT, readability: judged.candidates.map((_, index) => ({ candidate: labelForIndex(index), readable: false })) }) } }] }),
		}).selectMostCompleteContent(judged),
		runMeteredLeg: initRunMeteredLeg({ ...initInMemoryMeteredLegLedger({ isMeteredLegsDeferred: () => params.judgeDeferred === true, now: () => NOW }), logger: noopLogger, now: () => NOW }),
		writeCanonicalContent: async ({ source: written }) => ({ contentLocation: "s3://content/story.html", candidateId: written.metadata.id, tier: written.tier }),
		recordCrawlVersion: async () => {},
		loadArticle: async () => article(),
		readCanonicalContent: async () => undefined,
		transitionAndPersist,
		resolveOriginalUrl: async () => PAGE_URL,
		verifyWrapperSource: async () => ({ originalUrl: PAGE_URL, sourceUrl: ARCHIVE_URL }),
		fetchYouTubeVideoCard: async () => undefined,
		fetchRedditPostCard: async () => undefined,
		putTierSource: async ({ metadata }) => metadata,
		publishRenderCrawlCommand: async (command) => { commands.push(command); },
		now: () => NOW,
		logger: { ...noopLogger, info },
		...params.deps,
	})({ ...(params.request ?? firstSave), claimId: "message-1", remainingTimeMs: () => 300_000 });
	return { commands, transitions, info };
}

const saveCommand = { url: PAGE_URL, saveAttemptId: ATTEMPT, trigger: "save", unsupportedReason: "judged-unreadable", finalUrl: PAGE_URL, userId: READER, candidates: [{ tier: "tier-1", id: "page" }] };

describe("a page the judge rejects is rendered once", () => {
	it.each([
		{ name: "a footer beside a noscript notice", page: source() },
		{ name: "two words beside twelve icons", page: source({ body: ICON_SHELL }) },
		{ name: "a page whose HTTP status was not recorded", page: source({ httpStatus: undefined }) },
	])("hands a first save of $name to the render tier", async ({ page }) => {
		const { commands, transitions, info } = await select({ sources: [page] });

		expect(commands).toEqual([saveCommand]);
		expect(transitions).toEqual([]);
		expect(info).toHaveBeenCalledWith("[SelectContent] handed a rejected page to the render tier", { url: PAGE_URL, saveAttemptId: ATTEMPT, trigger: "save", reason: VERDICT });
	});

	it("names the address that answered when a redirect led to the page", async () => {
		const { commands } = await select({ sources: [source({ sourceUrl: "https://pages.example.com/story/full" })] });

		expect(commands).toEqual([{ ...saveCommand, finalUrl: "https://pages.example.com/story/full" }]);
	});

	it("hands an operator recrawl of a failed row to the render tier and leaves its attempt unsettled", async () => {
		const { commands, transitions } = await select({
			sources: [source()],
			request: { url: PAGE_URL, saveAttemptId: ATTEMPT, mode: "recrawl", candidates: [{ tier: "tier-1", id: CandidateIdSchema.parse("page") }], liveAttempt: { outcome: "body" } },
			deps: { loadArticle: async () => article({ crawl: { kind: "failed", reason: { kind: "parse-error", detail: "nothing readable" } }, summary: { kind: "skipped", reason: "crawl-failed" } }) },
		});

		expect(commands).toEqual([{ ...saveCommand, trigger: "recrawl", userId: undefined }]);
		expect(transitions).toEqual([]);
	});
});

describe("a save that a render cannot help keeps its outcome", () => {
	const rejected = { kind: "parse-error", detail: `no readable article candidate: ${VERDICT}` };
	const refreshRequest: SelectContentRequest = { url: PAGE_URL, saveAttemptId: ATTEMPT, mode: "refresh", candidates: firstSave.candidates, liveAttempt: { outcome: "body" }, refresh: { contentFetchedAt: NOW.toISOString(), bodyHash: "body-hash" } };

	it.each<{ name: string; reason: unknown } & Parameters<typeof select>[0]>([
		{ name: "a rendered page the judge refuses again", sources: [source({ renderedThrough: "direct-egress" })], reason: { kind: "parse-error", detail: `no readable article candidate after render (direct-egress): ${VERDICT}` } },
		{ name: "an automatic capture", sources: [source({ tier: "tier-0", kind: "extension", captureTrigger: "automatic" })], reason: rejected },
		{ name: "a refresh", sources: [source()], request: refreshRequest, reason: rejected },
		{ name: "a reselect without candidates", sources: [source()], request: { url: PAGE_URL, saveAttemptId: ATTEMPT, mode: "save", liveAttempt: { outcome: "body" } }, reason: rejected },
		{ name: "a save that reports no live attempt", sources: [source()], request: { ...firstSave, liveAttempt: undefined }, reason: rejected },
		{ name: "two sources", sources: [source(), source({ id: "second", body: ICON_SHELL })], reason: rejected },
		{ name: "no source", sources: [], reason: expect.objectContaining({ kind: "parse-error" }) },
		{ name: "a page an earlier attempt fetched", sources: [source({ attemptId: SaveAttemptIdSchema.parse("earlier-attempt") })], reason: rejected },
		{ name: "an archive copy", sources: [source({ tier: "tier-2", kind: "wrapper", sourceUrl: ARCHIVE_URL })], reason: rejected },
		{ name: "a live fetch of a wrapper address", sources: [source({ sourceUrl: ARCHIVE_URL })], reason: rejected },
		{ name: "a page that answered 403", sources: [source({ httpStatus: 403 })], reason: expect.objectContaining({ kind: "blocked" }) },
		{ name: "a page that answered 500", sources: [source({ httpStatus: 500 })], reason: expect.objectContaining({ kind: "parse-error" }) },
		{ name: "a page that answered 302", sources: [source({ httpStatus: 302 })], reason: rejected },
		{ name: "an image resource with no image", sources: [source({ directResourceKind: "image", body: { html: "<figure></figure>", wordCount: 0 } })], reason: rejected },
		{ name: "an empty plain-text resource", sources: [source({ directResourceKind: "plain-text", body: { html: "<pre></pre>", wordCount: 0 } })], reason: rejected },
		{ name: "a live crawl that returned no body", sources: [source()], request: { ...firstSave, liveAttempt: { outcome: "no-body" } }, reason: rejected },
		{
			name: "a blank page whose judge request the provider refuses", sources: [source({ body: { html: "<main></main>", wordCount: 0 } })],
			deps: {
				selectMostCompleteContent: initSelectMostCompleteContent({
					logger: noopLogger, deepseekCallFailedLog: noopLogger,
					createChatCompletion: async () => { throw Object.assign(new Error("400 content refused"), { status: 400 }); },
				}).selectMostCompleteContent,
			},
			reason: { kind: "parse-error", detail: "no readable article candidate: provider rejected request" },
		},
		{ name: "a video that oEmbed says does not exist", sources: [source()], deps: { fetchYouTubeVideoCard: async () => "not-found" }, reason: { kind: "not-found", httpStatus: 404 } },
	])("fails $name", async ({ reason, ...params }) => {
		const { commands, transitions } = await select(params);

		expect(commands).toEqual([]);
		expect(transitions).toEqual([{ transition: markNoReadableArticle, input: { reason, saveAttemptId: ATTEMPT } }]);
	});

	const committed = source({ id: "committed", attemptId: SaveAttemptIdSchema.parse("earlier-attempt"), body: { html: "<p>The story the reader can open today</p>", wordCount: 8 } });

	it.each<{ name: string; transition: unknown } & Parameters<typeof select>[0]>([
		{ name: "a tapped capture", sources: [source({ tier: "tier-0", kind: "extension", captureTrigger: "manual" })], transition: promoteTier },
		{ name: "a readable image resource", sources: [source({ directResourceKind: "image", body: ICON_SHELL })], transition: promoteTier },
		{ name: "a readable plain-text resource", sources: [source({ directResourceKind: "plain-text" })], transition: promoteTier },
		{
			name: "an article with committed content", sources: [committed, source()], transition: promoteTier,
			deps: { loadArticle: async () => article({ crawl: { kind: "ready" }, freshness: { contentFetchedAt: NOW.toISOString(), canonicalContentHash: computeCanonicalContentHash(committed.html) }, contentSelection: { tier: "tier-1", candidateId: committed.metadata.id, contentLocation: "s3://content/story.html" } }) },
		},
		{ name: "a save whose judge is deferred", sources: [source()], judgeDeferred: true, transition: markCrawlAwaitingReader },
		{
			name: "a video with a card", sources: [source()], transition: promoteTier,
			deps: { fetchYouTubeVideoCard: async () => ({ title: "A talk", excerpt: "A channel", watchUrl: "https://www.youtube.com/watch?v=abcdefghijk", posterUrl: "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg", html: "<p>A talk</p>" }) },
		},
		{
			name: "an unrendered login form that describes a social post with a caption and a picture", transition: promoteTier,
			sources: [source({ sourceUrl: "https://www.instagram.com/p/AbC123xyz/", title: 'Maple Street Bakery on Instagram: "Rye is back."', excerpt: "214 likes", imageUrl: "https://images.example-cdn.test/rye.jpg" })],
		},
	])("settles $name without a render", async ({ transition, ...params }) => {
		const { commands, transitions } = await select(params);

		expect(commands).toEqual([]);
		expect(transitions.map((made) => made.transition)).toEqual([transition]);
	});

	it("withdraws a ready row that has nothing to show when its recrawl finds nothing readable", async () => {
		const { commands, transitions } = await select({
			sources: [source()],
			request: { url: PAGE_URL, saveAttemptId: ATTEMPT, mode: "recrawl", candidates: [{ tier: "tier-1", id: CandidateIdSchema.parse("page") }], liveAttempt: { outcome: "body" } },
			deps: { loadArticle: async () => article({ crawl: { kind: "ready" } }) },
		});

		expect(commands).toEqual([]);
		expect(transitions).toEqual([{ transition: markNoReadableArticle, input: { reason: rejected, saveAttemptId: ATTEMPT } }]);
	});

	it("waits for a live crawl that was deferred", async () => {
		const { commands, transitions } = await select({ sources: [source()], request: { ...firstSave, liveAttempt: { outcome: "deferred" } } });

		expect(commands).toEqual([]);
		expect(transitions).toEqual([]);
	});
});
