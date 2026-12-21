import assert from "node:assert";
import { GetObjectCommand, NoSuchKey, PutObjectCommand } from "@aws-sdk/client-s3";
import type { S3GetObject } from "@packages/article-store";
import { z } from "zod";

export interface ReaderBook {
	pages: string[];
	anchors: [string, number][];
	outlineHtml: string;
}

export interface BookSection {
	html: string;
	current: number;
	total: number;
	anchors: [string, number][];
	outlineHtml: string;
}

interface Location {
	bucket: string;
	key: string;
}

const BookIndex = z.object({
	offsets: z.array(z.number().int().nonnegative()).min(2),
	anchors: z.array(z.tuple([z.string(), z.number().int().positive()])),
	outlineHtml: z.string(),
});

function bookKeys(key: string) {
	const prefix = `${key}.reader-v1/`;
	return { pages: `${prefix}pages.html`, index: `${prefix}index.json` };
}

export function initS3ReaderBook(deps: { get: S3GetObject; put: (command: PutObjectCommand) => Promise<unknown> }) {
	const writeBook = async ({ bucket, key, book }: Location & { book: ReaderBook }): Promise<void> => {
		const keys = bookKeys(key);
		assert(book.pages.length > 0, "a reader book needs at least one section");
		const offsets = [0];
		for (const page of book.pages) {
			assert(page.length > 0, "S3 byte ranges require nonempty sections");
			offsets.push(offsets[offsets.length - 1] + Buffer.byteLength(page));
		}
		const index = { offsets, anchors: book.anchors, outlineHtml: book.outlineHtml };
		// Readers discover a book through its index, so publish it only once every page is available.
		await deps.put(new PutObjectCommand({ Bucket: bucket, Key: keys.pages, Body: book.pages.join(""), ContentType: "text/html; charset=utf-8" }));
		await deps.put(new PutObjectCommand({ Bucket: bucket, Key: keys.index, Body: JSON.stringify(index), ContentType: "application/json" }));
	};

	const readSection = async ({ bucket, key, requested = 1 }: Location & { requested: number | undefined }): Promise<BookSection | undefined> => {
		const keys = bookKeys(key);
		try {
			const index = await deps.get(new GetObjectCommand({ Bucket: bucket, Key: keys.index }));
			assert(index.Body, "a reader book index must have a body");
			const { offsets, anchors, outlineHtml } = BookIndex.parse(JSON.parse(await index.Body.transformToString("utf-8")));
			const total = offsets.length - 1;
			const current = Number.isInteger(requested) && requested >= 1 && requested <= total ? requested : 1;
			const range = `bytes=${offsets[current - 1]}-${offsets[current] - 1}`;
			const section = await deps.get(new GetObjectCommand({ Bucket: bucket, Key: keys.pages, Range: range }));
			assert(section.Body, "a reader book section must have a body");
			return { html: await section.Body.transformToString("utf-8"), current, total, anchors, outlineHtml };
		} catch (error) {
			if (error instanceof NoSuchKey) return undefined;
			throw error;
		}
	};

	return { writeBook, readSection };
}
