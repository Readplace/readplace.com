import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { initCrawlArticle, rejectDocumentLandingPage, type ChargeOcrPages, type CrawlArticleResult, type CrawlFetch, type ExtractPdf } from "@packages/crawl-article";
import type { PublishEvent } from "@packages/infra-components/runtime";
import { initArticleSiteRules } from "@packages/article-parser";
import { noopLogger } from "@packages/logger";
import { ComprehensiveCrawlCommand, type CrawlTrigger, RenderCrawlCommand } from "@packages/infra-components";
import { initSimpleCrawlUnsupportedPolicyHandler } from "./simple-crawl-unsupported-policy-handler";
import type { SQSEvent, SQSRecordAttributes } from "aws-lambda";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { initRecordingPublishEvent } from "@packages/test-fixtures/providers/events";
import { SaveAttemptIdSchema } from "@packages/domain/article";
import { initCrawlAndFinalizeArticle } from "@packages/finalize-article";
import { initSaveLinkWork } from "../save-link/save-link-work";
import { initEmitSimpleCrawlUnsupported } from "../../dep-bundles/events";

const allowOcrPages: ChargeOcrPages = async () => ({ allowed: true });

const stubAttributes: SQSRecordAttributes = {
	ApproximateReceiveCount: "1",
	SentTimestamp: "1620000000000",
	SenderId: "TESTID",
	ApproximateFirstReceiveTimestamp: "1620000000001",
};

function createSqsEvent(detail: {
	url: string;
	userId?: string;
	trigger?: CrawlTrigger;
	previousBodyHash?: string;
	unsupportedReason?: string;
	finalUrl?: string;
}): SQSEvent {
	return {
		Records: [{
			messageId: "msg-1",
			receiptHandle: "receipt-1",
			body: JSON.stringify({ detail: { trigger: "save", ...detail, saveAttemptId: "attempt-1" } }),
			attributes: stubAttributes,
			messageAttributes: {},
			md5OfBody: "",
			eventSource: "aws:sqs",
			eventSourceARN: "arn:aws:sqs:ap-southeast-2:123456789:simple-crawl-unsupported-policy",
			awsRegion: "ap-southeast-2",
		}],
	};
}

