import { normalizeForSearch } from "./search-match";

export function articleWords(text: string): string {
	const words = normalizeForSearch(text).split(/\s+/);
	return [...new Set(words)].filter((word) => word.length > 0).join("\n");
}
