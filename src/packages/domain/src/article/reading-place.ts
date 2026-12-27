import { z } from "zod";

export const ReadingPlaceSchema = z.object({
	words: z.string().min(1).max(120),
	block: z.number().int().min(0),
	within: z.number().int().min(0).max(99),
});
export type ReadingPlace = z.infer<typeof ReadingPlaceSchema>;