describe("initSimpleCrawlUnsupportedPolicyHandler", () => {
	it("dispatches ComprehensiveCrawlCommand with url and userId from the SimpleCrawlUnsupportedEvent", async () => {
		const { publishEvent, published } = initRecordingPublishEvent();

		const handler = initSimpleCrawlUnsupportedPolicyHandler({
			publishEvent,
			logger: noopLogger,
		});

		await handler(
			createSqsEvent({ url: "https://example.com/doc.pdf", userId: "user-1" }),
			buildLambdaContext(),
			() => {},
		);

		expect(published).toEqual([{ detailType: ComprehensiveCrawlCommand.detailType, detail: {
			url: "https://example.com/doc.pdf",
			saveAttemptId: "attempt-1",
			userId: "user-1",
			trigger: "save",
			previousBodyHash: undefined,
		} }]);
	});

	it("dispatches ComprehensiveCrawlCommand with the recrawl trigger when the event carries it", async () => {
		const { publishEvent, published } = initRecordingPublishEvent();

		const handler = initSimpleCrawlUnsupportedPolicyHandler({
			publishEvent,
			logger: noopLogger,
		});

		await handler(
			createSqsEvent({ url: "https://example.com/doc.pdf", trigger: "recrawl" }),
			buildLambdaContext(),
			() => {},
		);

		expect(published).toEqual([{ detailType: ComprehensiveCrawlCommand.detailType, detail: {
			url: "https://example.com/doc.pdf",
			saveAttemptId: "attempt-1",
			userId: undefined,
			trigger: "recrawl",
			previousBodyHash: undefined,
		} }]);
	});

	it("dispatches ComprehensiveCrawlCommand with the refresh trigger when the event carries it (stale-check chain)", async () => {
		const { publishEvent, published } = initRecordingPublishEvent();

		const handler = initSimpleCrawlUnsupportedPolicyHandler({
			publishEvent,
			logger: noopLogger,
		});

		await handler(
			createSqsEvent({ url: "https://example.com/doc.pdf", trigger: "refresh" }),
			buildLambdaContext(),
			() => {},
		);

		expect(published).toEqual([{ detailType: ComprehensiveCrawlCommand.detailType, detail: {
			url: "https://example.com/doc.pdf",
			saveAttemptId: "attempt-1",
			userId: undefined,
			trigger: "refresh",
			previousBodyHash: undefined,
		} }]);
	});

	it("forwards previousBodyHash so the downstream comprehensive Lambda can fire the byte-gate on PDF re-fetch", async () => {
		const { publishEvent, published } = initRecordingPublishEvent();

		const handler = initSimpleCrawlUnsupportedPolicyHandler({
			publishEvent,
			logger: noopLogger,
		});

		await handler(
			createSqsEvent({
				url: "https://example.com/doc.pdf",
				trigger: "refresh",
				previousBodyHash: "h".repeat(64),
			}),
			buildLambdaContext(),
			() => {},
		);

		expect(published).toEqual([{ detailType: ComprehensiveCrawlCommand.detailType, detail: {
			url: "https://example.com/doc.pdf",
			saveAttemptId: "attempt-1",
			userId: undefined,
			trigger: "refresh",
			previousBodyHash: "h".repeat(64),
		} }]);
	});

	it("dispatches ComprehensiveCrawlCommand without userId for anonymous saves", async () => {
		const { publishEvent, published } = initRecordingPublishEvent();

		const handler = initSimpleCrawlUnsupportedPolicyHandler({
			publishEvent,
			logger: noopLogger,
		});

		await handler(
			createSqsEvent({ url: "https://example.com/blob" }),
			buildLambdaContext(),
			() => {},
		);

		expect(published).toEqual([{ detailType: ComprehensiveCrawlCommand.detailType, detail: {
			url: "https://example.com/blob",
			saveAttemptId: "attempt-1",
			userId: undefined,
			trigger: "save",
			previousBodyHash: undefined,
		} }]);
	});

	it.each(["javascript-required", "blocked"])("dispatches RenderCrawlCommand with every forwarded field when the tier-1 crawl deferred a %s page", async (unsupportedReason) => {
		const { publishEvent, published } = initRecordingPublishEvent();

		const handler = initSimpleCrawlUnsupportedPolicyHandler({
			publishEvent,
			logger: noopLogger,
		});

		await handler(
			createSqsEvent({
				url: "https://example-spa.test/post",
				userId: "user-1",
				trigger: "refresh",
				previousBodyHash: "h".repeat(64),
				unsupportedReason,
			}),
			buildLambdaContext(),
			() => {},
		);

		expect(published).toEqual([{ detailType: RenderCrawlCommand.detailType, detail: {
			url: "https://example-spa.test/post",
			saveAttemptId: "attempt-1",
			unsupportedReason,
			userId: "user-1",
			trigger: "refresh",
			previousBodyHash: "h".repeat(64),
		} }]);
	});

	it("forwards the page the free crawl reached to the render crawl so its paid legs start there", async () => {
		const { publishEvent, published } = initRecordingPublishEvent();

		const handler = initSimpleCrawlUnsupportedPolicyHandler({
			publishEvent,
			logger: noopLogger,
		});

		await handler(
			createSqsEvent({ url: "https://links.tracker.example/r/abc", unsupportedReason: "blocked", finalUrl: "https://publisher.example/story" }),
			buildLambdaContext(),
			() => {},
		);

		expect(published).toEqual([{ detailType: RenderCrawlCommand.detailType, detail: {
			url: "https://links.tracker.example/r/abc",
			saveAttemptId: "attempt-1",
			unsupportedReason: "blocked",
			trigger: "save",
			finalUrl: "https://publisher.example/story",
		} }]);
	});

	it("keeps the comprehensive crawl's command as it was when the deferral carries an observed page", async () => {
		const { publishEvent, published } = initRecordingPublishEvent();

		const handler = initSimpleCrawlUnsupportedPolicyHandler({
			publishEvent,
			logger: noopLogger,
		});

		await handler(
			createSqsEvent({ url: "https://links.tracker.example/r/doc", unsupportedReason: "non-html-content", finalUrl: "https://publisher.example/doc.pdf" }),
			buildLambdaContext(),
			() => {},
		);

		expect(published).toEqual([{ detailType: ComprehensiveCrawlCommand.detailType, detail: {
			url: "https://links.tracker.example/r/doc",
			saveAttemptId: "attempt-1",
			userId: undefined,
			trigger: "save",
			previousBodyHash: undefined,
		} }]);
	});

	it.each(["non-html-content", "paywall"])("dispatches ComprehensiveCrawlCommand when the tier-1 crawl deferred a %s page", async (unsupportedReason) => {
		const { publishEvent, published } = initRecordingPublishEvent();

		const handler = initSimpleCrawlUnsupportedPolicyHandler({
			publishEvent,
			logger: noopLogger,
		});

		await handler(
			createSqsEvent({ url: "https://example.com/doc.pdf", trigger: "recrawl", unsupportedReason }),
			buildLambdaContext(),
			() => {},
		);

		expect(published).toEqual([{ detailType: ComprehensiveCrawlCommand.detailType, detail: {
			url: "https://example.com/doc.pdf",
			saveAttemptId: "attempt-1",
			userId: undefined,
			trigger: "recrawl",
			previousBodyHash: undefined,
		} }]);
	});

	it.each([
		{ unsupportedReason: "javascript-required", message: "[SimpleCrawlUnsupportedPolicy] dispatched RenderCrawlCommand" },
		{ unsupportedReason: undefined, message: "[SimpleCrawlUnsupportedPolicy] dispatched ComprehensiveCrawlCommand" },
	])("names the dispatched command in its log line (unsupportedReason=$unsupportedReason)", async ({ unsupportedReason, message }) => {
		const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

		const handler = initSimpleCrawlUnsupportedPolicyHandler({
			publishEvent: initRecordingPublishEvent().publishEvent,
			logger,
		});

		await handler(
			createSqsEvent({ url: "https://example-spa.test/post", unsupportedReason }),
			buildLambdaContext(),
			() => {},
		);

		expect(logger.info).toHaveBeenCalledWith(message, {
			url: "https://example-spa.test/post",
			unsupportedReason,
			trigger: "save",
		});
	});

	it("forwards the PDF the simple crawl staged so the comprehensive crawl reads it instead of the origin", async () => {
		const { publishEvent, published } = initRecordingPublishEvent();
		const handler = initSimpleCrawlUnsupportedPolicyHandler({ publishEvent, logger: noopLogger });
		const stagedPdf = { key: "pdf-rasterise-staging/abc/source.pdf", httpStatus: 200, finalUrl: "https://example.com/doc.pdf" };

		const event = createSqsEvent({ url: "https://example.com/doc.pdf" });
		await handler({ Records: [{ ...event.Records[0], body: JSON.stringify({ detail: { trigger: "save", url: "https://example.com/doc.pdf", saveAttemptId: "attempt-1", stagedPdf } }) }] }, buildLambdaContext(), () => {});

		expect(published).toEqual([{ detailType: ComprehensiveCrawlCommand.detailType, detail: expect.objectContaining({ url: "https://example.com/doc.pdf", stagedPdf }) }]);
	});

	it("reports the record as a batch failure when publishEvent throws (so SQS retries)", async () => {
		const publishEvent = jest.fn().mockRejectedValue(new Error("EventBridge throttled"));

		const handler = initSimpleCrawlUnsupportedPolicyHandler({
			publishEvent,
			logger: noopLogger,
		});

		const result = await handler(
			createSqsEvent({ url: "https://example.com/doc.pdf" }),
			buildLambdaContext(),
			() => {},
		);

		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
	});

	it("reports the record as a batch failure on invalid event detail (Zod failure)", async () => {
		const { publishEvent, published } = initRecordingPublishEvent();

		const handler = initSimpleCrawlUnsupportedPolicyHandler({
			publishEvent,
			logger: noopLogger,
		});

		const invalidEvent: SQSEvent = {
			Records: [{
				messageId: "msg-1",
				receiptHandle: "receipt-1",
				body: JSON.stringify({ detail: { invalid: true } }),
				attributes: stubAttributes,
				messageAttributes: {},
				md5OfBody: "",
				eventSource: "aws:sqs",
				eventSourceARN: "arn:aws:sqs:ap-southeast-2:123456789:simple-crawl-unsupported-policy",
				awsRegion: "ap-southeast-2",
			}],
		};

		const result = await handler(invalidEvent, buildLambdaContext(), () => {});
		expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: "msg-1" }] });
		expect(published).toEqual([]);
	});
});


