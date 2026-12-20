import { noopLogger } from "@packages/logger";
import type { RenderPdfPageToPng } from "@packages/crawl-article";
import type { DownloadStagedPdf, RunPageOcr } from "./pdf-page-ocr-handler.types";
import { OcrImageTooLarge, PdfPageOcrOutputSchema } from "./pdf-page-ocr-output";
import { initPdfPageOcrHandler } from "./pdf-page-ocr-handler";

const layoutProviders = { recognizePage: jest.fn(), readPositionedPage: jest.fn() };
const stubDownload = (pdfBuffer: Buffer): DownloadStagedPdf => async () => pdfBuffer;
const stubRender = (png: Buffer): RenderPdfPageToPng => async () => png;
const stubOcr = (html: string): RunPageOcr => async () => html;

describe("initPdfPageOcrHandler", () => {
	it("downloads the staged PDF, rasterises each requested page, OCRs the batch, and returns HTML", async () => {
		const renderedPages: number[] = [];
		const renderedDpis: number[] = [];
		let downloadKey: string | undefined;
		let ocrImageCount = 0;
		const handler = initPdfPageOcrHandler({
			...layoutProviders,
			downloadStagedPdf: async ({ key }) => {
				downloadKey = key;
				return Buffer.from("%PDF-1.4");
			},
			renderPdfPageToPng: async ({ pageIndex, dpi }) => {
				renderedPages.push(pageIndex);
				renderedDpis.push(dpi);
				return Buffer.from([0x89, 0x50, 0x4e, 0x47, pageIndex]);
			},
			runPageOcr: async ({ images }) => {
				ocrImageCount = images.length;
				return "<p>hello</p>";
			},
			logger: noopLogger,
		});

		const result = await handler({
			pdfS3Key: "pdf-rasterise-staging/abc/source.pdf",
			pageIndices: [7, 8, 9],
			dpi: 150,
		});

		expect(result).toEqual({ html: "<p>hello</p>" });
		expect(downloadKey).toBe("pdf-rasterise-staging/abc/source.pdf");
		expect(renderedPages).toEqual([7, 8, 9]);
		expect(renderedDpis).toEqual([150, 150, 150]);
		expect(ocrImageCount).toBe(3);
	});

	it("rejects malformed payloads via Zod (missing pdfS3Key)", async () => {
		const handler = initPdfPageOcrHandler({
			...layoutProviders,
			downloadStagedPdf: stubDownload(Buffer.alloc(0)),
			renderPdfPageToPng: stubRender(Buffer.alloc(0)),
			runPageOcr: stubOcr("x"),
			logger: noopLogger,
		});

		await expect(handler({ pageIndices: [0], dpi: 150 })).rejects.toThrow();
	});

	it("rejects malformed payloads via Zod (empty pageIndices)", async () => {
		const handler = initPdfPageOcrHandler({
			...layoutProviders,
			downloadStagedPdf: stubDownload(Buffer.alloc(0)),
			renderPdfPageToPng: stubRender(Buffer.alloc(0)),
			runPageOcr: stubOcr("x"),
			logger: noopLogger,
		});

		await expect(handler({ pdfS3Key: "x", pageIndices: [], dpi: 150 })).rejects.toThrow();
	});

	it("rejects malformed payloads via Zod (negative pageIndex in pageIndices)", async () => {
		const handler = initPdfPageOcrHandler({
			...layoutProviders,
			downloadStagedPdf: stubDownload(Buffer.alloc(0)),
			renderPdfPageToPng: stubRender(Buffer.alloc(0)),
			runPageOcr: stubOcr("x"),
			logger: noopLogger,
		});

		await expect(handler({ pdfS3Key: "x", pageIndices: [-1], dpi: 150 })).rejects.toThrow();
	});

	it("rejects malformed payloads via Zod (out-of-range dpi)", async () => {
		const handler = initPdfPageOcrHandler({
			...layoutProviders,
			downloadStagedPdf: stubDownload(Buffer.alloc(0)),
			renderPdfPageToPng: stubRender(Buffer.alloc(0)),
			runPageOcr: stubOcr("x"),
			logger: noopLogger,
		});

		await expect(handler({ pdfS3Key: "x", pageIndices: [0], dpi: 50 })).rejects.toThrow();
		await expect(handler({ pdfS3Key: "x", pageIndices: [0], dpi: 9000 })).rejects.toThrow();
	});

	it("propagates errors from the S3 download", async () => {
		const handler = initPdfPageOcrHandler({
			...layoutProviders,
			downloadStagedPdf: async () => { throw new Error("AccessDenied"); },
			renderPdfPageToPng: stubRender(Buffer.alloc(0)),
			runPageOcr: stubOcr("x"),
			logger: noopLogger,
		});

		await expect(handler({ pdfS3Key: "x", pageIndices: [0], dpi: 150 })).rejects.toThrow("AccessDenied");
	});

	it("propagates errors from the rasterizer", async () => {
		const handler = initPdfPageOcrHandler({
			...layoutProviders,
			downloadStagedPdf: stubDownload(Buffer.from("%PDF")),
			renderPdfPageToPng: async () => { throw new Error("pdftoppm failed"); },
			runPageOcr: stubOcr("x"),
			logger: noopLogger,
		});

		await expect(handler({ pdfS3Key: "x", pageIndices: [0], dpi: 150 })).rejects.toThrow("pdftoppm failed");
	});

	it("returns a dimension rejection to the orchestrator and warns without failing the Lambda invocation", async () => {
		const dimensions = { width: 3508, height: 42875 };
		const warn = jest.fn();
		const handler = initPdfPageOcrHandler({
			...layoutProviders,
			downloadStagedPdf: stubDownload(Buffer.from("%PDF")),
			renderPdfPageToPng: stubRender(Buffer.alloc(1)),
			runPageOcr: async () => { throw new OcrImageTooLarge(dimensions); },
			logger: { ...noopLogger, warn },
		});

		const output = await handler({ pdfS3Key: "x", pageIndices: [0], dpi: 150 });

		expect(PdfPageOcrOutputSchema.parse(output)).toEqual({ imageTooLarge: dimensions });
		expect(JSON.parse(warn.mock.calls[0][0])).toEqual({
			level: "WARN", message: "[pdf-page-ocr] Tesseract image too large", pageIndices: [0], ...dimensions,
		});
	});

	it("propagates errors from the OCR engine", async () => {
		const handler = initPdfPageOcrHandler({
			...layoutProviders,
			downloadStagedPdf: stubDownload(Buffer.from("%PDF")),
			renderPdfPageToPng: stubRender(Buffer.from([0x89, 0x50, 0x4e, 0x47])),
			runPageOcr: async () => { throw new Error("tesseract exited 1"); },
			logger: noopLogger,
		});

		await expect(handler({ pdfS3Key: "x", pageIndices: [0], dpi: 150 })).rejects.toThrow("tesseract exited 1");
	});
});

