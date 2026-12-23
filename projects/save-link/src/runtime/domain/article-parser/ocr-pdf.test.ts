import { Logger, noopLogger } from "@packages/logger";
import { type ChargeOcrPages, escapeHtmlText, type ExtractPdfMetadata } from "@packages/crawl-article";
import type { InvokePdfPageOcr, StagePdfToS3 } from "./pdf-page-ocr-invoker.types";
import type { InvokePdfPageLlmCleanup } from "./pdf-page-llm-cleanup-invoker.types";
import type { InvokePdfDocumentDiffReview } from "./pdf-document-diff-review-invoker.types";
import type { InvokePdfPageHtmlConvert } from "./pdf-page-html-convert-invoker.types";
import type { FindParsedPdf, KeepParsedPdf } from "./parsed-pdf.types";
import { type NativePageLayout, OcrImageTooLarge } from "../pdf-page-ocr/pdf-page-ocr-output";
import { initOcrPdf } from "./ocr-pdf";
import { UserIdSchema } from "@packages/article-state-types";

const NO_SCOPE = { kind: "none" } as const;

const allowOcrPages: ChargeOcrPages = async () => ({ allowed: true });

function stubMetadata(meta: { numPages: number; title?: string }): ExtractPdfMetadata {
	return async () => ({ numPages: meta.numPages, title: meta.title });
}

function stubStagePdf(opts: { key?: string; onCleanup?: () => void } = {}): StagePdfToS3 {
	return async () => ({
		key: opts.key ?? "pdf-rasterise-staging/test-uuid/source.pdf",
		cleanup: async () => { opts.onCleanup?.(); },
	});
}

/** Wraps each page's text in the Tesseract-shape HTML the real provider emits. */
function tesseractParagraph(text: string): string {
	return `<p class="ocr-tesseract">${text}</p>`;
}

function stubInvokePageOcr(text: (pageIndex: number) => string): InvokePdfPageOcr {
	return async ({ pageIndices }) => ({
		ok: true,
		html: pageIndices.map((idx) => tesseractParagraph(text(idx))).join(""),
	});
}

/** Cleanup pass-through: returns the original Tesseract text unchanged so
 * tests that don't care about cleanup behaviour observe just the Tesseract
 * fan-out + diff-review pipeline. `applied: false, providerFailed: false` keeps the input/output
 * symmetric (the handler reports this when guardrails reject; here it just
 * means the model produced no corrections). */
const stubCleanupPassthrough: InvokePdfPageLlmCleanup = async ({ ocrText }) => ({
	ok: true,
	cleanedText: ocrText,
	applied: false, providerFailed: false,
	tokens: { input: 0, output: 0 },
});

/** Diff-review pass-through: returns each page's cleanedText as the final
 * text. Used by tests that exercise the orchestration but not the diff-
 * review logic. */
const stubDiffReviewPassthrough: InvokePdfDocumentDiffReview = async ({ pages }) => ({
	ok: true,
	pages: pages.map((p) => ({ pageIndex: p.pageIndex, finalText: p.cleanedText })),
	applied: false, providerFailed: false,
});

/** HTML-convert pass-through: wraps each paragraph of the page text in a
 * `<p class="ocr-tesseract">` element the same way Stage 3's own fallback
 * would. This is the "no semantic structure" baseline, matching the legacy
 * pre-Stage-3 output so existing assertions about paragraph text continue
 * to hold. */
const stubHtmlConvertPassthrough: InvokePdfPageHtmlConvert = async ({ pageIndex, pageText }) => {
	const semanticHtml = pageText
		.split(/\n\s*\n/)
		.map((paragraph) => paragraph.trim())
		.filter((paragraph) => paragraph.length > 0)
		.map((paragraph) => `<p class="ocr-tesseract">${escapeHtmlText(paragraph)}</p>`)
		.join("");
	return { ok: true, semanticHtml, applied: false, providerFailed: false, pageIndex };
};

function makeOcr(overrides: Partial<Parameters<typeof initOcrPdf>[0]> = {}) {
	return initOcrPdf({
		logger: noopLogger,
		extractPdfMetadata: stubMetadata({ numPages: 1 }),
		stagePdf: stubStagePdf(),
		invokePageOcr: stubInvokePageOcr(() => "default page text"),
		invokePageLlmCleanup: stubCleanupPassthrough,
		invokeDocumentDiffReview: stubDiffReviewPassthrough,
		invokePageHtmlConvert: stubHtmlConvertPassthrough,
		findParsedPdf: async () => undefined,
		keepParsedPdf: async () => {},
		...overrides,
	});
}

