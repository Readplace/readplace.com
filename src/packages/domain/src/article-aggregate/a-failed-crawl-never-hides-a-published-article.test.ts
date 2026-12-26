import assert from "node:assert/strict";
import { SaveAttemptIdSchema } from "@packages/article-state-types";
import { CandidateIdSchema } from "../article/article.schema";
import type { Article } from "./article.types";
import { CanonicalImageUrlSchema } from "./canonical-image-url";
import { CanonicalPublishedOnSchema } from "./canonical-published-on";
import { ArticleChangedSinceLoadError } from "./article-changed-since-load";
import type { Effect } from "./effects.types";
import type { OperatorRecrawlAttempt } from "./operator-recrawl.types";
import type { ArticleStore, SaveArticle } from "./storage.types";
import { type TransitionAndPersist, initTransitionAndPersist } from "./transition-and-persist";
import { awaitFirstBodyAfterRemoval } from "./transitions/await-first-body-after-removal";
import { markCrawlAwaitingReader } from "./transitions/mark-crawl-awaiting-reader";
import { markCrawlBlocked } from "./transitions/mark-crawl-blocked";
import { markCrawlExhausted } from "./transitions/mark-crawl-exhausted";
import { markCrawlFailed } from "./transitions/mark-crawl-failed";
import { markCrawlNotFound } from "./transitions/mark-crawl-not-found";
import { markCrawlUnsupported } from "./transitions/mark-crawl-unsupported";
import { recrawlPromoteTier } from "./transitions/recrawl-promote-tier";
import { recrawlTieKeptCanonical } from "./transitions/recrawl-tie-kept-canonical";
import { refreshContent } from "./transitions/refresh-content";

const URL = "https://example.com/article";
const NOW = "2026-12-01T00:00:00.000Z";
const THIS_ATTEMPT = SaveAttemptIdSchema.parse("00000000-0000-4000-8000-000000000001");
const NEWER_ATTEMPT = SaveAttemptIdSchema.parse("00000000-0000-4000-8000-000000000002");
const COMMITTED = { revision: 3, contentLocation: "s3://content/committed.html", candidateId: CandidateIdSchema.parse("committed"), tier: "tier-1" as const };
const NEWER_COMMIT = { revision: 4, contentLocation: "s3://content/newer.html", candidateId: CandidateIdSchema.parse("newer"), tier: "tier-1" as const };
const NOT_FOUND = { kind: "not-found", httpStatus: 404 } as const;

function publishedArticle(overrides: Partial<Article> = {}): Article {
	return {
		url: URL,
		metadata: { title: "Kept title", siteName: "Example", excerpt: "Kept excerpt", wordCount: 1236 },
		freshness: { contentFetchedAt: "2026-11-01T00:00:00.000Z", canonicalContentHash: "hash-of-1236-words" },
		estimatedReadTime: 6,
		crawl: { kind: "ready" },
		summary: { kind: "ready", summary: "The 440-character summary.", sourceContentHash: "hash-of-1236-words" },
		summaryAutoHeal: { attempts: 0 },
		contentSelection: COMMITTED,
		...overrides,
	};
}

function awaitingFirstBody(overrides: Partial<Article> = {}): Article {
	return publishedArticle({
		freshness: { contentFetchedAt: "" },
		crawl: { kind: "pending", pendingSince: "2026-11-30T00:00:00.000Z" },
		summary: { kind: "pending", pendingSince: "2026-11-30T00:00:00.000Z" },
		contentSelection: undefined,
		...overrides,
	});
}

function pendingAttempt(attemptId = THIS_ATTEMPT): OperatorRecrawlAttempt {
	return { attemptId, requestedAt: "2026-11-30T00:00:00.000Z", outcome: { kind: "pending" } };
}

