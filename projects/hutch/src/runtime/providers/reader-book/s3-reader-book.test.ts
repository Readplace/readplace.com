import assert from "node:assert/strict";
import { type GetObjectCommand, NoSuchKey, type PutObjectCommand } from "@aws-sdk/client-s3";
import type { ReadingPlace } from "@packages/domain/article";
import { bookTextHash, initS3ReaderBook, type ReaderBook } from "./s3-reader-book";

const location = { bucket: "content", key: "sources/candidate.html" };
const opening = { ...location, place: undefined };
const indexKey = "sources/candidate.html.reader-v1/index.json";
const pagesKey = "sources/candidate.html.reader-v1/pages.html";
const textKey = "sources/candidate.html.reader-v1/text.txt";

function inMemoryBucket() {
	const objects = new Map<string, Buffer>();
	const reads: GetObjectCommand[] = [];
	const put = async ({ input }: PutObjectCommand) => {
		assert.equal(input.Bucket, location.bucket);
		assert(input.Key && typeof input.Body === "string");
		objects.set(input.Key, Buffer.from(input.Body));
	};
	const get = async (command: GetObjectCommand) => {
		reads.push(command);
		const { Bucket, Key, Range } = command.input;
		assert.equal(Bucket, location.bucket);
		assert(Key);
		const bytes = objects.get(Key);
		if (!bytes) throw new NoSuchKey({ message: "No such key", $metadata: {} });
		if (Range === undefined) return { Body: { transformToString: async () => bytes.toString() } };
		const match = /^bytes=(\d+)-(\d+)$/.exec(Range);
		assert(match);
		return { Body: { transformToString: async () => bytes.subarray(Number(match[1]), Number(match[2]) + 1).toString() } };
	};
	return { ...initS3ReaderBook({ get, put }), objects, reads };
}

