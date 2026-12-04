import type { Article, ArticleStore, TransitionAndPersist } from "@packages/domain/article-aggregate";
import { initTransitionAndPersist, markCrawlExhausted, markSummaryPending } from "@packages/domain/article-aggregate";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-aggregate";
import { SaveAttemptIdSchema } from "@packages/domain/article";
import { TierContentExtractedEvent } from "@packages/infra-components";
import type { PublishEvent } from "@packages/infra-components/runtime";
import { type Logger, noopLogger } from "@packages/logger";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { buildSqsEvent } from "@packages/test-fixtures/sqs";
import { ClassifiedCrawlError } from "../save-link/save-link-work";
import type { RunCrawlFromTier1 } from "../save-link/run-crawl-from-tier1";
import { initResolveArticleOnViewHandler } from "./resolve-article-on-view-handler";

const URL = "https://example.com/post";
const NOW = new Date("2026-11-05T10:00:00.000Z");
const ATTEMPT = SaveAttemptIdSchema.parse("attempt-1");

function article(axes: { crawl: Article["crawl"]; summary: Article["summary"] }): Article {
	return {
		url: URL,
		metadata: { title: "Title", siteName: "example.com", excerpt: "x", wordCount: 10 },
		freshness: { contentFetchedAt: "2026-01-01T00:00:00.000Z" },
		estimatedReadTime: 1,
		crawl: axes.crawl,
		summary: axes.summary,
		summaryAutoHeal: { attempts: 0 },
	};
}

const PENDING = { kind: "pending", pendingSince: "2026-11-05T09:00:00.000Z" } as const;
const SKIPPED = { kind: "skipped", reason: "awaiting-reader" } as const;

function commandBody(axes: "crawl-and-summary" | "summary", viewer: { userId?: string } = {}): string {
	return JSON.stringify({
		"detail-type": "ResolveArticleOnViewCommand",
		detail: { url: URL, saveAttemptId: ATTEMPT, axes, surface: "reader", ...viewer },
	});
}

function createHandler(overrides: {
	stored?: Article;
	runCrawlFromTier1?: RunCrawlFromTier1;
	transitionAndPersist?: TransitionAndPersist;
} = {}) {
	const transitions: Array<{ transition: unknown; params: unknown }> = [];
	const published: Array<{ detailType: string; detail: unknown }> = [];
	const crawls: Array<Parameters<RunCrawlFromTier1>[0]> = [];
	const infos: unknown[][] = [];
	const logger: Logger = { ...noopLogger, info: (...args: unknown[]) => { infos.push(args); } };
	const publishEvent: PublishEvent = async (event, detail) => {
		published.push({ detailType: event.detailType, detail });
	};
	const transitionAndPersist: TransitionAndPersist = overrides.transitionAndPersist ?? (async (transition, params) => {
		transitions.push({ transition, params });
	});
	const runCrawlFromTier1: RunCrawlFromTier1 = async (params) => {
		crawls.push(params);
		return overrides.runCrawlFromTier1 === undefined
			? { candidates: [], liveAttempt: { outcome: "body" } }
			: overrides.runCrawlFromTier1(params);
	};
	const handler = initResolveArticleOnViewHandler({
		loadArticle: async (url) => (url === URL ? overrides.stored : undefined),
		transitionAndPersist,
		runCrawlFromTier1,
		publishEvent,
		now: () => NOW,
		logger,
	});
	const run = (bodies: string[]) =>
		handler(buildSqsEvent(bodies.map((body, index) => ({ messageId: `m-${index}`, body }))), buildLambdaContext(), () => {});
	return { run, transitions, published, crawls, infos };
}

