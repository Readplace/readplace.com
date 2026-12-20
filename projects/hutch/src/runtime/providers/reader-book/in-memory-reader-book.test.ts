import assert from "node:assert/strict";
import { ANONYMOUS_VIEWER } from "@packages/domain/article";
import { initInMemoryReadBookSection } from "./in-memory-reader-book";

const input = { url: "https://example.com/long-read", viewer: ANONYMOUS_VIEWER, requested: undefined };

it("uses the normal reader when no source or no book is available", async () => {
	for (const body of [undefined, "<p>Short article</p>"]) {
		const read = initInMemoryReadBookSection(async () => body);
		assert.equal(await read(input), undefined);
	}
});

it("keeps the revision stable across sections and changes it when the saved body changes", async () => {
	const book = `<h2>Opening</h2><p>${"word ".repeat(201_000)}</p><h2>Closing</h2>`;
	let html = `${book}<p>End</p>`;
	const read = initInMemoryReadBookSection(async () => html);
	const first = await read(input);
	const second = await read({ ...input, requested: 2 });
	assert(first && second);
	assert.equal(first.book.current, 1);
	assert.equal(first.book.total, 2);
	assert.equal(second.content, '<h2 id="section-closing">Closing</h2><p>End</p>');
	assert.equal(second.book.revision, first.book.revision);
	html = `${book}<p>New ending</p>`;
	const updated = await read({ ...input, requested: 3 });
	assert(updated);
	assert.equal(updated.book.current, 1);
	assert.notEqual(updated.book.revision, first.book.revision);
});
