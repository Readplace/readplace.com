import type { Article, TransitionAndPersist } from "@packages/domain/article-aggregate";
import { markCrawlExhausted, markSummaryPending } from "@packages/domain/article-aggregate";
import { SaveAttemptIdSchema } from "@packages/domain/article";
import { TierContentExtractedEvent } from "@packages/infra-components";
import type { PublishEvent } from "@packages/infra-components/runtime";
import { type Logger, noopLogger } from "@packages/logger";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { buildSqsEvent } from "@packages/test-fixtures/sqs";
import { ClassifiedCrawlError } from "../save-link/save-link-work";
import { ArticleIdentityObsoleteError, ArticleIdentityRetryableError, ArticleIdentityUnresolvedError } from "../save-link/article-identity-policy";
import { SUBMIT_LINK_MAX_RECEIVE_COUNT } from "../submit-link/max-receive-count";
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
	const warns: unknown[][] = [];
	const logger: Logger = { ...noopLogger, info: (...args: unknown[]) => { infos.push(args); }, warn: (...args: unknown[]) => { warns.push(args); } };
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
	const runAtReceive = (body: string, receiveCount: number) => {
		const event = buildSqsEvent([{ messageId: "m-0", body }]);
		const records = event.Records.map((record) => ({ ...record, attributes: { ...record.attributes, ApproximateReceiveCount: String(receiveCount) } }));
		return handler({ Records: records }, buildLambdaContext(), () => {});
	};
	return { run, runAtReceive, transitions, published, crawls, infos, warns };
}

describe("initResolveArticleOnViewHandler", () => {
	it("re-primes a pending summary so its generate-summary command is dispatched, and logs the dispatch", async () => {
		const { run, transitions, crawls, infos } = createHandler({ stored: article({ crawl: { kind: "ready" }, summary: PENDING }) });

		const result = await run([commandBody("summary")]);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(transitions).toEqual([{ transition: markSummaryPending, params: { url: URL, input: { now: NOW.toISOString() } } }]);
		expect(crawls).toEqual([]);
		expect(infos[0]).toEqual(["[ResolveOnView] dispatched", { url: URL, surface: "reader", axes: "summary", saveAttemptId: ATTEMPT }]);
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

	it("settles an archive link whose snapshot names no original on its first delivery, without a retry or a dead letter", async () => {
		const { run, transitions, published } = createHandler({
			stored: article({ crawl: PENDING, summary: PENDING }),
			runCrawlFromTier1: async () => {
				throw new ArticleIdentityUnresolvedError({ url: URL, cause: "missing-original-evidence" });
			},
		});

		const result = await run([commandBody("crawl-and-summary")]);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(published).toEqual([]);
		expect(transitions).toEqual([{
			transition: markCrawlExhausted,
			params: { url: URL, input: { reason: { kind: "identity-unresolved", cause: "missing-original-evidence" }, receiveCount: 1, saveAttemptId: ATTEMPT } },
		}]);
	});

	it("retries a temporary resolver failure inside the queue's budget, warning instead of reporting an error", async () => {
		const { runAtReceive, transitions, warns } = createHandler({
			stored: article({ crawl: PENDING, summary: PENDING }),
			runCrawlFromTier1: async () => {
				throw new ArticleIdentityRetryableError({ url: URL, cause: "resolver-unavailable" });
			},
		});

		const result = await runAtReceive(commandBody("crawl-and-summary"), 1);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "m-0" }] });
		expect(transitions).toEqual([]);
		expect(warns).toContainEqual(["[ResolveOnView] article identity not yet verifiable — retrying", { url: URL, cause: "resolver-unavailable", messageId: "m-0", receiveCount: 1 }]);
	});

	it("settles a temporary resolver failure with its own cause on the final receive", async () => {
		const { runAtReceive, transitions } = createHandler({
			stored: article({ crawl: PENDING, summary: PENDING }),
			runCrawlFromTier1: async () => {
				throw new ArticleIdentityRetryableError({ url: URL, cause: "resolver-unavailable" });
			},
		});

		const result = await runAtReceive(commandBody("crawl-and-summary"), SUBMIT_LINK_MAX_RECEIVE_COUNT);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(transitions).toEqual([{
			transition: markCrawlExhausted,
			params: { url: URL, input: { reason: { kind: "identity-unresolved", cause: "resolver-unavailable" }, receiveCount: SUBMIT_LINK_MAX_RECEIVE_COUNT, saveAttemptId: ATTEMPT } },
		}]);
	});

	it("acknowledges the crawl of an article that disappeared while its identity was checked, without writing", async () => {
		const { run, transitions } = createHandler({
			stored: article({ crawl: PENDING, summary: PENDING }),
			runCrawlFromTier1: async () => {
				throw new ArticleIdentityObsoleteError({ url: URL });
			},
		});

		const result = await run([commandBody("crawl-and-summary")]);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(transitions).toEqual([]);
	});

	it("fails a malformed record", async () => {
		const { run } = createHandler();

		const result = await run(["not json"]);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "m-0" }] });
	});
});

