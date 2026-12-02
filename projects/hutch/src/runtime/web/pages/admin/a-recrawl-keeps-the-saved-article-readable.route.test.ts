import assert from "node:assert/strict";
import matter from "gray-matter";
import { JSDOM } from "jsdom";
import { MinutesSchema, ReaderArticleHashId, SaveAttemptIdSchema } from "@packages/domain/article";
import type { CrawlAttemptOutcome } from "@packages/domain/article-aggregate";
import type { PublishRecrawlLinkInitiated } from "@packages/provider-contracts/events";
import { MAX_POLLS } from "@packages/web-shell";
import { TEST_APP_ORIGIN, createDefaultTestAppFixture, createFakeSummaryProvider } from "@packages/test-fixtures";
import { signInPassingAdminChallenge, useTestServer } from "../../../test-app";

const ADMIN_EMAIL = "ops@readplace.com";
const ADMIN_PASSWORD = "password123";
const ADMIN_TOTP_SECRET = Buffer.alloc(20, 7);
const ARTICLE_URL = "https://example.com/post";
const ENCODED = encodeURIComponent(ARTICLE_URL);
const READER_PATH = `/queue/${ReaderArticleHashId.from(ARTICLE_URL).value}/view`;
const SAVED_BODY = "<p>The saved body of one thousand two hundred and thirty-six words.</p>";
const SAVED_SUMMARY = { summary: "The saved summary.", excerpt: "The saved blurb." };

type Worker = (params: Parameters<PublishRecrawlLinkInitiated>[0]) => Promise<void>;

const useApp = useTestServer();

