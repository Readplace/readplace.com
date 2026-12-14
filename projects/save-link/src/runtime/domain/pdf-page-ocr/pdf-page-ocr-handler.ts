import { z } from "zod";
import { OCR_SCRIPT_PACKS, type RenderPdfPageToPng } from "@packages/crawl-article";
import type { Logger } from "@packages/logger";
import type {
	DownloadStagedPdf,
	ReadPositionedPage,
	RecognizePage,
	RunPageOcr,
} from "./pdf-page-ocr-handler.types";
import { OcrImageTooLarge, type PdfPageOcrOutput } from "./pdf-page-ocr-output";

const InputSchema = z.object({
	pdfS3Key: z.string().min(1),
	pageIndices: z.array(z.number().int().min(0)).min(1),
	layout: z.boolean().optional(),
	script: z.enum(OCR_SCRIPT_PACKS).optional(),
	dpi: z.number().int().min(72).max(600),
});

export function initPdfPageOcrHandler(deps: {
	downloadStagedPdf: DownloadStagedPdf;
	renderPdfPageToPng: RenderPdfPageToPng;
	runPageOcr: RunPageOcr;
	readPositionedPage: ReadPositionedPage;
	recognizePage: RecognizePage;
	logger: Logger;
}): (rawInput: unknown) => Promise<PdfPageOcrOutput> {
	const { downloadStagedPdf, renderPdfPageToPng, runPageOcr, logger } = deps;

	return async (rawInput) => {
		const input = InputSchema.parse(rawInput);
		const t0 = Date.now();
		const indicesLabel = input.pageIndices.join(",");
		logger.info(`[pdf-page-ocr] start key=${input.pdfS3Key} pages=[${indicesLabel}] dpi=${input.dpi}`);

		const pdfBuffer = await downloadStagedPdf({ key: input.pdfS3Key });
		logger.info(`[pdf-page-ocr] downloaded pdf bytes=${pdfBuffer.length} dt=${Date.now() - t0}ms`);

		const singlePage = input.layout && input.pageIndices.length === 1;
		if (singlePage && !input.script) {
			try {
				const page = await deps.readPositionedPage({ buffer: pdfBuffer, pageIndex: input.pageIndices[0] });
				if (page) return { ...page, positioned: true };
			} catch {
				logger.warn(`[pdf-page-ocr] text extraction failed on page ${indicesLabel}, using OCR`);
			}
		}

		const pngBuffers: Buffer[] = [];
		for (const pageIndex of input.pageIndices) {
			const tRender = Date.now();
			const pngBuffer = await renderPdfPageToPng({
				buffer: pdfBuffer,
				pageIndex,
				dpi: input.dpi,
			});
			logger.info(`[pdf-page-ocr] rasterised page=${pageIndex} bytes=${pngBuffer.length} dt=${Date.now() - tRender}ms`);
			pngBuffers.push(pngBuffer);
		}

		const tOcr = Date.now();
		let html: string;
		try {
			if (singlePage) {
				const { html: text, ...recognition } = await deps.recognizePage({ pngBuffer: pngBuffers[0], script: input.script });
				return { html: text, recognition };
			}
			html = await runPageOcr({ images: pngBuffers.map((pngBuffer) => ({ pngBuffer })) });
		} catch (error) {
			if (!(error instanceof OcrImageTooLarge)) throw error;
			const { width, height } = error.dimensions;
			logger.warn(JSON.stringify({ level: "WARN", message: "[pdf-page-ocr] Tesseract image too large", pageIndices: input.pageIndices, width, height }));
			return { imageTooLarge: { width, height } };
		}
		logger.info(`[pdf-page-ocr] ocr done pages=${input.pageIndices.length} chars=${html.length} dt=${Date.now() - tOcr}ms total=${Date.now() - t0}ms`);
		return { html };
	};
}
