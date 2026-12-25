import assert from "node:assert/strict";
import type { CrawlArticle, CrawlUnsupportedReason } from "@packages/crawl-article";
import { formatEmailLinkOrdinal, IMPORT_PREVIEW_GENERATION, LinkSweepIdSchema, PreviewAttemptIdSchema, type StoredInboxEmailLink } from "@packages/domain/inbox";
import { UserIdSchema } from "@packages/domain/user";
import type { FinalizeArticle, FinalizedArticle } from "@packages/finalize-article";
import type { PublishEvent } from "@packages/infra-components/runtime";
import type { Logger } from "@packages/logger";
import { noopLogger } from "@packages/logger";
import type { ClaimMeteredLeg } from "@packages/provider-contracts/metered-leg-ledger";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { initInMemoryInboxEmailLink } from "@packages/test-fixtures/providers/inbox-email";
import { initInMemoryMeteredLegLedger } from "@packages/test-fixtures/providers/metered-leg-ledger";
import { buildSqsEvent } from "@packages/test-fixtures/sqs";
import type { SQSEvent } from "aws-lambda";
import { MAX_HTML_BYTES } from "@packages/crawl-article";
import { initLoadPreviewAttempt } from "../email-link-preview/load-preview-attempt";
import { previewLedgerKey } from "../email-link-preview/preview-ledger-key";
import { initSettlePreviewAttempt } from "../email-link-preview/settle-preview-attempt";
import { legInputHash } from "../metered-leg/leg-input-hash";
import type { ConsumePaidCrawlBudget } from "../comprehensive-crawl/paid-crawl-budget.types";
import { initRenderCrawlHandler } from "./render-crawl-handler";
import { initRenderEmailLinkPreviewHandler } from "./render-email-link-preview-handler";
import type { RenderMeteredLeg } from "./render-ladder";
import type { RenderOutcome, RenderPage, ResidentialEgress, WebUnlockerEgress } from "./render-page.types";

const USER = UserIdSchema.parse("user-1");
const MESSAGE = "2026-11-29T10:00:00.000Z#msg-1";
const ORDINAL = formatEmailLinkOrdinal(3);
const ATTEMPT = "6f1c1b7e-4a52-4c8e-9a51-1f8f0c2b6d11";
const ATTEMPT_ID = PreviewAttemptIdSchema.parse(ATTEMPT);
const SWEEP = LinkSweepIdSchema.parse("3d2c1b0a-9f8e-4d7c-8b6a-5f4e3d2c1b0a");
const NOW = new Date("2026-11-29T10:01:00.000Z");
const TRACKER = "https://link.mail.beehiiv.com/ss/c/tok_SECRET123/abc";
const STORY = "https://publisher.example/story";
const IDS = { userId: USER, receivedAtMessageId: MESSAGE, ordinal: ORDINAL, generation: 1, attemptId: ATTEMPT };
const AMPLE_MILLISECONDS = 900_000;
const RENDERED_HTML = "<html><head><title>A story</title></head><body><article><p>Rendered body</p></article></body></html>";
const LEDGER_KEY = previewLedgerKey(ATTEMPT_ID);

const RESIDENTIAL_EGRESS: ResidentialEgress = {
	kind: "residential",
	proxy: { server: "http://residential.example-egress.test:33335", username: "residential-user", password: "residential-secret" },
};
const WEB_UNLOCKER_EGRESS: WebUnlockerEgress = {
	kind: "web-unlocker",
	proxy: { server: "http://unlocker.example-egress.test:33335", username: "unlocker-user", password: "unlocker-secret" },
};

const requests = {
	proxiedRequestLimit: 40,
	continued: 1,
	continuedProxied: 0,
	continuedDirect: 1,
	continuedNavigations: 1,
	abortedByBudget: 0,
	abortedByType: 0,
	abortedBy: { type: 0, address: 0, budget: 0 },
	continuedByResourceType: { document: 1 },
};
const resourceHosts = { initialSite: "publisher.example", finalSite: "publisher.example", buckets: [], overflowedRequests: 0 };
const botChecks = { met: 0, pressed: 0 };