describe("page layout extraction", () => {
	const input = { pdfS3Key: "staged", pageIndices: [2], dpi: 300, layout: true };
	const layout = { heights: [], fonts: [], headings: [], indents: [] };
	const native = { layout, html: "<table><tr><td>Ā</td></tr></table>", needsImage: true };
	const measured = { html: "<p>word</p>", confidence: 44, letters: 4, script: "Latin" as const, uncertainLayout: true };
	const defaults = {
		logger: noopLogger,
		downloadStagedPdf: stubDownload(Buffer.from("pdf")),
		renderPdfPageToPng: stubRender(Buffer.from("png")),
		runPageOcr: stubOcr("legacy"),
		readPositionedPage: async () => native,
		recognizePage: async () => measured,
	};
	it("passes the table through without rasterising or running OCR", async () => {
		const render = jest.fn();
		const handler = initPdfPageOcrHandler({ ...defaults, renderPdfPageToPng: render });
		const message = JSON.stringify(await handler(input));
		expect(PdfPageOcrOutputSchema.parse(JSON.parse(message))).toEqual({ ...native, positioned: true });
		expect(render).not.toHaveBeenCalled();
	});

	it("returns the recognition evidence when there is no usable text layer", async () => {
		const handler = initPdfPageOcrHandler({ ...defaults, readPositionedPage: async () => undefined });
		const result = await handler(input);
		expect(PdfPageOcrOutputSchema.parse(result)).toEqual({
			html: measured.html, recognition: { confidence: 44, letters: 4, script: "Latin", uncertainLayout: true },
		});
	});

	it("keeps the positioned text from a worker that predates layout evidence", () => {
		const page = { html: native.html, positioned: true, needsImage: true };
		expect(PdfPageOcrOutputSchema.parse(page)).toEqual({ ...page, layout });
	});

	it("keeps the original scan policy when a worker sends only confidence and letter counts", () => {
		const recognition = { confidence: 75, letters: 310, script: "Latin" };
		const html = measured.html;
		expect(PdfPageOcrOutputSchema.parse({ html, recognition })).toEqual({
			html, recognition: { ...recognition, uncertainLayout: false },
		});
	});

	it("still recognises pages if positioned extraction fails", async () => {
		const handler = initPdfPageOcrHandler({ ...defaults, readPositionedPage: async () => { throw new Error("bad encoding"); } });
		expect(await handler(input)).toMatchObject({ html: measured.html });
	});

	it("forces the requested installed script on the second pass", async () => {
		const recognizePage = jest.fn(defaults.recognizePage);
		const handler = initPdfPageOcrHandler({ ...defaults, recognizePage });
		await handler({ ...input, script: "Cyrillic" });
		expect(recognizePage).toHaveBeenCalledWith({ pngBuffer: Buffer.from("png"), script: "Cyrillic" });
		await expect(handler({ ...input, script: "../foo" })).rejects.toThrow();
	});

	it("keeps the original batch contract during a rolling deploy", async () => {
		expect(await initPdfPageOcrHandler(defaults)({ ...input, pageIndices: [0, 1] })).toEqual({ html: "legacy" });
	});
});
