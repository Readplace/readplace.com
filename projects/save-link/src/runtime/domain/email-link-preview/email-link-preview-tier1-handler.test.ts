import assert from "node:assert/strict";
import { formatEmailLinkOrdinal, IMPORT_PREVIEW_GENERATION, LinkSweepIdSchema, PreviewAttemptIdSchema, type StoredInboxEmailLink } from "@packages/domain/inbox";
import { UserIdSchema } from "@packages/domain/user";
import type { CrawlAndFinalizeArticle, CrawlAndFinalizeResult } from "@packages/finalize-article";
import type { PublishEvent } from "@packages/infra-components/runtime";
import type { Logger } from "@packages/logger";
import type { ResolveWrapperTarget } from "@packages/save-article";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { initInMemoryInboxEmailLink } from "@packages/test-fixtures/providers/inbox-email";
import { buildSqsEvent } from "@packages/test-fixtures/sqs";
import { initEmailLinkPreviewTier1Handler } from "./email-link-preview-tier1-handler";
import { initLoadPreviewAttempt } from "./load-preview-attempt";
import { initSettlePreviewAttempt } from "./settle-preview-attempt";

const USER = UserIdSchema.parse("user-1");
const MESSAGE = "2026-11-29T10:00:00.000Z#msg-1";
const ORDINAL = formatEmailLinkOrdinal(3);
const ATTEMPT = "6f1c1b7e-4a52-4c8e-9a51-1f8f0c2b6d11";
const SWEEP = LinkSweepIdSchema.parse("3d2c1b0a-9f8e-4d7c-8b6a-5f4e3d2c1b0a");
const CLAIMED_AT = new Date("2026-11-29T10:00:00.000Z");
const DURING_LEASE = new Date("2026-11-29T10:01:00.000Z");
const AFTER_LEASE = new Date("2026-11-29T13:30:00.000Z");
const TRACKER = "https://link.mail.beehiiv.com/ss/c/tok_SECRET123/abc";
const STORY = "https://publisher.example/story";
const AMP_STORY = "https://publisher.example/story/amp";
const METADATA = { title: "A story", siteName: "Publisher", excerpt: "What happened", wordCount: 400, estimatedReadTime: 2, imageUrl: "https://publisher.example/cover.png" };

const IDS = { userId: USER, receivedAtMessageId: MESSAGE, ordinal: ORDINAL, generation: 1, attemptId: ATTEMPT };

function claimedBody(): string {
	return JSON.stringify({ "detail-type": "EmailLinkPreviewAttemptClaimed", detail: IDS });
}

function fetched(overrides: { finalUrl?: string; title?: string; httpStatus?: number } = {}): CrawlAndFinalizeResult {
	return {
		status: "fetched",
		article: { html: "<p>body</p>", metadata: { ...METADATA, title: overrides.title ?? METADATA.title } },
		finalUrl: overrides.finalUrl,
		bodyHash: "hash",
		httpStatus: overrides.httpStatus ?? 200,
	};
}

function crawlFailed(overrides: { reason?: string; cause?: unknown; finalUrl?: string }): CrawlAndFinalizeResult {
	return { status: "failed", reason: overrides.reason ?? "crawl-failed", cause: overrides.cause, finalUrl: overrides.finalUrl, decision: undefined };
}

const timeout = Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
const blockedAddress = Object.assign(new Error("Refusing to connect"), { code: "EBLOCKEDADDRESS" });