describe("initResolveArticleOnViewHandler", () => {
	it("re-primes a pending summary so its generate-summary command is dispatched, and logs the dispatch", async () => {
		const { run, transitions, crawls, infos } = createHandler({ stored: article({ crawl: { kind: "ready" }, summary: PENDING }) });

		const result = await run([commandBody("summary")]);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(transitions).toEqual([{ transition: markSummaryPending, params: { url: URL, input: { now: NOW.toISOString() } } }]);
		expect(crawls).toEqual([]);
		expect(infos[0]).toEqual(["[ResolveOnView] dispatched", { url: URL, surface: "reader", axes: "summary" }]);
	});

	it("acks a summary command whose row already moved on", async () => {
		const { run, transitions } = createHandler({ stored: article({ crawl: { kind: "ready" }, summary: SKIPPED }) });

		const result = await run([commandBody("summary")]);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(transitions).toEqual([]);
	});

	it("acks a command for an article that no longer exists", async () => {
		const { run, transitions, crawls } = createHandler();

		const result = await run([commandBody("crawl-and-summary")]);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(transitions).toEqual([]);
		expect(crawls).toEqual([]);
	});

	it("acks a crawl command whose crawl already moved on", async () => {
		const { run, crawls } = createHandler({ stored: article({ crawl: { kind: "ready" }, summary: PENDING }) });

		const result = await run([commandBody("crawl-and-summary")]);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(crawls).toEqual([]);
	});

	it("crawls a pending row as a first pass and publishes the extracted candidates", async () => {
		const { run, crawls, published } = createHandler({ stored: article({ crawl: PENDING, summary: PENDING }) });

		const result = await run([commandBody("crawl-and-summary")]);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(crawls).toEqual([{ url: URL, saveAttemptId: ATTEMPT, recrawl: false, sourceOriginalUrl: undefined, userId: undefined }]);
		expect(published).toEqual([{
			detailType: TierContentExtractedEvent.detailType,
			detail: { url: URL, saveAttemptId: ATTEMPT, candidates: [], liveAttempt: { outcome: "body" }, extractedAt: NOW.toISOString() },
		}]);
	});

	it("crawls on behalf of the signed-in viewer the command carries", async () => {
		const { run, crawls } = createHandler({ stored: article({ crawl: PENDING, summary: PENDING }) });

		const result = await run([commandBody("crawl-and-summary", { userId: "viewer-1" })]);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(crawls).toEqual([expect.objectContaining({ url: URL, userId: "viewer-1" })]);
	});

	it("publishes nothing when the crawl deferred to the unsupported policy", async () => {
		const { run, published } = createHandler({
			stored: article({ crawl: PENDING, summary: PENDING }),
			runCrawlFromTier1: async () => undefined,
		});

		const result = await run([commandBody("crawl-and-summary")]);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(published).toEqual([]);
	});

	it("terminalises a classified crawl failure in-process with its reason", async () => {
		const { run, transitions } = createHandler({
			stored: article({ crawl: PENDING, summary: PENDING }),
			runCrawlFromTier1: async () => {
				throw new ClassifiedCrawlError({ url: URL, message: "refused", crawlFailureReason: { kind: "fetch-failed", httpStatus: 403 } });
			},
		});

		const result = await run([commandBody("crawl-and-summary")]);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(transitions).toEqual([{
			transition: markCrawlExhausted,
			params: { url: URL, input: { reason: { kind: "fetch-failed", httpStatus: 403 }, receiveCount: 1, saveAttemptId: ATTEMPT } },
		}]);
	});

	it("fails the record on an unclassified crawl error so it retries", async () => {
		const { run } = createHandler({
			stored: article({ crawl: PENDING, summary: PENDING }),
			runCrawlFromTier1: async () => {
				throw new Error("socket hang up");
			},
		});

		const result = await run([commandBody("crawl-and-summary")]);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "m-0" }] });
	});

	it("fails a malformed record", async () => {
		const { run } = createHandler();

		const result = await run(["not json"]);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "m-0" }] });
	});
});

