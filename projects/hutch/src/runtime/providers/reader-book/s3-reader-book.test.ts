import assert from "node:assert/strict";
import { type GetObjectCommand, NoSuchKey, type PutObjectCommand } from "@aws-sdk/client-s3";
import { initS3ReaderBook, type ReaderBook } from "./s3-reader-book";

const location = { bucket: "content", key: "sources/candidate.html" };
const indexKey = "sources/candidate.html.reader-v1/index.json";
const pagesKey = "sources/candidate.html.reader-v1/pages.html";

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
		await writeBook({ ...location, book });
		assert.deepEqual([...objects.keys()], [pagesKey, indexKey]);
		assert.equal(objects.get(pagesKey)?.toString(), "猫📚éend");
		assert.deepEqual(await readSection({ ...location, requested: 2 }), {
			html: "📚é",
			current: 2,
			total: 3,
			anchors: book.anchors,
			outlineHtml: book.outlineHtml,
		});
		assert.deepEqual(reads.map(({ input }) => [input.Key, input.Range]), [[indexKey, undefined], [pagesKey, "bytes=3-8"]]);
	});

	it("serves the first section when omitted or out of bounds, and includes the last byte of the last section", async () => {
		const { writeBook, readSection } = inMemoryBucket();
		await writeBook({ ...location, book: { pages: ["start", "end"], anchors: [], outlineHtml: "" } });
		for (const requested of [undefined, 0, 1.5, 3]) {
			const section = await readSection({ ...location, requested });
			assert.equal(section?.current, 1);
			assert.equal(section?.html, "start");
		}
		assert.equal((await readSection({ ...location, requested: 2 }))?.html, "end");
	});

	it("reports a miss if either the index or its pages are absent", async () => {
		const { writeBook, readSection, objects } = inMemoryBucket();
		const first = { ...location, requested: 1 };
		assert.equal(await readSection(first), undefined);
		await writeBook({ ...location, book: { pages: ["start", "end"], anchors: [], outlineHtml: "" } });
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
		await assert.rejects(writeBook({ ...location, book: { pages: ["start", "end"], anchors: [], outlineHtml: "" } }), /SlowDown/);
		assert.deepEqual(writes, [pagesKey]);
	});

	it("propagates storage failures", async () => {
		const { readSection } = initS3ReaderBook({
			get: async () => {
				throw new Error("SlowDown");
			},
			put: async () => assert.fail("a read should not write to S3"),
		});
		await assert.rejects(readSection({ ...location, requested: 1 }), /SlowDown/);
	});
});