describe("initOcrPdf — fan-out per page Lambda", () => {
	it("returns synthetic HTML stitched from per-page invocation fragments", async () => {
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 3, title: "Scanned Document" }),
			invokePageOcr: stubInvokePageOcr((i) => `page-${i + 1}`),
		});

		const result = await ocr({ buffer: Buffer.from("%PDF-1.4"), url: "https://example.com/scan.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(result.kind).toBe("fetched");
		if (result.kind !== "fetched") return;
		expect(result.title).toBe("Scanned Document");
		expect(result.html).toContain("<title>Scanned Document</title>");
		expect(result.html).toContain("<h1>Scanned Document</h1>");
		expect(result.html).toContain('<p class="ocr-tesseract">page-1</p>');
		expect(result.html).toContain('<p class="ocr-tesseract">page-2</p>');
		expect(result.html).toContain('<p class="ocr-tesseract">page-3</p>');
	});

	it("dispatches one invocation per chunk carrying the staged key, page indices, and DPI", async () => {
		const captured: Array<{ pdfS3Key: string; pageIndices: readonly number[]; dpi: number }> = [];
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 7 }),
			stagePdf: stubStagePdf({ key: "pdf-rasterise-staging/abc/source.pdf" }),
			invokePageOcr: async (input) => {
				captured.push({ pdfS3Key: input.pdfS3Key, pageIndices: input.pageIndices, dpi: input.dpi });
				return { ok: true, html: input.pageIndices.map((i) => tesseractParagraph(`p${i}`)).join("") };
			},
			batchSize: 3,
		});

		await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(captured).toEqual([
			{ pdfS3Key: "pdf-rasterise-staging/abc/source.pdf", pageIndices: [0, 1, 2], dpi: 300 },
			{ pdfS3Key: "pdf-rasterise-staging/abc/source.pdf", pageIndices: [3, 4, 5], dpi: 300 },
			{ pdfS3Key: "pdf-rasterise-staging/abc/source.pdf", pageIndices: [6], dpi: 300 },
		]);
	});

	it("honours an overridden DPI in the invocation payload", async () => {
		const captured: number[] = [];
		const ocr = makeOcr({
			invokePageOcr: async ({ dpi, pageIndices }) => {
				captured.push(dpi);
				return { ok: true, html: pageIndices.map((i) => tesseractParagraph(`p${i}`)).join("") };
			},
			dpi: 200,
		});

		await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(captured).toEqual([200]);
	});

	it("concatenates chunk fragments in chunk-dispatch order even when invocations complete out of order", async () => {
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 3 }),
			invokePageOcr: async ({ pageIndices }) => {
				const first = pageIndices[0];
				await new Promise((resolve) => setTimeout(resolve, (3 - first) * 5));
				return { ok: true, html: tesseractParagraph(`page-${first}`) };
			},
			batchSize: 1,
		});

		const result = await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(result.kind).toBe("fetched");
		if (result.kind !== "fetched") return;
		const p0 = result.html.indexOf("page-0");
		const p1 = result.html.indexOf("page-1");
		const p2 = result.html.indexOf("page-2");
		expect(p0).toBeGreaterThan(-1);
		expect(p1).toBeGreaterThan(p0);
		expect(p2).toBeGreaterThan(p1);
	});

	it("caps in-flight invocations to the configured concurrency", async () => {
		let inFlight = 0;
		let observedPeak = 0;
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 10 }),
			invokePageOcr: async ({ pageIndices }) => {
				inFlight += 1;
				observedPeak = Math.max(observedPeak, inFlight);
				await new Promise((resolve) => setTimeout(resolve, 5));
				inFlight -= 1;
				return { ok: true, html: tesseractParagraph(`${pageIndices[0]}`) };
			},
			concurrency: 3,
			batchSize: 1,
		});

		await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(observedPeak).toBeLessThanOrEqual(3);
		expect(observedPeak).toBeGreaterThan(0);
	});

	it("derives a title from the URL filename when the PDF has no Title metadata", async () => {
		const ocr = makeOcr({
			invokePageOcr: stubInvokePageOcr(() => "body text"),
		});

		const result = await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/files/sample_doc.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(result.kind).toBe("fetched");
		if (result.kind !== "fetched") return;
		expect(result.title).toBe("sample doc");
	});

	it("escapes HTML-significant characters in the title", async () => {
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 1, title: '"Risky" & <Funky>' }),
			invokePageOcr: stubInvokePageOcr(() => "safe body"),
		});

		const result = await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(result.kind).toBe("fetched");
		if (result.kind !== "fetched") return;
		expect(result.html).toContain("&quot;Risky&quot; &amp; &lt;Funky&gt;");
	});

	it("refuses a PDF over maxPages with the page count in the reason", async () => {
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 11 }),
			maxPages: 10,
		});

		const result = await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/huge.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(result).toEqual({ kind: "failed", reason: "11 pages exceeds the 10-page cap" });
	});

	it("logs the page-cap refusal at info, not error", async () => {
		const infos: string[] = [];
		const errors: string[] = [];
		const capturingLogger = Logger.from({
			info: (msg) => { infos.push(String(msg)); },
			error: (msg) => { errors.push(String(msg)); },
			warn: () => {},
			debug: () => {},
		});
		const ocr = makeOcr({ logger: capturingLogger, extractPdfMetadata: stubMetadata({ numPages: 11 }), maxPages: 10 });

		await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/huge.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(errors).toEqual([]);
		expect(infos).toContain("[ocr-pdf] pages=11 exceeds maxPages=10 — skipping");
	});

	it("logs the start with the byte count and no URL, so a signed destination stays out of the log", async () => {
		const infos: string[] = [];
		const capturingLogger = Logger.from({
			info: (msg) => { infos.push(String(msg)); },
			error: () => {},
			warn: () => {},
			debug: () => {},
		});
		const ocr = makeOcr({ logger: capturingLogger });

		await ocr({ buffer: Buffer.from("%PDF"), url: "https://files.example/doc.pdf?X-Amz-Signature=secret", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(infos).toContain("[ocr-pdf] start bytes=4");
		expect(infos.join("\n")).not.toContain("files.example");
	});

	it("returns 'unsupported-large-file' when the PDF buffer exceeds maxPdfBytes", async () => {
		const ocr = makeOcr({ maxPdfBytes: 10 });

		const result = await ocr({ buffer: Buffer.alloc(11), url: "https://example.com/huge.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(result).toEqual({ kind: "failed", reason: "unsupported-large-file" });
	});

	it("returns kind 'failed' when every page returns empty text", async () => {
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 3 }),
			invokePageOcr: async () => ({ ok: true, html: "" }),
		});

		const result = await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/blank.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(result).toEqual({ kind: "failed", reason: "OCR returned no text across all batches" });
	});

	it("returns kind 'failed' wrapping the underlying error when pdfinfo throws", async () => {
		const ocr = makeOcr({
			extractPdfMetadata: async () => { throw new Error("invalid pdf"); },
		});

		const result = await ocr({ buffer: Buffer.from("not a pdf"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(result).toEqual({ kind: "failed", reason: "OCR pipeline failed: invalid pdf" });
	});

	it("returns kind 'failed' stringifying a non-Error throw from pdfinfo", async () => {
		const ocr = makeOcr({
			extractPdfMetadata: async () => { throw "opaque thrown"; },
		});

		const result = await ocr({ buffer: Buffer.from("nope"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(result).toEqual({ kind: "failed", reason: "OCR pipeline failed: opaque thrown" });
	});

	it("returns kind 'failed' wrapping the underlying error when stagePdf throws", async () => {
		const ocr = makeOcr({
			stagePdf: async () => { throw new Error("S3 PutObject denied"); },
		});

		const result = await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(result).toEqual({ kind: "failed", reason: "OCR pipeline failed: S3 PutObject denied" });
	});

	it("calls invokePageOcr exactly once per chunk before marking a failure (PAGE_OCR_MAX_ATTEMPTS=1)", async () => {
		const callsForFailingChunk: number[] = [];
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 3 }),
			invokePageOcr: async ({ pageIndices }) => {
				if (pageIndices[0] === 1) {
					callsForFailingChunk.push(pageIndices[0]);
					return { ok: false, error: new Error("Lambda timed out") };
				}
				return { ok: true, html: tesseractParagraph(`${pageIndices[0]}`) };
			},
			batchSize: 1,
		});

		const result = await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		// 2 successes out of 3 chunks = 67%, below the default 80% threshold.
		expect(result).toEqual({ kind: "failed", reason: "OCR succeeded for 2 of 3 chunks — below 80% threshold" });
		expect(callsForFailingChunk).toEqual([1]);
	});

	it("warns below the success threshold when all failed chunks exceed the Tesseract dimension limit", async () => {
		const warn = jest.fn();
		const error = jest.fn();
		const ocr = makeOcr({
			logger: { ...noopLogger, warn, error },
			extractPdfMetadata: stubMetadata({ numPages: 3 }),
			invokePageOcr: async ({ pageIndices }) => pageIndices[0] === 1
				? { ok: false, error: new OcrImageTooLarge({ width: 3508, height: 42875 }) }
				: { ok: true, html: tesseractParagraph("page") },
		});

		const result = await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(result).toEqual({ kind: "failed", reason: "OCR succeeded for 2 of 3 chunks — below 80% threshold (Tesseract image too large)" });
		expect(JSON.parse(warn.mock.calls[0][0])).toMatchObject({ level: "WARN", message: expect.stringContaining("failed pages=[1]") });
		expect(error).not.toHaveBeenCalled();
	});

	it("keeps a mixed dimension rejection and independent chunk failure at ERROR", async () => {
		const error = jest.fn();
		const ocr = makeOcr({
			logger: { ...noopLogger, error },
			extractPdfMetadata: stubMetadata({ numPages: 3 }),
			invokePageOcr: async ({ pageIndices }) => {
				if (pageIndices[0] === 0) return { ok: true, html: tesseractParagraph("page") };
				return { ok: false, error: pageIndices[0] === 1 ? new OcrImageTooLarge({ width: 3508, height: 42875 }) : new Error("Lambda timeout") };
			},
		});

		const result = await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(result).toEqual({ kind: "failed", reason: "OCR succeeded for 1 of 3 chunks — below 80% threshold" });
		expect(error).toHaveBeenCalledWith(expect.stringContaining("below threshold"));
	});

	it("keeps the whole-document failure at ERROR when no chunk could be read", async () => {
		const error = jest.fn();
		const ocr = makeOcr({
			logger: { ...noopLogger, error },
			invokePageOcr: async () => ({ ok: false, error: new OcrImageTooLarge({ width: 3508, height: 42875 }) }),
		});

		const result = await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(result).toEqual({ kind: "failed", reason: "OCR succeeded for 0 of 1 chunks — below 80% threshold" });
		expect(error).toHaveBeenCalledWith(expect.stringContaining("below threshold"));
	});

	it("keeps dispatching sibling chunks after one chunk fails", async () => {
		const seen: number[] = [];
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 5 }),
			invokePageOcr: async ({ pageIndices }) => {
				const pageIndex = pageIndices[0];
				seen.push(pageIndex);
				if (pageIndex === 1) return { ok: false, error: new Error("page 2 failed") };
				return { ok: true, html: tesseractParagraph(`${pageIndex}`) };
			},
			concurrency: 1,
			batchSize: 1,
		});

		await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(seen).toEqual([0, 1, 2, 3, 4]);
	});

	it("calls staged.cleanup() after a successful fan-out", async () => {
		let cleanupCalls = 0;
		const ocr = makeOcr({
			stagePdf: stubStagePdf({ onCleanup: () => { cleanupCalls += 1; } }),
		});

		await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(cleanupCalls).toBe(1);
	});

	it("calls staged.cleanup() even when every page invocation fails", async () => {
		let cleanupCalls = 0;
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 2 }),
			stagePdf: stubStagePdf({ onCleanup: () => { cleanupCalls += 1; } }),
			invokePageOcr: async () => ({ ok: false, error: new Error("invoke failure") }),
		});

		await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(cleanupCalls).toBe(1);
	});

	it("fires onProgress once per Tesseract chunk completion and once per cleanup chunk completion, plus the stage-change marker at zero", async () => {
		const progress: { partIndex: number; partCount: number; stage?: string }[] = [];
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 6 }),
			invokePageOcr: async ({ pageIndices }) => ({
				ok: true,
				html: pageIndices.map((i) => tesseractParagraph(`p${i}`)).join(""),
			}),
			batchSize: 2,
		});

		await ocr({
			buffer: Buffer.from("%PDF"),
			url: "https://example.com/x.pdf",
			scope: NO_SCOPE, chargeOcrPages: allowOcrPages,
			onProgress: (params) => { progress.push(params); },
		});

		// 6 pages / batchSize 2 = 3 chunks. Progress events emitted:
		//   - 3 Tesseract fires (one per chunk completion)
		//   - 1 cleanup stage-change marker (partIndex=0)
		//   - 3 cleanup fires (one per page completion)
		//   - 3 html-convert fires (one per page completion)
		// = 10 total. All three cleanup-side fires share the same
		// `comprehensive-cleaning` stage tag.
		expect(progress.length).toBe(10);
		expect(progress.filter((p) => p.stage === "comprehensive-extracting").length).toBe(3);
		expect(progress.filter((p) => p.stage === "comprehensive-cleaning").length).toBe(7);
		expect(progress.find((p) => p.stage === "comprehensive-cleaning" && p.partIndex === 0)).toBeDefined();
	});

	it("fires partIndex in chunk-completion order (out-of-order chunks still increment partIndex monotonically)", async () => {
		const progress: { partIndex: number; partCount: number; stage?: string }[] = [];
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 3 }),
			invokePageOcr: async ({ pageIndices }) => {
				const first = pageIndices[0];
				await new Promise((resolve) => setTimeout(resolve, (3 - first) * 5));
				return { ok: true, html: tesseractParagraph(`${first}`) };
			},
			batchSize: 1,
		});

		await ocr({
			buffer: Buffer.from("%PDF"),
			url: "https://example.com/x.pdf",
			scope: NO_SCOPE, chargeOcrPages: allowOcrPages,
			onProgress: (params) => { progress.push(params); },
		});

		const tesseractFires = progress.filter((p) => p.stage === "comprehensive-extracting");
		expect(tesseractFires.map((p) => p.partIndex)).toEqual([1, 2, 3]);
		expect(tesseractFires.every((p) => p.partCount === 3)).toBe(true);
	});

	it("treats a zero-page PDF as failed (no fragments to join)", async () => {
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 0 }),
		});

		const result = await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(result).toEqual({ kind: "failed", reason: "OCR returned no text across all batches" });
	});

	it("does not emit a retry warning under PAGE_OCR_MAX_ATTEMPTS=1 (no retries happen)", async () => {
		const warnings: string[] = [];
		const capturingLogger = Logger.from({
			info: () => {},
			error: () => {},
			warn: (msg) => { warnings.push(String(msg)); },
			debug: () => {},
		});
		const ocr = makeOcr({
			logger: capturingLogger,
			invokePageOcr: async () => ({ ok: false, error: new Error("nope") }),
		});

		await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(warnings.filter((w) => w.includes("retrying"))).toEqual([]);
	});

	it("accepts a partial result when the success ratio meets the threshold, with placeholders for failed pages", async () => {
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 10, title: "Mostly OCR-able" }),
			invokePageOcr: async ({ pageIndices }) => {
				if (pageIndices[0] === 7) return { ok: false, error: new Error("DeepInfra timed out") };
				return { ok: true, html: tesseractParagraph(`page-${pageIndices[0]}`) };
			},
			batchSize: 1,
		});

		const result = await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(result.kind).toBe("fetched");
		if (result.kind !== "fetched") return;
		expect(result.title).toBe("Mostly OCR-able");
		expect(result.html).toContain('<p class="ocr-tesseract">page-0</p>');
		expect(result.html).toContain('<p class="ocr-tesseract">page-6</p>');
		expect(result.html).toContain('<p class="ocr-failed">[Page 8: OCR unavailable]</p>');
		expect(result.html).toContain('<p class="ocr-tesseract">page-8</p>');
		expect(result.html).toContain('<p class="ocr-tesseract">page-9</p>');
	});

	it("rejects when the success ratio is below the threshold", async () => {
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 10 }),
			invokePageOcr: async ({ pageIndices }) => {
				if (pageIndices[0] < 3) return { ok: false, error: new Error("DeepInfra timed out") };
				return { ok: true, html: tesseractParagraph(`page-${pageIndices[0]}`) };
			},
			batchSize: 1,
		});

		const result = await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(result).toEqual({ kind: "failed", reason: "OCR succeeded for 7 of 10 chunks — below 80% threshold" });
	});

	it("renders one placeholder per page for a multi-page chunk when overall ratio passes the threshold", async () => {
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 10, title: "Multi-page chunks" }),
			invokePageOcr: async ({ pageIndices }) => {
				if (pageIndices.includes(4)) return { ok: false, error: new Error("DeepInfra timed out") };
				return { ok: true, html: pageIndices.map((i) => tesseractParagraph(`page-${i}`)).join("") };
			},
			batchSize: 2,
			partialSuccessThreshold: 0.5,
		});

		const result = await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(result.kind).toBe("fetched");
		if (result.kind !== "fetched") return;
		expect(result.html).toContain('<p class="ocr-failed">[Page 5: OCR unavailable]</p>');
		expect(result.html).toContain('<p class="ocr-failed">[Page 6: OCR unavailable]</p>');
		expect(result.html).toContain('<p class="ocr-tesseract">page-0</p>');
		expect(result.html).toContain('<p class="ocr-tesseract">page-9</p>');
	});

	it("logs the failed page list when accepting a partial result", async () => {
		const warnings: string[] = [];
		const capturingLogger = Logger.from({
			info: () => {},
			error: () => {},
			warn: (msg) => { warnings.push(String(msg)); },
			debug: () => {},
		});
		const ocr = makeOcr({
			logger: capturingLogger,
			extractPdfMetadata: stubMetadata({ numPages: 10 }),
			invokePageOcr: async ({ pageIndices }) => {
				if (pageIndices[0] === 3) return { ok: false, error: new Error("flaky page") };
				return { ok: true, html: tesseractParagraph(`page-${pageIndices[0]}`) };
			},
			batchSize: 1,
		});

		await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		const partialWarn = warnings.find((w) => w.includes("accepting partial result"));
		expect(partialWarn).toBeDefined();
		expect(partialWarn).toContain("9/10 chunks");
		expect(partialWarn).toContain("failed pages=[3]");
	});

	it("returns kind 'failed' when invokePageOcr throws an unexpected error rather than returning ok:false", async () => {
		const ocr = makeOcr({
			invokePageOcr: async () => { throw new Error("kaboom"); },
		});

		const result = await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(result).toEqual({ kind: "failed", reason: "OCR pipeline failed: kaboom" });
	});

	it("honours an overridden partialSuccessThreshold", async () => {
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 4, title: "Strict threshold" }),
			invokePageOcr: async ({ pageIndices }) => {
				if (pageIndices[0] === 0) return { ok: false, error: new Error("nope") };
				return { ok: true, html: tesseractParagraph(`page-${pageIndices[0]}`) };
			},
			batchSize: 1,
			partialSuccessThreshold: 1.0,
		});

		const result = await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(result).toEqual({ kind: "failed", reason: "OCR succeeded for 3 of 4 chunks — below 100% threshold" });
	});
});