describe("a PDF the simple crawl already read", () => {
	it("reaches the comprehensive crawl through the staged copy, so the origin is fetched once", async () => {
		const url = "https://is.gd/report";
		const pdfUrl = "https://web.archive.org/web/2020id_/https://example.gov/report.pdf";
		const pdf = Buffer.from("%PDF-1.7\nSynthetic 27 MB report.");
		const requests: string[] = [];
		const crawlFetch: CrawlFetch = async (requestedUrl) => {
			requests.push(requestedUrl);
			const response = new Response(pdf, { headers: { "content-type": "application/pdf", etag: "\"v1\"" } });
			Object.defineProperty(response, "url", { value: pdfUrl });
			return response;
		};
		const shared = { now: Date.now, logWarn: () => {}, rejectDocumentLandingPage, crawlFetch, siteRules: [], logError: () => {}, logInfo: () => {}, logThumbnailNotDelivered: () => {} };
		const html = "<html><head><title>Pipeline accident report</title></head><body><p>SCADA findings.</p></body></html>";
		const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>(async () => ({ kind: "fetched", title: "Pipeline accident report", html }));
		const comprehensive = initCrawlArticle({ ...shared, extractPdf });
		const staged = new Map<string, Buffer>();
		const unsupportedEvents: unknown[] = [];
		const { saveLinkWork } = initSaveLinkWork({
			crawlAndFinalizeArticle: initCrawlAndFinalizeArticle({ crawlArticle: initCrawlArticle(shared), finalizeArticle: async () => { throw new Error("a deferred PDF is never finalised by the simple crawl"); } }),
			emitSimpleCrawlUnsupported: initEmitSimpleCrawlUnsupported({ publishEvent: async (_event, detail) => { unsupportedEvents.push(JSON.parse(JSON.stringify(detail))); } }),
			stagePdf: async (buffer) => { const key = `pdf-rasterise-staging/${staged.size}/source.pdf`; staged.set(key, buffer); return { key, cleanup: async () => {} }; },
			resolveOriginalUrl: async (input) => input,
			putTierSource: async () => { throw new Error("a deferred PDF writes no tier source"); },
			publishEvent: async () => {},
			updateFetchTimestamp: async () => {},
			transitionAndPersist: async () => {},
			markCrawlStage: async () => {},
			adoptCanonicalIdentity: async () => {},
			isSiteRuleUrl: () => false,
			now: () => new Date("2026-12-21T00:00:00.000Z"),
			logger: noopLogger,
			logParseError: () => {},
			logCrawlOutcome: () => {},
			readTierSnapshot: async () => ({ tier0Status: "not_attempted" as const, tier1Status: "not_attempted" as const, pickedTier: "none" as const }),
			logPrefix: "[test]",
		});
		const extracted: CrawlArticleResult[] = [];
		const policy = initSimpleCrawlUnsupportedPolicyHandler({
			logger: noopLogger,
			publishEvent: async (_event, detail) => {
				const command = ComprehensiveCrawlCommand.detailSchema.parse(detail);
				assert(command.stagedPdf !== undefined, "the comprehensive command carries the staged PDF");
				const { key, ...received } = command.stagedPdf;
				const buffer = staged.get(key);
				assert(buffer !== undefined);
				extracted.push(await comprehensive({ chargeOcrPages: allowOcrPages, url: command.url, prefetchedPdf: { buffer, ...received } }));
			},
		});

		await saveLinkWork(url, { saveAttemptId: SaveAttemptIdSchema.parse("attempt-1") });
		const [unsupported] = unsupportedEvents;
		await policy({ Records: [{ ...createSqsEvent({ url }).Records[0], body: JSON.stringify({ detail: unsupported }) }] }, buildLambdaContext(), () => {});

		expect(unsupported).toEqual(expect.objectContaining({ stagedPdf: { key: "pdf-rasterise-staging/0/source.pdf", httpStatus: 200, finalUrl: pdfUrl, etag: "\"v1\"" } }));
		const [result] = extracted;
		assert(result?.status === "fetched");
		expect(result.html).toBe(html);
		expect(extractPdf).toHaveBeenCalledWith(expect.objectContaining({ buffer: pdf }));
		expect(requests).toEqual([url]);
	});
});