function conditionalStore(initial: Article) {
	let row = initial;
	const saves: Parameters<SaveArticle>[0][] = [];
	let loads = 0;
	const beforeSave: (() => void)[] = [];
	const store: ArticleStore = {
		load: async () => {
			loads += 1;
			return row;
		},
		save: async (params) => {
			beforeSave.shift()?.();
			const { unpublishedExpected, operatorRecrawlExpected } = params;
			const published = row.crawl.kind === "ready";
			const canonicalMoved = row.contentSelection?.candidateId !== unpublishedExpected?.snapshot?.candidateId ||
				row.contentSelection?.contentLocation !== unpublishedExpected?.snapshot?.contentLocation;
			if (unpublishedExpected !== undefined && (published || canonicalMoved)) throw new ArticleChangedSinceLoadError();
			if (operatorRecrawlExpected !== undefined && row.operatorRecrawl?.attemptId !== operatorRecrawlExpected) throw new ArticleChangedSinceLoadError();
			saves.push(params);
			row = params.article;
		},
	};
	return {
		store,
		saves,
		row: () => row,
		loads: () => loads,
		concurrently: (write: (current: Article) => Article) => beforeSave.push(() => { row = write(row); }),
	};
}

function orchestratorOver(initial: Article) {
	const stored = conditionalStore(initial);
	const dispatched: Effect[] = [];
	const { transitionAndPersist } = initTransitionAndPersist({
		store: stored.store,
		dispatchEffect: async (effect) => { dispatched.push(effect); },
		logCrawlSettled: () => {},
		now: () => new Date(NOW),
	});
	return { ...stored, dispatched, transitionAndPersist };
}