describe("initOcrPdf — stage 1 LLM cleanup", () => {
	it("forwards each ok Tesseract chunk's extracted plain text to the cleanup Lambda", async () => {
		const cleanupCalls: Array<{ pageIndex: number; ocrText: string }> = [];
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 2 }),
			invokePageOcr: stubInvokePageOcr((i) => `page-${i} text`),
			invokePageLlmCleanup: async (input) => {
				cleanupCalls.push({ pageIndex: input.pageIndex, ocrText: input.ocrText });
				return { ok: true, cleanedText: input.ocrText, applied: false, providerFailed: false };
			},
		});

		await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(cleanupCalls.sort((a, b) => a.pageIndex - b.pageIndex)).toEqual([
			{ pageIndex: 0, ocrText: "page-0 text" },
			{ pageIndex: 1, ocrText: "page-1 text" },
		]);
	});

	it("uses the cleaned text in the final HTML when cleanup succeeds (applied=true)", async () => {
		const ocr = makeOcr({
			invokePageOcr: stubInvokePageOcr(() => "Vepository of records"),
			invokePageLlmCleanup: async ({ pageIndex }) => ({
				ok: true,
				cleanedText: "Repository of records",
				applied: true, providerFailed: false,
				pageIndex,
			}),
		});

		const result = await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(result.kind).toBe("fetched");
		if (result.kind !== "fetched") return;
		expect(result.html).toContain("Repository of records");
		expect(result.html).not.toContain("Vepository");
	});

	it("falls back to the Tesseract text when the cleanup Lambda invoke fails", async () => {
		const warnings: string[] = [];
		const capturingLogger = Logger.from({
			info: () => {},
			error: () => {},
			warn: (msg) => { warnings.push(String(msg)); },
			debug: () => {},
		});
		const ocr = makeOcr({
			logger: capturingLogger,
			invokePageOcr: stubInvokePageOcr(() => "original page text"),
			invokePageLlmCleanup: async () => ({ ok: false, error: new Error("DeepSeek 5xx") }),
		});

		const result = await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(result.kind).toBe("fetched");
		if (result.kind !== "fetched") return;
		expect(result.html).toContain("original page text");
		expect(warnings.some((w) => w.includes("cleanup invoke failed"))).toBe(true);
	});

	it("does NOT downgrade Tesseract partial-success accounting when cleanup fails on a successful chunk", async () => {
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 5 }),
			invokePageOcr: stubInvokePageOcr((i) => `tesseract-${i}`),
			// Every cleanup invocation fails — but Tesseract succeeded on all 5
			// pages, so the document still completes fetched (cleanup falls back
			// to the Tesseract text). If cleanup failures counted against the
			// 80% partial-success threshold, this would fail the entire crawl.
			invokePageLlmCleanup: async () => ({ ok: false, error: new Error("DeepSeek down") }),
			batchSize: 1,
			partialSuccessThreshold: 0.8,
		});

		const result = await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(result.kind).toBe("fetched");
		if (result.kind !== "fetched") return;
		// All 5 pages of Tesseract text survive in the final HTML.
		for (let i = 0; i < 5; i++) {
			expect(result.html).toContain(`tesseract-${i}`);
		}
	});

	it("caps cleanup-fanout concurrency to the configured cleanupConcurrency (lower than OCR's)", async () => {
		let inFlight = 0;
		let observedPeak = 0;
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 10 }),
			invokePageOcr: stubInvokePageOcr((i) => `t-${i}`),
			invokePageLlmCleanup: async ({ pageIndex, ocrText }) => {
				inFlight += 1;
				observedPeak = Math.max(observedPeak, inFlight);
				await new Promise((resolve) => setTimeout(resolve, 5));
				inFlight -= 1;
				return { ok: true, pageIndex, cleanedText: ocrText, applied: false, providerFailed: false };
			},
			cleanupConcurrency: 2,
			batchSize: 1,
		});

		await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(observedPeak).toBeLessThanOrEqual(2);
		expect(observedPeak).toBeGreaterThan(0);
	});
});

