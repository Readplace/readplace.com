import { SaveAttemptIdSchema } from "@packages/domain/article";
import { initInMemoryArticleCrawl } from "./in-memory-article-crawl";

const URL = "https://example.com/article";
const SAVED_AT = new Date("2026-11-05T12:00:00.000Z");

describe("initInMemoryArticleCrawl", () => {
	it("finds no crawl for a url that was never crawled", async () => {
		const crawl = initInMemoryArticleCrawl({ now: () => SAVED_AT });

		expect(await crawl.findArticleCrawlStatus(URL)).toBeUndefined();
	});

	describe("stampResolutionOnViewClaim", () => {
		it("keeps a resolution-on-view claim stamp across a failed settle", async () => {
			const crawl = initInMemoryArticleCrawl({ now: () => SAVED_AT });
			await crawl.markCrawlFailed({ url: URL, reason: "parse-error" });
			crawl.stampResolutionOnViewClaim({ url: URL, claimedAt: "2026-11-05T11:00:00.000Z", readerOpenedAttemptId: undefined });
			await crawl.forceMarkCrawlPending({ url: URL });
			await crawl.markCrawlFailed({ url: URL, reason: "parse-error" });

			expect(await crawl.findArticleCrawlStatus(URL)).toEqual({
				status: "failed",
				reason: "parse-error",
				outcomeRevision: 2,
				resolutionOnViewClaimedAt: "2026-11-05T11:00:00.000Z",
			});
		});
	});

	describe("markCrawlStage", () => {
		it("records the stage on a previously-pending row", async () => {
			const crawl = initInMemoryArticleCrawl({ now: () => SAVED_AT });
			await crawl.markCrawlPending({ url: URL, measured: false, meteredLegs: "run" });
			await crawl.markCrawlStage({ url: URL, stage: "crawl-fetched" });

			expect(await crawl.findArticleCrawlStatus(URL)).toEqual({
				status: "pending",
				startedAt: SAVED_AT.toISOString(),
				stage: "crawl-fetched",
			});
		});

		it("creates a pending+stage row when none existed", async () => {
			const crawl = initInMemoryArticleCrawl({ now: () => SAVED_AT });
			await crawl.markCrawlStage({ url: URL, stage: "crawl-fetching" });

			expect(await crawl.findArticleCrawlStatus(URL)).toEqual({
				status: "pending",
				startedAt: SAVED_AT.toISOString(),
				stage: "crawl-fetching",
			});
		});

		it("does not regress a row that has already gone ready", async () => {
			const crawl = initInMemoryArticleCrawl({ now: () => SAVED_AT });
			await crawl.markCrawlReady({ url: URL });
			await crawl.markCrawlStage({ url: URL, stage: "crawl-content-uploaded" });

			expect(await crawl.findArticleCrawlStatus(URL)).toEqual({ status: "ready" });
		});

		it("does not regress a row that has already failed", async () => {
			const crawl = initInMemoryArticleCrawl({ now: () => SAVED_AT });
			await crawl.markCrawlFailed({ url: URL, reason: "blocked" });
			await crawl.markCrawlStage({ url: URL, stage: "crawl-fetching" });

			expect(await crawl.findArticleCrawlStatus(URL)).toEqual({
				status: "failed",
				reason: "blocked",
				outcomeRevision: 1,
			});
		});

		it("does not regress a row that has already been marked unsupported", async () => {
			const crawl = initInMemoryArticleCrawl({ now: () => SAVED_AT });
			await crawl.markCrawlUnsupported({
				url: URL,
				reason: "non-html content type: application/pdf",
			});
			await crawl.markCrawlStage({ url: URL, stage: "crawl-fetching" });

			expect(await crawl.findArticleCrawlStatus(URL)).toEqual({
				status: "unsupported",
				reason: "non-html content type: application/pdf",
			});
		});

		it("preserves the recorded stage when markCrawlPending is re-called (legacy-stub healing path)", async () => {
			const crawl = initInMemoryArticleCrawl({ now: () => SAVED_AT });
			await crawl.markCrawlPending({ url: URL, measured: false, meteredLegs: "run" });
			await crawl.markCrawlStage({ url: URL, stage: "crawl-parsed" });
			await crawl.markCrawlPending({ url: URL, measured: false, meteredLegs: "run" });

			expect(await crawl.findArticleCrawlStatus(URL)).toEqual({
				status: "pending",
				startedAt: SAVED_AT.toISOString(),
				stage: "crawl-parsed",
			});
		});
	});

	describe("markCrawlUnsupported", () => {
		it("flips a pending row to unsupported with the supplied reason", async () => {
			const crawl = initInMemoryArticleCrawl({ now: () => SAVED_AT });
			await crawl.markCrawlPending({ url: URL, measured: false, meteredLegs: "run" });
			await crawl.markCrawlUnsupported({
				url: URL,
				reason: "non-html content type: application/pdf",
			});

			expect(await crawl.findArticleCrawlStatus(URL)).toEqual({
				status: "unsupported",
				reason: "non-html content type: application/pdf",
			});
		});

		it("does not regress a row that has already gone ready", async () => {
			const crawl = initInMemoryArticleCrawl({ now: () => SAVED_AT });
			await crawl.markCrawlReady({ url: URL });
			await crawl.markCrawlUnsupported({ url: URL, reason: "anything" });

			expect(await crawl.findArticleCrawlStatus(URL)).toEqual({ status: "ready" });
		});
	});

	describe("outcomeRevision", () => {
		it("moves on every terminal write and survives a return to pending, so a failure after a retry reads as a new outcome", async () => {
			const crawl = initInMemoryArticleCrawl({ now: () => SAVED_AT });
			await crawl.markCrawlUnsupported({ url: URL, reason: "non-html" });
			await crawl.forceMarkCrawlPending({ url: URL });
			await crawl.markCrawlFailed({ url: URL, reason: "first" });
			await crawl.forceMarkCrawlPending({ url: URL });
			await crawl.markCrawlFailed({ url: URL, reason: "second" });

			expect(await crawl.findArticleCrawlStatus(URL)).toEqual({
				status: "failed",
				reason: "second",
				outcomeRevision: 3,
			});
		});

		it("counts a ready write, and does not move when a failure is refused on a ready row", async () => {
			const crawl = initInMemoryArticleCrawl({ now: () => SAVED_AT });
			await crawl.markCrawlReady({ url: URL });
			await crawl.markCrawlFailed({ url: URL, reason: "ignored" });
			await crawl.forceMarkCrawlPending({ url: URL });
			await crawl.markCrawlFailed({ url: URL, reason: "after ready" });

			expect(await crawl.findArticleCrawlStatus(URL)).toEqual({
				status: "failed",
				reason: "after ready",
				outcomeRevision: 2,
			});
		});
	});

	describe("forceMarkCrawlPending", () => {
		it("overrides an unsupported row so an operator recrawl re-runs the worker", async () => {
			const crawl = initInMemoryArticleCrawl({ now: () => SAVED_AT });
			await crawl.markCrawlUnsupported({ url: URL, reason: "non-html" });
			await crawl.forceMarkCrawlPending({ url: URL });

			expect(await crawl.findArticleCrawlStatus(URL)).toEqual({
				status: "pending",
				startedAt: SAVED_AT.toISOString(),
			});
		});
	});

	describe("meteredLegs", () => {
		it("parks a new row as pending with the metered legs deferred", async () => {
			const crawl = initInMemoryArticleCrawl({ now: () => SAVED_AT });
			await expect(crawl.markCrawlPending({ url: URL, measured: false, meteredLegs: "deferred" })).resolves.toEqual({ kind: "marked" });

			expect(await crawl.findArticleCrawlStatus(URL)).toEqual({ status: "pending", startedAt: SAVED_AT.toISOString() });
			expect(crawl.isMeteredLegsDeferred(URL)).toBe(true);
		});

		it.each([
			{ label: "failed", mark: (crawl: ReturnType<typeof initInMemoryArticleCrawl>) => crawl.markCrawlFailed({ url: URL, reason: "blocked" }) },
			{ label: "unsupported", mark: (crawl: ReturnType<typeof initInMemoryArticleCrawl>) => crawl.markCrawlUnsupported({ url: URL, reason: "non-html" }) },
		])("re-parks a $label row as pending with the metered legs deferred", async ({ mark }) => {
			const crawl = initInMemoryArticleCrawl({ now: () => SAVED_AT });
			await mark(crawl);
			await crawl.markCrawlPending({ url: URL, measured: false, meteredLegs: "deferred" });

			expect(await crawl.findArticleCrawlStatus(URL)).toEqual({ status: "pending", startedAt: SAVED_AT.toISOString() });
			expect(crawl.isMeteredLegsDeferred(URL)).toBe(true);
		});

		it("leaves a pending row a manual save started unparked", async () => {
			const crawl = initInMemoryArticleCrawl({ now: () => SAVED_AT });
			await crawl.markCrawlPending({ url: URL, measured: false, meteredLegs: "run" });
			await crawl.markCrawlStage({ url: URL, stage: "crawl-fetched" });
			await expect(crawl.markCrawlPending({ url: URL, measured: false, meteredLegs: "deferred" })).resolves.toEqual({
				kind: "refused",
				crawlStatus: "pending",
				carriedMarker: false,
			});

			expect(await crawl.findArticleCrawlStatus(URL)).toEqual({ status: "pending", startedAt: SAVED_AT.toISOString(), stage: "crawl-fetched" });
			expect(crawl.isMeteredLegsDeferred(URL)).toBe(false);
		});

		it("leaves a ready row ready and unparked", async () => {
			const crawl = initInMemoryArticleCrawl({ now: () => SAVED_AT });
			await crawl.markCrawlReady({ url: URL });
			await expect(crawl.markCrawlPending({ url: URL, measured: false, meteredLegs: "deferred" })).resolves.toEqual({
				kind: "refused",
				crawlStatus: "ready",
				carriedMarker: false,
			});

			expect(await crawl.findArticleCrawlStatus(URL)).toEqual({ status: "ready" });
			expect(crawl.isMeteredLegsDeferred(URL)).toBe(false);
		});

		it("lets a manual co-save run the metered legs of a parked row", async () => {
			const crawl = initInMemoryArticleCrawl({ now: () => SAVED_AT });
			await crawl.markCrawlPending({ url: URL, measured: false, meteredLegs: "deferred" });
			await crawl.markCrawlFailed({ url: URL, reason: "blocked" });
			await expect(crawl.markCrawlPending({ url: URL, measured: false, meteredLegs: "run" })).resolves.toEqual({ kind: "marked" });

			expect(await crawl.findArticleCrawlStatus(URL)).toEqual({ status: "pending", startedAt: SAVED_AT.toISOString() });
			expect(crawl.isMeteredLegsDeferred(URL)).toBe(false);
		});

		it("clears the parked marker of a ready row on a run save and keeps it ready", async () => {
			const crawl = initInMemoryArticleCrawl({ now: () => SAVED_AT });
			await crawl.markCrawlPending({ url: URL, measured: false, meteredLegs: "deferred" });
			await crawl.markCrawlReady({ url: URL });
			await expect(crawl.markCrawlPending({ url: URL, measured: false, meteredLegs: "run" })).resolves.toEqual({
				kind: "refused",
				crawlStatus: "ready",
				carriedMarker: true,
			});

			expect(await crawl.findArticleCrawlStatus(URL)).toEqual({ status: "ready" });
			expect(crawl.isMeteredLegsDeferred(URL)).toBe(false);
		});

		it("lets an operator recrawl run the metered legs of a parked row", async () => {
			const crawl = initInMemoryArticleCrawl({ now: () => SAVED_AT });
			await crawl.markCrawlPending({ url: URL, measured: false, meteredLegs: "deferred" });
			await crawl.forceMarkCrawlPending({ url: URL });

			expect(crawl.isMeteredLegsDeferred(URL)).toBe(false);
		});
	});

	describe("an operator recrawl", () => {
		const FIRST = SaveAttemptIdSchema.parse("00000000-0000-4000-8000-000000000001");
		const SECOND = SaveAttemptIdSchema.parse("00000000-0000-4000-8000-000000000002");
		const requestedAt = SAVED_AT.toISOString();

		it("leaves a ready article ready and records the attempt as pending", async () => {
			const crawl = initInMemoryArticleCrawl({ now: () => SAVED_AT });
			await crawl.markCrawlReady({ url: URL });

			await crawl.startOperatorRecrawl({ url: URL, attemptId: FIRST });

			expect(await crawl.findArticleCrawlStatus(URL)).toEqual({ status: "ready" });
			expect(await crawl.findOperatorRecrawl(URL)).toEqual({ attemptId: FIRST, requestedAt, outcome: { kind: "pending" } });
			expect(crawl.fullCrawlRequestedAt(URL)).toBe(requestedAt);
		});

		it("moves an article that is awaiting its first readable body back to pending", async () => {
			const crawl = initInMemoryArticleCrawl({ now: () => SAVED_AT });
			await crawl.markCrawlFailed({ url: URL, reason: "parse-error" });

			await crawl.startOperatorRecrawl({ url: URL, attemptId: FIRST });

			expect(await crawl.findArticleCrawlStatus(URL)).toEqual({ status: "pending", startedAt: requestedAt });
		});

		it("records the outcome the worker settled the attempt with", async () => {
			const crawl = initInMemoryArticleCrawl({ now: () => SAVED_AT });
			await crawl.startOperatorRecrawl({ url: URL, attemptId: FIRST });

			crawl.settleOperatorRecrawl({ url: URL, attemptId: FIRST, outcome: { kind: "failed", reason: { kind: "not-found", httpStatus: 404 } } });

			expect(await crawl.findOperatorRecrawl(URL)).toEqual({
				attemptId: FIRST,
				requestedAt,
				outcome: { kind: "failed", reason: { kind: "not-found", httpStatus: 404 }, settledAt: requestedAt },
			});
		});

		it("records a dispatch that never reached the worker", async () => {
			const crawl = initInMemoryArticleCrawl({ now: () => SAVED_AT });
			await crawl.startOperatorRecrawl({ url: URL, attemptId: FIRST });

			await crawl.failOperatorRecrawlDispatch({ url: URL, attemptId: FIRST });

			expect((await crawl.findOperatorRecrawl(URL))?.outcome).toEqual({ kind: "dispatch-failed", settledAt: requestedAt });
		});

		it("keeps the newer request when an older attempt settles after it was superseded", async () => {
			const crawl = initInMemoryArticleCrawl({ now: () => SAVED_AT });
			await crawl.startOperatorRecrawl({ url: URL, attemptId: FIRST });
			await crawl.startOperatorRecrawl({ url: URL, attemptId: SECOND });

			crawl.settleOperatorRecrawl({ url: URL, attemptId: FIRST, outcome: { kind: "replaced" } });

			expect(await crawl.findOperatorRecrawl(URL)).toEqual({ attemptId: SECOND, requestedAt, outcome: { kind: "pending" } });
		});

		it("keeps the first outcome when the same attempt settles twice", async () => {
			const crawl = initInMemoryArticleCrawl({ now: () => SAVED_AT });
			await crawl.startOperatorRecrawl({ url: URL, attemptId: FIRST });
			crawl.settleOperatorRecrawl({ url: URL, attemptId: FIRST, outcome: { kind: "replaced" } });

			crawl.settleOperatorRecrawl({ url: URL, attemptId: FIRST, outcome: { kind: "kept", comparison: "compared" } });

			expect((await crawl.findOperatorRecrawl(URL))?.outcome).toEqual({ kind: "replaced", settledAt: requestedAt });
		});
	});
});