describe("a failed crawl never hides a published article", () => {
	it("keeps the article, its summary and its canonical when a recrawl's fetch answers 404", async () => {
		const published = publishedArticle({ operatorRecrawl: pendingAttempt() });
		const { transitionAndPersist, row, saves, dispatched } = orchestratorOver(published);

		await transitionAndPersist(markCrawlNotFound, { url: URL, input: { reason: NOT_FOUND, saveAttemptId: THIS_ATTEMPT } });

		assert.deepEqual({ crawl: row().crawl, summary: row().summary, contentSelection: row().contentSelection, freshness: row().freshness }, {
			crawl: published.crawl, summary: published.summary, contentSelection: published.contentSelection, freshness: published.freshness,
		});
		assert.deepEqual(saves.map((save) => [...save.writes]), [["operatorRecrawl"]]);
		assert.deepEqual(dispatched, []);
	});

	it("records the 404 on the attempt that met it, even though the article stays readable", async () => {
		const { transitionAndPersist, row, saves } = orchestratorOver(publishedArticle({ operatorRecrawl: pendingAttempt() }));

		await transitionAndPersist(markCrawlNotFound, { url: URL, input: { reason: NOT_FOUND, saveAttemptId: THIS_ATTEMPT } });

		assert.deepEqual(row().operatorRecrawl, {
			attemptId: THIS_ATTEMPT,
			requestedAt: "2026-11-30T00:00:00.000Z",
			outcome: { kind: "failed", reason: NOT_FOUND, settledAt: NOW },
		});
		assert.equal(saves[0]?.operatorRecrawlExpected, THIS_ATTEMPT);
		assert.equal(saves[0]?.unpublishedExpected, undefined);
	});

	const failuresOverPublished: [string, (persist: TransitionAndPersist) => Promise<void>][] = [
		["a 410", (persist) => persist(markCrawlNotFound, { url: URL, input: { reason: { kind: "not-found", httpStatus: 410 }, saveAttemptId: THIS_ATTEMPT } })],
		["an edge block", (persist) => persist(markCrawlBlocked, { url: URL, input: { reason: { kind: "blocked", cause: "edge-block" }, saveAttemptId: THIS_ATTEMPT } })],
		["a parse failure", (persist) => persist(markCrawlFailed, { url: URL, input: { reason: { kind: "parse-error", detail: "no article" }, saveAttemptId: THIS_ATTEMPT } })],
		["an unsupported body", (persist) => persist(markCrawlUnsupported, { url: URL, input: { reason: { kind: "content-too-large", bytes: 9 }, saveAttemptId: THIS_ATTEMPT } })],
		["a dead-lettered message", (persist) => persist(markCrawlExhausted, { url: URL, input: { reason: { kind: "exhausted-retries", receiveCount: 3 }, receiveCount: 3, saveAttemptId: THIS_ATTEMPT } })],
		["a deferred render or PDF leg", (persist) => persist(markCrawlAwaitingReader, { url: URL, input: { deferredLeg: "comprehensive", saveAttemptId: THIS_ATTEMPT, withdrawal: "unless-published" } })],
	];

	it.each(failuresOverPublished)("writes nothing and emits nothing when %s reaches a published article no operator is recrawling", async (_label, fail) => {
		const published = publishedArticle({ summary: { kind: "pending", pendingSince: "2026-11-30T00:00:00.000Z" } });
		const { transitionAndPersist, row, saves, dispatched } = orchestratorOver(published);

		await fail(transitionAndPersist);

		assert.deepEqual(row(), published);
		assert.deepEqual(saves, []);
		assert.deepEqual(dispatched, []);
	});

	it("still fails an article that is awaiting its first readable body, under the snapshot the decision read", async () => {
		const { transitionAndPersist, row, saves } = orchestratorOver(awaitingFirstBody({ operatorRecrawl: pendingAttempt() }));

		await transitionAndPersist(markCrawlNotFound, { url: URL, input: { reason: NOT_FOUND, saveAttemptId: THIS_ATTEMPT } });

		assert.deepEqual(row().crawl, { kind: "failed", reason: NOT_FOUND });
		assert.deepEqual(row().summary, { kind: "skipped", reason: "crawl-failed" });
		assert.deepEqual(row().operatorRecrawl?.outcome, { kind: "failed", reason: NOT_FOUND, settledAt: NOW });
		assert.deepEqual(saves.map((save) => ({ writes: [...save.writes], unpublishedExpected: save.unpublishedExpected, operatorRecrawlExpected: save.operatorRecrawlExpected })), [
			{ writes: ["crawl", "summary", "operatorRecrawl"], unpublishedExpected: { snapshot: undefined }, operatorRecrawlExpected: THIS_ATTEMPT },
		]);
	});

	it.each(failuresOverPublished)("publishes the body a refresh stores over a waiting row, so %s that reaches it later is dropped", async (_label, fail) => {
		const { article: refreshed } = refreshContent(awaitingFirstBody({ contentSelection: COMMITTED }), {
			display: { kind: "candidate" },
			metadata: { title: "Refreshed title", siteName: "Example", excerpt: "Refreshed excerpt", wordCount: 1200, imageUrl: CanonicalImageUrlSchema.parse(undefined), publishedOn: CanonicalPublishedOnSchema.parse(undefined) },
			freshness: { contentFetchedAt: NOW },
			estimatedReadTime: 6,
			now: NOW,
			canonicalContentHash: "hash-of-1200-words",
		});
		const { transitionAndPersist, row, saves, dispatched } = orchestratorOver(refreshed);

		await fail(transitionAndPersist);

		assert.deepEqual(row().crawl, { kind: "ready" });
		assert.deepEqual(row(), refreshed);
		assert.deepEqual(saves, []);
		assert.deepEqual(dispatched, []);
	});

	it.each(failuresOverPublished)("fails a row a removal put back to waiting exactly as it fails a first save when %s reaches it", async (_label, fail) => {
		const { article: putBack } = awaitFirstBodyAfterRemoval(
			publishedArticle({ contentSelection: { ...COMMITTED, revokedCandidateIds: [COMMITTED.candidateId] } }),
			{ now: NOW, hostname: "example.com" },
		);
		const afterRemoval = orchestratorOver(putBack);
		const afterFirstSave = orchestratorOver({ ...putBack, contentSelection: undefined });

		await fail(afterRemoval.transitionAndPersist);
		await fail(afterFirstSave.transitionAndPersist);

		assert.ok(["failed", "unsupported"].includes(afterRemoval.row().crawl.kind));
		assert.deepEqual(
			{ crawl: afterRemoval.row().crawl, summary: afterRemoval.row().summary, dispatched: afterRemoval.dispatched },
			{ crawl: afterFirstSave.row().crawl, summary: afterFirstSave.row().summary, dispatched: afterFirstSave.dispatched },
		);
	});

	it("gives way to a commit that lands between its load and its save: the newer body, its summary and no failure effect", async () => {
		const committed = { crawl: { kind: "ready" } as const, summary: { kind: "pending", pendingSince: NOW } as const, contentSelection: NEWER_COMMIT };
		const { transitionAndPersist, row, concurrently, dispatched, loads } = orchestratorOver(awaitingFirstBody({ operatorRecrawl: pendingAttempt() }));
		concurrently((current) => ({ ...current, ...committed }));

		await transitionAndPersist(markCrawlExhausted, { url: URL, input: { reason: { kind: "exhausted-retries", receiveCount: 3 }, receiveCount: 3, saveAttemptId: THIS_ATTEMPT } });

		assert.deepEqual({ crawl: row().crawl, summary: row().summary, contentSelection: row().contentSelection }, committed);
		assert.deepEqual(dispatched, []);
		assert.equal(loads(), 2);
		assert.deepEqual(row().operatorRecrawl?.outcome, { kind: "failed", reason: { kind: "exhausted-retries", receiveCount: 3 }, settledAt: NOW });
	});

	it("gives way when the canonical moved under a row that is not ready", async () => {
		const failedOverNewerCommit = awaitingFirstBody({ crawl: { kind: "pending", pendingSince: NOW }, contentSelection: COMMITTED });
		const { transitionAndPersist, row, concurrently, loads } = orchestratorOver(failedOverNewerCommit);
		concurrently((current) => ({ ...current, contentSelection: NEWER_COMMIT }));

		await transitionAndPersist(markCrawlFailed, { url: URL, input: { reason: { kind: "parse-error", detail: "no article" }, saveAttemptId: THIS_ATTEMPT } });

		assert.equal(loads(), 2);
		assert.deepEqual(row().crawl, { kind: "failed", reason: { kind: "parse-error", detail: "no article" } });
		assert.deepEqual(row().contentSelection, NEWER_COMMIT);
	});

	it("stops re-deciding after three refused saves and surfaces the refusal", async () => {
		const stored = conditionalStore(awaitingFirstBody());
		let loads = 0;
		const store: ArticleStore = {
			load: async (url) => {
				loads += 1;
				return stored.store.load(url);
			},
			save: async () => {
				throw new ArticleChangedSinceLoadError();
			},
		};
		const { transitionAndPersist } = initTransitionAndPersist({ store, dispatchEffect: async () => {}, logCrawlSettled: () => {}, now: () => new Date(NOW) });

		await assert.rejects(
			transitionAndPersist(markCrawlNotFound, { url: URL, input: { reason: NOT_FOUND, saveAttemptId: THIS_ATTEMPT } }),
			ArticleChangedSinceLoadError,
		);
		assert.equal(loads, 3);
	});

	it("withdraws a published row when the caller verified that no readable body is served", async () => {
		const { transitionAndPersist, row, saves } = orchestratorOver(publishedArticle());

		await transitionAndPersist(markCrawlAwaitingReader, {
			url: URL,
			input: { deferredLeg: "content-judge", saveAttemptId: THIS_ATTEMPT, withdrawal: "verified-unpublished" },
			selectionExpected: { snapshot: COMMITTED },
		});

		assert.deepEqual(row().crawl, { kind: "unsupported", reason: { kind: "awaiting-reader", deferredLeg: "content-judge" } });
		assert.deepEqual(saves.map((save) => ({ unpublishedExpected: save.unpublishedExpected, selectionExpected: save.selectionExpected })), [
			{ unpublishedExpected: undefined, selectionExpected: { snapshot: COMMITTED } },
		]);
	});
});