describe("GitHub PDF viewer simple-to-comprehensive routing", () => {
	it.each(["save", "recrawl"] as const)("extracts the declared PDF after simple deferral (trigger=%s)", async (trigger) => {
		const url = "https://github.com/sample/docs/blob/release%2Fnext/guides/paper.pdf?plain=1#page=2";
		const rawUrl = "https://github.com/sample/docs/raw/refs/heads/release/next/guides/paper.pdf";
		const pdf = Buffer.from("%PDF-1.4\nSynthetic PDF bytes for the injected extractor.");
		const html = "<html><head><title>Research handbook</title></head><body><p>The complete document body.</p></body></html>";
		const requests: string[] = [];
		const crawlFetch: CrawlFetch = async (requestedUrl) => {
			requests.push(requestedUrl);
			const response = requestedUrl === rawUrl
				? new Response(pdf, { headers: { "content-type": "application/pdf" } })
				: new Response(`<html><body>Loading document…<script type="application/json" data-target="react-app.embeddedData">${JSON.stringify({
					payload: { codeViewBlobLayoutRoute: {
						path: "guides/paper.pdf",
						refInfo: { name: "release/next", currentOid: "a".repeat(40), refType: "branch" },
						blob: { rawBlobUrl: rawUrl },
					} },
				})}</script></body></html>`, { headers: { "content-type": "text/html" } });
			Object.defineProperty(response, "url", { value: requestedUrl });
			return response;
		};
		const { siteRules } = initArticleSiteRules({ logInfo: jest.fn(), crawlFetch, logError: () => {} });
		const shared = { now: Date.now, logWarn: () => {}, rejectDocumentLandingPage, crawlFetch, siteRules, logError: () => {}, logInfo: () => {}, logThumbnailNotDelivered: () => {} };
		const simple = initCrawlArticle(shared);
		const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>(async () => ({ kind: "fetched", title: "Research handbook", html }));
		const comprehensive = initCrawlArticle({ ...shared, extractPdf });
		const extracted: CrawlArticleResult[] = [];
		const publishEvent: PublishEvent = async (_event, detail) => {
			const command = ComprehensiveCrawlCommand.detailSchema.parse(detail);
			extracted.push(await comprehensive({ chargeOcrPages: allowOcrPages, url: command.url }));
		};
		const dispatch = jest.fn(publishEvent);
		const policy = initSimpleCrawlUnsupportedPolicyHandler({ publishEvent: dispatch, logger: noopLogger });

		expect(await simple({ chargeOcrPages: undefined, url })).toEqual({ status: "unsupported", reason: "unsupported content type: application/pdf", deferredPdf: expect.objectContaining({ httpStatus: 200 }), finalUrl: rawUrl });
		await policy(createSqsEvent({ url, trigger }), buildLambdaContext(), () => {});

		expect(dispatch).toHaveBeenCalledWith(ComprehensiveCrawlCommand, expect.objectContaining({ url, trigger, saveAttemptId: "attempt-1" }));
		expect(extractPdf).toHaveBeenCalledWith({ buffer: pdf, url: rawUrl, scope: { kind: "none" }, chargeOcrPages: allowOcrPages, onProgress: undefined });
		const [result] = extracted;
		assert(result?.status === "fetched");
		expect(result.html).toBe(html);
		expect(result.finalUrl).toBe(rawUrl);
		expect(result.bodyHash).toBe(createHash("sha256").update(pdf).digest("hex"));
		expect(requests).toEqual([url, rawUrl, url, rawUrl]);
	});
});