describe("initS3ReaderBook", () => {
	it("publishes the index last and fetches only the requested section's UTF-8 bytes", async () => {
		const { writeBook, readSection, objects, reads } = inMemoryBucket();
		const book: ReaderBook = { pages: ["猫", "📚é", "end"], anchors: [["books", 2]], outlineHtml: "<ol>Books</ol>" };
		await writeBook({ ...location, book, text: undefined });
		assert.deepEqual([...objects.keys()], [pagesKey, indexKey]);
		assert.equal(objects.get(pagesKey)?.toString(), "猫📚éend");
		assert.deepEqual(await readSection({ ...opening, requested: 2 }), {
			html: "📚é",
			current: 2,
			total: 3,
			wholeBytes: 12,
			anchors: book.anchors,
			outlineHtml: book.outlineHtml,
		});
		assert.deepEqual(reads.map(({ input }) => [input.Key, input.Range]), [[indexKey, undefined], [pagesKey, "bytes=3-8"]]);
	});

	it("serves the first section when omitted or out of bounds, and includes the last byte of the last section", async () => {
		const { writeBook, readSection } = inMemoryBucket();
		await writeBook({ ...location, book: { pages: ["start", "end"], anchors: [], outlineHtml: "" }, text: undefined });
		for (const requested of [undefined, 0, 1.5, 3]) {
			const section = await readSection({ ...opening, requested });
			assert.equal(section?.current, 1);
			assert.equal(section?.html, "start");
		}
		assert.equal((await readSection({ ...opening, requested: 2 }))?.html, "end");
	});

	it("opens the section a place names when none is asked for: its page in the same split, else its heading, else the first", async () => {
		const { writeBook, readSection } = inMemoryBucket();
		await writeBook({ ...location, book: { pages: ["one", "two", "three"], anchors: [["section-two", 2]], outlineHtml: "" }, text: undefined });
		const place = { words: "Where the reader stopped", block: 1, within: 0 };
		const openedAt = async (asked: { requested?: number; place: ReadingPlace }) =>
			(await readSection({ ...location, requested: undefined, ...asked }))?.current;

		assert.equal(await openedAt({ place: { ...place, part: 3, parts: 3, heading: "section-two" } }), 3);
		assert.equal(await openedAt({ place: { ...place, part: 3, parts: 4, heading: "section-two" } }), 2);
		assert.equal(await openedAt({ place: { ...place, part: 3, parts: 4, heading: "section-gone" } }), 1);
		assert.equal(await openedAt({ place }), 1);
		assert.equal(await openedAt({ requested: 1, place: { ...place, part: 3, parts: 3 } }), 1);
	});

	it("reports a miss if either the index or its pages are absent", async () => {
		const { writeBook, readSection, objects } = inMemoryBucket();
		const first = { ...opening, requested: 1 };
		assert.equal(await readSection(first), undefined);
		await writeBook({ ...location, book: { pages: ["start", "end"], anchors: [], outlineHtml: "" }, text: undefined });
		objects.delete(pagesKey);
		assert.equal(await readSection(first), undefined);
	});

	it("does not publish a broken index if the pages fail to upload", async () => {
		const writes: (string | undefined)[] = [];
		const { writeBook } = initS3ReaderBook({
			get: async () => assert.fail("writing a book should not read from S3"),
			put: async ({ input }) => {
				writes.push(input.Key);
				throw new Error("SlowDown");
			},
		});
		await assert.rejects(writeBook({ ...location, book: { pages: ["start", "end"], anchors: [], outlineHtml: "" }, text: undefined }), /SlowDown/);
		assert.deepEqual(writes, [pagesKey]);
	});

	it("publishes the normalised text before the index and reads it only on request", async () => {
		const { writeBook, readSection, readText, objects, reads } = inMemoryBucket();
		const book: ReaderBook = { pages: ["<p>One</p>", "<p>Two</p>"], anchors: [], outlineHtml: "" };
		const text = { text: "One\nTwo", ranges: [{ start: 0, end: 3 }, { start: 4, end: 7 }], canonical: { contentHash: "hash", candidateId: "candidate" } };
		await writeBook({ ...location, book, text });
		assert.deepEqual([...objects.keys()], [pagesKey, textKey, indexKey]);
		const index = { ranges: text.ranges, textHash: bookTextHash(text.text), canonical: { contentHash: "hash", candidateId: "candidate" } };
		assert.deepEqual((await readSection({ ...opening, requested: 2 }))?.text, index);
		assert.deepEqual(reads.map(({ input }) => input.Key), [indexKey, pagesKey]);
		assert.deepEqual(await readText(location), { text: text.text, index });
		assert.deepEqual(reads.map(({ input }) => [input.Key, input.Range]).slice(2), [[indexKey, undefined], [textKey, undefined]]);
		await writeBook({ ...location, book, text: { ...text, canonical: { contentHash: "hash", candidateId: undefined } } });
		assert.deepEqual((await readText(location))?.index.canonical, { contentHash: "hash", candidateId: undefined });
		await writeBook({ ...location, book, text: { ...text, canonical: undefined } });
		assert.equal((await readText(location))?.index.canonical, undefined);
	});

	it("keeps the whole-document path for indexes without text, partial ranges, or a text that does not match", async () => {
		const { writeBook, readSection, readText, objects } = inMemoryBucket();
		const book: ReaderBook = { pages: ["<p>One</p>", "<p>Two</p>"], anchors: [], outlineHtml: "" };
		await writeBook({ ...location, book, text: undefined });
		assert.equal((await readSection({ ...opening, requested: 1 }))?.text, undefined);
		assert.equal(await readText(location), undefined);
		await writeBook({ ...location, book, text: { text: "One\nTwo", ranges: [{ start: 0, end: 3 }, { start: 4, end: 7 }], canonical: undefined } });
		objects.set(textKey, Buffer.from("One\nTwo, edited"));
		assert.equal(await readText(location), undefined);
		const index = JSON.parse(String(objects.get(indexKey)));
		objects.set(indexKey, Buffer.from(JSON.stringify({ ...index, text: { ...index.text, ranges: [[0, 3]] } })));
		assert.equal((await readSection({ ...opening, requested: 1 }))?.text, undefined);
		assert.equal(await readText(location), undefined);
		objects.clear();
		assert.equal(await readText(location), undefined);
		await assert.rejects(writeBook({ ...location, book, text: { text: "", ranges: [], canonical: undefined } }));
	});

	it("propagates storage failures", async () => {
		const { readSection } = initS3ReaderBook({
			get: async () => {
				throw new Error("SlowDown");
			},
			put: async () => assert.fail("a read should not write to S3"),
		});
		await assert.rejects(readSection({ ...opening, requested: 1 }), /SlowDown/);
	});

	it("propagates text read failures", async () => {
		const { readText } = initS3ReaderBook({
			get: async () => {
				throw new Error("SlowDown");
			},
			put: async () => assert.fail("a read should not write to S3"),
		});
		await assert.rejects(readText(location), /SlowDown/);
	});
});
