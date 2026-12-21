import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { type ArticleCoverage, SaveAttemptIdSchema } from "@packages/domain/article";
import { candidateProvenance } from "@packages/tier-source";
import { noopLogger } from "@packages/logger";
import type { CaptureTrigger } from "@packages/domain/article";
import { markCrawlFailed } from "@packages/domain/article-aggregate";
import { TierContentExtractedEvent } from "@packages/infra-components";
import { initSaveLinkRawHtmlCommandHandler } from "./save-link-raw-html-command-handler";
import type { FinalizeArticle, FinalizedArticle } from "@packages/finalize-article";
import type { PutTierSource } from "@packages/tier-source";
import type { SQSEvent, SQSRecordAttributes } from "aws-lambda";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { initRecordingPublishEvent } from "@packages/test-fixtures/providers/events";

const stubAttributes: SQSRecordAttributes = {
	ApproximateReceiveCount: "1",
	SentTimestamp: "1620000000000",
	SenderId: "TESTID",
	ApproximateFirstReceiveTimestamp: "1620000000001",
};

function createSqsEvent(detail: { pendingUrl?: string; url: string; userId: string; title?: string; sourceUrl?: string; captureTrigger?: CaptureTrigger }): SQSEvent {
	return {
		Records: [{
			messageId: "msg-1",
			receiptHandle: "receipt-1",
			body: JSON.stringify({ detail: { saveAttemptId: "attempt-1", sourceUrl: detail.url, sourceOriginalUrl: detail.url, captureTrigger: "manual", ...detail } }),
			attributes: stubAttributes,
			messageAttributes: {},
			md5OfBody: "",
			eventSource: "aws:sqs",
			eventSourceARN: "arn:aws:sqs:ap-southeast-2:123456789:SaveLinkRawHtmlCommand",
			awsRegion: "ap-southeast-2",
		}],
	};
}

const stubFinalizedArticle: FinalizedArticle = {
	html: "<p>Article content</p>",
	metadata: {
		title: "Test",
		siteName: "example.com",
		excerpt: "test",
		wordCount: 10,
		estimatedReadTime: 1,
		imageUrl: undefined,
	},
};

const okFinalize: FinalizeArticle = async () => ({ ok: true, article: stubFinalizedArticle });

type HandlerDeps = Parameters<typeof initSaveLinkRawHtmlCommandHandler>[0];

function createHandler({ onPublish, ...overrides }: Partial<HandlerDeps> & { onPublish?: () => void } = {}) {
	const recording = initRecordingPublishEvent();
	const deps: HandlerDeps = {
		verifyWrapperSource: async ({ articleUrl, sourceUrl }) => ({ originalUrl: articleUrl, sourceUrl }),
		resolveOriginalUrl: async (url) => url,
		readPendingHtml: jest.fn().mockResolvedValue({ html: "<html><body><p>Article content</p></body></html>", capturedAt: "2026-10-01T00:00:00.000Z" }),
		finalizeArticle: okFinalize,
		putTierSource: jest.fn().mockResolvedValue(undefined),
		publishEvent: async (event, detail) => {
			await recording.publishEvent(event, detail);
			onPublish?.();
		},
		transitionAndPersist: jest.fn().mockResolvedValue(undefined),
		now: () => new Date("2026-04-18T12:00:00.000Z"),
		logger: noopLogger,
		logParseError: jest.fn(),
		logCrawlOutcome: jest.fn(),
		readTierSnapshot: jest.fn().mockResolvedValue({
			tier0Status: "success",
			tier1Status: "not_attempted",
			pickedTier: "tier-0",
		}),
		...overrides,
	};
	return { handler: initSaveLinkRawHtmlCommandHandler(deps), deps, published: recording.published };
}