describe("OJS galley viewer simple-to-comprehensive routing", () => {
	it.each(["save", "recrawl"] as const)("extracts the declared galley PDF after simple deferral (trigger=%s)", async (trigger) => {
		const url = "https://journals.example.org/index.php/sample/article/view/37/33";
		const downloadUrl = "https://journals.example.org/index.php/sample/article/download/37/33/527";
		const pdf = Buffer.from("%PDF-1.4\nSynthetic galley PDF bytes for the injected extractor.");
		const html = "<html><head><title>A sample study</title></head><body><p>The complete galley body.</p></body></html>";
		const viewer = `<!DOCTYPE html><html lang="en-US"><head><title>View of A sample study</title><meta name="generator" content="Open Journal Systems 3.3.0.21" /></head>
<body class="pkp_page_article pkp_op_view"><header class="header_view">
<a href="https://journals.example.org/index.php/sample/article/view/37" class="title">A sample study</a>
<a href="${downloadUrl}" class="download" download><span class="label">Download</span></a>
</header><div id="pdfCanvasContainer" class="galley_view"><iframe src="" title="PDF of A sample study"></iframe></div></body></html>`;
		const requests: string[] = [];
		const crawlFetch: CrawlFetch = async (requestedUrl) => {
			requests.push(requestedUrl);
			const response = requestedUrl === downloadUrl
				? new Response(pdf, { status: 200, headers: { "content-type": "application/pdf" } })
				: new Response(viewer, { status: 200, headers: { "content-type": "text/html" } });
			Object.defineProperty(response, "url", { value: requestedUrl });
			return response;
		};
		const { siteRules } = initArticleSiteRules({ logInfo: jest.fn(), crawlFetch, logError: () => {} });
		const shared = { now: Date.now, logWarn: () => {}, rejectDocumentLandingPage, crawlFetch, siteRules, logError: () => {}, logInfo: () => {}, logThumbnailNotDelivered: () => {} };
		const simple = initCrawlArticle(shared);
		const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>(async () => ({ kind: "fetched", title: "A sample study", html }));
		const comprehensive = initCrawlArticle({ ...shared, extractPdf });
		const extracted: CrawlArticleResult[] = [];
		const publishEvent: PublishEvent = async (_event, detail) => {
			const command = ComprehensiveCrawlCommand.detailSchema.parse(detail);
			extracted.push(await comprehensive({ chargeOcrPages: allowOcrPages, url: command.url }));
		};
		const dispatch = jest.fn(publishEvent);
		const policy = initSimpleCrawlUnsupportedPolicyHandler({ publishEvent: dispatch, logger: noopLogger });

		expect(await simple({ chargeOcrPages: undefined, url })).toEqual({ status: "unsupported", reason: "unsupported content type: application/pdf", deferredPdf: expect.objectContaining({ httpStatus: 200 }), finalUrl: downloadUrl });
		await policy(createSqsEvent({ url, trigger }), buildLambdaContext(), () => {});

		expect(dispatch).toHaveBeenCalledWith(ComprehensiveCrawlCommand, expect.objectContaining({ url, trigger, saveAttemptId: "attempt-1" }));
		expect(extractPdf).toHaveBeenCalledWith({ buffer: pdf, url: downloadUrl, scope: { kind: "none" }, chargeOcrPages: allowOcrPages, onProgress: undefined });
		const [result] = extracted;
		assert(result?.status === "fetched");
		expect(result.html).toBe(html);
		expect(result.finalUrl).toBe(downloadUrl);
		expect(result.bodyHash).toBe(createHash("sha256").update(pdf).digest("hex"));
		expect(requests).toEqual([url, downloadUrl, url, downloadUrl]);
	});
});

