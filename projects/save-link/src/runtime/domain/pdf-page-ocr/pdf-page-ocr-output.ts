import { OCR_SCRIPT_PACKS } from "@packages/crawl-article";
import { z } from "zod";

export class OcrImageTooLarge extends Error {
	constructor(readonly dimensions: { width: number; height: number }) {
		super(`Tesseract image too large: (${dimensions.width}, ${dimensions.height})`);
		this.name = "OcrImageTooLarge";
	}
}

const RecognizedPageSchema = z.object({
	html: z.string(),
	positioned: z.literal(true).optional(),
	needsImage: z.boolean().optional(),
	recognition: z.object({
		script: z.enum(OCR_SCRIPT_PACKS),
		confidence: z.number().min(0).max(100),
		letters: z.number().int().nonnegative(),
	}).optional(),
});

export type RecognizedPage = z.infer<typeof RecognizedPageSchema>;

export const PdfPageOcrOutputSchema = z.union([
	RecognizedPageSchema,
	z.object({ imageTooLarge: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }) }),
]);

export type PdfPageOcrOutput = z.infer<typeof PdfPageOcrOutputSchema>;
