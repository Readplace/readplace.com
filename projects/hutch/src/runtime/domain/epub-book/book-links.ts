import type { SaveableUrl, ValidateSaveableUrl } from "@packages/domain/article";

export const BOOK_LINK_CAP = 10;

export const BOOK_PATH_BYTE_CAP = 3_500;

export const BOOK_PATH = "/view/book";

export type BookLinks =
	| { kind: "single"; url: SaveableUrl }
	| { kind: "book"; urls: readonly SaveableUrl[]; notLinks: readonly string[] }
	| { kind: "refused"; reason: "too-many" | "too-long" | "empty" };

export function bookPathFor(urls: readonly string[]): string {
	return `${BOOK_PATH}?${new URLSearchParams(urls.map((url) => ["url", url])).toString()}`;
}

function linesOf(raw: string | readonly string[]): string[] {
	const values = typeof raw === "string" ? [raw] : raw;
	return values
		.flatMap((value) => value.split(/\r?\n/))
		.map((line) => line.trim())
		.filter((line) => line !== "");
}

export function parseBookLinks(input: {
	raw: string | readonly string[];
	validateSaveableUrl: ValidateSaveableUrl;
}): BookLinks {
	const urls: SaveableUrl[] = [];
	const notLinks: string[] = [];
	for (const line of linesOf(input.raw)) {
		const validation = input.validateSaveableUrl(line);
		if (validation.status === "ERROR") {
			notLinks.push(line);
			continue;
		}
		if (!urls.includes(validation.url)) urls.push(validation.url);
	}
	if (urls.length > BOOK_LINK_CAP) return { kind: "refused", reason: "too-many" };
	const [first] = urls;
	if (first === undefined) return { kind: "refused", reason: "empty" };
	if (urls.length === 1) return { kind: "single", url: first };
	if (Buffer.byteLength(bookPathFor([...urls, ...notLinks])) > BOOK_PATH_BYTE_CAP) return { kind: "refused", reason: "too-long" };
	return { kind: "book", urls, notLinks };
}