describe("Lumitheca book reader simple-to-comprehensive routing", () => {
	it.each(["save", "recrawl"] as const)("extracts the book's declared PDF after simple deferral and keeps the saved page as its identity (trigger=%s)", async (trigger) => {
		const url = "https://lumitheca.com/books/an-example-book/read?edition=ABC-1234-D567&page=ABC-1234-D567-EXAMPLEPG-ABCDE&mode=EXAMPLEM";
		const downloadUrl = "https://lumitheca.com/api/private-reader/ABC-1234-D567/searchable-pdf";
		const signedUrl = "https://objects.example/signed/book.pdf?X-Amz-Signature=abc";
		const pdf = Buffer.from("%PDF-1.4\nSynthetic book PDF bytes for the injected extractor.");
		const html = "<html><head><title>An example book</title></head><body><p>The complete book body.</p></body></html>";
		const reader = `<!DOCTYPE html><html lang="en"><head><title>An example book</title></head><body><main class="reader">
<a class="text-link" href="/api/private-reader/ABC-1234-D567/searchable-pdf" download="">Download searchable PDF</a>
<img src="/api/private-reader/ABC-1234-D567/pages/1.png" alt="Page 1" /></main></body></html>`;
		const requests: string[] = [];
		const crawlFetch: CrawlFetch = async (requestedUrl) => {
			requests.push(requestedUrl);
			const signed = requestedUrl === downloadUrl;
			const response = signed
				? new Response(pdf, { status: 200, headers: { "content-type": "application/pdf" } })
				: new Response(reader, { status: 200, headers: { "content-type": "text/html" } });
			Object.defineProperty(response, "url", { value: signed ? signedUrl : requestedUrl });
			return response;
		};
		const { siteRules } = initArticleSiteRules({ logInfo: jest.fn(), crawlFetch, logError: () => {} });
		const shared = { now: Date.now, logWarn: () => {}, rejectDocumentLandingPage, crawlFetch, siteRules, logError: () => {}, logInfo: () => {}, logThumbnailNotDelivered: () => {} };
		const simple = initCrawlArticle(shared);
		const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>(async () => ({ kind: "fetched", title: "An example book", html }));
		const comprehensive = initCrawlArticle({ ...shared, extractPdf });
		const extracted: CrawlArticleResult[] = [];
		const publishEvent: PublishEvent = async (_event, detail) => {
			const command = ComprehensiveCrawlCommand.detailSchema.parse(detail);
			extracted.push(await comprehensive({ chargeOcrPages: allowOcrPages, url: command.url }));
		};
		const dispatch = jest.fn(publishEvent);
		const policy = initSimpleCrawlUnsupportedPolicyHandler({ publishEvent: dispatch, logger: noopLogger });

		expect(await simple({ chargeOcrPages: undefined, url })).toEqual({ status: "unsupported", reason: "unsupported content type: application/pdf", deferredPdf: expect.objectContaining({ httpStatus: 200 }), finalUrl: undefined });
		await policy(createSqsEvent({ url, trigger }), buildLambdaContext(), () => {});

		expect(dispatch).toHaveBeenCalledWith(ComprehensiveCrawlCommand, expect.objectContaining({ url, trigger, saveAttemptId: "attempt-1" }));
		expect(extractPdf).toHaveBeenCalledWith({ buffer: pdf, url: signedUrl, scope: { kind: "none" }, chargeOcrPages: allowOcrPages, onProgress: undefined });
		const [result] = extracted;
		assert(result?.status === "fetched");
		expect(result.html).toBe(html);
		expect(result.finalUrl).toBeUndefined();
		expect(result.bodyHash).toBe(createHash("sha256").update(pdf).digest("hex"));
		expect(requests).toEqual([url, downloadUrl, url, downloadUrl]);
	});
});

