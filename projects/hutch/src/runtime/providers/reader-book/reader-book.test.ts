import assert from "node:assert/strict";
import { ANONYMOUS_VIEWER } from "@packages/domain/article";
import { initPrepareBook, initReadBookSection } from "./reader-book";
import type { ReaderBook } from "./s3-reader-book";

const url = "https://example.org/book";
const source = { bucket: "content", key: "books/immutable" };
const readLocation = async () => source;

it("prepares global anchors once, then reads one section and the compact outline", async () => {
	const books: ReaderBook[] = [];
	const prepare = initPrepareBook({
		readLocation,
		get: async () => ({ Body: { transformToString: async () => `<h2>Title</h2><p>${"word ".repeat(201_000)}</p><h2>Title</h2><p onclick="bad()">Two</p>` } }),
		writeBook: async (input) => { books.push(input.book); },
	});
	await prepare(url);
	assert.equal(books.length, 1);
	const [book] = books;
	assert.equal(book.pages.length, 2);
	assert.equal(book.pages[1], '<h2 id="section-title-2">Title</h2><p>Two</p>');
	const read = initReadBookSection({
		readLocation,
		readSection: async (input) => {
			assert.deepEqual(input, { ...source, requested: 2 });
			return { html: book.pages[1], anchors: book.anchors, outlineHtml: book.outlineHtml, current: 2, total: 2 };
		},
	});
	const part = await read({ url, requested: 2, viewer: ANONYMOUS_VIEWER });
	assert.equal(part?.content, book.pages[1]);
	assert.equal(part?.book.total, 2);
});

it("skips unavailable sources, private identities, small bodies and missing indexes", async () => {
	const missing = async () => undefined;
	const writeBook = async () => { throw new Error("unexpected write"); };
	for (const location of [missing, readLocation]) {
		const read = initReadBookSection({ readLocation: location, readSection: missing });
		for (const address of [url, "https://mail.google.com/mail/u/0"]) {
			expect(await read({ url: address, requested: 1, viewer: ANONYMOUS_VIEWER })).toBeUndefined();
			for (const html of ["", "<p>short</p>", `<p>${"x".repeat(1_000_001)}</p>`]) {
				await initPrepareBook({
					readLocation: location, get: async () => ({ Body: { transformToString: async () => html } }), writeBook,
				})(address);
			}
		}
	}
	const empty = initReadBookSection({ readLocation, readSection: async () => ({ html: "", current: 1, total: 1, anchors: [], outlineHtml: "" }) });
	expect(await empty({ url, requested: 1, viewer: ANONYMOUS_VIEWER })).toBeUndefined();
});
