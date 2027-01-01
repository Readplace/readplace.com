import assert from "node:assert";
import {
	type ReaderArticleHashId,
	ReaderArticleHashIdSchema,
	ReadingPlaceSchema,
	type SavedArticle,
} from "@packages/domain/article";
import type { Request, Response, Router } from "express";
import express from "express";
import { z } from "zod";
import type { ReadlistDependencies } from "./readlist-dependencies.types";

const WholeNumber = z.string().regex(/^\d+$/).transform(Number);

const PlaceBodySchema = z
	.record(z.string(), z.unknown())
	.transform((body) => Object.fromEntries(Object.entries(body).filter(([, value]) => value !== "")))
	.pipe(
		z.object({
			words: z.string(),
			block: WholeNumber,
			within: WholeNumber,
			heading: z.string().optional(),
			part: WholeNumber.optional(),
			parts: WholeNumber.optional(),
		}),
	)
	.pipe(ReadingPlaceSchema);

const EmptyPlaceBodySchema = z.object({ words: z.literal("") });

export function initReadingPlaceRoutes(
	deps: Pick<ReadlistDependencies, "saveReadingPlace" | "deleteReadingPlace">,
	reader: { findOwnedArticle: (req: Request, id: ReaderArticleHashId) => Promise<SavedArticle | null> },
): Router {
	const router = express.Router();

	router.post("/:id/place", async (req: Request<{ id: string }>, res: Response) => {
		assert(req.userId, "userId required - route must be protected by requireAuth");
		const userId = req.userId;
		const id = ReaderArticleHashIdSchema.safeParse(req.params.id);
		const article = id.success ? await reader.findOwnedArticle(req, id.data) : null;
		if (!article) {
			res.status(404).type("html").send("");
			return;
		}
		if (EmptyPlaceBodySchema.safeParse(req.body).success) {
			await deps.deleteReadingPlace({ userId, url: article.url });
		} else {
			const place = PlaceBodySchema.safeParse(req.body);
			if (place.success) await deps.saveReadingPlace({ userId, url: article.url, place: place.data });
		}
		res.status(204).end();
	});

	return router;
}
