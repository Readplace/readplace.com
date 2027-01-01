import { isNativeSurface, surfaceQuery, surfaceOf } from "@packages/web-shell";
import type { Highlight, SavedBookmark } from "@packages/domain/article";
import type { ReadCanonicalSnapshot } from "@packages/provider-contracts/canonical-snapshot";
import type { Request } from "express";
import { isAccountLocked } from "../../middleware/require-not-locked.middleware";
import type { HighlightFormScope } from "../../shared/article-body/highlights/highlight-note-dialog.component";
import { type ReaderSectionRequest, requestedReaderSection } from "../../shared/article-body/reader-slot/section-pages";
import { type LinkParams, parseReadlistUrl, READLIST_PATH, readlistReturnQuery } from "./readlist.url";

export interface ReaderHighlightOptions {
	rows: readonly Highlight[];
	canonicalContentHash: string | undefined;
	scope: HighlightFormScope | undefined;
	copiedUrl: string;
}

export type ReaderHighlightOptionsFor = (
	req: Request,
	input: {
		article: { id: { value: string }; url: string; bookmark?: SavedBookmark };
		rows: readonly Highlight[];
		section?: ReaderSectionRequest;
	},
) => Promise<ReaderHighlightOptions>;

export function highlightFormScopeFor(
	req: Request,
	articleId: string,
	section: ReaderSectionRequest = requestedReaderSection(req.query.section),
): HighlightFormScope {
	const readlist: LinkParams = [
		...new URLSearchParams(readlistReturnQuery(parseReadlistUrl(req.query)).slice(1)),
		...(section === undefined ? [] : [["section", String(section)] as const]),
	];
	return {
		articleId,
		readlist,
		surface: [...new URLSearchParams(surfaceQuery(surfaceOf(req)))],
	};
}

export function highlightCopiedUrlFor(req: Request, articleId: string): string {
	const query = new URLSearchParams(surfaceQuery(surfaceOf(req)));
	query.set("origin", "rail");
	return `${READLIST_PATH}/${articleId}/highlights/copied?${query}`;
}

export function initReaderHighlightOptions(deps: {
	readCanonicalSnapshot: ReadCanonicalSnapshot;
}): ReaderHighlightOptionsFor {
	return async (req, { article, rows, section }) => {
		const writable = !isNativeSurface(req) || !isAccountLocked(req);
		return {
			rows,
			canonicalContentHash: article.bookmark === undefined && rows.length > 0 ? (await deps.readCanonicalSnapshot(article.url))?.canonicalContentHash : undefined,
			scope: writable ? highlightFormScopeFor(req, article.id.value, section) : undefined,
			copiedUrl: highlightCopiedUrlFor(req, article.id.value),
		};
	};
}