describe("initOcrPdf — stage 2 document diff review", () => {
	it("passes every successful page's original + cleaned text to the diff-review Lambda", async () => {
		const captured: Array<{ pageIndex: number; originalText: string; cleanedText: string }> = [];
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 2 }),
			invokePageOcr: stubInvokePageOcr((i) => `original-${i}`),
			invokePageLlmCleanup: async ({ pageIndex, ocrText }) => ({
				ok: true,
				pageIndex,
				cleanedText: ocrText.replace("original", "cleaned"),
				applied: true, providerFailed: false,
			}),
			invokeDocumentDiffReview: async ({ pages }) => {
				captured.push(...pages);
				return {
					ok: true,
					applied: true, providerFailed: false,
					pages: pages.map((p) => ({ pageIndex: p.pageIndex, finalText: p.cleanedText })),
				};
			},
		});

		await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(captured.sort((a, b) => a.pageIndex - b.pageIndex)).toEqual([
			{ pageIndex: 0, originalText: "original-0", cleanedText: "cleaned-0" },
			{ pageIndex: 1, originalText: "original-1", cleanedText: "cleaned-1" },
		]);
	});

	it("ships the diff-review final text per page in the assembled HTML", async () => {
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 2 }),
			invokePageOcr: stubInvokePageOcr((i) => `staged-${i}`),
			invokeDocumentDiffReview: async ({ pages }) => ({
				ok: true,
				applied: true, providerFailed: false,
				pages: pages.map((p) => ({ pageIndex: p.pageIndex, finalText: `final-${p.pageIndex}` })),
			}),
		});

		const result = await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(result.kind).toBe("fetched");
		if (result.kind !== "fetched") return;
		expect(result.html).toContain('<p class="ocr-tesseract">final-0</p>');
		expect(result.html).toContain('<p class="ocr-tesseract">final-1</p>');
	});

	it("falls back to stage-1 cleaned text when the diff-review Lambda invoke fails", async () => {
		const warnings: string[] = [];
		const capturingLogger = Logger.from({
			info: () => {},
			error: () => {},
			warn: (msg) => { warnings.push(String(msg)); },
			debug: () => {},
		});
		const ocr = makeOcr({
			logger: capturingLogger,
			invokePageOcr: stubInvokePageOcr(() => "tesseract page text"),
			invokePageLlmCleanup: async ({ pageIndex }) => ({
				ok: true,
				pageIndex,
				cleanedText: "cleaned-by-stage-1",
				applied: true, providerFailed: false,
			}),
			invokeDocumentDiffReview: async () => ({ ok: false, error: new Error("Lambda timed out") }),
		});

		const result = await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(result.kind).toBe("fetched");
		if (result.kind !== "fetched") return;
		expect(result.html).toContain("cleaned-by-stage-1");
		expect(warnings.some((w) => w.includes("diff-review invoke failed"))).toBe(true);
	});

	it("skips the diff-review invocation entirely when every Tesseract chunk failed (no pages to review)", async () => {
		let reviewCalls = 0;
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 5 }),
			invokePageOcr: async () => ({ ok: false, error: new Error("all failed") }),
			invokeDocumentDiffReview: async () => {
				reviewCalls += 1;
				return { ok: true, applied: false, providerFailed: false, pages: [] };
			},
			partialSuccessThreshold: 0.0,
		});

		await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(reviewCalls).toBe(0);
	});
});

