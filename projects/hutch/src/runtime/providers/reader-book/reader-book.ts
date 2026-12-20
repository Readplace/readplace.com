import { createHash } from "node:crypto";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { type initReadBookLocation, initS3ReadContent, type S3GetObject } from "@packages/article-store";
import { isPubliclyWithheld, sanitizeArticleHtml, storedArticleBody, type Viewer, type ArticleBody } from "@packages/domain/article";
import { parseEmailIssueArticleUrl } from "@packages/domain/inbox";
import { anchorArticleSections } from "../../web/shared/article-body/reader-slot/section-anchors";
import { splitReaderBook, WEB_BOOK_THRESHOLD_BYTES } from "../../web/shared/article-body/reader-slot/section-pages";
import type { BookSection, initS3ReaderBook } from "./s3-reader-book";

export const BOOK_MINIMUM_WORDS = 100_000;
type ReadLocation = ReturnType<typeof initReadBookLocation>;
type Storage = ReturnType<typeof initS3ReaderBook>;

function eligible(url: string) {
	return !isPubliclyWithheld(url) && parseEmailIssueArticleUrl(url) === undefined;
}

export function initPrepareBook(deps: {
	readLocation: ReadLocation;
	get: S3GetObject;
	writeBook: Storage["writeBook"];
}) {
	return async (url: string) => {
		if (!eligible(url)) return;
		const id = ArticleResourceUniqueId.parse(url);
		const location = await deps.readLocation(id);
		if (!location) return;
		// Pin both the read and the derived object to the same immutable candidate.
		const html = await initS3ReadContent({ send: deps.get, readContentLocation: async () => location })(id);
		if (!html || Buffer.byteLength(html) <= WEB_BOOK_THRESHOLD_BYTES) return;
		const book = splitReaderBook({
			html: anchorArticleSections(sanitizeArticleHtml(html)),
			split: "every-heading",
			thresholdBytes: WEB_BOOK_THRESHOLD_BYTES,
		});
		if (book) await deps.writeBook({ ...location, book });
	};
}

export type PreparedBookSection = BookSection & { revision: string };

export type ReadBookSection = (input: {
	url: string;
	requested: number | undefined;
	viewer: Viewer;
}) => Promise<{ content: ArticleBody; book: PreparedBookSection } | undefined>;

export function initReadBookSection(deps: {
	readLocation: ReadLocation;
	readSection: Storage["readSection"];
}): ReadBookSection {
	return async ({ url, viewer, requested }) => {
		if (!eligible(url)) return undefined;
		const source = await deps.readLocation(ArticleResourceUniqueId.parse(url));
		if (!source) return undefined;
		const book = await deps.readSection({ ...source, requested });
		if (!book) return undefined;
		const stored = storedArticleBody({ url, html: book.html, viewer, ownerUserId: undefined });
		// Only sections of the same immutable candidate can be joined in the browser.
		const revision = createHash("sha256").update(JSON.stringify(["reader-v1", source.bucket, source.key])).digest("hex");
		return stored.kind === "article" ? { content: stored.body, book: { ...book, revision } } : undefined;
	};
}
