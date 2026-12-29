import { ARTICLE_HIGHLIGHT_ID_PREFIX, type HighlightId } from "@packages/domain/article";
import { OPEN_NOTE_PARAM } from "../../shared/open-note-flash";
import { type LinkParams, READLIST_PATH } from "./readlist.url";

export const JUMP_HIGHLIGHT_PARAM = "highlight";

export type HighlightReaderFragment = { highlightId: HighlightId } | "rail";

export function highlightActionUrl(input: {
	path: string;
	readlist: LinkParams;
	surface: LinkParams;
}): string {
	const params = new URLSearchParams();
	for (const [key, value] of [...input.readlist, ...input.surface]) {
		params.append(key, value);
	}
	const search = params.toString();
	return search ? `${input.path}?${search}` : input.path;
}

export function highlightReaderLocation(input: {
	articleId: string;
	readlist: LinkParams;
	surface: LinkParams;
	fragment: HighlightReaderFragment;
}): string {
	const fragment = input.fragment === "rail" ? "highlights-rail" : `${ARTICLE_HIGHLIGHT_ID_PREFIX}${input.fragment.highlightId}`;
	const path = highlightActionUrl({
		path: `${READLIST_PATH}/${input.articleId}/view`,
		readlist: input.readlist,
		surface: input.surface,
	});
	return `${path}#${fragment}`;
}

export function highlightNoteLocation(input: {
	articleId: string;
	readlist: LinkParams;
	surface: LinkParams;
	highlightId: HighlightId;
}): string {
	return highlightActionUrl({
		path: `${READLIST_PATH}/${input.articleId}/view`,
		readlist: input.readlist,
		surface: [...input.surface, [OPEN_NOTE_PARAM, input.highlightId]],
	});
}
