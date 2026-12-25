import type { Request } from "express";
import { type ReaderSectionRequest, requestedReaderSection } from "../../shared/article-body/reader-slot/section-pages";

const PARSE_ORIGIN = "https://readplace.invalid";

function pageOf(req: Request): URL | undefined {
	const page = req.get("HX-Current-URL");
	return page !== undefined && URL.canParse(page) ? new URL(page) : undefined;
}

export function readingSectionOf(req: Request): ReaderSectionRequest {
	return requestedReaderSection(pageOf(req)?.searchParams.get("section"));
}

export function returnInReadingSection(req: Request, returnPath: string): string {
	const section = readingSectionOf(req);
	const address = new URL(returnPath, PARSE_ORIGIN);
	if (section === undefined || pageOf(req)?.pathname !== address.pathname) return returnPath;
	address.searchParams.set("section", String(section));
	return `${address.pathname}${address.search}`;
}
