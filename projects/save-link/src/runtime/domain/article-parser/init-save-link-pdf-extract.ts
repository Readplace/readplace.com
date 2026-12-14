import type { ExtractPdf, ExtractPdfMetadata, SavePdfImage } from "@packages/crawl-article";
import type { Logger } from "@packages/logger";
import { initOcrPdf } from "./ocr-pdf";
import type { InvokePdfPageOcr, StagePdfToS3 } from "./pdf-page-ocr-invoker.types";
import type { InvokePdfPageLlmCleanup } from "./pdf-page-llm-cleanup-invoker.types";
import type { InvokePdfDocumentDiffReview } from "./pdf-document-diff-review-invoker.types";
import type { InvokePdfPageHtmlConvert } from "./pdf-page-html-convert-invoker.types";
import type { FindParsedPdf, KeepParsedPdf } from "./parsed-pdf.types";

export function initSaveLinkPdfExtract(deps: {
	renderPageImages: (input: { buffer: Buffer; html: string; savePdfImage?: SavePdfImage; logger: Logger }) => Promise<string>;
	extractPdfMetadata: ExtractPdfMetadata;
	stagePdf: StagePdfToS3;
	invokePageOcr: InvokePdfPageOcr;
	invokePageLlmCleanup: InvokePdfPageLlmCleanup;
	invokeDocumentDiffReview: InvokePdfDocumentDiffReview;
	invokePageHtmlConvert: InvokePdfPageHtmlConvert;
	findParsedPdf: FindParsedPdf;
	keepParsedPdf: KeepParsedPdf;
	logger: Logger;
}): ExtractPdf {
	const extract = initOcrPdf({
		extractPdfMetadata: deps.extractPdfMetadata,
		stagePdf: deps.stagePdf,
		invokePageOcr: deps.invokePageOcr,
		invokePageLlmCleanup: deps.invokePageLlmCleanup,
		invokeDocumentDiffReview: deps.invokeDocumentDiffReview,
		invokePageHtmlConvert: deps.invokePageHtmlConvert,
		findParsedPdf: deps.findParsedPdf,
		keepParsedPdf: deps.keepParsedPdf,
		logger: deps.logger,
	});
	return async input => {
		const result = await extract(input);
		if (result.kind !== "fetched") return result;
		const html = await deps.renderPageImages({
			buffer: input.buffer, html: result.html, savePdfImage: input.savePdfImage, logger: deps.logger,
		});
		return { ...result, html };
	};
}