describe("initResolveArticleOnViewHandler for a private destination", () => {
	const PRIVATE_URL = "http://localhost:3000/queue";
	const PUBLIC_URL = "https://example.com/public";

	function body(params: { url: string; axes: "crawl-and-summary" | "summary" }): string {
		return JSON.stringify({
			"detail-type": "ResolveArticleOnViewCommand",
			detail: { url: params.url, saveAttemptId: ATTEMPT, axes: params.axes, surface: "readlist-html" },
		});
	}

	function setup(params: { rows: Record<string, Article>; runCrawlFromTier1?: RunCrawlFromTier1 }) {
		const crawls: string[] = [];
		const transitions: unknown[] = [];
		const warn = jest.fn();
		const error = jest.fn();
		const handler = initResolveArticleOnViewHandler({
			loadArticle: async (url) => params.rows[url],
			transitionAndPersist: async (transition, transitionParams) => {
				transitions.push({ transition, params: transitionParams });
			},
			runCrawlFromTier1: async (crawl) => {
				crawls.push(crawl.url);
				return params.runCrawlFromTier1 === undefined ? undefined : params.runCrawlFromTier1(crawl);
			},
			publishEvent: async () => {},
			now: () => NOW,
			logger: { ...noopLogger, warn, error },
		});
		const run = (bodies: string[]) =>
			handler(buildSqsEvent(bodies.map((messageBody, index) => ({ messageId: `m-${index}`, body: messageBody }))), buildLambdaContext(), () => {});
		const ignoredWarnings = () =>
			warn.mock.calls.map(([line]) => JSON.parse(String(line))).filter((fields) => fields.event === "private-crawl-ignored");
		return { run, crawls, transitions, error, ignoredWarnings };
	}

	function privateRow(axes: { crawl: Article["crawl"]; summary: Article["summary"] }): Article {
		return { ...article(axes), url: PRIVATE_URL };
	}

	it("acknowledges each delivery of an old command for a settled row without fetching it, warning once per delivery", async () => {
		const t = setup({ rows: { [PRIVATE_URL]: privateRow({ crawl: { kind: "failed", reason: { kind: "fetch-failed" } }, summary: SKIPPED }) } });

		const result = await t.run([body({ url: PRIVATE_URL, axes: "crawl-and-summary" }), body({ url: PRIVATE_URL, axes: "crawl-and-summary" })]);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(t.crawls).toEqual([]);
		expect(t.transitions).toEqual([]);
		expect(t.ignoredWarnings()).toEqual([
			{ level: "WARN", event: "private-crawl-ignored", reason: "private_network", stage: "queued-command", surface: "readlist-html", messageId: "m-0" },
			{ level: "WARN", event: "private-crawl-ignored", reason: "private_network", stage: "queued-command", surface: "readlist-html", messageId: "m-1" },
		]);
	});

	it("acknowledges a command for a readable row or a row that no longer exists without fetching it", async () => {
		const t = setup({ rows: { [PRIVATE_URL]: privateRow({ crawl: { kind: "ready" }, summary: SKIPPED }) } });

		const result = await t.run([body({ url: PRIVATE_URL, axes: "crawl-and-summary" }), body({ url: "https://cd.home.arpa/", axes: "crawl-and-summary" })]);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(t.crawls).toEqual([]);
		expect(t.ignoredWarnings().map((fields) => fields.messageId)).toEqual(["m-0", "m-1"]);
	});

	it("fails a command whose row still holds a pending crawl, leaving the row for the dead-letter handler and fetching nothing", async () => {
		const t = setup({ rows: { [PRIVATE_URL]: privateRow({ crawl: PENDING, summary: PENDING }) } });

		const result = await t.run([body({ url: PRIVATE_URL, axes: "crawl-and-summary" })]);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "m-0" }] });
		expect(t.crawls).toEqual([]);
		expect(t.transitions).toEqual([]);
		expect(t.ignoredWarnings()).toEqual([]);
		expect(t.error).toHaveBeenCalled();
	});

	it("fails only the public record of a mixed batch whose crawl hit an unexpected error", async () => {
		const t = setup({
			rows: {
				[PRIVATE_URL]: privateRow({ crawl: { kind: "failed", reason: { kind: "fetch-failed" } }, summary: SKIPPED }),
				[PUBLIC_URL]: { ...article({ crawl: PENDING, summary: PENDING }), url: PUBLIC_URL },
			},
			runCrawlFromTier1: async () => {
				throw new Error("identity lookup failed");
			},
		});

		const result = await t.run([body({ url: PRIVATE_URL, axes: "crawl-and-summary" }), body({ url: PUBLIC_URL, axes: "crawl-and-summary" })]);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "m-1" }] });
		expect(t.crawls).toEqual([PUBLIC_URL]);
		expect(t.ignoredWarnings().map((fields) => fields.messageId)).toEqual(["m-0"]);
	});

	it("re-primes the pending summary of a private article as usual", async () => {
		const t = setup({ rows: { [PRIVATE_URL]: privateRow({ crawl: { kind: "ready" }, summary: PENDING }) } });

		const result = await t.run([body({ url: PRIVATE_URL, axes: "summary" })]);

		expect(result).toEqual({ batchItemFailures: [] });
		expect(t.transitions).toEqual([{ transition: markSummaryPending, params: { url: PRIVATE_URL, input: { now: NOW.toISOString() } } }]);
		expect(t.ignoredWarnings()).toEqual([]);
	});
});