describe("initOcrPdf — stage 3 semantic HTML conversion", () => {
	it("forwards Stage 2's per-page final text (not Stage 1's cleaned text) to the html-convert Lambda", async () => {
		const captured: Array<{ pageIndex: number; pageText: string }> = [];
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 2 }),
			invokePageOcr: stubInvokePageOcr((i) => `tesseract-${i}`),
			invokePageLlmCleanup: async ({ pageIndex, ocrText }) => ({
				ok: true,
				pageIndex,
				cleanedText: `cleaned-${pageIndex}-from-${ocrText}`,
				applied: true, providerFailed: false,
			}),
			invokeDocumentDiffReview: async ({ pages }) => ({
				ok: true,
				applied: true, providerFailed: false,
				pages: pages.map((p) => ({ pageIndex: p.pageIndex, finalText: `final-${p.pageIndex}` })),
			}),
			invokePageHtmlConvert: async ({ pageIndex, pageText }) => {
				captured.push({ pageIndex, pageText });
				return { ok: true, pageIndex, semanticHtml: `<p>${pageText}</p>`, applied: true, providerFailed: false };
			},
		});

		await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(captured.sort((a, b) => a.pageIndex - b.pageIndex)).toEqual([
			{ pageIndex: 0, pageText: "final-0" },
			{ pageIndex: 1, pageText: "final-1" },
		]);
	});

	it("ships the html-convert Lambda's semantic HTML in the assembled article body", async () => {
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 2 }),
			invokePageOcr: stubInvokePageOcr((i) => `page-${i}`),
			invokePageHtmlConvert: async ({ pageIndex }) => ({
				ok: true,
				pageIndex,
				semanticHtml: `<h2>Page ${pageIndex}</h2><p>Body of page ${pageIndex}.</p>`,
				applied: true, providerFailed: false,
			}),
		});

		const result = await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(result.kind).toBe("fetched");
		if (result.kind !== "fetched") return;
		expect(result.html).toContain("<h2>Page 0</h2>");
		expect(result.html).toContain("<p>Body of page 0.</p>");
		expect(result.html).toContain("<h2>Page 1</h2>");
	});

	it("falls back to <p class=\"ocr-tesseract\"> wrap of the Stage 2 final text when the html-convert invoke fails", async () => {
		const warnings: string[] = [];
		const capturingLogger = Logger.from({
			info: () => {},
			error: () => {},
			warn: (msg) => { warnings.push(String(msg)); },
			debug: () => {},
		});
		const ocr = makeOcr({
			logger: capturingLogger,
			extractPdfMetadata: stubMetadata({ numPages: 1 }),
			invokePageOcr: stubInvokePageOcr(() => "tesseract page text"),
			invokeDocumentDiffReview: async ({ pages }) => ({
				ok: true,
				applied: true, providerFailed: false,
				pages: pages.map((p) => ({ pageIndex: p.pageIndex, finalText: "post-stage-2 text" })),
			}),
			invokePageHtmlConvert: async () => ({ ok: false, error: new Error("Lambda timed out") }),
		});

		const result = await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(result.kind).toBe("fetched");
		if (result.kind !== "fetched") return;
		expect(result.html).toContain('<p class="ocr-tesseract">post-stage-2 text</p>');
		expect(warnings.some((w) => w.includes("html-convert invoke failed"))).toBe(true);
	});

	it("strips dangerous tags from the final body via the document-level sanitiser", async () => {
		// Each per-page Stage 3 Lambda sanitises its own output, but the
		// orchestrator runs the sanitiser one more time over the stitched
		// body so any cross-boundary surprise (or a buggy fallback path
		// emitting a literal `<script>` tag) gets caught.
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 1 }),
			invokePageOcr: stubInvokePageOcr(() => "page text"),
			invokePageHtmlConvert: async ({ pageIndex }) => ({
				ok: true,
				pageIndex,
				semanticHtml: '<h2>safe</h2><script>alert(1)</script>',
				applied: true, providerFailed: false,
			}),
		});

		const result = await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(result.kind).toBe("fetched");
		if (result.kind !== "fetched") return;
		expect(result.html).toContain("<h2>safe</h2>");
		expect(result.html).not.toContain("<script");
	});

	it("inserts <hr class=\"ocr-page-break\"> between adjacent chunk fragments (no leading or trailing rule)", async () => {
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 3 }),
			invokePageOcr: stubInvokePageOcr((i) => `page-${i}`),
			invokePageHtmlConvert: async ({ pageIndex }) => ({
				ok: true,
				pageIndex,
				semanticHtml: `<p>page-${pageIndex}</p>`,
				applied: true, providerFailed: false,
			}),
			batchSize: 1,
		});

		const result = await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(result.kind).toBe("fetched");
		if (result.kind !== "fetched") return;
		// 3 page fragments → 2 page-break rules between them, none before or
		// after the document body.
		const matches = result.html.match(/<hr class="ocr-page-break">/g) ?? [];
		expect(matches).toHaveLength(2);
		const firstFragment = result.html.indexOf("page-0");
		const firstBreak = result.html.indexOf('<hr class="ocr-page-break">');
		expect(firstBreak).toBeGreaterThan(firstFragment);
	});

	it("emits no page-break rule for a single-page document", async () => {
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 1 }),
			invokePageOcr: stubInvokePageOcr(() => "only page"),
			invokePageHtmlConvert: async ({ pageIndex }) => ({
				ok: true,
				pageIndex,
				semanticHtml: "<p>only page</p>",
				applied: true, providerFailed: false,
			}),
		});

		const result = await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(result.kind).toBe("fetched");
		if (result.kind !== "fetched") return;
		expect(result.html).not.toContain("ocr-page-break");
	});

	it("caps html-convert concurrency to the configured htmlConvertConcurrency", async () => {
		let inFlight = 0;
		let observedPeak = 0;
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 10 }),
			invokePageOcr: stubInvokePageOcr((i) => `t-${i}`),
			invokePageHtmlConvert: async ({ pageIndex }) => {
				inFlight += 1;
				observedPeak = Math.max(observedPeak, inFlight);
				await new Promise((resolve) => setTimeout(resolve, 5));
				inFlight -= 1;
				return { ok: true, pageIndex, semanticHtml: `<p>${pageIndex}</p>`, applied: true, providerFailed: false };
			},
			htmlConvertConcurrency: 2,
			batchSize: 1,
		});

		await ocr({ buffer: Buffer.from("%PDF"), url: "https://example.com/x.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(observedPeak).toBeLessThanOrEqual(2);
		expect(observedPeak).toBeGreaterThan(0);
	});
});

