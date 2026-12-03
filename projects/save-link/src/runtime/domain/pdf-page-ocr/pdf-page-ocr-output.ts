import { z } from "zod";

export class OcrImageTooLarge extends Error {
	constructor(readonly dimensions: { width: number; height: number }) {
		super(`Tesseract image too large: (${dimensions.width}, ${dimensions.height})`);
		this.name = "OcrImageTooLarge";
	}
}

export const PdfPageOcrOutputSchema = z.union([
	z.object({ html: z.string() }),
	z.object({ imageTooLarge: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }) }),
]);

export type PdfPageOcrOutput = z.infer<typeof PdfPageOcrOutputSchema>;