const rendered = (overrides: { finalUrl?: string; html?: string; httpStatus?: number } = {}): RenderOutcome => ({
	kind: "rendered",
	html: overrides.html ?? RENDERED_HTML,
	finalUrl: overrides.finalUrl ?? STORY,
	httpStatus: overrides.httpStatus ?? 200,
	requests,
	resourceHosts,
	botChecks,
});
const blocked = (httpStatus: number): RenderOutcome => ({ kind: "blocked", httpStatus, requests, resourceHosts, botChecks });
const failed = (detail: string): RenderOutcome => ({ kind: "failed", detail, httpStatus: undefined, requests, resourceHosts, botChecks });

type RenderAnswers = { direct: RenderOutcome; residential?: RenderOutcome; webUnlocker?: RenderOutcome };

const METADATA = { title: "A story", siteName: "Publisher", excerpt: "What happened", wordCount: 400, estimatedReadTime: 2, imageUrl: undefined };
const finalizedArticle: FinalizedArticle = { html: "<p>Rendered body</p>", metadata: METADATA };
const okFinalize: FinalizeArticle = async () => ({ ok: true, article: finalizedArticle });
const unreadableFinalize: FinalizeArticle = async () => ({ ok: false, reason: "empty document" });

const refusedProxiedCrawl: CrawlArticle = async () => ({ status: "blocked", httpStatus: 403 });
const proxiedCrawlUnsupported = (unsupportedReason: CrawlUnsupportedReason): CrawlArticle => async () => ({
	status: "unsupported",
	reason: "proxied fetch unsupported",
	unsupportedReason,
});
const proxiedCrawlFetching = (httpStatus: number): CrawlArticle => async () => ({
	status: "fetched",
	html: RENDERED_HTML,
	thumbnailUrl: undefined,
	bodyHash: "proxied-hash",
	httpStatus,
	finalUrl: STORY,
});

function recordingRenderPage(answers: RenderAnswers) {
	const calls: Array<{ url: string; egress: string }> = [];
	const renderPage: RenderPage = async ({ url, egress }) => {
		calls.push({ url, egress: egress.kind });
		const answer = egress.kind === "direct" ? answers.direct : egress.kind === "residential" ? answers.residential : answers.webUnlocker;
		assert(answer, `the ${egress.kind} leg was not expected to run`);
		return answer;
	};
	return { renderPage, calls };
}

function recordingBudget(allowed: boolean) {
	const charges: string[] = [];
	const consumeRenderCrawlBudget: ConsumePaidCrawlBudget = async ({ messageId }) => {
		charges.push(messageId);
		return allowed ? { allowed: true, consumed: true } : { allowed: false, retryAfterSeconds: 60 };
	};
	return { consumeRenderCrawlBudget, charges };
}

function recordingLedger(options: { deferred?: boolean } = {}) {
	const ledger = initInMemoryMeteredLegLedger({ isMeteredLegsDeferred: () => options.deferred ?? false, now: () => NOW });
	const claimedKeys: string[] = [];
	const claimMeteredLeg: ClaimMeteredLeg = async (params) => {
		claimedKeys.push(params.url);
		return ledger.claimMeteredLeg(params);
	};
	return { ...ledger, claimMeteredLeg, claimedKeys, seed: ledger };
}

type SetupOptions = {
	linkUrl?: string;
	claim?: boolean;
	render?: RenderAnswers;
	proxiedCrawl?: CrawlArticle;
	finalize?: FinalizeArticle;
	budgetAllowed?: boolean;
	deferred?: boolean;
	unsupportedReason?: "javascript-required" | "blocked";
	remainingMilliseconds?: number;
};

