import { validateSaveableUrl } from "@packages/domain/article";
import { BOOK_LINK_CAP, bookPathFor, parseBookLinks } from "./book-links";

function linksTo(count: number): string[] {
	return Array.from({ length: count }, (_, index) => `https://example.com/article-${index + 1}`);
}

describe("parseBookLinks", () => {
	it("drops blank lines and the whitespace around each link, keeping the pasted order", () => {
		expect(
			parseBookLinks({
				raw: "\n  https://example.org/second  \r\n\n\thttps://example.com/first\n   \n",
				validateSaveableUrl,
			}),
		).toEqual({ kind: "book", urls: ["https://example.org/second", "https://example.com/first"], notLinks: [] });
	});

	it("keeps a line that is not a link aside, to be shown and never crawled", () => {
		expect(
			parseBookLinks({
				raw: "https://example.com/first\nmy reading list\nhttps://example.org/second",
				validateSaveableUrl,
			}),
		).toEqual({
			kind: "book",
			urls: ["https://example.com/first", "https://example.org/second"],
			notLinks: ["my reading list"],
		});
	});

	it("removes a repeated link and keeps it where it first appeared", () => {
		expect(
			parseBookLinks({
				raw: "https://example.com/first\nhttps://example.org/second\nhttps://example.com/first",
				validateSaveableUrl,
			}),
		).toEqual({ kind: "book", urls: ["https://example.com/first", "https://example.org/second"], notLinks: [] });
	});

	it("reads repeated url values the same way as the pasted text", () => {
		expect(
			parseBookLinks({ raw: ["https://example.com/first", "https://example.org/second"], validateSaveableUrl }),
		).toEqual({ kind: "book", urls: ["https://example.com/first", "https://example.org/second"], notLinks: [] });
	});

	it("answers a single link on its own, so it opens in the reader", () => {
		expect(parseBookLinks({ raw: "https://example.com/first\nnot a link", validateSaveableUrl })).toEqual({
			kind: "single",
			url: "https://example.com/first",
		});
	});

	it("accepts exactly the cap", () => {
		const links = linksTo(BOOK_LINK_CAP);
		expect(parseBookLinks({ raw: links.join("\n"), validateSaveableUrl })).toEqual({
			kind: "book",
			urls: links,
			notLinks: [],
		});
	});

	it("refuses one link over the cap instead of cutting the list short", () => {
		expect(parseBookLinks({ raw: linksTo(BOOK_LINK_CAP + 1).join("\n"), validateSaveableUrl })).toEqual({
			kind: "refused",
			reason: "too-many",
		});
	});

	it("refuses a list whose book address would be longer than 3,500 bytes", () => {
		const longLinks = [1, 2].map((n) => `https://example.com/${String(n).repeat(1_800)}`);
		expect(Buffer.byteLength(bookPathFor(longLinks))).toBeGreaterThan(3_500);

		expect(parseBookLinks({ raw: longLinks.join("\n"), validateSaveableUrl })).toEqual({
			kind: "refused",
			reason: "too-long",
		});
	});

	it("refuses a list with no link in it", () => {
		expect(parseBookLinks({ raw: "\n  \nnot a link\n", validateSaveableUrl })).toEqual({
			kind: "refused",
			reason: "empty",
		});
	});
});

describe("bookPathFor", () => {
	it("repeats the url parameter once per link, in order", () => {
		expect(bookPathFor(["https://example.com/a?b=1", "https://example.org/c"])).toBe(
			"/view/book?url=https%3A%2F%2Fexample.com%2Fa%3Fb%3D1&url=https%3A%2F%2Fexample.org%2Fc",
		);
	});
});
