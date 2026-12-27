import assert from "node:assert/strict";
import { ANONYMOUS_VIEWER, CandidateIdSchema } from "@packages/domain/article";
import type { CanonicalSnapshot } from "@packages/provider-contracts/canonical-snapshot";
import { readerTextOf } from "../../web/shared/article-body/reader-slot/reader-content";
import { articleBody } from "@packages/test-fixtures";
import { alignSectionTexts, initPrepareBook, initReadBookHighlightSource, initReadBookSection } from "./reader-book";
import type { BookText, ReaderBook } from "./s3-reader-book";

const url = "https://example.org/book";
const appOrigin = "https://readplace.test";
const source = { bucket: "content", key: "books/immutable" };
const readLocation = async () => source;
const snapshot: CanonicalSnapshot = { canonicalContentHash: "canonical", canonicalCandidateId: CandidateIdSchema.parse("candidate-1") };
const LONG = `<h2>Title</h2><p>${"word ".repeat(201_000)}</p><h2>Title</h2><p onclick="bad()">Two “quoted” – 📚 café</p>`;

function preparer(input: { html: string; snapshots?: (CanonicalSnapshot | undefined)[]; locations?: ({ bucket: string; key: string } | undefined)[] }) {
	const books: { book: ReaderBook; text: BookText | undefined }[] = [];
	const snapshots = [...(input.snapshots ?? [snapshot, snapshot])];
	const locations = [...(input.locations ?? [source, source])];
	const prepare = initPrepareBook({
		readLocation: async () => locations.shift(),
		get: async () => ({ Body: { transformToString: async () => input.html } }),
		writeBook: async ({ book, text }) => { books.push({ book, text }); },
		readCanonicalSnapshot: async () => snapshots.shift(),
		appOrigin,
	});
	return { prepare, books };
}

const place = { words: "Where the reader stopped", block: 1, within: 0 };

it("prepares global anchors once, then reads one section and the compact outline", async () => {
	const { prepare, books } = preparer({ html: LONG });
	await prepare(url);
	assert.equal(books.length, 1);
	const [{ book }] = books;
	assert.equal(book.pages.length, 2);
	assert.equal(book.pages[1], '<h2 id="section-title-2">Title</h2><p>Two “quoted” – 📚 café</p>');
	const read = initReadBookSection({
		readLocation,
		readSection: async (input) => {
			assert.deepEqual(input, { ...source, requested: 2, place });
			return { html: book.pages[1], anchors: book.anchors, outlineHtml: book.outlineHtml, current: 2, total: 2, wholeBytes: 400 };
		},
	});
	const part = await read({ url, requested: 2, place, viewer: ANONYMOUS_VIEWER });
	assert.equal(part?.content, book.pages[1]);
	assert.equal(part?.book.total, 2);
});

it("records each section's place in the reader's own whole-document text and the canonical it was derived from", async () => {
	const { prepare, books } = preparer({ html: LONG });
	await prepare(url);
	const [{ book, text }] = books;
	assert(text);
	const presentation = "article" as const;
	assert.equal(text.text, readerTextOf({ content: articleBody(LONG), appOrigin, url, presentation }));
	assert.deepEqual(text.canonical, { contentHash: "canonical", candidateId: "candidate-1" });
	book.pages.forEach((page, index) => {
		const range = text.ranges[index];
		assert.equal(text.text.slice(range.start, range.end), readerTextOf({ content: articleBody(page), appOrigin, url, presentation }));
	});
	assert.equal(text.ranges[1].start, text.ranges[0].end + 1);
	assert.equal(text.text.slice(text.ranges[1].start), 'Title\nTwo "quoted" - 📚 café');
});