describe("initSaveLinkRawHtmlCommandHandler", () => {
	it("reads pending HTML, writes a tier-0 source attributed to the saver, and emits TierContentExtractedEvent carrying userId", async () => {
		const { handler, deps, published } = createHandler();

		await handler(
			createSqsEvent({ url: "https://example.com/article", userId: "user-1", title: "Captured Title" }),
			buildLambdaContext(),
			() => {},
		);

		expect(deps.readPendingHtml).toHaveBeenCalledWith("https://example.com/article", { saveAttemptId: "attempt-1" });
		expect(deps.putTierSource).toHaveBeenCalledWith(expect.objectContaining({
			url: "https://example.com/article",
			tier: "tier-0",
			html: stubFinalizedArticle.html,
			metadata: expect.objectContaining({ ...stubFinalizedArticle.metadata, authorUserId: "user-1" }),
		}));
		expect(published).toContainEqual({ detailType: TierContentExtractedEvent.detailType, detail: expect.objectContaining({
			url: "https://example.com/article",
			userId: "user-1",
			extractedAt: "2026-04-18T12:00:00.000Z",
		}) });
	});

	it("threads the captured rawHtml through finalizeArticle without a resolvedThumbnail (the raw-html path has no inline crawler image)", async () => {
		const rawHtml = "<html><body><article><p>Body</p></article></body></html>";
		const finalizeArticle = jest.fn(okFinalize);

		const { handler } = createHandler({
			readPendingHtml: jest.fn().mockResolvedValue({ html: rawHtml, capturedAt: "2026-10-01T00:00:00.000Z" }),
			finalizeArticle,
		});

		await handler(
			createSqsEvent({ url: "https://example.com/article", userId: "user-1" }),
			buildLambdaContext(),
			() => {},
		);

		expect(finalizeArticle).toHaveBeenCalledWith({
			url: "https://example.com/article",
			writeContext: { url: "https://example.com/article", attemptId: "attempt-1", authorUserId: "user-1" },
			documentUrl: "https://example.com/article",
			html: rawHtml,
		});
	});

	it("keeps the finalized coverage of a capture beside its author in the stored manifest, its source digest matching the manifest's content hash", async () => {
		const rawHtml = "<html><body><article><h2>One</h2><p>Body</p></article></body></html>";
		const sha256 = (html: string) => createHash("sha256").update(html).digest("hex");
		const coverageOf = (sourceHtml: string): ArticleCoverage => ({
			schemaVersion: 1,
			sourceDigest: sha256(sourceHtml),
			outputDigest: sha256(stubFinalizedArticle.html),
			assessments: [{ ruleId: "section-coverage", ruleVersion: 1, mode: "shadow", repair: "none", outcome: "verified-for-scope", scope: { kind: "article", units: 1 }, covered: 1 }],
		});
		const finalizeArticle: FinalizeArticle = async (input) => ({ ok: true, article: { ...stubFinalizedArticle, metadata: { ...stubFinalizedArticle.metadata, coverage: coverageOf(input.html) } } });
		const putTierSource = jest.fn().mockResolvedValue(undefined);
		const { handler } = createHandler({
			readPendingHtml: jest.fn().mockResolvedValue({ html: rawHtml, capturedAt: "2026-10-01T00:00:00.000Z" }),
			finalizeArticle,
			putTierSource,
		});

		await handler(createSqsEvent({ url: "https://example.com/article", userId: "user-1" }), buildLambdaContext(), () => {});

		const coverage = coverageOf(rawHtml);
		const metadata = candidateProvenance({
			metadata: { ...stubFinalizedArticle.metadata, coverage, authorUserId: "user-1" },
			html: stubFinalizedArticle.html,
			evaluationHtml: rawHtml,
			attemptId: SaveAttemptIdSchema.parse("attempt-1"),
			originalUrl: "https://example.com/article",
			sourceUrl: "https://example.com/article",
			kind: "extension",
			fetchedAt: "2026-10-01T00:00:00.000Z",
			captureTrigger: "manual",
		});
		expect(putTierSource).toHaveBeenCalledWith({ url: "https://example.com/article", tier: "tier-0", html: stubFinalizedArticle.html, evaluationHtml: rawHtml, metadata });
		assert.deepEqual([metadata.coverage, metadata.authorUserId], [coverage, "user-1"]);
		assert.equal(metadata.contentHash, coverage.sourceDigest);
	});

	it("writes the tier-0 source before publishing TierContentExtractedEvent (selector relies on the source being listable)", async () => {
		const calls: string[] = [];
		const publishEvent = jest.fn(async () => { calls.push("publishEvent"); });
		const putTierSource: PutTierSource = jest.fn(async (params: Parameters<PutTierSource>[0]) => { calls.push("putTierSource"); return params.metadata; });

		const { handler } = createHandler({ publishEvent, putTierSource });

		await handler(createSqsEvent({ url: "https://example.com/article", userId: "user-1" }), buildLambdaContext(), () => {});

		expect(calls).toEqual(["putTierSource", "publishEvent"]);
	});

	it("routes terminal parse errors through markCrawlFailed via transitionAndPersist and reports the record as a batch failure so SQS redelivers it", async () => {
		const finalizeArticle: FinalizeArticle = async () => ({ ok: false, reason: "Readability returned null" });
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const putTierSource: PutTierSource = jest.fn().mockResolvedValue(undefined);
		const { publishEvent, published } = initRecordingPublishEvent();
		const error = jest.fn();
		const logger = { ...noopLogger, error };

		const { handler } = createHandler({
			finalizeArticle,
			transitionAndPersist,
			putTierSource,
			publishEvent,
			logger,
		});

		const result = await handler(
			createSqsEvent({ url: "https://example.com/bad", userId: "user-1" }),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(transitionAndPersist).toHaveBeenCalledWith(markCrawlFailed, {
			url: "https://example.com/bad",
			input: { reason: { kind: "capture-unreadable", detail: "Readability returned null" }, saveAttemptId: "attempt-1" },
		});
		expect(putTierSource).not.toHaveBeenCalled();
		expect(published).toEqual([]);
		expect(error).toHaveBeenCalledWith(
			"[SaveLinkRawHtmlCommand] record failed",
			expect.objectContaining({
				messageId: "msg-1",
				error: expect.objectContaining({
					message: "save-link-raw-html parse failed for https://example.com/bad: Readability returned null",
				}),
			}),
		);
	});

	it("records an automatic capture that fails to parse as a parse error, not as the reader's unreadable capture", async () => {
		const finalizeArticle: FinalizeArticle = async () => ({ ok: false, reason: "Readability returned null" });
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const { handler } = createHandler({ finalizeArticle, transitionAndPersist });

		await handler(createSqsEvent({ url: "https://example.com/bad", userId: "user-1", captureTrigger: "automatic" }), buildLambdaContext(), () => {});

		expect(transitionAndPersist).toHaveBeenCalledWith(markCrawlFailed, {
			url: "https://example.com/bad",
			input: { reason: { kind: "parse-error", detail: "Readability returned null" }, saveAttemptId: "attempt-1" },
		});
	});

	it("emits logParseError before reporting the record as a batch failure, so the failure reaches the parse-errors dashboard", async () => {
		const finalizeArticle: FinalizeArticle = async () => ({ ok: false, reason: "no-readable-content" });
		const { handler, deps } = createHandler({ finalizeArticle });

		const result = await handler(
			createSqsEvent({ url: "https://example.com/bad", userId: "user-1" }),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(deps.logParseError).toHaveBeenCalledWith({
			url: "https://example.com/bad",
			reason: "no-readable-content",
		});
	});

	it("emits a tier-0 failure crawl-outcome before reporting the batch failure, reflecting tier-1's snapshot at emission time", async () => {
		const finalizeArticle: FinalizeArticle = async () => ({ ok: false, reason: "no-readable-content" });
		const readTierSnapshot = jest.fn().mockResolvedValue({
			tier0Status: "not_attempted",
			tier1Status: "success",
			pickedTier: "tier-1",
		});
		const { handler, deps } = createHandler({ finalizeArticle, readTierSnapshot });

		const result = await handler(
			createSqsEvent({ url: "https://example.com/bad", userId: "user-1" }),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(deps.logCrawlOutcome).toHaveBeenCalledWith({
			url: "https://example.com/bad",
			thisTier: "tier-0",
			thisTierStatus: "failed",
			otherTierStatus: "success",
			pickedTier: "tier-1",
		});
	});

	it("emits a tier-0 failure crawl-outcome with otherTierStatus=failed when tier-1 has already failed, distinguishing it from a never-attempted tier-1", async () => {
		const finalizeArticle: FinalizeArticle = async () => ({ ok: false, reason: "no-readable-content" });
		const readTierSnapshot = jest.fn().mockResolvedValue({
			tier0Status: "not_attempted",
			tier1Status: "failed",
			pickedTier: "none",
		});
		const { handler, deps } = createHandler({ finalizeArticle, readTierSnapshot });

		const result = await handler(
			createSqsEvent({ url: "https://example.com/bad", userId: "user-1" }),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(deps.logCrawlOutcome).toHaveBeenCalledWith({
			url: "https://example.com/bad",
			thisTier: "tier-0",
			thisTierStatus: "failed",
			otherTierStatus: "failed",
			pickedTier: "none",
		});
	});

	it("emits a tier-0 success crawl-outcome after a successful save, snapshotting whether tier-1 also succeeded", async () => {
		const readTierSnapshot = jest.fn().mockResolvedValue({
			tier0Status: "success",
			tier1Status: "not_attempted",
			pickedTier: "tier-0",
		});
		const { handler, deps } = createHandler({ readTierSnapshot });

		await handler(createSqsEvent({ url: "https://example.com/article", userId: "user-1" }), buildLambdaContext(), () => {});

		expect(deps.logCrawlOutcome).toHaveBeenCalledWith({
			url: "https://example.com/article",
			thisTier: "tier-0",
			thisTierStatus: "success",
			otherTierStatus: "not_attempted",
			pickedTier: "tier-0",
		});
	});

	it("emits otherTierStatus=success in the tier-0 success crawl-outcome when tier-1 has already completed", async () => {
		const readTierSnapshot = jest.fn().mockResolvedValue({
			tier0Status: "success",
			tier1Status: "success",
			pickedTier: "tier-1",
		});
		const { handler, deps } = createHandler({ readTierSnapshot });

		await handler(createSqsEvent({ url: "https://example.com/article", userId: "user-1" }), buildLambdaContext(), () => {});

		expect(deps.logCrawlOutcome).toHaveBeenCalledWith({
			url: "https://example.com/article",
			thisTier: "tier-0",
			thisTierStatus: "success",
			otherTierStatus: "success",
			pickedTier: "tier-1",
		});
	});

	it("logs the extension-captured title alongside the tier-0 save for debuggability", async () => {
		const info = jest.fn();
		const logger = { ...noopLogger, info };
		const { handler } = createHandler({ logger });

		await handler(
			createSqsEvent({ url: "https://example.com/article", userId: "user-1", title: "Captured Title" }),
			buildLambdaContext(),
			() => {},
		);

		expect(info).toHaveBeenCalledWith(
			"[SaveLinkRawHtmlCommand] tier-0 source written",
			expect.objectContaining({ url: "https://example.com/article", capturedTitle: "Captured Title" }),
		);
	});

	it("writes the capture trigger into the tier-0 manifest", async () => {
		const { handler, deps } = createHandler();

		await handler(
			createSqsEvent({ url: "https://example.com/article", userId: "user-1", captureTrigger: "automatic" }),
			buildLambdaContext(),
			() => {},
		);

		expect(deps.putTierSource).toHaveBeenCalledWith(expect.objectContaining({
			tier: "tier-0",
			metadata: expect.objectContaining({ kind: "extension", captureTrigger: "automatic" }),
		}));
	});

	it("logs the capture trigger alongside the tier-0 save", async () => {
		const info = jest.fn();
		const logger = { ...noopLogger, info };
		const { handler } = createHandler({ logger });

		await handler(
			createSqsEvent({ url: "https://example.com/article", userId: "user-1", captureTrigger: "automatic" }),
			buildLambdaContext(),
			() => {},
		);

		expect(info).toHaveBeenCalledWith(
			"[SaveLinkRawHtmlCommand] tier-0 source written",
			expect.objectContaining({ url: "https://example.com/article", captureTrigger: "automatic" }),
		);
	});

	it("reports the record as a batch failure on invalid event detail (Zod failure)", async () => {
		const { handler } = createHandler();

		const invalidEvent: SQSEvent = {
			Records: [{
				messageId: "msg-1",
				receiptHandle: "receipt-1",
				body: JSON.stringify({ detail: { wrong: "shape" } }),
				attributes: stubAttributes,
				messageAttributes: {},
				md5OfBody: "",
				eventSource: "aws:sqs",
				eventSourceARN: "arn:aws:sqs:ap-southeast-2:123456789:SaveLinkRawHtmlCommand",
				awsRegion: "ap-southeast-2",
			}],
		};

		const result = await handler(invalidEvent, buildLambdaContext(), () => {});
		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
	});
});

it("submits a verified wrapper's unparsable raw response to the judge without fabricating a reader article", async () => {
	const raw = "captcha response without html document";
	const { handler, deps, published } = createHandler({ readPendingHtml: async () => ({ html: raw, capturedAt: "2026-10-01T00:00:00.000Z" }), finalizeArticle: async () => ({ ok: false, reason: "no html" }) });
	const response = await handler(createSqsEvent({ url: "https://example.com/article", sourceUrl: "https://web.archive.org/web/20081203/https://example.com/article", userId: "user-1" }), buildLambdaContext(), () => {});
	expect(response).toEqual({ batchItemFailures: [] });
	expect(deps.putTierSource).toHaveBeenCalledWith(expect.objectContaining({ html: "", evaluationHtml: raw, metadata: expect.objectContaining({ wordCount: 0, kind: "extension", attemptId: "attempt-1" }) }));
	expect(published).toContainEqual({ detailType: TierContentExtractedEvent.detailType, detail: expect.objectContaining({ saveAttemptId: "attempt-1", candidates: [{ id: expect.any(String), tier: "tier-0" }] }) });
});

it("writes the tier-0 candidate, logs it, reads the snapshot, logs the outcome, then announces it, with exactly these arguments", async () => {
	const trace: unknown[][] = [];
	const record = (level: string) => (...args: unknown[]) => {
		trace.push([level, ...args]);
	};
	const url = "https://example.com/article";
	const raw = "<html><body><p>Article content</p></body></html>";
	const { handler } = createHandler({
		putTierSource: async (params) => {
			trace.push(["putTierSource", params]);
			return params.metadata;
		},
		readTierSnapshot: async (params) => {
			trace.push(["readTierSnapshot", params]);
			return { tier0Status: "success", tier1Status: "success", pickedTier: "tier-1" };
		},
		logCrawlOutcome: (params) => {
			trace.push(["logCrawlOutcome", params]);
		},
		publishEvent: async (event, detail) => {
			trace.push(["publishEvent", event.detailType, detail]);
		},
		logger: { info: record("info"), warn: record("warn"), error: record("error"), debug: record("debug") },
	});

	await handler(createSqsEvent({ url, userId: "user-1", title: "Captured Title", captureTrigger: "automatic" }), buildLambdaContext(), () => {});

	const metadata = candidateProvenance({ metadata: { ...stubFinalizedArticle.metadata, authorUserId: "user-1" }, html: stubFinalizedArticle.html, evaluationHtml: raw, attemptId: SaveAttemptIdSchema.parse("attempt-1"), originalUrl: url, sourceUrl: url, kind: "extension", fetchedAt: "2026-10-01T00:00:00.000Z", captureTrigger: "automatic" });
	assert.deepEqual(trace, [
		["putTierSource", { url, tier: "tier-0", html: stubFinalizedArticle.html, metadata, evaluationHtml: raw }],
		["info", "[SaveLinkRawHtmlCommand] tier-0 source written", { url, capturedTitle: "Captured Title", captureTrigger: "automatic" }],
		["readTierSnapshot", { url }],
		["logCrawlOutcome", { url, thisTier: "tier-0", thisTierStatus: "success", otherTierStatus: "success", pickedTier: "tier-1" }],
		["publishEvent", TierContentExtractedEvent.detailType, { saveAttemptId: "attempt-1", candidates: [{ id: metadata.id, tier: "tier-0" }], url, userId: "user-1", extractedAt: "2026-04-18T12:00:00.000Z" }],
	]);
});

it("loads a capture staged before the bookmark destination was verified", async () => {
	const { handler, deps } = createHandler();
	const pendingUrl = "https://link.mail.beehiiv.com/ss/c/u001.private";
	const url = "https://publisher.example/story";
	await handler(createSqsEvent({ url, userId: "user-1", pendingUrl }), buildLambdaContext(), () => {});
	expect(deps.readPendingHtml).toHaveBeenCalledWith(pendingUrl, { saveAttemptId: "attempt-1" });
	expect(deps.putTierSource).toHaveBeenCalledWith(expect.objectContaining({ url }));
});
