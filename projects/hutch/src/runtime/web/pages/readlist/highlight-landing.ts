import type { HighlightId, SavedArticle } from "@packages/domain/article";
import { viewerFor } from "@packages/domain/article";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import type { Request, Response } from "express";
import {
	type HighlightFormScope,
	highlightScopeInSection,
} from "../../shared/article-body/highlights/highlight-note-dialog.component";
import { asksForWholeBook, mayReadInSections, opensOnSmallSection } from "./book-section-rule";
import { highlightFormScopeFor } from "./reader-highlight-options";
import { readingSectionOf } from "./reading-section";
import type { ReadlistDependencies } from "./readlist-dependencies.types";

export interface HighlightLanding {
	scope: HighlightFormScope;
	reload: boolean;
}

export type HighlightLandingFor = (
	req: Request,
	input: { article: SavedArticle; highlightId: HighlightId },
) => Promise<HighlightLanding>;

export function leavesWholeCopy({ req, article }: { req: Request; article: SavedArticle }): boolean {
	return req.get("HX-Request") === "true" && asksForWholeBook(req) && mayReadInSections({ req, wordCount: article.metadata.wordCount });
}

export function initHighlightLanding(
	deps: Pick<ReadlistDependencies, "listArticleHighlights" | "readBookSection">,
): HighlightLandingFor {
	return async (req, { article, highlightId }) => {
		const scope = highlightFormScopeFor(req, article.id.value);
		const reading = readingSectionOf(req);
		if (reading !== undefined) return { scope: highlightScopeInSection({ scope, section: reading }), reload: false };
		if (!leavesWholeCopy({ req, article })) return { scope, reload: false };
		const [rows, opening] = await Promise.all([
			deps.listArticleHighlights({ userId: article.userId, url: ArticleResourceUniqueId.parse(article.url).value }),
			deps.readBookSection({ url: article.url, requested: 1, place: undefined, viewer: viewerFor(article.userId) }),
		]);
		const text = opening?.book.text;
		if (text === undefined || !opensOnSmallSection(text)) return { scope, reload: false };
		const starts = rows.filter((row) => row.highlightId === highlightId).map(({ start }) => start);
		const section = Math.max(1, text.ranges.filter((range) => starts.some((start) => range.start <= start)).length);
		return { scope: highlightScopeInSection({ scope, section }), reload: true };
	};
}

export function answerHighlightLanding(res: Response, landing: { location: string; reload: boolean }): void {
	if (landing.reload) {
		res.status(200).set("HX-Redirect", landing.location).type("html").send("");
		return;
	}
	res.redirect(303, landing.location);
}