async function setup(options: {
	link?: { url?: string; status?: "crawled" | "failed"; failureReason?: string };
	now?: Date;
	claim?: boolean;
	hasPreviewAccess?: boolean;
	resolveWrapperTarget?: ResolveWrapperTarget;
	crawl?: CrawlAndFinalizeResult;
	publishEvent?: PublishEvent;
}) {
	const store = initInMemoryInboxEmailLink();
	const link = options.link ?? {};
	await store.putLink({
		userId: USER,
		receivedAtMessageId: MESSAGE,
		ordinal: ORDINAL,
		url: link.url ?? STORY,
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
	const status = link.status ?? "failed";
	if (status === "failed") {
		await store.failPendingLink({ userId: USER, receivedAtMessageId: MESSAGE, ordinal: ORDINAL, failureReason: link.failureReason ?? "crawl-failed" });
	} else {
		await store.setLinkOutcome({
			userId: USER,
			receivedAtMessageId: MESSAGE,
			ordinal: ORDINAL,
			outcome: { status: "crawled", title: "Old", excerpt: "", siteName: "", imageUrl: undefined, resolvedUrl: undefined },
		});
	}
	if (options.claim !== false) {
		await store.claimLinkPreviewAttempt({
			userId: USER,
			receivedAtMessageId: MESSAGE,
			ordinal: ORDINAL,
			expectedGeneration: IMPORT_PREVIEW_GENERATION,
			expectedStatus: status,
			sweepId: SWEEP,
			attemptId: PreviewAttemptIdSchema.parse(ATTEMPT),
			claimedAt: CLAIMED_AT.toISOString(),
			leaseUntil: "2026-11-29T13:00:00.000Z",
			cooldownCutoff: "2026-11-29T09:00:00.000Z",
		});
	}

	const lines: unknown[][] = [];
	const capture = (...args: unknown[]) => { lines.push(args); };
	const logger: Logger = { info: capture, warn: capture, error: capture, debug: capture };
	const published: Array<{ detailType: string; detail: unknown }> = [];
	const publishEvent: PublishEvent = async (event, detail) => {
		if (options.publishEvent !== undefined) await options.publishEvent(event, detail);
		published.push({ detailType: event.detailType, detail });
	};
	const crawls: Array<Parameters<CrawlAndFinalizeArticle>[0]> = [];
	const accessChecks: string[] = [];
	const now = () => options.now ?? DURING_LEASE;

	const handler = initEmailLinkPreviewTier1Handler({
		loadPreviewAttempt: initLoadPreviewAttempt({ getLink: store.getLink }),
		startLinkPreviewAttempt: store.startLinkPreviewAttempt,
		settlePreviewAttempt: initSettlePreviewAttempt({ settleLinkPreviewAttempt: store.settleLinkPreviewAttempt, publishEvent, now, logger }),
		hasPreviewAccess: async (userId) => {
			accessChecks.push(userId);
			return options.hasPreviewAccess ?? true;
		},
		resolveWrapperTarget: options.resolveWrapperTarget ?? (async () => undefined),
		crawlAndFinalizeArticle: async (params) => {
			crawls.push(params);
			return options.crawl ?? fetched();
		},
		publishEvent,
		now,
		logger,
	});

	const runAs = (messageId: string) => handler(buildSqsEvent([{ messageId, body: claimedBody() }]), buildLambdaContext(), () => {});
	const run = () => runAs("m-1");
	const readLink = async (): Promise<StoredInboxEmailLink> => {
		const stored = await store.getLink({ userId: USER, receivedAtMessageId: MESSAGE, ordinal: ORDINAL });
		assert(stored);
		return stored;
	};
	return { run, runAs, published, crawls, lines, accessChecks, readLink };
}

const settledEvent = (outcome: string) => ({
	detailType: "EmailLinkPreviewAttemptSettled",
	detail: { ...IDS, stage: "tier-1", outcome },
});

describe("emailLinkPreviewTier1Handler", () => {
	it("acks a claim the row no longer holds without paying for anything", async () => {
		const { run, published, crawls, accessChecks } = await setup({ claim: false });
		assert.deepEqual(await run(), { batchItemFailures: [] });
		assert.deepEqual({ published, crawls, accessChecks }, { published: [], crawls: [], accessChecks: [] });
	});

	it("acks a second delivery of the same claim from another message without fetching again", async () => {
		const { runAs, crawls, published } = await setup({ crawl: crawlFailed({ cause: timeout }) });
		await runAs("m-1");
		await runAs("m-2");
		await runAs("m-1");
		assert.deepEqual(
			{ crawls: crawls.length, published: published.map((event) => event.detailType) },
			{ crawls: 2, published: ["EmailLinkPreviewDeferredToRender", "EmailLinkPreviewDeferredToRender"] },
		);
	});

	const recheckCases: Array<{ name: string; link: { url?: string; status?: "crawled" | "failed"; failureReason?: string }; now: Date; outcome: string }> = [
		{ name: "a non-article host", link: { url: "https://mail.google.com/mail/u/0/" }, now: DURING_LEASE, outcome: "prohibited" },
		{ name: "a link already known gone once its lease ended", link: { failureReason: "not-found" }, now: AFTER_LEASE, outcome: "not-found" },
		{ name: "a direct link that already crawled once its lease ended", link: { status: "crawled" }, now: AFTER_LEASE, outcome: "resolved" },
	];

	for (const recheck of recheckCases) {
		it(`settles ${recheck.outcome} without a fetch for ${recheck.name}`, async () => {
			const { run, published, crawls, accessChecks } = await setup({ link: recheck.link, now: recheck.now });
			await run();
			assert.deepEqual({ published, crawls, accessChecks }, { published: [settledEvent(recheck.outcome)], crawls: [], accessChecks: [] });
		});
	}

	it("still fetches an attempt whose lease ran out while the row stays eligible", async () => {
		const { run, crawls } = await setup({ now: AFTER_LEASE });
		await run();
		assert.deepEqual(crawls, [{ url: STORY }]);
	});

	it("settles not-entitled before resolving or fetching for an owner without paid features", async () => {
		const resolved: string[] = [];
		const { run, published, crawls, accessChecks } = await setup({
			hasPreviewAccess: false,
			resolveWrapperTarget: async (url) => {
				resolved.push(url);
				return undefined;
			},
		});
		await run();
		assert.deepEqual({ published, crawls, accessChecks, resolved }, { published: [settledEvent("not-entitled")], crawls: [], accessChecks: [USER], resolved: [] });
	});

	const targetCases: Array<{ name: string; linkUrl: string; resolution: Awaited<ReturnType<ResolveWrapperTarget>>; fetchUrl: string }> = [
		{ name: "the publisher a tracker resolves to", linkUrl: TRACKER, resolution: { url: STORY }, fetchUrl: STORY },
		{ name: "a wrapper that is its own original", linkUrl: TRACKER, resolution: { ownOriginal: true }, fetchUrl: TRACKER },
		{ name: "a direct publisher link", linkUrl: STORY, resolution: undefined, fetchUrl: STORY },
	];

	for (const target of targetCases) {
		it(`fetches ${target.name} without a write context`, async () => {
			const { run, crawls } = await setup({ link: { url: target.linkUrl }, resolveWrapperTarget: async () => target.resolution });
			await run();
			assert.deepEqual(crawls, [{ url: target.fetchUrl }]);
		});
	}

	it("settles tracker-unresolved without fetching the tracker itself", async () => {
		const { run, published, crawls } = await setup({ link: { url: TRACKER } });
		await run();
		assert.deepEqual({ published, crawls }, { published: [settledEvent("tracker-unresolved")], crawls: [] });
	});

	it("settles resolved with the publisher destination and the page's metadata", async () => {
		const { run, published, readLink } = await setup({ link: { url: TRACKER }, resolveWrapperTarget: async () => ({ url: STORY }) });
		await run();
		const link = await readLink();
		assert.deepEqual(published, [settledEvent("resolved")]);
		assert.deepEqual(
			{ status: link.status, resolvedUrl: link.resolvedUrl, title: link.title, excerpt: link.excerpt, siteName: link.siteName, imageUrl: link.imageUrl, outcome: link.previewAttempt?.outcome },
			{ status: "crawled", resolvedUrl: STORY, title: "A story", excerpt: "What happened", siteName: "Publisher", imageUrl: "https://publisher.example/cover.png", outcome: "resolved" },
		);
	});

	const settleCases: Array<{ name: string; crawl: CrawlAndFinalizeResult; outcome: string }> = [
		{ name: "an HTTP 404", crawl: { status: "not-found", httpStatus: 404 }, outcome: "not-found" },
		{ name: "an HTTP 410", crawl: { status: "not-found", httpStatus: 410 }, outcome: "not-found" },
		{ name: "a body too large to read", crawl: { status: "unsupported", reason: "too-large", unsupportedReason: { kind: "content-too-large", bytes: 90_000_000 } }, outcome: "unreadable" },
		{ name: "a URL the save validator refuses", crawl: crawlFailed({ reason: "unsafe-url" }), outcome: "prohibited" },
		{ name: "a host that resolves to a blocked address", crawl: crawlFailed({ cause: blockedAddress }), outcome: "prohibited" },
		{ name: "a blocked address under a wrapping error", crawl: crawlFailed({ cause: new Error("ladder failed", { cause: blockedAddress }) }), outcome: "prohibited" },
		{ name: "a fetch failure with no transport cause", crawl: crawlFailed({ cause: "socket closed" }), outcome: "crawl-failed" },
		{ name: "a fetch failure whose cause is another error", crawl: crawlFailed({ cause: new Error("bad gateway") }), outcome: "crawl-failed" },
		{ name: "a page the parser could not read", crawl: crawlFailed({ reason: "no-readable-content" }), outcome: "unreadable" },
		{ name: "an HTTP 500 page the parser read", crawl: fetched({ httpStatus: 500 }), outcome: "crawl-failed" },
	];

	for (const settleCase of settleCases) {
		it(`settles ${settleCase.outcome} for ${settleCase.name}`, async () => {
			const { run, published } = await setup({ crawl: settleCase.crawl });
			assert.deepEqual(await run(), { batchItemFailures: [] });
			assert.deepEqual(published, [settledEvent(settleCase.outcome)]);
		});
	}

	const deferCases: Array<{ name: string; crawl: CrawlAndFinalizeResult; expected: { detailType: string; detail: unknown } }> = [
		{
			name: "an HTTP 403 block to the render tier with the observed final URL",
			crawl: { status: "blocked", httpStatus: 403, finalUrl: AMP_STORY },
			expected: { detailType: "EmailLinkPreviewDeferredToRender", detail: { ...IDS, fetchUrl: STORY, finalUrl: AMP_STORY, unsupportedReason: "blocked" } },
		},
		{
			name: "an HTTP 429 block that did not redirect to the render tier",
			crawl: { status: "blocked", httpStatus: 429, finalUrl: STORY },
			expected: { detailType: "EmailLinkPreviewDeferredToRender", detail: { ...IDS, fetchUrl: STORY, finalUrl: undefined, unsupportedReason: "blocked" } },
		},
		{
			name: "a transport timeout to the render tier",
			crawl: crawlFailed({ cause: timeout }),
			expected: { detailType: "EmailLinkPreviewDeferredToRender", detail: { ...IDS, fetchUrl: STORY, finalUrl: undefined, unsupportedReason: "blocked" } },
		},
		{
			name: "a page that needs javascript to the render tier",
			crawl: { status: "unsupported", reason: "spa", unsupportedReason: { kind: "javascript-required" } },
			expected: { detailType: "EmailLinkPreviewDeferredToRender", detail: { ...IDS, fetchUrl: STORY, finalUrl: undefined, unsupportedReason: "javascript-required" } },
		},
		{
			name: "a paywall to the comprehensive tier",
			crawl: { status: "unsupported", reason: "paywall", unsupportedReason: { kind: "paywall" }, finalUrl: AMP_STORY },
			expected: { detailType: "EmailLinkPreviewDeferredToComprehensive", detail: { ...IDS, fetchUrl: STORY, finalUrl: AMP_STORY } },
		},
		{
			name: "a non-html body to the comprehensive tier",
			crawl: { status: "unsupported", reason: "pdf", unsupportedReason: { kind: "non-html-content", contentType: "application/pdf" } },
			expected: { detailType: "EmailLinkPreviewDeferredToComprehensive", detail: { ...IDS, fetchUrl: STORY, finalUrl: undefined } },
		},
		{
			name: "a PDF waiting for its saver to the comprehensive tier",
			crawl: { status: "unsupported", reason: "pdf-awaiting-saver" },
			expected: { detailType: "EmailLinkPreviewDeferredToComprehensive", detail: { ...IDS, fetchUrl: STORY, finalUrl: undefined } },
		},
	];

	for (const deferCase of deferCases) {
		it(`defers ${deferCase.name}`, async () => {
			const { run, published, readLink } = await setup({ crawl: deferCase.crawl });
			await run();
			assert.deepEqual(published, [deferCase.expected]);
			assert.equal((await readLink()).previewAttempt?.state, "in-flight");
		});
	}

	it("fails the record so SQS retries when publishing the deferral throws", async () => {
		const { run } = await setup({
			crawl: { status: "blocked", httpStatus: 403 },
			publishEvent: async () => {
				throw new Error("EventBridge unavailable");
			},
		});
		assert.deepEqual(await run(), { batchItemFailures: [{ itemIdentifier: "m-1" }] });
	});

	it("fails the record on a not-modified answer a fresh fetch cannot produce", async () => {
		const { run } = await setup({ crawl: { status: "not-modified" } });
		assert.deepEqual(await run(), { batchItemFailures: [{ itemIdentifier: "m-1" }] });
	});

	const trackerCases: Array<{ name: string; resolution: Awaited<ReturnType<ResolveWrapperTarget>>; crawl: CrawlAndFinalizeResult }> = [
		{ name: "a resolved tracker that settles", resolution: { url: STORY }, crawl: fetched({ finalUrl: AMP_STORY }) },
		{ name: "a resolved tracker deferred to render", resolution: { url: STORY }, crawl: { status: "blocked", httpStatus: 403, finalUrl: AMP_STORY } },
		{ name: "a resolved tracker deferred to comprehensive", resolution: { url: STORY }, crawl: { status: "unsupported", reason: "paywall", unsupportedReason: { kind: "paywall" } } },
		{ name: "a tracker that does not resolve", resolution: undefined, crawl: fetched() },
		{ name: "a tracker whose resolver names no original", resolution: { unresolved: "missing-original-evidence" }, crawl: fetched() },
	];

	for (const trackerCase of trackerCases) {
		it(`keeps the tracker's token out of every log line and event for ${trackerCase.name}`, async () => {
			const { run, published, lines } = await setup({ link: { url: TRACKER }, resolveWrapperTarget: async () => trackerCase.resolution, crawl: trackerCase.crawl });
			await run();
			const emitted = JSON.stringify({ published, lines });
			assert.equal(published.length, 1);
			assert.equal(emitted.includes("tok_SECRET123"), false);
		});
	}
});