it("keeps the existing reading index when the canonical changes during preparation", async () => {
	for (const snapshots of [[snapshot, undefined], [undefined, snapshot], [snapshot, { ...snapshot, canonicalContentHash: "edited" }]]) {
		const { prepare, books } = preparer({ html: LONG, snapshots });
		await prepare(url);
		assert.equal(books.length, 1);
		assert.equal(books[0].text, undefined);
	}
	const { prepare, books } = preparer({ html: LONG, snapshots: [undefined, undefined] });
	await prepare(url);
	assert.equal(books[0].text?.canonical, undefined);
});

it("publishes nothing when the served candidate moved while preparing", async () => {
	for (const locations of [[source, undefined], [source, { ...source, key: "books/newer" }], [source, { ...source, bucket: "other" }]]) {
		const { prepare, books } = preparer({ html: LONG, locations });
		await prepare(url);
		assert.equal(books.length, 0);
	}
});

it("aligns section texts on the whole text, allowing one block separator, repeats and empty sections", () => {
	assert.deepEqual(alignSectionTexts({ whole: "One\nOne\nTwo", sections: ["One", "", "One", "Two"] }), [
		{ start: 0, end: 3 }, { start: 3, end: 3 }, { start: 4, end: 7 }, { start: 8, end: 11 },
	]);
	assert.deepEqual(alignSectionTexts({ whole: "a b", sections: ["a", "b"] }), [{ start: 0, end: 1 }, { start: 2, end: 3 }]);
	assert.deepEqual(alignSectionTexts({ whole: "ab", sections: ["a", "b"] }), [{ start: 0, end: 1 }, { start: 1, end: 2 }]);
	assert.equal(alignSectionTexts({ whole: "One\nTwo", sections: ["One", "Too"] }), undefined);
	assert.equal(alignSectionTexts({ whole: "One\n\nTwo", sections: ["One", "Two"] }), undefined);
	assert.equal(alignSectionTexts({ whole: "One\nTwo\nMore", sections: ["One", "Two"] }), undefined);
});

it("skips unavailable sources, private identities, small bodies and missing indexes", async () => {
	const missing = async () => undefined;
	const writeBook = async () => { throw new Error("unexpected write"); };
	for (const location of [missing, readLocation]) {
		const read = initReadBookSection({ readLocation: location, readSection: missing });
		const text = initReadBookHighlightSource({ readLocation: location, readText: missing });
		for (const address of [url, "https://mail.google.com/mail/u/0"]) {
			expect(await read({ url: address, requested: 1, place: undefined, viewer: ANONYMOUS_VIEWER })).toBeUndefined();
			expect(await text(address)).toBeUndefined();
			for (const html of ["", "<p>short</p>", `<p>${"x".repeat(1_000_001)}</p>`]) {
				await initPrepareBook({
					readLocation: location, get: async () => ({ Body: { transformToString: async () => html } }), writeBook,
					readCanonicalSnapshot: async () => snapshot, appOrigin,
				})(address);
			}
		}
	}
	const empty = initReadBookSection({ readLocation, readSection: async () => ({ html: "", current: 1, total: 1, wholeBytes: 0, anchors: [], outlineHtml: "" }) });
	expect(await empty({ url, requested: 1, place: undefined, viewer: ANONYMOUS_VIEWER })).toBeUndefined();
});

it("reads the prepared text of the served candidate with the same revision as its sections", async () => {
	const index = { ranges: [{ start: 0, end: 3 }], textHash: "hash", canonical: undefined };
	const read = initReadBookHighlightSource({
		readLocation,
		readText: async (location) => {
			assert.deepEqual(location, source);
			return { text: "One", index };
		},
	});
	const sections = initReadBookSection({
		readLocation,
		readSection: async () => ({ html: "<p>One</p>", current: 1, total: 1, wholeBytes: 10, anchors: [], outlineHtml: "" }),
	});
	const prepared = await read(url);
	assert.deepEqual(prepared && { text: prepared.text, index: prepared.index }, { text: "One", index });
	assert.equal(prepared?.revision, (await sections({ url, requested: 1, place: undefined, viewer: ANONYMOUS_VIEWER }))?.book.revision);
});