async function setup(options: SetupOptions = {}) {
	const store = initInMemoryInboxEmailLink();
	await store.putLink({
		userId: USER,
		receivedAtMessageId: MESSAGE,
		ordinal: ORDINAL,
		url: options.linkUrl ?? TRACKER,
		resolvedUrl: undefined,
		status: "pending",
		title: undefined,
		excerpt: undefined,
		siteName: undefined,
		imageUrl: undefined,
		failureReason: undefined,
		skipReason: undefined,
		anchorText: undefined,
	});
	await store.failPendingLink({ userId: USER, receivedAtMessageId: MESSAGE, ordinal: ORDINAL, failureReason: "crawl-failed" });
	if (options.claim !== false) {
		await store.claimLinkPreviewAttempt({
			userId: USER,
			receivedAtMessageId: MESSAGE,
			ordinal: ORDINAL,
			expectedGeneration: IMPORT_PREVIEW_GENERATION,
			expectedStatus: "failed",
			sweepId: SWEEP,
			attemptId: ATTEMPT_ID,
			claimedAt: "2026-11-29T10:00:00.000Z",
			leaseUntil: "2026-11-29T13:00:00.000Z",
			cooldownCutoff: "2026-11-29T09:00:00.000Z",
		});
	}

	const lines: unknown[][] = [];
	const capture = (...args: unknown[]) => {
		lines.push(args);
	};
	const logger: Logger = { info: capture, warn: capture, error: capture, debug: capture };
	const published: Array<{ detailType: string; detail: unknown }> = [];
	const publishEvent: PublishEvent = async (event, detail) => {
		published.push({ detailType: event.detailType, detail });
	};
	const render = recordingRenderPage(options.render ?? { direct: rendered() });
	const budget = recordingBudget(options.budgetAllowed ?? true);
	const ledger = recordingLedger({ deferred: options.deferred });
	const proxiedCrawls: string[] = [];
	const proxiedCrawl = options.proxiedCrawl ?? refusedProxiedCrawl;
	const now = () => NOW;

	const handler = initRenderEmailLinkPreviewHandler({
		loadPreviewAttempt: initLoadPreviewAttempt({ getLink: store.getLink }),
		settlePreviewAttempt: initSettlePreviewAttempt({ settleLinkPreviewAttempt: store.settleLinkPreviewAttempt, publishEvent, now, logger }),
		proxiedCrawlArticle: async (params) => {
			proxiedCrawls.push(params.url);
			return proxiedCrawl(params);
		},
		finalizeArticle: options.finalize ?? okFinalize,
		renderPage: render.renderPage,
		residentialEgress: () => RESIDENTIAL_EGRESS,
		webUnlockerEgress: WEB_UNLOCKER_EGRESS,
		consumeRenderCrawlBudget: budget.consumeRenderCrawlBudget,
		claimMeteredLeg: ledger.claimMeteredLeg,
		settleMeteredLeg: ledger.settleMeteredLeg,
		releaseMeteredLeg: ledger.releaseMeteredLeg,
		publishEvent,
		now,
		logger,
	});

	const body = JSON.stringify({
		"detail-type": "EmailLinkPreviewDeferredToRender",
		detail: { ...IDS, fetchUrl: STORY, unsupportedReason: options.unsupportedReason ?? "javascript-required" },
	});
	const runAs = (messageId: string) =>
		handler(buildSqsEvent([{ messageId, body }]), { ...buildLambdaContext(), getRemainingTimeInMillis: () => options.remainingMilliseconds ?? AMPLE_MILLISECONDS }, () => {});
	const run = () => runAs("m-1");
	const readLink = async (): Promise<StoredInboxEmailLink> => {
		const stored = await store.getLink({ userId: USER, receivedAtMessageId: MESSAGE, ordinal: ORDINAL });
		assert(stored);
		return stored;
	};
	return { run, runAs, published, lines, render, budget, ledger, proxiedCrawls, readLink };
}

const settled = (outcome: string) => ({ detailType: "EmailLinkPreviewAttemptSettled", detail: { ...IDS, stage: "render", outcome } });

async function seedLedger(ledger: ReturnType<typeof recordingLedger>, leg: RenderMeteredLeg, settle: boolean) {
	const claim = await ledger.seed.claimMeteredLeg({
		url: LEDGER_KEY,
		leg,
		inputHash: legInputHash({ url: LEDGER_KEY, leg, inputs: [STORY, ""] }),
		claimId: "other-message",
		expiresAt: "2026-11-29T11:00:00.000Z",
	});
	assert(claim.kind === "granted");
	if (settle) await ledger.seed.settleMeteredLeg({ url: LEDGER_KEY, permit: claim.permit, outcome: "{}", settledAt: NOW.toISOString() });
}

