import { z } from "zod";

export const TEXT_SIZES = ["small", "default", "large", "extra-large", "largest"] as const;

export const TextSizeSchema = z.enum(TEXT_SIZES);

export type TextSize = z.infer<typeof TextSizeSchema>;
