import { createHash } from "node:crypto";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { type initReadBookLocation, initS3ReadContent, type S3GetObject } from "@packages/article-store";
import {
	ANONYMOUS_VIEWER,
	isPubliclyWithheld,
	sanitizeArticleHtml,
	storedArticleBody,
	type Viewer,
	type ArticleBody,
	type ReadingPlace,
} from "@packages/domain/article";
import { parseEmailIssueArticleUrl } from "@packages/domain/inbox";
import type { CanonicalSnapshot, ReadCanonicalSnapshot } from "@packages/provider-contracts/canonical-snapshot";
import { readerTextOf } from "../../web/shared/article-body/reader-slot/reader-content";
import { readerPresentationFor } from "../../web/shared/article-body/reader-slot/reader-presentation";
import { anchorArticleSections } from "../../web/shared/article-body/reader-slot/section-anchors";
import { splitReaderBook, WEB_BOOK_THRESHOLD_BYTES } from "../../web/shared/article-body/reader-slot/section-pages";
import type { BookSection, BookText, BookTextIndex, CanonicalIdentity, initS3ReaderBook, TextRange } from "./s3-reader-book";

export const BOOK_MINIMUM_WORDS = 100_000;
type ReadLocation = ReturnType<typeof initReadBookLocation>;
type Storage = ReturnType<typeof initS3ReaderBook>;

function eligible(url: string) {
	return !isPubliclyWithheld(url) && parseEmailIssueArticleUrl(url) === undefined;
}

const SECTION_SEPARATORS: ReadonlySet<string> = new Set(["\n", " "]);

export function alignSectionTexts(input: { whole: string; sections: readonly string[] }): TextRange[] | undefined {
	const ranges: TextRange[] = [];
	let cursor = 0;
	for (const section of input.sections) {
		const start = input.whole.startsWith(section, cursor)
			? cursor
			: SECTION_SEPARATORS.has(input.whole.charAt(cursor)) && input.whole.startsWith(section, cursor + 1) ? cursor + 1 : undefined;
		if (start === undefined) return undefined;
		cursor = start + section.length;
		ranges.push({ start, end: cursor });
	}
	return cursor === input.whole.length ? ranges : undefined;
}

function canonicalOf(snapshot: CanonicalSnapshot | undefined): CanonicalIdentity | undefined {
	return snapshot === undefined ? undefined : { contentHash: snapshot.canonicalContentHash, candidateId: snapshot.canonicalCandidateId };
}

function sameCanonical(a: CanonicalIdentity | undefined, b: CanonicalIdentity | undefined): boolean {
	return a?.contentHash === b?.contentHash && a?.candidateId === b?.candidateId;
}

function bookTextOf(input: { url: string; html: string; pages: readonly string[]; appOrigin: string }): Omit<BookText, "canonical"> | undefined {
	const presentation = readerPresentationFor(input.url);
	const textOf = (html: string): string | undefined => {
		const stored = storedArticleBody({ url: input.url, html, viewer: ANONYMOUS_VIEWER, ownerUserId: undefined });
		return stored.kind === "article" ? readerTextOf({ content: stored.body, appOrigin: input.appOrigin, url: input.url, presentation }) : undefined;
	};
	const whole = textOf(input.html);
	if (whole === undefined) return undefined;
	const sections: string[] = [];
	for (const page of input.pages) {
		const text = textOf(page);
		if (text === undefined) return undefined;
		sections.push(text);
	}
	const ranges = alignSectionTexts({ whole, sections });
	return ranges === undefined ? undefined : { text: whole, ranges };
}

export function initPrepareBook(deps: {
	readLocation: ReadLocation;
	get: S3GetObject;
	writeBook: Storage["writeBook"];
	readCanonicalSnapshot: ReadCanonicalSnapshot;
	appOrigin: string;
}) {
	return async (url: string) => {
		if (!eligible(url)) return;
		const id = ArticleResourceUniqueId.parse(url);
		const location = await deps.readLocation(id);
		if (!location) return;
		const before = canonicalOf(await deps.readCanonicalSnapshot(url));
		// Pin both the read and the derived object to the same immutable candidate.
		const html = await initS3ReadContent({ send: deps.get, readContentLocation: async () => location })(id);
		if (!html || Buffer.byteLength(html) <= WEB_BOOK_THRESHOLD_BYTES) return;
		const book = splitReaderBook({
			html: anchorArticleSections(sanitizeArticleHtml(html)),
			split: "every-heading",
			thresholdBytes: WEB_BOOK_THRESHOLD_BYTES,
		});
		if (!book) return;
		const text = bookTextOf({ url, html, pages: book.pages, appOrigin: deps.appOrigin });
		const current = await deps.readLocation(id);
		if (current?.bucket !== location.bucket || current.key !== location.key) return;
		const after = canonicalOf(await deps.readCanonicalSnapshot(url));
		await deps.writeBook({
			...location,
			book,
			text: text !== undefined && sameCanonical(before, after) ? { ...text, canonical: after } : undefined,
		});
	};
}

export type PreparedBookSection = BookSection & { revision: string };

export type ReadBookSection = (input: {
	url: string;
	requested: number | undefined;
	place: ReadingPlace | undefined;
	viewer: Viewer;
}) => Promise<{ content: ArticleBody; book: PreparedBookSection } | undefined>;

function revisionOf(source: { bucket: string; key: string }): string {
	return createHash("sha256").update(JSON.stringify(["reader-v1", source.bucket, source.key])).digest("hex");
}

export function initReadBookSection(deps: {
	readLocation: ReadLocation;
	readSection: Storage["readSection"];
}): ReadBookSection {
	return async ({ url, viewer, requested, place }) => {
		if (!eligible(url)) return undefined;
		const source = await deps.readLocation(ArticleResourceUniqueId.parse(url));
		if (!source) return undefined;
		const book = await deps.readSection({ ...source, requested, place });
		if (!book) return undefined;
		const stored = storedArticleBody({ url, html: book.html, viewer, ownerUserId: undefined });
		// Only sections of the same immutable candidate can be joined in the browser.
		const revision = revisionOf(source);
		return stored.kind === "article" ? { content: stored.body, book: { ...book, revision } } : undefined;
	};
}

export interface BookHighlightSource {
	text: string;
	index: BookTextIndex;
	revision: string;
}

export type ReadBookHighlightSource = (url: string) => Promise<BookHighlightSource | undefined>;

export function initReadBookHighlightSource(deps: {
	readLocation: ReadLocation;
	readText: Storage["readText"];
}): ReadBookHighlightSource {
	return async (url) => {
		if (!eligible(url)) return undefined;
		const source = await deps.readLocation(ArticleResourceUniqueId.parse(url));
		if (!source) return undefined;
		const prepared = await deps.readText(source);
		return prepared === undefined ? undefined : { ...prepared, revision: revisionOf(source) };
	};
}
