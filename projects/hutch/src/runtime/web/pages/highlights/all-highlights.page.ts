import assert from "node:assert";
import type { Highlight } from "@packages/domain/article";
import { viewerFor } from "@packages/domain/article";
import { DEFAULT_READLIST_SLUG, type ReadlistSlug } from "@packages/domain/readlist";
import type { UserId } from "@packages/domain/user";
import type { FindArticleByUrl, ListUserSavesForUrls } from "@packages/provider-contracts/article-store";
import type { ReadCanonicalSnapshot } from "@packages/provider-contracts/canonical-snapshot";
import type { ListAllUserHighlights } from "@packages/provider-contracts/highlights";
import { sendComponent } from "@packages/web-shell";
import type { Request, Response, Router } from "express";
import express from "express";
import { z } from "zod";
import { Base } from "../../base.component";
import type { BuildBannerState } from "../../banner-state";
import { AllHighlightsPage } from "./all-highlights.component";
import { READLIST_PAGE_SIZE } from "../readlist/readlist-page-size";
import { allHighlightsPath, toAllHighlightsViewModel } from "./all-highlights.view-model";
import { type ArticleDetails, highlightRuns, newestFirst } from "./highlight-runs";

interface AllHighlightsDependencies {
	listAllUserHighlights: ListAllUserHighlights;
	listUserSavesForUrls: ListUserSavesForUrls;
	findArticleByUrl: FindArticleByUrl;
	readCanonicalSnapshot: ReadCanonicalSnapshot;
	buildBannerState: BuildBannerState;
}

const PageSchema = z.coerce.number().int().min(1).catch(1);

type SavedIn = { readlist?: ReadlistSlug };

const articleUrlOf = (highlightOf: string): string => `https://${highlightOf}`;

function highlightedArticles(highlights: readonly Highlight[]): string[] {
	return [...new Set(highlights.map((highlight) => highlight.highlightOf))];
}

export function initAllHighlightsRoutes(deps: AllHighlightsDependencies): Router {
	const router = express.Router();

	async function savesOf(input: { userId: UserId; highlights: readonly Highlight[] }): Promise<Map<string, SavedIn>> {
		const { userId } = input;
		const saves = new Map<string, SavedIn>();
		const articles = highlightedArticles(input.highlights);
		const inDefault = await deps.listUserSavesForUrls({
			userId,
			urls: articles.map(articleUrlOf),
			readlists: [DEFAULT_READLIST_SLUG],
		});
		const elsewhere: string[] = [];
		for (const article of articles) {
			if (inDefault.get(articleUrlOf(article))?.length) saves.set(article, {});
			else elsewhere.push(article);
		}
		if (elsewhere.length === 0) return saves;
		const inNamed = await deps.listUserSavesForUrls({ userId, urls: elsewhere.map(articleUrlOf) });
		for (const article of elsewhere) {
			const save = inNamed.get(articleUrlOf(article))?.[0];
			if (save !== undefined) saves.set(article, { readlist: save.readlist });
		}
		return saves;
	}

	async function detailsOf(input: {
		userId: UserId;
		highlights: readonly Highlight[];
		saves: ReadonlyMap<string, SavedIn>;
	}): Promise<Map<string, ArticleDetails>> {
		const details = new Map<string, ArticleDetails>();
		await Promise.all(
			highlightedArticles(input.highlights).map(async (highlightOf) => {
				const url = articleUrlOf(highlightOf);
				const [found, snapshot] = await Promise.all([
					deps.findArticleByUrl(url, viewerFor(input.userId)),
					deps.readCanonicalSnapshot(url),
				]);
				if (found === null) return;
				details.set(highlightOf, {
					article: {
						id: found.id,
						title: found.metadata.title,
						site: found.metadata.siteName,
						wordCount: found.metadata.wordCount,
						readlist: input.saves.get(highlightOf)?.readlist,
					},
					contentHash: snapshot?.canonicalContentHash,
				});
			}),
		);
		return details;
	}

	router.get("/", async (req: Request, res: Response) => {
		const { userId } = req;
		assert(userId, "userId required - route must be protected by requireAuth");
		const all = await deps.listAllUserHighlights(userId);
		const saves = await savesOf({ userId, highlights: all });
		const highlights = newestFirst(all.filter((highlight) => saves.has(highlight.highlightOf)));
		res.set("Cache-Control", "private, no-cache");
		res.vary("Cookie");
		const total = highlights.length;
		const totalPages = Math.max(1, Math.ceil(total / READLIST_PAGE_SIZE));
		const page = PageSchema.parse(req.query.page);
		if (page > totalPages) {
			res.redirect(303, allHighlightsPath(totalPages));
			return;
		}
		const listed = highlights.slice((page - 1) * READLIST_PAGE_SIZE, page * READLIST_PAGE_SIZE);
		const articles = await detailsOf({ userId, highlights: listed, saves });
		sendComponent(
			req,
			res,
			Base(
				AllHighlightsPage(
					toAllHighlightsViewModel({
						runs: highlightRuns({ highlights: listed, articles }),
						total,
						page,
						totalPages,
					}),
				),
				await deps.buildBannerState(req),
			),
		);
	});

	return router;
}
