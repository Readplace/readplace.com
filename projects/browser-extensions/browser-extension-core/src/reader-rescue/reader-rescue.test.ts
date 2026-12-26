import assert from "node:assert/strict";
import { Logger, noopLogger } from "@packages/logger";
import type { CaptureTrigger, TabContent } from "../reading-list/reading-list.types";
import { initReaderRescue } from "./reader-rescue";
import type { RescueCaptureResult } from "./rescue-capture";

const ARTICLE_URL = "https://example.com/a";
const ARTICLE_CONTENT: TabContent = {
	bytes: new TextEncoder().encode("<html>article</html>").buffer,
	mediaType: "text/html",
};

function createHarness(
	options: {
		capture?: () => Promise<RescueCaptureResult>;
		tellOpener?: () => Promise<unknown>;
	} = {},
) {
	const events: string[] = [];
	const enqueued: { url: string; title?: string; content: TabContent; trigger: CaptureTrigger }[] = [];
	const infos: string[] = [];
	const errors: string[] = [];
	const debugs: string[] = [];

	const rescue = initReaderRescue({
		capture: async ({ url, openerTabId }) => {
			events.push(`capture ${url} beside ${openerTabId}`);
			return options.capture ? options.capture() : { kind: "captured", content: ARTICLE_CONTENT, title: "The article" };
		},
		enqueueCaptured: async (captured) => {
			events.push(`enqueue ${captured.url}`);
			enqueued.push(captured);
		},
		tellOpenerNothingCopied: async ({ articleId, trigger, openerTabId }) => {
			events.push(`tell tab ${openerTabId} nothing was copied for ${articleId} (${trigger})`);
			return options.tellOpener ? options.tellOpener() : undefined;
		},
		logger: Logger.from({
			...noopLogger,
			info: (...args) => infos.push(String(args[0])),
			error: (...args) => errors.push(String(args[0])),
			debug: (...args) => debugs.push(String(args[0])),
		}),
	});

	return { rescue, events, enqueued, infos, errors, debugs };
}

describe("initReaderRescue", () => {
	it("a browser extension copies a page only on a tap: an automatic request opens no tab and uploads nothing", async () => {
		const harness = createHarness();

		const { answer, completion } = await harness.rescue({
			url: ARTICLE_URL,
			articleId: "article-1",
			trigger: "automatic",
			openerTabId: 7,
		});
		await completion;

		assert.deepEqual(answer, { outcome: "skipped", reason: "tap-required" });
		assert.deepEqual(harness.events, []);
	});

	it("a tap copies the page beside the opener tab and enqueues it as manual", async () => {
		const harness = createHarness();

		const { answer, completion } = await harness.rescue({
			url: ARTICLE_URL,
			articleId: "article-1",
			trigger: "manual",
			openerTabId: 7,
		});
		await completion;

		assert.deepEqual(answer, { outcome: "started" });
		assert.deepEqual(harness.events, [`capture ${ARTICLE_URL} beside 7`, `enqueue ${ARTICLE_URL}`]);
		assert.deepEqual(harness.enqueued, [
			{ url: ARTICLE_URL, title: "The article", content: ARTICLE_CONTENT, trigger: "manual" },
		]);
	});

	it("a refused capture enqueues nothing and resolves completion", async () => {
		const harness = createHarness({ capture: async () => ({ kind: "no-capture", reason: "blocked-status" }) });

		const { completion } = await harness.rescue({ url: ARTICLE_URL, articleId: "article-1", trigger: "manual" });
		await completion;

		assert.deepEqual(harness.enqueued, []);
		assert.ok(harness.infos.some((line) => line.includes(ARTICLE_URL) && line.includes("blocked-status")));
	});

	it("a capture that fails is logged, enqueues nothing and resolves completion", async () => {
		const harness = createHarness({
			capture: async () => {
				throw new Error("Tabs cannot be edited right now (user may be dragging a tab).");
			},
		});

		const { answer, completion } = await harness.rescue({
			url: ARTICLE_URL,
			articleId: "article-1",
			trigger: "manual",
		});
		await completion;

		assert.deepEqual(answer, { outcome: "started" });
		assert.deepEqual(harness.enqueued, []);
		assert.ok(harness.errors.some((line) => line.includes(ARTICLE_URL)));
	});

	it("a refused capture tells the opener tab that nothing was copied", async () => {
		const harness = createHarness({ capture: async () => ({ kind: "no-capture", reason: "blocked-status" }) });

		await (
			await harness.rescue({ url: ARTICLE_URL, articleId: "article-1", trigger: "manual", openerTabId: 7 })
		).completion;

		assert.deepEqual(harness.events, [
			`capture ${ARTICLE_URL} beside 7`,
			"tell tab 7 nothing was copied for article-1 (manual)",
		]);
	});

	it("a capture that fails tells the opener tab that nothing was copied", async () => {
		const harness = createHarness({
			capture: async () => {
				throw new Error("Tabs cannot be edited right now (user may be dragging a tab).");
			},
		});

		await (
			await harness.rescue({ url: ARTICLE_URL, articleId: "article-1", trigger: "manual", openerTabId: 7 })
		).completion;

		assert.deepEqual(harness.events, [
			`capture ${ARTICLE_URL} beside 7`,
			"tell tab 7 nothing was copied for article-1 (manual)",
		]);
	});

	it("a refused capture with no opener tab tells no tab", async () => {
		const harness = createHarness({ capture: async () => ({ kind: "no-capture", reason: "blocked-status" }) });

		await (await harness.rescue({ url: ARTICLE_URL, articleId: "article-1", trigger: "manual" })).completion;

		assert.deepEqual(harness.events, [`capture ${ARTICLE_URL} beside undefined`]);
	});

	it("an opener tab that cannot be told is logged and still resolves completion", async () => {
		const harness = createHarness({
			capture: async () => ({ kind: "no-capture", reason: "blocked-status" }),
			tellOpener: async () => {
				throw new Error("Could not establish connection. Receiving end does not exist.");
			},
		});

		await (
			await harness.rescue({ url: ARTICLE_URL, articleId: "article-1", trigger: "manual", openerTabId: 7 })
		).completion;

		assert.ok(harness.debugs.some((line) => line.includes(ARTICLE_URL)));
	});
});