describe("MercadoLibre investor file viewer simple-to-comprehensive routing", () => {
	it.each(["save", "recrawl"] as const)("extracts the PDF the viewer iframe declares after simple deferral (trigger=%s)", async (trigger) => {
		const file = "aHR0cHM6Ly9maWxlcy5leGFtcGxlLmNvbS9hbm51YWwtcmVwb3J0LnBkZg==";
		const url = `https://investor.mercadolibre.com/open-file?file=${file}&utm_source=newsletter`;
		const pdfUrl = `https://investor.mercadolibre.com/open-file/pdf?file=${file}`;
		const pdf = Buffer.from("%PDF-1.4\nSynthetic annual report PDF bytes for the injected extractor.");
		const html = "<html><head><title>Annual report</title></head><body><p>The complete annual report body.</p></body></html>";
		const viewer = `<!DOCTYPE html><html data-framework="nordic"><head><title>Open file</title></head><body>
<main class="open-file-page"><iframe class="open-file-page__viewer" src="/open-file/pdf?file=${file}" title="annual-report.pdf"></iframe></main>
<div class="cookie-consent-banner"><p>By browsing this site, you accept the cookies.</p></div></body></html>`;
		const requests: string[] = [];
		const crawlFetch: CrawlFetch = async (requestedUrl) => {
			requests.push(requestedUrl);
			const response = requestedUrl === pdfUrl
				? new Response(pdf, { status: 200, headers: { "content-type": "application/pdf" } })
				: new Response(viewer, { status: 200, headers: { "content-type": "text/html" } });
			Object.defineProperty(response, "url", { value: requestedUrl });
			return response;
		};
		const { siteRules } = initArticleSiteRules({ logInfo: jest.fn(), crawlFetch, logError: () => {} });
		const shared = { now: Date.now, logWarn: () => {}, rejectDocumentLandingPage, crawlFetch, siteRules, logError: () => {}, logInfo: () => {}, logThumbnailNotDelivered: () => {} };
		const simple = initCrawlArticle(shared);
		const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>(async () => ({ kind: "fetched", title: "Annual report", html }));
		const comprehensive = initCrawlArticle({ ...shared, extractPdf });
		const extracted: CrawlArticleResult[] = [];
		const publishEvent: PublishEvent = async (_event, detail) => {
			const command = ComprehensiveCrawlCommand.detailSchema.parse(detail);
			extracted.push(await comprehensive({ chargeOcrPages: allowOcrPages, url: command.url }));
		};
		const dispatch = jest.fn(publishEvent);
		const policy = initSimpleCrawlUnsupportedPolicyHandler({ publishEvent: dispatch, logger: noopLogger });

		expect(await simple({ chargeOcrPages: undefined, url })).toEqual({ status: "unsupported", reason: "unsupported content type: application/pdf", deferredPdf: expect.objectContaining({ httpStatus: 200 }), finalUrl: pdfUrl });
		await policy(createSqsEvent({ url, trigger }), buildLambdaContext(), () => {});

		expect(dispatch).toHaveBeenCalledWith(ComprehensiveCrawlCommand, expect.objectContaining({ url, trigger, saveAttemptId: "attempt-1" }));
		expect(extractPdf).toHaveBeenCalledWith({ buffer: pdf, url: pdfUrl, scope: { kind: "none" }, chargeOcrPages: allowOcrPages, onProgress: undefined });
		const [result] = extracted;
		assert(result?.status === "fetched");
		expect(result.html).toBe(html);
		expect(result.finalUrl).toBe(pdfUrl);
		expect(result.bodyHash).toBe(createHash("sha256").update(pdf).digest("hex"));
		expect(requests).toEqual([url, pdfUrl, url, pdfUrl]);
	});
});

