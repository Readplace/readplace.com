import { z } from "zod";

export const ReadingPlaceSchema = z.object({
	words: z.string().min(1).max(120),
	block: z.number().int().min(0),
	within: z.number().int().min(0).max(99),
	heading: z.string().min(1).optional(),
	part: z.number().int().min(1).optional(),
	parts: z.number().int().min(1).optional(),
});
export type ReadingPlace = z.infer<typeof ReadingPlaceSchema>;
