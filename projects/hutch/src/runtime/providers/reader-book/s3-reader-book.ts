import assert from "node:assert";
import { createHash } from "node:crypto";
import { GetObjectCommand, NoSuchKey, PutObjectCommand } from "@aws-sdk/client-s3";
import type { S3GetObject } from "@packages/article-store";
import type { ReadingPlace } from "@packages/domain/article";
import { z } from "zod";
import { pageOfPlace } from "../../web/shared/article-body/reader-slot/section-pages";

export interface ReaderBook {
	pages: string[];
	anchors: [string, number][];
	outlineHtml: string;
}

export interface TextRange {
	start: number;
	end: number;
}

export interface CanonicalIdentity {
	contentHash: string;
	candidateId: string | undefined;
}

export interface BookText {
	text: string;
	ranges: readonly TextRange[];
	canonical: CanonicalIdentity | undefined;
}

export interface BookTextIndex {
	ranges: readonly TextRange[];
	textHash: string;
	canonical: CanonicalIdentity | undefined;
}

export interface BookSection {
	html: string;
	current: number;
	total: number;
	wholeBytes: number;
	anchors: [string, number][];
	outlineHtml: string;
	text?: BookTextIndex;
}

interface Location {
	bucket: string;
	key: string;
}

const TextIndex = z.object({
	ranges: z.array(z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()])),
	textHash: z.string(),
	canonical: z.object({ contentHash: z.string(), candidateId: z.string().optional() }).optional(),
});

const BookIndex = z.object({
	offsets: z.array(z.number().int().nonnegative()).min(2),
	anchors: z.array(z.tuple([z.string(), z.number().int().positive()])),
	outlineHtml: z.string(),
	text: TextIndex.optional(),
});

export function bookTextHash(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

function bookKeys(key: string) {
	const prefix = `${key}.reader-v1/`;
	return { pages: `${prefix}pages.html`, index: `${prefix}index.json`, text: `${prefix}text.txt` };
}

function textIndexOf(parsed: z.infer<typeof TextIndex> | undefined, total: number): BookTextIndex | undefined {
	if (parsed === undefined || parsed.ranges.length !== total) return undefined;
	return {
		ranges: parsed.ranges.map(([start, end]) => ({ start, end })),
		textHash: parsed.textHash,
		canonical: parsed.canonical === undefined
			? undefined
			: { contentHash: parsed.canonical.contentHash, candidateId: parsed.canonical.candidateId },
	};
}

export function initS3ReaderBook(deps: { get: S3GetObject; put: (command: PutObjectCommand) => Promise<unknown> }) {
	const writeBook = async ({ bucket, key, book, text }: Location & { book: ReaderBook; text: BookText | undefined }): Promise<void> => {
		const keys = bookKeys(key);
		assert(book.pages.length > 0, "a reader book needs at least one section");
		assert(text === undefined || text.ranges.length === book.pages.length, "every section needs a text range");
		const offsets = [0];
		for (const page of book.pages) {
			assert(page.length > 0, "S3 byte ranges require nonempty sections");
			offsets.push(offsets[offsets.length - 1] + Buffer.byteLength(page));
		}
		const index = {
			offsets,
			anchors: book.anchors,
			outlineHtml: book.outlineHtml,
			...(text === undefined ? {} : {
				text: {
					ranges: text.ranges.map(({ start, end }) => [start, end]),
					textHash: bookTextHash(text.text),
					...(text.canonical === undefined ? {} : {
						canonical: {
							contentHash: text.canonical.contentHash,
							...(text.canonical.candidateId === undefined ? {} : { candidateId: text.canonical.candidateId }),
						},
					}),
				},
			}),
		};
		// Readers discover a book through its index, so publish it only once every page is available.
		await deps.put(new PutObjectCommand({ Bucket: bucket, Key: keys.pages, Body: book.pages.join(""), ContentType: "text/html; charset=utf-8" }));
		if (text !== undefined) {
			await deps.put(new PutObjectCommand({ Bucket: bucket, Key: keys.text, Body: text.text, ContentType: "text/plain; charset=utf-8" }));
		}
		await deps.put(new PutObjectCommand({ Bucket: bucket, Key: keys.index, Body: JSON.stringify(index), ContentType: "application/json" }));
	};

	const readIndex = async ({ bucket, key }: Location) => {
		const index = await deps.get(new GetObjectCommand({ Bucket: bucket, Key: bookKeys(key).index }));
		assert(index.Body, "a reader book index must have a body");
		return BookIndex.parse(JSON.parse(await index.Body.transformToString("utf-8")));
	};

	const readSection = async ({ bucket, key, ...asked }: Location & { requested: number | undefined; place: ReadingPlace | undefined }): Promise<BookSection | undefined> => {
		const keys = bookKeys(key);
		try {
			const { offsets, anchors, outlineHtml, text } = await readIndex({ bucket, key });
			const total = offsets.length - 1;
			const requested = asked.requested ?? pageOfPlace({ place: asked.place, total, pageOfAnchor: new Map(anchors) });
			const current = Number.isInteger(requested) && requested >= 1 && requested <= total ? requested : 1;
			const range = `bytes=${offsets[current - 1]}-${offsets[current] - 1}`;
			const section = await deps.get(new GetObjectCommand({ Bucket: bucket, Key: keys.pages, Range: range }));
			assert(section.Body, "a reader book section must have a body");
			const textIndex = textIndexOf(text, total);
			return {
				html: await section.Body.transformToString("utf-8"),
				current, total, wholeBytes: offsets[total], anchors, outlineHtml,
				...(textIndex === undefined ? {} : { text: textIndex }),
			};
		} catch (error) {
			if (error instanceof NoSuchKey) return undefined;
			throw error;
		}
	};

	const readText = async (location: Location): Promise<{ text: string; index: BookTextIndex } | undefined> => {
		try {
			const { offsets, text } = await readIndex(location);
			const index = textIndexOf(text, offsets.length - 1);
			if (index === undefined) return undefined;
			const object = await deps.get(new GetObjectCommand({ Bucket: location.bucket, Key: bookKeys(location.key).text }));
			assert(object.Body, "a reader book text must have a body");
			const whole = await object.Body.transformToString("utf-8");
			return bookTextHash(whole) === index.textHash ? { text: whole, index } : undefined;
		} catch (error) {
			if (error instanceof NoSuchKey) return undefined;
			throw error;
		}
	};

	return { writeBook, readSection, readText };
}