describe("initOcrPdf — reusing a reader's complete parse", () => {
	const fileHash = "cd".repeat(32);
	const accountScope = { kind: "account", userId: UserIdSchema.parse("reader-1"), fileHash } as const;
	const pdf = Buffer.from("%PDF-1.4");
	const url = "https://example.com/upload.pdf";

	function recordingKeep(): { keepParsedPdf: KeepParsedPdf; kept: Parameters<KeepParsedPdf>[0][] } {
		const kept: Parameters<KeepParsedPdf>[0][] = [];
		return { keepParsedPdf: async (parse) => { kept.push(parse); }, kept };
	}

	function capturingLogger(): { logger: Logger; messages: string[] } {
		const messages: string[] = [];
		const record = (msg: unknown) => { messages.push(String(msg)); };
		return { logger: Logger.from({ info: record, warn: record, error: record, debug: record }), messages };
	}

	it("returns the stored parse without reading the PDF again", async () => {
		const { logger, messages } = capturingLogger();
		const extractPdfMetadata = jest.fn(stubMetadata({ numPages: 1 }));
		const stagePdf = jest.fn(stubStagePdf());
		const findParsedPdf = jest.fn<ReturnType<FindParsedPdf>, Parameters<FindParsedPdf>>(async () => ({ html: "<p>stored</p>", title: "Stored" }));
		const ocr = makeOcr({ logger, extractPdfMetadata, stagePdf, findParsedPdf });

		const result = await ocr({ buffer: pdf, url, scope: accountScope, chargeOcrPages: allowOcrPages });

		expect(result).toEqual({ kind: "fetched", html: "<p>stored</p>", title: "Stored" });
		expect(findParsedPdf).toHaveBeenCalledWith({ userId: "reader-1", fileHash });
		expect(extractPdfMetadata).not.toHaveBeenCalled();
		expect(stagePdf).not.toHaveBeenCalled();
		const reused = messages.find((m) => m.includes("[ocr-pdf] reused stored parse"));
		expect(reused).toContain(`fileHash=${fileHash}`);
		expect(reused).not.toContain("reader-1");
	});

	it("retains a confident scan's uncertain layout marker when reusing a stored parse", async () => {
		const { keepParsedPdf, kept } = recordingKeep();
		const ocr = makeOcr({
			invokePageOcr: async () => ({
				ok: true, html: tesseractParagraph("column text"),
				recognition: { script: "Latin", confidence: 95, letters: 450, uncertainLayout: true },
			}),
			findParsedPdf: async () => kept[0],
			keepParsedPdf,
		});
		const input = { buffer: pdf, url, scope: accountScope, chargeOcrPages: allowOcrPages };
		const original = await ocr(input);
		expect(original).toMatchObject({
			kind: "fetched",
			html: expect.stringContaining('<section><p class="pdf-source pdf-layout">1</p><p class="ocr-tesseract">column text</p></section>'),
		});
		expect(await ocr(input)).toEqual(original);
		expect(kept).toHaveLength(1);
	});

	it("never looks up or keeps a parse for a crawled PDF", async () => {
		const findParsedPdf = jest.fn<ReturnType<FindParsedPdf>, Parameters<FindParsedPdf>>(async () => ({ html: "<p>stored</p>", title: "Stored" }));
		const { keepParsedPdf, kept } = recordingKeep();
		const ocr = makeOcr({ findParsedPdf, keepParsedPdf });

		const result = await ocr({ buffer: pdf, url, scope: NO_SCOPE, chargeOcrPages: allowOcrPages });

		expect(result.kind).toBe("fetched");
		expect(findParsedPdf).not.toHaveBeenCalled();
		expect(kept).toEqual([]);
	});

	it("keeps a complete parse once, under the reader and file", async () => {
		const { logger, messages } = capturingLogger();
		const { keepParsedPdf, kept } = recordingKeep();
		const ocr = makeOcr({ logger, keepParsedPdf, extractPdfMetadata: stubMetadata({ numPages: 1, title: "Complete" }) });

		const result = await ocr({ buffer: pdf, url, scope: accountScope, chargeOcrPages: allowOcrPages });

		expect(result.kind).toBe("fetched");
		if (result.kind !== "fetched") return;
		expect(kept).toEqual([{ userId: "reader-1", fileHash, html: result.html, title: "Complete" }]);
		const keptLine = messages.find((m) => m.includes("[ocr-pdf] kept parse"));
		expect(keptLine).toContain(`fileHash=${fileHash}`);
		expect(keptLine).not.toContain("reader-1");
	});

	it("does not keep a parse missing a page below the OCR threshold", async () => {
		const { logger, messages } = capturingLogger();
		const { keepParsedPdf, kept } = recordingKeep();
		const ocr = makeOcr({
			logger,
			keepParsedPdf,
			extractPdfMetadata: stubMetadata({ numPages: 5 }),
			invokePageOcr: async ({ pageIndices }) => pageIndices[0] === 2
				? { ok: false, error: new Error("tesseract failed") }
				: { ok: true, html: tesseractParagraph(`page-${pageIndices[0]}`) },
		});

		const result = await ocr({ buffer: pdf, url, scope: accountScope, chargeOcrPages: allowOcrPages });

		expect(result.kind).toBe("fetched");
		expect(kept).toEqual([]);
		expect(messages.find((m) => m.includes("[ocr-pdf] not kept: degraded"))).toContain("reasons=partial");
	});

	it.each([
		["cleanup", "cleanup-provider-failed", { invokePageLlmCleanup: (async ({ ocrText }) => ({ ok: true, cleanedText: ocrText, applied: false, providerFailed: true })) satisfies InvokePdfPageLlmCleanup }],
		["diff-review", "diff-review-provider-failed", { invokeDocumentDiffReview: (async ({ pages }) => ({ ok: true, pages: pages.map((p) => ({ pageIndex: p.pageIndex, finalText: p.cleanedText })), applied: false, providerFailed: true })) satisfies InvokePdfDocumentDiffReview }],
		["html-convert", "html-convert-provider-failed", { invokePageHtmlConvert: (async ({ pageText }) => ({ ok: true, semanticHtml: `<p>${pageText}</p>`, applied: false, providerFailed: true })) satisfies InvokePdfPageHtmlConvert }],
	])("does not keep a parse whose %s stage could not reach its provider", async (_stage, reason, override) => {
		const { logger, messages } = capturingLogger();
		const { keepParsedPdf, kept } = recordingKeep();
		const ocr = makeOcr({ logger, keepParsedPdf, ...override });

		const result = await ocr({ buffer: pdf, url, scope: accountScope, chargeOcrPages: allowOcrPages });

		expect(result.kind).toBe("fetched");
		expect(kept).toEqual([]);
		expect(messages.find((m) => m.includes("[ocr-pdf] not kept: degraded"))).toContain(`reasons=${reason}`);
	});

	it.each([
		["cleanup", "cleanup-invoke-failed", { invokePageLlmCleanup: (async () => ({ ok: false, error: new Error("invoke failed") })) satisfies InvokePdfPageLlmCleanup }],
		["diff-review", "diff-review-invoke-failed", { invokeDocumentDiffReview: (async () => ({ ok: false, error: new Error("invoke failed") })) satisfies InvokePdfDocumentDiffReview }],
		["html-convert", "html-convert-invoke-failed", { invokePageHtmlConvert: (async () => ({ ok: false, error: new Error("invoke failed") })) satisfies InvokePdfPageHtmlConvert }],
	])("does not keep a parse whose %s invoke failed", async (_stage, reason, override) => {
		const { logger, messages } = capturingLogger();
		const { keepParsedPdf, kept } = recordingKeep();
		const ocr = makeOcr({ logger, keepParsedPdf, ...override });

		const result = await ocr({ buffer: pdf, url, scope: accountScope, chargeOcrPages: allowOcrPages });

		expect(result.kind).toBe("fetched");
		expect(kept).toEqual([]);
		expect(messages.find((m) => m.includes("[ocr-pdf] not kept: degraded"))).toContain(`reasons=${reason}`);
	});

	it("runs the full pipeline when the lookup throws", async () => {
		const { logger, messages } = capturingLogger();
		const extractPdfMetadata = jest.fn(stubMetadata({ numPages: 1 }));
		const ocr = makeOcr({
			logger,
			extractPdfMetadata,
			findParsedPdf: async () => { throw new TypeError("storage offline"); },
		});

		const result = await ocr({ buffer: pdf, url, scope: accountScope, chargeOcrPages: allowOcrPages });

		expect(result.kind).toBe("fetched");
		expect(extractPdfMetadata).toHaveBeenCalledTimes(1);
		const failed = messages.find((m) => m.includes("[ocr-pdf] parse lookup failed"));
		expect(failed).toContain("error=TypeError");
		expect(failed).not.toContain("reader-1");
	});

	it("still returns the parse when keeping it throws", async () => {
		const { logger, messages } = capturingLogger();
		const ocr = makeOcr({
			logger,
			keepParsedPdf: async () => { throw new RangeError("storage offline"); },
		});

		const result = await ocr({ buffer: pdf, url, scope: accountScope, chargeOcrPages: allowOcrPages });

		expect(result.kind).toBe("fetched");
		const failed = messages.find((m) => m.includes("[ocr-pdf] keep failed"));
		expect(failed).toContain("error=RangeError");
		expect(failed).not.toContain("reader-1");
	});

	it("still applies the byte cap when no parse is stored", async () => {
		const ocr = makeOcr({ maxPdfBytes: 4 });

		const result = await ocr({ buffer: pdf, url, scope: accountScope, chargeOcrPages: allowOcrPages });

		expect(result).toEqual({ kind: "failed", reason: "unsupported-large-file" });
	});
});