describe("initResolveArticleOnViewHandler with a private destination", () => {
	const PRIVATE_URL = "http://localhost:3000/queue";
	const CLAIMED_AT = "2026-11-09T22:00:00.000Z";
	const CLAIMED: Article = {
		url: PRIVATE_URL,
		metadata: { title: "", siteName: "", excerpt: "", wordCount: 0 },
		freshness: { contentFetchedAt: "" },
		estimatedReadTime: 0,
		crawl: { kind: "pending", pendingSince: CLAIMED_AT },
		summary: { kind: "pending", pendingSince: CLAIMED_AT },
		summaryAutoHeal: { attempts: 0 },
		resolutionOnViewClaimedAt: CLAIMED_AT,
	};
	const SETTLED_CRAWL = { kind: "failed", reason: { kind: "fetch-failed", detail: "private-destination" } } as const;
	const SETTLED_SUMMARY = { kind: "failed", reason: { kind: "crawl-failed" } } as const;

	function privateCommand(axes: "crawl-and-summary" | "summary", url = PRIVATE_URL): string {
		return JSON.stringify({ "detail-type": "ResolveArticleOnViewCommand", detail: { url, saveAttemptId: ATTEMPT, axes, surface: "queue-digest" } });
	}

	function createPrivateHandler(params: {
		seed?: Article;
		beforeSave?: (store: ReturnType<typeof initInMemoryArticleStore>) => void | Promise<void>;
		runCrawlFromTier1?: RunCrawlFromTier1;
	} = {}) {
		const store = initInMemoryArticleStore();
		if (params.seed !== undefined) store.seed(params.seed);
		const dispatched: unknown[] = [];
		const guardedStore: ArticleStore = {
			load: store.load,
			save: async (saved) => {
				await params.beforeSave?.(store);
				await store.save(saved);
			},
		};
		const { transitionAndPersist } = initTransitionAndPersist({
			store: guardedStore,
			dispatchEffect: async (effect) => {
				dispatched.push(effect);
			},
			logCrawlSettled: () => {},
			now: () => NOW,
		});
		const crawls: unknown[] = [];
		const published: unknown[] = [];
		const warns: unknown[] = [];
		const errors: unknown[][] = [];
		const logger: Logger = {
			...noopLogger,
			warn: (line: unknown) => {
				warns.push(JSON.parse(String(line)));
			},
			error: (...args: unknown[]) => {
				errors.push(args);
			},
		};
		const handler = initResolveArticleOnViewHandler({
			loadArticle: store.load,
			transitionAndPersist,
			runCrawlFromTier1: async (crawl) => {
				crawls.push(crawl);
				return params.runCrawlFromTier1 === undefined ? { candidates: [], liveAttempt: { outcome: "body" } } : params.runCrawlFromTier1(crawl);
			},
			publishEvent: async (_event, detail) => {
				published.push(detail);
			},
			now: () => NOW,
			logger,
		});
		const run = (bodies: string[]) =>
			handler(buildSqsEvent(bodies.map((body, index) => ({ messageId: `m-${index}`, body }))), buildLambdaContext(), () => {});
		return { run, store, crawls, published, dispatched, warns, errors };
	}

	const warning = (row: string, messageId: string) => ({
		level: "WARN",
		message: "[ResolveOnView] private crawl ignored",
		event: "private-crawl-ignored",
		reason: "private_network",
		stage: "queued-command",
		surface: "queue-digest",
		messageId,
		row,
	});

	it("settles an old producer's pending claim once without fetching, and acknowledges both deliveries of the message", async () => {
		const t = createPrivateHandler({ seed: CLAIMED });

		const first = await t.run([privateCommand("crawl-and-summary")]);
		const second = await t.run([privateCommand("crawl-and-summary")]);

		expect(first).toEqual({ batchItemFailures: [] });
		expect(second).toEqual({ batchItemFailures: [] });
		expect(t.crawls).toEqual([]);
		expect(t.published).toEqual([]);
		expect(t.dispatched).toEqual([]);
		expect(t.store.savedCalls).toHaveLength(1);
		const row = await t.store.load(PRIVATE_URL);
		expect(row?.crawl).toEqual(SETTLED_CRAWL);
		expect(row?.summary).toEqual(SETTLED_SUMMARY);
		expect(t.warns).toEqual([warning("claim-settled", "m-0"), warning("settled", "m-0")]);
		expect(t.errors).toEqual([]);
	});

	it.each(["http://localhost:3500/", "https://cd.home.arpa/"])("acknowledges a command for %s whose row is already settled, leaving it as it is", async (url) => {
		const failed: Article = { ...CLAIMED, url, crawl: { kind: "failed", reason: { kind: "exhausted-retries", receiveCount: 3 } }, summary: SETTLED_SUMMARY };
		const t = createPrivateHandler({ seed: failed });

		const result = await t.run([privateCommand("crawl-and-summary", url)]);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(t.crawls).toEqual([]);
		expect(t.store.savedCalls).toEqual([]);
		expect(await t.store.load(url)).toEqual(failed);
		expect(t.warns).toEqual([warning("settled", "m-0")]);
	});

	it("acknowledges a command whose row is gone", async () => {
		const t = createPrivateHandler();

		const result = await t.run([privateCommand("crawl-and-summary")]);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(t.warns).toEqual([warning("absent", "m-0")]);
	});

	it("keeps a readable capture that commits while the repair is in flight", async () => {
		const t = createPrivateHandler({
			seed: CLAIMED,
			beforeSave: (store) => {
				store.seed({ ...CLAIMED, crawl: { kind: "ready" }, contentSelection: { candidateId: undefined, contentLocation: "s3://content/capture.html" } });
			},
		});

		const result = await t.run([privateCommand("crawl-and-summary")]);

		expect(result).toEqual({ batchItemFailures: [] });
		expect((await t.store.load(PRIVATE_URL))?.crawl).toEqual({ kind: "ready" });
		expect(t.warns).toEqual([warning("claim-settled", "m-0")]);
	});

	it("leaves a newer pending claim in place and fails the record with an actionable error instead of reporting an ignore", async () => {
		const NEWER = "2026-11-10T01:00:00.000Z";
		const newer: Article = { ...CLAIMED, crawl: { kind: "pending", pendingSince: NEWER }, summary: { kind: "pending", pendingSince: NEWER }, resolutionOnViewClaimedAt: NEWER };
		const t = createPrivateHandler({ seed: CLAIMED, beforeSave: (store) => store.seed(newer) });

		const result = await t.run([privateCommand("crawl-and-summary")]);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "m-0" }] });
		expect(await t.store.load(PRIVATE_URL)).toEqual(newer);
		expect(t.crawls).toEqual([]);
		expect(t.warns).toEqual([]);
		expect(t.errors).toEqual([["[ResolveOnView] record failed", { messageId: "m-0", error: expect.objectContaining({ name: "PrivateClaimUnresolvedError" }) }]]);
	});

	it("fails the record when the pending state cannot be tied to one claim", async () => {
		const ambiguous: Article = { ...CLAIMED, crawl: { kind: "pending", pendingSince: "2026-11-09T22:00:05.000Z" } };
		const t = createPrivateHandler({ seed: ambiguous });

		const result = await t.run([privateCommand("crawl-and-summary")]);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "m-0" }] });
		expect(await t.store.load(PRIVATE_URL)).toEqual(ambiguous);
		expect(t.warns).toEqual([]);
		expect(t.errors).toEqual([["[ResolveOnView] record failed", { messageId: "m-0", error: expect.objectContaining({ message: expect.stringContaining("ownership-uncertain") }) }]]);
	});

	it("fails the record when storage refuses the repair, and reports no ignore", async () => {
		const storageError = new Error("ProvisionedThroughputExceededException");
		const t = createPrivateHandler({
			seed: CLAIMED,
			beforeSave: () => {
				throw storageError;
			},
		});

		const result = await t.run([privateCommand("crawl-and-summary")]);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "m-0" }] });
		expect(await t.store.load(PRIVATE_URL)).toEqual(CLAIMED);
		expect(t.warns).toEqual([]);
		expect(t.errors).toEqual([["[ResolveOnView] record failed", { messageId: "m-0", error: storageError }]]);
	});

	it("re-primes the summary of a captured private article as usual", async () => {
		const t = createPrivateHandler({ seed: { ...CLAIMED, crawl: { kind: "ready" } } });

		const result = await t.run([privateCommand("summary")]);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(t.store.savedCalls).toHaveLength(1);
		expect(t.warns).toEqual([]);
	});

	it("fails only the public record in a batch that also holds a safely ignored private one", async () => {
		const publicUrl = "https://example.com/public";
		const identityError = new Error("identity resolution failed");
		const t = createPrivateHandler({
			seed: CLAIMED,
			runCrawlFromTier1: async () => {
				throw identityError;
			},
		});
		t.store.seed({ ...CLAIMED, url: publicUrl, resolutionOnViewClaimedAt: undefined });

		const result = await t.run([privateCommand("crawl-and-summary"), privateCommand("crawl-and-summary", publicUrl)]);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "m-1" }] });
		expect(t.crawls).toEqual([expect.objectContaining({ url: publicUrl })]);
		expect(t.warns).toEqual([warning("claim-settled", "m-0")]);
		expect(t.errors).toEqual([["[ResolveOnView] record failed", { messageId: "m-1", error: identityError }]]);
	});
});