describe("initRenderEmailLinkPreviewHandler", () => {
	it("acks an attempt that is no longer current without rendering", async () => {
		const { run, published, render } = await setup({ claim: false });

		const result = await run();

		expect(result).toEqual({ batchItemFailures: [] });
		expect(render.calls).toEqual([]);
		expect(published).toEqual([]);
	});

	it.each([
		{
			name: "a direct render",
			options: {},
			egress: ["direct"],
			proxiedCrawls: 0,
		},
		{
			name: "a residential render after the direct leg failed",
			options: { render: { direct: failed("timeout"), residential: rendered() } },
			egress: ["direct", "residential"],
			proxiedCrawls: 0,
		},
		{
			name: "a web-unlocker fetch after direct failed and residential was blocked",
			options: { render: { direct: failed("timeout"), residential: blocked(403) }, proxiedCrawl: proxiedCrawlFetching(200) },
			egress: ["direct", "residential"],
			proxiedCrawls: 1,
		},
		{
			name: "a web-unlocker render after every cheaper leg was blocked",
			options: { render: { direct: blocked(403), webUnlocker: rendered() } },
			egress: ["direct", "web-unlocker"],
			proxiedCrawls: 1,
		},
	])("settles $name as resolved with the verified publisher destination", async ({ options, egress, proxiedCrawls }) => {
		const ctx = await setup(options);

		await ctx.run();

		expect(ctx.render.calls.map((call) => call.egress)).toEqual(egress);
		expect(ctx.render.calls.every((call) => call.url === STORY)).toBe(true);
		expect(ctx.proxiedCrawls).toHaveLength(proxiedCrawls);
		expect(ctx.published).toEqual([settled("resolved")]);
		const link = await ctx.readLink();
		expect(link.resolvedUrl).toBe(STORY);
		expect(link.title).toBe("A story");
		expect(link.previewAttempt?.state).toBe("settled");
	});

	it("keeps the original link and settles blocked when every leg stays blocked", async () => {
		const ctx = await setup({ render: { direct: blocked(403), webUnlocker: blocked(403) } });

		await ctx.run();

		expect(ctx.render.calls.map((call) => call.egress)).toEqual(["direct", "web-unlocker"]);
		expect(ctx.published).toEqual([settled("blocked")]);
		const link = await ctx.readLink();
		expect(link.resolvedUrl).toBeUndefined();
		expect(link.url).toBe(TRACKER);
	});

	it("settles blocked when the paid legs are deferred with no block evidence", async () => {
		const ctx = await setup({ render: { direct: failed("timeout") }, unsupportedReason: "blocked", deferred: true });

		await ctx.run();

		expect(ctx.render.calls.map((call) => call.egress)).toEqual(["direct"]);
		expect(ctx.published).toEqual([settled("blocked")]);
	});

	it("settles crawl-failed when the ladder runs out of time", async () => {
		const ctx = await setup({ render: { direct: failed("timeout") }, remainingMilliseconds: 1 });

		await ctx.run();

		expect(ctx.published).toEqual([settled("crawl-failed")]);
		expect(ctx.budget.charges).toEqual([]);
	});

	it("settles budget-exhausted and runs no paid leg when the budget is denied", async () => {
		const ctx = await setup({ render: { direct: failed("timeout") }, budgetAllowed: false });

		await ctx.run();

		expect(ctx.render.calls.map((call) => call.egress)).toEqual(["direct"]);
		expect(ctx.proxiedCrawls).toEqual([]);
		expect(ctx.published).toEqual([settled("budget-exhausted")]);
	});

	it("charges one attempt when a redelivery finds the attempt already settled", async () => {
		const ctx = await setup({ render: { direct: failed("timeout"), residential: rendered() } });

		await ctx.runAs("m-1");
		await ctx.runAs("m-1");

		expect(ctx.budget.charges).toEqual(["m-1"]);
		expect(ctx.render.calls.map((call) => call.egress)).toEqual(["direct", "residential"]);
		expect(ctx.published).toEqual([settled("resolved")]);
	});

	it.each([
		{ name: "a settled ledger leg", settle: true, line: "recorded" },
		{ name: "a leg another delivery holds", settle: false, line: "in-flight" },
	])("acks and leaves the attempt in flight on $name", async ({ settle, line }) => {
		const ctx = await setup({ render: { direct: failed("timeout") } });
		await seedLedger(ctx.ledger, "render-residential-per-gb", settle);

		const result = await ctx.run();

		expect(result).toEqual({ batchItemFailures: [] });
		expect(ctx.budget.charges).toEqual([]);
		expect(ctx.published).toEqual([]);
		expect((await ctx.readLink()).previewAttempt?.state).toBe("in-flight");
		expect(ctx.lines.some(([message, fields]) => message === "[RenderEmailLinkPreview] ladder stopped" && JSON.stringify(fields).includes(line))).toBe(true);
	});

	it("acks and leaves the attempt in flight while the residential leg waits for a reader", async () => {
		const ctx = await setup({ render: { direct: failed("timeout") }, deferred: true });

		await ctx.run();

		expect(ctx.published).toEqual([]);
		expect((await ctx.readLink()).previewAttempt?.state).toBe("in-flight");
	});

	it("escalates a proxied fetch the article path defers to comprehensive", async () => {
		const ctx = await setup({ render: { direct: blocked(403) }, proxiedCrawl: proxiedCrawlUnsupported({ kind: "paywall" }) });

		await ctx.run();

		expect(ctx.published).toEqual([
			{ detailType: "EmailLinkPreviewDeferredToComprehensive", detail: { ...IDS, fetchUrl: STORY, finalUrl: undefined } },
		]);
		expect((await ctx.readLink()).previewAttempt?.state).toBe("in-flight");
	});

	it.each([
		{ name: "a terminal unsupported fetch", proxiedCrawl: proxiedCrawlUnsupported({ kind: "content-too-large", bytes: 1 }), outcome: "unreadable", renders: ["direct"] },
		{ name: "a javascript shell", proxiedCrawl: proxiedCrawlUnsupported({ kind: "javascript-required" }), outcome: "blocked", renders: ["direct", "web-unlocker"] },
		{ name: "a non-success fetch", proxiedCrawl: proxiedCrawlFetching(500), outcome: "blocked", renders: ["direct", "web-unlocker"] },
	])("maps $name from the web-unlocker fetch", async ({ proxiedCrawl, outcome, renders }) => {
		const ctx = await setup({ render: { direct: blocked(403), webUnlocker: blocked(403) }, proxiedCrawl });

		await ctx.run();

		expect(ctx.render.calls.map((call) => call.egress)).toEqual(renders);
		expect(ctx.published).toEqual([settled(outcome)]);
	});

	it.each([
		{ name: "a failed metadata parse", finalize: unreadableFinalize, html: RENDERED_HTML },
		{ name: "a body over the size cap", finalize: okFinalize, html: "x".repeat(MAX_HTML_BYTES.bytes + 1) },
	])("stores the verified destination without metadata on $name", async ({ finalize, html }) => {
		const ctx = await setup({ render: { direct: rendered({ html }) }, finalize });

		await ctx.run();

		expect(ctx.published).toEqual([settled("resolved")]);
		const link = await ctx.readLink();
		expect(link.resolvedUrl).toBe(STORY);
		expect(link.title).toBeUndefined();
	});

	it("settles unreadable when the unparsed page has no verified destination", async () => {
		const ctx = await setup({ linkUrl: STORY, finalize: unreadableFinalize });

		await ctx.run();

		expect(ctx.published).toEqual([settled("unreadable")]);
	});

	it("keeps climbing when a blocked link's direct render is unreadable", async () => {
		const ctx = await setup({ render: { direct: rendered(), webUnlocker: rendered() }, finalize: unreadableFinalize, unsupportedReason: "blocked" });

		await ctx.run();

		expect(ctx.render.calls.map((call) => call.egress)).toEqual(["direct", "web-unlocker"]);
		expect(ctx.published).toEqual([settled("resolved")]);
	});

	it("settles crawl-failed for a rendered page that answered an error status", async () => {
		const ctx = await setup({ render: { direct: rendered({ httpStatus: 500 }) } });

		await ctx.run();

		expect(ctx.published).toEqual([settled("crawl-failed")]);
	});

	it("keeps the tracker URL and its token out of logs, events, renders and ledger keys", async () => {
		const ctx = await setup({ render: { direct: failed("timeout"), residential: blocked(403) }, proxiedCrawl: proxiedCrawlUnsupported({ kind: "paywall" }) });

		await ctx.run();

		const observed = JSON.stringify({ lines: ctx.lines, published: ctx.published, renders: ctx.render.calls, keys: ctx.ledger.claimedKeys });
		expect(ctx.ledger.claimedKeys).toEqual([LEDGER_KEY, LEDGER_KEY]);
		expect(ctx.published).toHaveLength(1);
		expect(observed).not.toContain("tok_SECRET123");
		expect(observed).not.toContain(TRACKER);
	});

	describe("policy parity with the article render crawl", () => {
		function articleHandler(deps: { renderPage: RenderPage; proxiedCrawlArticle: CrawlArticle; consumeRenderCrawlBudget: ConsumePaidCrawlBudget; ledger: ReturnType<typeof recordingLedger> }) {
			return initRenderCrawlHandler({
				resolveOriginalUrl: async (url) => url,
				prepareArticleIdentity: async (url) => ({ status: "resolved", url, originalUrl: url }),
				findAdoptedFetchUrl: async () => undefined,
				verifyWrapperSource: async ({ articleUrl, sourceUrl }) => ({ originalUrl: articleUrl, sourceUrl }),
				crawlArticle: async () => {
					throw new Error("the render path must not run the HTTP crawler");
				},
				proxiedCrawlArticle: deps.proxiedCrawlArticle,
				finalizeArticle: okFinalize,
				putTierSource: jest.fn().mockResolvedValue(undefined),
				updateFetchTimestamp: jest.fn().mockResolvedValue(undefined),
				transitionAndPersist: jest.fn().mockResolvedValue(undefined),
				markCrawlStage: jest.fn().mockResolvedValue(undefined),
				stagePdf: jest.fn().mockRejectedValue(new Error("this test stages no PDF")),
				consumeRenderCrawlBudget: deps.consumeRenderCrawlBudget,
				claimMeteredLeg: deps.ledger.claimMeteredLeg,
				settleMeteredLeg: deps.ledger.settleMeteredLeg,
				releaseMeteredLeg: deps.ledger.releaseMeteredLeg,
				adoptCanonicalIdentity: jest.fn().mockResolvedValue(undefined),
				publishEvent: async () => {},
				renderPage: deps.renderPage,
				renderInChrome: async () => blocked(403),
				residentialEgress: () => RESIDENTIAL_EGRESS,
				webUnlockerEgress: WEB_UNLOCKER_EGRESS,
				reportProxiedRenderAttempt: jest.fn(),
				now: () => NOW,
				logger: noopLogger,
				logParseError: jest.fn(),
				logCrawlOutcome: jest.fn(),
				readTierSnapshot: jest.fn().mockResolvedValue({ tier0Status: "not_attempted", tier1Status: "not_attempted", pickedTier: "none" }),
			});
		}

		const articleEvent = (): SQSEvent =>
			buildSqsEvent([{ messageId: "m-1", body: JSON.stringify({ detail: { url: STORY, saveAttemptId: "attempt-1", unsupportedReason: "javascript-required", trigger: "save" } }) }]);

		it.each([
			{ name: "a page blocked on every leg", render: { direct: failed("timeout"), residential: blocked(403), webUnlocker: blocked(403) }, budgetAllowed: true },
			{ name: "a denied budget", render: { direct: failed("timeout") }, budgetAllowed: false },
		])("makes the same leg attempts and budget stop for $name", async ({ render, budgetAllowed }) => {
			const preview = await setup({ render, budgetAllowed });
			await preview.run();

			const articleProxiedCrawls: string[] = [];
			const article = { render: recordingRenderPage(render), budget: recordingBudget(budgetAllowed), ledger: recordingLedger(), proxiedCrawls: articleProxiedCrawls };
			await articleHandler({
				renderPage: article.render.renderPage,
				proxiedCrawlArticle: async (params) => {
					article.proxiedCrawls.push(params.url);
					return refusedProxiedCrawl(params);
				},
				consumeRenderCrawlBudget: article.budget.consumeRenderCrawlBudget,
				ledger: article.ledger,
			})(articleEvent(), { ...buildLambdaContext(), getRemainingTimeInMillis: () => AMPLE_MILLISECONDS }, () => {});

			expect(preview.render.calls).toEqual(article.render.calls);
			expect(preview.proxiedCrawls).toEqual(article.proxiedCrawls);
			expect(preview.budget.charges).toEqual(article.budget.charges);
			expect(preview.ledger.claimedKeys).toHaveLength(article.ledger.claimedKeys.length);
		});
	});
});
