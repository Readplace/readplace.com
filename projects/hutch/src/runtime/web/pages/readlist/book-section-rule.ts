import { isNativeSurface, nativeSurfaceOf } from "@packages/web-shell";
import type { Request } from "express";
import { BOOK_MINIMUM_WORDS } from "../../../providers/reader-book/reader-book";
import type { BookTextIndex, TextRange } from "../../../providers/reader-book/s3-reader-book";
import { requestedReaderSection } from "../../shared/article-body/reader-slot/section-pages";
import { OFFLINE_REQUEST_HEADER } from "../../shared/offline-reader/offline-cache";
import { isPrefetchRequest } from "../../shared/prefetch-request";

interface BookRequest {
	req: Request;
	wordCount: number;
}

const MAX_OPENING_SHARE = 0.5;

function lengthOf({ start, end }: TextRange): number {
	return end - start;
}

export function opensOnSmallSection(text: BookTextIndex | undefined): boolean {
	if (text === undefined) return false;
	const whole = text.ranges.reduce((sum, range) => sum + lengthOf(range), 0);
	return text.ranges.slice(0, 1).every((opening) => lengthOf(opening) <= whole * MAX_OPENING_SHARE);
}

export function mayReadInSections({ req, wordCount }: BookRequest): boolean {
	return wordCount >= BOOK_MINIMUM_WORDS && nativeSurfaceOf(req) !== "android" && req.get(OFFLINE_REQUEST_HEADER) !== "1";
}

export function readsInSections({ req, wordCount, text }: BookRequest & { text: BookTextIndex | undefined }): boolean {
	return mayReadInSections({ req, wordCount }) && (!isNativeSurface(req) || opensOnSmallSection(text));
}

export function asksForWholeBook(req: Request): boolean {
	return isNativeSurface(req) && requestedReaderSection(req.query.section) === undefined;
}

export function appSectionAddress({ req, wordCount, appOrigin }: BookRequest & { appOrigin: string }): ((section: number) => string) | undefined {
	if (req.method !== "GET" || !mayReadInSections({ req, wordCount }) || !asksForWholeBook(req) || isPrefetchRequest(req)) return undefined;
	return (section) => {
		const address = new URL(req.originalUrl, appOrigin);
		address.searchParams.set("section", String(section));
		return `${address.pathname}${address.search}`;
	};
}
