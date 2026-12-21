import { OCR_SCRIPT_PACKS } from "@packages/crawl-article";
import { z } from "zod";

export class OcrImageTooLarge extends Error {
	constructor(readonly dimensions: { width: number; height: number }) {
		super(`Tesseract image too large: (${dimensions.width}, ${dimensions.height})`);
		this.name = "OcrImageTooLarge";
	}
}

const NativePageLayoutSchema = z.object({
	heights: z.array(z.tuple([z.number(), z.number()])),
	fonts: z.array(z.object({
		style: z.string(),
		size: z.number(),
		characters: z.number(),
		numbers: z.array(z.string()),
	})),
	headings: z.array(z.object({
		paragraph: z.number().int().nonnegative(),
		pair: z.boolean(),
		style: z.string(),
		number: z.string().nullable(),
		title: z.boolean(),
		standalone: z.boolean(),
	})),
	indents: z.array(z.object({
		paragraph: z.number().int().nonnegative(),
		offset: z.number().int().nonnegative(),
		indent: z.number(),
		height: z.number(),
		returnShift: z.number().nullable(),
	})),
});

export type NativePageLayout = z.infer<typeof NativePageLayoutSchema>;

const RecognizedPageSchema = z.object({
	html: z.string(),
	needsImage: z.boolean().optional(),
	recognition: z.object({
		script: z.enum(OCR_SCRIPT_PACKS),
		confidence: z.number().min(0).max(100),
		letters: z.number().int().nonnegative(),
		uncertainLayout: z.boolean().default(false),
	}).optional(),
}).and(z.union([
	z.object({
		positioned: z.literal(true),
		layout: NativePageLayoutSchema.default({ heights: [], fonts: [], headings: [], indents: [] }),
	}),
	z.object({ positioned: z.undefined().optional() }),
]));

export type RecognizedPage = z.infer<typeof RecognizedPageSchema>;

export const PdfPageOcrOutputSchema = z.union([
	RecognizedPageSchema,
	z.object({ imageTooLarge: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }) }),
]);

export type PdfPageOcrOutput = z.infer<typeof PdfPageOcrOutputSchema>;