describe("initOcrPdf — charging the reader's OCR page allowance", () => {
	const fileHash = "ef".repeat(32);
	const accountScope = { kind: "account", userId: UserIdSchema.parse("reader-2"), fileHash } as const;
	const pdf = Buffer.from("%PDF-1.4");
	const url = "https://example.com/allowance.pdf";
	const retryAt = new Date("2026-11-16T03:00:00.000Z");

	function recordingCharge(charge: Awaited<ReturnType<ChargeOcrPages>>): { chargeOcrPages: ChargeOcrPages; charged: number[] } {
		const charged: number[] = [];
		return {
			chargeOcrPages: async ({ pages }) => {
				charged.push(pages);
				return charge;
			},
			charged,
		};
	}

	it("charges the document's page count once before reading it", async () => {
		const { chargeOcrPages, charged } = recordingCharge({ allowed: true });
		const ocr = makeOcr({ extractPdfMetadata: stubMetadata({ numPages: 4 }) });

		const result = await ocr({ buffer: pdf, url, scope: accountScope, chargeOcrPages });

		expect(result.kind).toBe("fetched");
		expect(charged).toEqual([4]);
	});

	it("returns over-ocr-quota without staging or reading the PDF when the charge is refused", async () => {
		const messages: string[] = [];
		const record = (msg: unknown) => { messages.push(String(msg)); };
		const stagePdf = jest.fn(stubStagePdf());
		const invokePageOcr = jest.fn(stubInvokePageOcr(() => "never"));
		const { chargeOcrPages } = recordingCharge({ allowed: false, pagesLeft: 12, retryAt });
		const ocr = makeOcr({
			logger: Logger.from({ info: record, warn: record, error: record, debug: record }),
			extractPdfMetadata: stubMetadata({ numPages: 40 }),
			stagePdf,
			invokePageOcr,
		});

		const result = await ocr({ buffer: pdf, url, scope: accountScope, chargeOcrPages });

		expect(result).toEqual({ kind: "over-ocr-quota", pages: 40, pagesLeft: 12, retryAt });
		expect(stagePdf).not.toHaveBeenCalled();
		expect(invokePageOcr).not.toHaveBeenCalled();
		expect(messages).toContain(
			"[ocr-pdf] ocr_page_quota_refused pages=40 pagesLeft=12 retryAt=2026-11-16T03:00:00.000Z",
		);
	});

	it("does not charge a PDF over the byte cap", async () => {
		const { chargeOcrPages, charged } = recordingCharge({ allowed: true });
		const ocr = makeOcr({ maxPdfBytes: 4 });

		const result = await ocr({ buffer: pdf, url, scope: accountScope, chargeOcrPages });

		expect(result).toEqual({ kind: "failed", reason: "unsupported-large-file" });
		expect(charged).toEqual([]);
	});

	it("does not charge a PDF over the page cap", async () => {
		const { chargeOcrPages, charged } = recordingCharge({ allowed: true });
		const ocr = makeOcr({ extractPdfMetadata: stubMetadata({ numPages: 11 }), maxPages: 10 });

		const result = await ocr({ buffer: pdf, url, scope: accountScope, chargeOcrPages });

		expect(result).toEqual({ kind: "failed", reason: "11 pages exceeds the 10-page cap" });
		expect(charged).toEqual([]);
	});

	it("does not charge a PDF with no pages", async () => {
		const { chargeOcrPages, charged } = recordingCharge({ allowed: true });
		const ocr = makeOcr({ extractPdfMetadata: stubMetadata({ numPages: 0 }) });

		const result = await ocr({ buffer: pdf, url, scope: accountScope, chargeOcrPages });

		expect(result.kind).toBe("failed");
		expect(charged).toEqual([]);
	});

	it("does not charge a re-upload whose parse is stored", async () => {
		const { chargeOcrPages, charged } = recordingCharge({ allowed: true });
		const ocr = makeOcr({ findParsedPdf: async () => ({ html: "<p>stored</p>", title: "Stored" }) });

		const result = await ocr({ buffer: pdf, url, scope: accountScope, chargeOcrPages });

		expect(result).toEqual({ kind: "fetched", html: "<p>stored</p>", title: "Stored" });
		expect(charged).toEqual([]);
	});

	it("rethrows when the charge itself fails", async () => {
		const stagePdf = jest.fn(stubStagePdf());
		const ocr = makeOcr({ stagePdf });

		await expect(
			ocr({ buffer: pdf, url, scope: accountScope, chargeOcrPages: async () => { throw new Error("rate-limits table down"); } }),
		).rejects.toThrow("rate-limits table down");
		expect(stagePdf).not.toHaveBeenCalled();
	});
});