async function setup(options: { committed: boolean }) {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const summary = createFakeSummaryProvider({ findItemOwner: async () => undefined });
	const attempts: Parameters<PublishRecrawlLinkInitiated>[0][] = [];
	let worker: Worker = async () => {};
	const harness = useApp({
		...fixture,
		summary,
		events: {
			...fixture.events,
			publishRecrawlLinkInitiated: async (params) => {
				attempts.push(params);
				await worker(params);
			},
		},
		admin: { ...fixture.admin, adminEmails: [ADMIN_EMAIL], totpSecrets: new Map([[ADMIN_EMAIL, ADMIN_TOTP_SECRET]]) },
	});
	await harness.auth.createUser({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
	const operator = await harness.auth.findUserByEmail(ADMIN_EMAIL);
	assert(operator, "the operator account must exist");
	await harness.articleStore.saveArticle({
		userId: operator.userId,
		url: ARTICLE_URL,
		metadata: { title: "Hello World", siteName: "example.com", excerpt: "Parsed blurb.", wordCount: 1236 },
		estimatedReadTime: MinutesSchema.parse(6),
		provenance: { kind: "web" },
		savedAt: new Date("2026-11-01T00:00:00.000Z"),
		saveTrigger: "manual",
	});
	if (options.committed) {
		await harness.articleStore.writeContent({ url: ARTICLE_URL, content: SAVED_BODY });
		await harness.articleCrawl.markCrawlReady({ url: ARTICLE_URL });
		summary.markSummaryReady({ url: ARTICLE_URL, ...SAVED_SUMMARY });
	}
	const agent = await signInPassingAdminChallenge({
		server: harness.server,
		email: ADMIN_EMAIL,
		password: ADMIN_PASSWORD,
		secret: ADMIN_TOTP_SECRET,
		atMs: fixture.shared.now().getTime(),
	});

	const settle = (outcome: CrawlAttemptOutcome): Worker => async ({ url, saveAttemptId }) => {
		harness.articleCrawl.settleOperatorRecrawl({ url, attemptId: saveAttemptId, outcome });
	};
	const originAnswers = (httpStatus: 404 | 410): Worker => async (params) => {
		const reason = { kind: "not-found", httpStatus } as const;
		await harness.articleCrawl.markCrawlFailed({ url: params.url, reason: JSON.stringify(reason) });
		await settle({ kind: "failed", reason })(params);
	};
	const originServes = (content: string): Worker => async (params) => {
		await harness.articleStore.writeContent({ url: params.url, content });
		await harness.articleCrawl.markCrawlReady({ url: params.url });
		await settle({ kind: "replaced" })(params);
	};

	const readerHtml = async () => {
		const response = await agent.get(READER_PATH);
		const slot = new JSDOM(response.text).window.document.querySelector("[data-test-reader-slot]");
		assert(slot, "the reader page must render its reader slot");
		return { status: slot.getAttribute("data-reader-status"), text: slot.textContent?.trim() };
	};
	const readerMarkdown = async () => {
		const response = await agent.get(READER_PATH).set("Accept", "text/markdown");
		assert.equal(response.status, 200);
		const document = matter(response.text);
		return { contentStatus: document.data.readplace_content_status, summaryStatus: document.data.readplace_summary_status, description: document.data.description, body: document.content.trim() };
	};
	const startRecrawl = async () => {
		const response = await agent.post(`/admin/recrawl?url=${ENCODED}`);
		const attempt = attempts.at(-1);
		assert(attempt, "the recrawl must have been dispatched");
		return { response, attemptId: attempt.saveAttemptId };
	};
	const attemptFragment = async (attemptId: string, poll?: number) => {
		const response = await agent.get(`/admin/recrawl/attempt?url=${ENCODED}&attempt=${attemptId}${poll === undefined ? "" : `&poll=${poll}`}`);
		const panel = new JSDOM(response.text).window.document.querySelector("[data-test-recrawl-attempt]");
		assert(panel, "the attempt poll must render the attempt panel");
		return {
			httpStatus: response.status,
			id: panel.getAttribute("data-recrawl-attempt-id"),
			status: panel.getAttribute("data-recrawl-attempt-status"),
			reason: panel.getAttribute("data-recrawl-attempt-reason"),
			nextPoll: panel.getAttribute("hx-get"),
			title: panel.querySelector("[data-test-alert-title]")?.textContent,
			variant: panel.querySelector("[data-test-alert]")?.getAttribute("data-test-alert-variant"),
			reloadHref: panel.querySelector("[data-test-recrawl-attempt-reload]")?.getAttribute("href"),
		};
	};

	return {
		harness, agent, attempts, summary,
		readerHtml, readerMarkdown, startRecrawl, attemptFragment,
		workerWill: (next: Worker) => { worker = next; },
		settle, originAnswers, originServes,
	};
}

describe("an operator recrawl of a saved article", () => {
	it("serves the same body as HTML and as Markdown while the recrawl is running", async () => {
		const { readerHtml, readerMarkdown, startRecrawl, attemptFragment, harness } = await setup({ committed: true });
		const before = { html: await readerHtml(), markdown: await readerMarkdown() };

		const { response, attemptId } = await startRecrawl();

		expect(response.status).toBe(303);
		expect(response.headers.location).toBe(`/admin/recrawl?url=${ENCODED}&started=1&attempt=${attemptId}`);
		expect(await harness.articleCrawl.findArticleCrawlStatus(ARTICLE_URL)).toEqual({ status: "ready" });
		expect(await readerHtml()).toEqual(before.html);
		expect(await readerMarkdown()).toEqual(before.markdown);
		expect(before.html).toEqual({ status: "ready", text: "The saved body of one thousand two hundred and thirty-six words." });
		expect(before.markdown).toEqual({ contentStatus: "ready", summaryStatus: "ready", description: "The saved blurb.", body: expect.stringContaining("The saved body of one thousand two hundred and thirty-six words.") });
		expect(await attemptFragment(attemptId)).toMatchObject({ httpStatus: 200, id: attemptId, status: "pending", title: "Recrawl in progress", variant: "info" });
	});

	it.each([404, 410] as const)("keeps the body, the Markdown and the summary after the origin answers %i, and shows the operator that exact failure", async (httpStatus) => {
		const { readerHtml, readerMarkdown, startRecrawl, attemptFragment, workerWill, originAnswers, summary, harness } = await setup({ committed: true });
		const before = { html: await readerHtml(), markdown: await readerMarkdown() };
		workerWill(originAnswers(httpStatus));

		const { attemptId } = await startRecrawl();

		expect(await readerHtml()).toEqual(before.html);
		expect(await readerMarkdown()).toEqual(before.markdown);
		expect(summary.summaryStateOf(ARTICLE_URL)).toMatchObject({ status: "ready", summary: "The saved summary." });
		expect(await harness.articleCrawl.findArticleCrawlStatus(ARTICLE_URL)).toEqual({ status: "ready" });
		expect(await attemptFragment(attemptId)).toEqual({
			httpStatus: 200,
			id: attemptId,
			status: "failed",
			reason: JSON.stringify({ kind: "not-found", httpStatus }),
			nextPoll: null,
			title: `Recrawl failed: not-found: HTTP ${httpStatus}`,
			variant: "error",
			reloadHref: `/admin/recrawl?url=${ENCODED}&started=1&attempt=${attemptId}`,
		});
	});

	it("shows the operator the failure on the page the POST redirects to, above the article that is still readable", async () => {
		const { agent, startRecrawl, workerWill, originAnswers } = await setup({ committed: true });
		workerWill(originAnswers(404));

		const { response } = await startRecrawl();
		const page = new JSDOM((await agent.get(response.headers.location)).text).window.document;

		expect(page.querySelector("[data-test-recrawl-attempt]")?.getAttribute("data-recrawl-attempt-status")).toBe("failed");
		expect(page.querySelector("[data-test-reader-slot]")?.getAttribute("data-reader-status")).toBe("ready");
	});

	it("still fails an article that was awaiting its first readable body when the origin answers 404", async () => {
		const { readerHtml, startRecrawl, attemptFragment, workerWill, originAnswers, harness } = await setup({ committed: false });
		workerWill(async () => {});
		const pending = await startRecrawl();
		const duringRecrawl = await harness.articleCrawl.findArticleCrawlStatus(ARTICLE_URL);
		workerWill(originAnswers(404));

		const { attemptId } = await startRecrawl();

		expect(pending.response.status).toBe(303);
		expect(duringRecrawl?.status).toBe("pending");
		expect((await readerHtml()).status).toBe("not-found");
		expect(await attemptFragment(attemptId)).toMatchObject({ status: "failed", reason: JSON.stringify({ kind: "not-found", httpStatus: 404 }) });
	});

	it("serves the new body as HTML and as Markdown after a successful replacement", async () => {
		const { readerHtml, readerMarkdown, startRecrawl, attemptFragment, workerWill, originServes } = await setup({ committed: true });
		workerWill(originServes("<p>The replacement body.</p>"));

		const { attemptId } = await startRecrawl();

		expect(await readerHtml()).toEqual({ status: "ready", text: "The replacement body." });
		expect((await readerMarkdown()).body).toContain("The replacement body.");
		expect(await attemptFragment(attemptId)).toMatchObject({ status: "replaced", title: "Recrawl replaced the saved copy", variant: "success", nextPoll: null });
	});
});

describe("the outcome of the attempt an operator started", () => {
	it("keeps polling a pending attempt with the next poll number, carrying the attempt id", async () => {
		const { startRecrawl, attemptFragment } = await setup({ committed: true });
		const { attemptId } = await startRecrawl();

		expect((await attemptFragment(attemptId)).nextPoll).toBe(`/admin/recrawl/attempt?url=${ENCODED}&attempt=${attemptId}&poll=1`);
		expect((await attemptFragment(attemptId, 7)).nextPoll).toBe(`/admin/recrawl/attempt?url=${ENCODED}&attempt=${attemptId}&poll=8`);
	});

	it("says the attempt is still running, and stops polling, once the poll budget is spent", async () => {
		const { startRecrawl, attemptFragment } = await setup({ committed: true });
		const { attemptId } = await startRecrawl();

		expect(await attemptFragment(attemptId, MAX_POLLS)).toMatchObject({ status: "slow", title: "This recrawl is still running", variant: "warning", nextPoll: null });
	});

	it("tells a poll for the older attempt that a newer recrawl replaced it", async () => {
		const { startRecrawl, attemptFragment } = await setup({ committed: true });
		const older = await startRecrawl();
		const newer = await startRecrawl();

		expect(await attemptFragment(older.attemptId)).toMatchObject({ status: "superseded", title: "A newer recrawl replaced this attempt", variant: "warning", nextPoll: null });
		expect((await attemptFragment(newer.attemptId)).status).toBe("pending");
	});

	it("records a dispatch that failed, answers the POST with an error, and leaves the article readable", async () => {
		const { agent, attempts, readerHtml, attemptFragment, workerWill } = await setup({ committed: true });
		workerWill(async () => {
			throw new Error("EventBridge refused the event");
		});

		const response = await agent.post(`/admin/recrawl?url=${ENCODED}`);
		const attempt = attempts.at(-1);
		assert(attempt, "the dispatch must have been attempted");

		expect(response.status).toBe(500);
		expect((await readerHtml()).status).toBe("ready");
		expect(await attemptFragment(attempt.saveAttemptId)).toMatchObject({ status: "dispatch-failed", title: "Recrawl was not started", variant: "error", nextPoll: null });
	});

	it.each([
		[{ kind: "kept", comparison: "compared" } as const, { status: "kept", title: "Recrawl kept the saved copy", variant: "success", reason: null }],
		[{ kind: "kept", comparison: "uncomparable" } as const, { status: "kept", title: "Recrawl kept the saved copy without comparing", variant: "warning", reason: "uncomparable" }],
		[
			{ kind: "unsupported", reason: { kind: "awaiting-reader", deferredLeg: "comprehensive" } } as const,
			{ status: "unsupported", title: "Recrawl could not finish: awaiting-reader", variant: "error", reason: JSON.stringify({ kind: "awaiting-reader", deferredLeg: "comprehensive" }) },
		],
	])("reports the settled outcome %j", async (outcome, shown) => {
		const { startRecrawl, attemptFragment, workerWill, settle } = await setup({ committed: true });
		workerWill(settle(outcome));

		const { attemptId } = await startRecrawl();

		expect(await attemptFragment(attemptId)).toMatchObject({ ...shown, nextPoll: null });
	});

	it("reports an attempt id the article holds no record of", async () => {
		const { attemptFragment } = await setup({ committed: true });

		expect(await attemptFragment(SaveAttemptIdSchema.parse("00000000-0000-4000-8000-000000000009"))).toMatchObject({ status: "unknown", title: "No record of this recrawl attempt", variant: "warning" });
	});

	it("answers 400 to an attempt poll with no attempt id or no article url", async () => {
		const { agent } = await setup({ committed: true });

		expect((await agent.get(`/admin/recrawl/attempt?url=${ENCODED}`)).status).toBe(400);
		expect((await agent.get("/admin/recrawl/attempt?attempt=00000000-0000-4000-8000-000000000009")).status).toBe(400);
	});

	it("renders the recrawl page without an attempt panel when the address names no attempt", async () => {
		const { agent } = await setup({ committed: true });

		const page = new JSDOM((await agent.get(`/admin/recrawl?url=${ENCODED}&started=1`)).text).window.document;

		expect(page.querySelectorAll("[data-test-recrawl-attempt]")).toHaveLength(0);
		expect(page.querySelectorAll("[data-test-admin-recrawl]")).toHaveLength(1);
	});
});