describe("Claude artifact simple crawl routing", () => {
	it("returns the frame document from the simple crawl, so nothing is deferred to the comprehensive crawl", async () => {
		const url = "https://claude.ai/artifact/InventedArtifactId123?utm_source=newsletter";
		const frameHost = "00000000-0000-4000-8000-000000000000.frame.claudeusercontent.com";
		const latest = `https://${frameHost}/_f/latest/`;
		const shell = `<!DOCTYPE html><html><head><title>Claude Artifact</title></head><body><div id="frame-slot" data-frame-uchost="${frameHost}"></div><p>Page not found</p></body></html>`;
		const frame = "<!DOCTYPE html><html><head><title>Invented artifact</title></head><body><article><p>The invented artifact body.</p></article></body></html>";
		const requests: { url: string; headers: Record<string, string> | undefined }[] = [];
		const crawlFetch: CrawlFetch = async (requestedUrl, init) => {
			requests.push({ url: requestedUrl, headers: init.headers });
			if (requestedUrl !== latest) return new Response(shell, { status: 200, headers: { "content-type": "text/html" } });
			init.onRedirect?.({ fromUrl: latest, toUrl: `https://${frameHost}/_f/invented-version/` });
			return new Response(frame, { status: 200, headers: { "content-type": "text/html" } });
		};
		const { siteRules } = initArticleSiteRules({ logInfo: jest.fn(), crawlFetch, logError: () => {} });
		const simple = initCrawlArticle({ now: Date.now, rejectDocumentLandingPage, crawlFetch, siteRules, logWarn: () => {}, logError: () => {}, logInfo: () => {}, logThumbnailNotDelivered: () => {} });
		const result = await simple({ chargeOcrPages: undefined, url });
		assert(result.status === "fetched");
		expect(result.html).toBe(frame);
		expect(requests).toEqual([{ url, headers: undefined }, { url: latest, headers: { "sec-fetch-dest": "iframe" } }]);
	});
});

describe("Gallup document simple-to-comprehensive routing", () => {
	it.each(["save", "recrawl"] as const)("extracts the declared report while preserving the original save attempt (trigger=%s)", async (trigger) => {
		const url = "https://www.gallup.com/analytics/123/sample-report.aspx";
		const downloadUrl = "https://www.gallup.com/file/analytics/123/sample-report.pdf";
		const pdf = Buffer.from("%PDF-1.4\nSynthetic report bytes for the injected extractor.");
		const html = "<html><head><title>Sample research report</title></head><body><p>The report findings and methodology.</p></body></html>";
		const landing = `<html><body><nav>Publisher navigation</nav><main class="sa-document"><article class="o-article"><div class="article-content"><p><a class="gel-icon-document-pdf-solid" href="${downloadUrl}">Download report</a></p></div></article></main></body></html>`;
		const requests: string[] = [];
		const crawlFetch: CrawlFetch = async (requestedUrl) => {
			requests.push(requestedUrl);
			const response = requestedUrl === downloadUrl
				? new Response(pdf, { status: 200, headers: { "content-type": "application/pdf" } })
				: new Response(landing, { status: 200, headers: { "content-type": "text/html" } });
			Object.defineProperty(response, "url", { value: requestedUrl });
			return response;
		};
		const { siteRules } = initArticleSiteRules({ logInfo: jest.fn(), crawlFetch, logError: () => {} });
		const shared = { now: Date.now, logWarn: () => {}, rejectDocumentLandingPage, crawlFetch, siteRules, logError: () => {}, logInfo: () => {}, logThumbnailNotDelivered: () => {} };
		const simple = initCrawlArticle(shared);
		const extractPdf = jest.fn<ReturnType<ExtractPdf>, Parameters<ExtractPdf>>(async () => ({ kind: "fetched", title: "Sample research report", html }));
		const comprehensive = initCrawlArticle({ ...shared, extractPdf });
		const extracted: CrawlArticleResult[] = [];
		const publishEvent: PublishEvent = async (_event, detail) => {
			const command = ComprehensiveCrawlCommand.detailSchema.parse(detail);
			extracted.push(await comprehensive({ chargeOcrPages: allowOcrPages, url: command.url }));
		};
		const dispatch = jest.fn(publishEvent);
		const policy = initSimpleCrawlUnsupportedPolicyHandler({ publishEvent: dispatch, logger: noopLogger });

		expect(await simple({ chargeOcrPages: undefined, url })).toEqual({ status: "unsupported", reason: "unsupported content type: application/pdf", deferredPdf: expect.objectContaining({ httpStatus: 200 }), finalUrl: downloadUrl });
		await policy(createSqsEvent({ url, trigger, unsupportedReason: "non-html-content" }), buildLambdaContext(), () => {});

		expect(dispatch).toHaveBeenCalledWith(ComprehensiveCrawlCommand, expect.objectContaining({ url, trigger, saveAttemptId: "attempt-1" }));
		expect(extractPdf).toHaveBeenCalledWith({ buffer: pdf, url: downloadUrl, scope: { kind: "none" }, chargeOcrPages: allowOcrPages, onProgress: undefined });
		const [result] = extracted;
		assert(result?.status === "fetched");
		expect(result.html).toBe(html);
		expect(result.finalUrl).toBe(downloadUrl);
		expect(result.bodyHash).toBe(createHash("sha256").update(pdf).digest("hex"));
		expect(requests).toEqual([url, downloadUrl, url, downloadUrl]);
	});
});