describe("positioned pages and OCR in the same file", () => {
	const layout: NativePageLayout = { fonts: [], headings: [], heights: [], indents: [] };
	const input = { buffer: Buffer.from("pdf"), url: "https://example.org/book.pdf", scope: NO_SCOPE, chargeOcrPages: allowOcrPages };
	it("keeps cells in their own section, sends only scans to the language model and preserves order", async () => {
		const cleanup = jest.fn(stubCleanupPassthrough);
		const review = jest.fn(stubDiffReviewPassthrough);
		const convert = jest.fn(stubHtmlConvertPassthrough);
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 2 }),
			invokePageOcr: async ({ pageIndices }) => pageIndices[0] === 0
				? { ok: true, positioned: true, layout, html: "<table><tbody><tr><td>Ā<br>0100</td></tr></tbody></table><script>unsafe()</script>" }
				: { ok: true, html: tesseractParagraph("scan") },
			invokePageLlmCleanup: cleanup, invokeDocumentDiffReview: review, invokePageHtmlConvert: convert,
		});
		const result = await ocr(input);
		expect(result.kind).toBe("fetched");
		if (result.kind !== "fetched") return;
		expect(result.html).toContain("<section><table>");
		expect(result.html).toContain('</section><hr class="ocr-page-break"><section>');
		expect(result.html).not.toContain("unsafe()");
		expect(cleanup.mock.calls.map(([p]) => p.pageIndex)).toEqual([1]);
		expect(review.mock.calls[0][0].pages.map((p) => p.pageIndex)).toEqual([1]);
		expect(convert.mock.calls.map(([p]) => p.pageIndex)).toEqual([1]);
	});

	it("makes zero model calls for an entirely positioned document", async () => {
		const fail = jest.fn();
		const result = await makeOcr({
			invokePageOcr: async () => ({ ok: true, html: "<p>Text layer</p>", positioned: true, layout }),
			invokePageLlmCleanup: fail, invokeDocumentDiffReview: fail, invokePageHtmlConvert: fail,
		})(input);
		expect(result).toMatchObject({ kind: "fetched", html: expect.stringContaining("Text layer") });
		expect(fail).not.toHaveBeenCalled();
	});

	it("restores document-wide indents before adding source images and leaves the scan between them intact", async () => {
		const result = await makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 4 }),
			invokePageOcr: async ({ pageIndices: [index] }) => index === 1
				? { ok: true, html: tesseractParagraph("scan") }
				: {
					ok: true,
					positioned: true,
					needsImage: index === 2,
					html: `<p>First paragraph on page ${index + 1}. A new paragraph starts here and contains several more sentences with a consistent return to the body margin.</p>`,
					layout: {
						...layout,
						fonts: [{ style: "serif", size: 10, characters: 138, numbers: [] }],
						heights: [[10, 22]],
						indents: [{ paragraph: 0, offset: 26, indent: 8, height: 10, returnShift: 0 }],
					},
				},
		})(input);
		expect(result.kind).toBe("fetched");
		if (result.kind !== "fetched") return;
		expect(result.html).toContain('<section><p>First paragraph on page 1.</p><p>A new paragraph');
		expect(result.html).toContain('<section><p class="ocr-tesseract">scan</p></section>');
		expect(result.html).toContain('<section><p class="pdf-source">3</p><p>First paragraph on page 3.</p><p>A new paragraph');
		expect(result.html).toContain('<section><p>First paragraph on page 4.</p><p>A new paragraph');
	});

	it("keeps the original OCR with its source page if the alternative script worker fails", async () => {
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 3 }),
			invokePageOcr: async ({ pageIndices, script }) => {
				if (script) return { ok: false, error: new Error("retry unavailable") };
				const bad = pageIndices[0] === 1;
				return { ok: true, html: tesseractParagraph(bad ? "original" : "трава"),
					recognition: { script: bad ? "Latin" : "Cyrillic", confidence: bad ? 17 : 84, letters: 400, uncertainLayout: bad } };
			},
		});
		const result = await ocr(input);
		expect(result).toMatchObject({ kind: "fetched", html: expect.stringContaining('<section><p class="pdf-source">2</p><p class="ocr-tesseract">original</p></section>') });
	});

	it.each([
		{ letters: 299, needsImage: false },
		{ letters: 400, needsImage: true },
	])("keeps just the original image marker for overlapping layout evidence %o", async ({ letters, needsImage }) => {
		const result = await makeOcr({
			invokePageOcr: async () => ({
				ok: true, html: tesseractParagraph("column text"), needsImage,
				recognition: { script: "Latin", confidence: 90, letters, uncertainLayout: true },
			}),
		})(input);
		expect(result).toMatchObject({
			kind: "fetched",
			html: expect.stringContaining('<section><p class="pdf-source">1</p><p class="ocr-tesseract">column text</p></section>'),
		});
	});

	it.each([true, false])("uses only the winning retry's layout (%s) before the single cleanup pass", async uncertainLayout => {
		const cleanup = jest.fn(stubCleanupPassthrough);
		const ocr = makeOcr({
			extractPdfMetadata: stubMetadata({ numPages: 3 }),
			invokePageOcr: async ({ pageIndices, script }) => {
				const bad = pageIndices[0] === 1 && !script;
				const text = pageIndices[0] === 1 ? "трава" : "лес";
				return {
					ok: true, html: tesseractParagraph(bad ? "wrong" : text),
					recognition: {
						script: bad ? "Latin" : "Cyrillic", confidence: bad ? 17 : 84,
						letters: 400, uncertainLayout: bad ? !uncertainLayout : uncertainLayout,
					},
				};
			},
			invokePageLlmCleanup: cleanup,
		});
		const result = await ocr(input);
		const marker = uncertainLayout ? '<p class="pdf-source pdf-layout">2</p>' : "";
		const text = tesseractParagraph("трава");
		expect(result).toMatchObject({
			kind: "fetched",
			html: expect.stringContaining(`<section>${marker}${text}</section>`),
		});
		expect(cleanup).toHaveBeenCalledTimes(3);
	});
});
