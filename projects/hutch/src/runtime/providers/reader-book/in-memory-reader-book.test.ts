import assert from "node:assert/strict";
import { ANONYMOUS_VIEWER } from "@packages/domain/article";
import type { CanonicalSnapshot } from "@packages/provider-contracts/canonical-snapshot";
import { initInMemoryReaderBook } from "./in-memory-reader-book";

const input = { url: "https://example.com/long-read", viewer: ANONYMOUS_VIEWER, requested: undefined, place: undefined };

function readerBook(readContent: () => Promise<string | undefined>, snapshot: CanonicalSnapshot | undefined = undefined) {
	return initInMemoryReaderBook({ readContent, readCanonicalSnapshot: async () => snapshot, appOrigin: "https://readplace.test" });
}

it("uses the normal reader when no source or no book is available", async () => {
	for (const body of [undefined, "<p>Short article</p>"]) {
		const book = readerBook(async () => body);
		assert.equal(await book.readBookSection(input), undefined);
		assert.equal(await book.readBookHighlightSource(input.url), undefined);
	}
});

it("keeps the revision stable across sections and changes it when the saved body changes", async () => {
	const book = `<h2>Opening</h2><p>${"word ".repeat(201_000)}</p><h2>Closing</h2>`;
	let html = `${book}<p>End</p>`;
	const { readBookSection, readBookHighlightSource } = readerBook(async () => html);
	const first = await readBookSection(input);
	const second = await readBookSection({ ...input, requested: 2 });
	assert(first && second);
	assert.equal(first.book.current, 1);
	assert.equal(first.book.total, 2);
	assert.equal(second.content, '<h2 id="section-closing">Closing</h2><p>End</p>');
	assert.equal(second.book.revision, first.book.revision);
	const text = await readBookHighlightSource(input.url);
	assert.equal(text?.revision, first.book.revision);
	assert.deepEqual(second.book.text?.ranges, text?.index.ranges);
	assert.equal(text?.text.slice(text.index.ranges[1].start), "Closing\nEnd");
	html = `${book}<p>New ending</p>`;
	const updated = await readBookSection({ ...input, requested: 3 });
	assert(updated);
	assert.equal(updated.book.current, 1);
	assert.notEqual(updated.book.revision, first.book.revision);
});