describe("an operator recrawl attempt is settled by the work it started", () => {
	it("records a replacement", async () => {
		const { transitionAndPersist, row } = orchestratorOver(publishedArticle({ operatorRecrawl: pendingAttempt() }));

		await transitionAndPersist(recrawlPromoteTier, {
			url: URL,
			input: { winnerTier: "tier-1", metadata: { title: "New", siteName: "Example", excerpt: "New", wordCount: 1300, imageUrl: undefined, publishedOn: undefined }, estimatedReadTime: 7, contentFetchedAt: NOW, now: NOW, canonicalContentHash: "new-hash", saveAttemptId: THIS_ATTEMPT },
		});

		assert.deepEqual(row().operatorRecrawl?.outcome, { kind: "replaced", settledAt: NOW });
		assert.equal(row().metadata.title, "New");
	});

	it("records a comparison that kept the existing copy", async () => {
		const { transitionAndPersist, row } = orchestratorOver(publishedArticle({ operatorRecrawl: pendingAttempt() }));

		await transitionAndPersist(recrawlTieKeptCanonical, {
			url: URL,
			input: { now: NOW, publishedOn: undefined, display: { kind: "row" }, saveAttemptId: THIS_ATTEMPT, attemptOutcome: { kind: "kept", comparison: "compared" } },
		});

		assert.deepEqual(row().operatorRecrawl?.outcome, { kind: "kept", comparison: "compared", settledAt: NOW });
	});

	it("leaves a newer request alone when an older attempt's failure arrives late", async () => {
		const newer = pendingAttempt(NEWER_ATTEMPT);
		const { transitionAndPersist, row, saves } = orchestratorOver(publishedArticle({ operatorRecrawl: newer }));

		await transitionAndPersist(markCrawlNotFound, { url: URL, input: { reason: NOT_FOUND, saveAttemptId: THIS_ATTEMPT } });

		assert.deepEqual(row().operatorRecrawl, newer);
		assert.deepEqual(saves, []);
	});

	it("does not settle the older attempt when a newer request starts between its load and its save", async () => {
		const { transitionAndPersist, row, concurrently, loads } = orchestratorOver(awaitingFirstBody({ operatorRecrawl: pendingAttempt() }));
		concurrently((current) => ({ ...current, operatorRecrawl: pendingAttempt(NEWER_ATTEMPT) }));

		await transitionAndPersist(markCrawlNotFound, { url: URL, input: { reason: NOT_FOUND, saveAttemptId: THIS_ATTEMPT } });

		assert.equal(loads(), 2);
		assert.deepEqual(row().operatorRecrawl, pendingAttempt(NEWER_ATTEMPT));
		assert.deepEqual(row().crawl, { kind: "failed", reason: NOT_FOUND });
	});

	it("keeps the first failure when the same attempt fails again", async () => {
		const failed: OperatorRecrawlAttempt = { ...pendingAttempt(), outcome: { kind: "failed", reason: NOT_FOUND, settledAt: "2026-11-30T00:05:00.000Z" } };
		const { transitionAndPersist, row } = orchestratorOver(publishedArticle({ operatorRecrawl: failed }));

		await transitionAndPersist(markCrawlExhausted, { url: URL, input: { reason: { kind: "exhausted-retries", receiveCount: 3 }, receiveCount: 3, saveAttemptId: THIS_ATTEMPT } });

		assert.deepEqual(row().operatorRecrawl, failed);
	});

	it("keeps the live fetch's failure when a later comparison over stored candidates keeps or replaces the copy", async () => {
		const failed: OperatorRecrawlAttempt = { ...pendingAttempt(), outcome: { kind: "failed", reason: NOT_FOUND, settledAt: "2026-11-30T00:05:00.000Z" } };
		const { transitionAndPersist, row } = orchestratorOver(publishedArticle({ operatorRecrawl: failed }));

		await transitionAndPersist(recrawlTieKeptCanonical, {
			url: URL,
			input: { now: NOW, publishedOn: undefined, display: { kind: "row" }, saveAttemptId: THIS_ATTEMPT, attemptOutcome: { kind: "kept", comparison: "compared" } },
		});

		assert.deepEqual(row().operatorRecrawl, failed);
	});

	it("keeps a recorded success when a stale failure for the same attempt arrives", async () => {
		const replaced: OperatorRecrawlAttempt = { ...pendingAttempt(), outcome: { kind: "replaced", settledAt: "2026-11-30T00:05:00.000Z" } };
		const { transitionAndPersist, row } = orchestratorOver(publishedArticle({ operatorRecrawl: replaced }));

		await transitionAndPersist(markCrawlNotFound, { url: URL, input: { reason: NOT_FOUND, saveAttemptId: THIS_ATTEMPT } });

		assert.deepEqual(row().operatorRecrawl, replaced);
	});
});
