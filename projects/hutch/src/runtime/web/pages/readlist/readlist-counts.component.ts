import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import { render, withInternalTracking } from "@packages/web-shell";

import { renderReadlistTabTotal } from "./readlist-tab-total.component";
import { type ReadlistUrlState, buildReadlistUrl } from "./readlist.url";

const TEMPLATE = readFileSync(join(__dirname, "readlist-counts.template.html"), "utf-8");

const PAGE_WINDOW = 1;

const { t } = readerTranslator(hutchReadlist);

export interface ReadlistPageLink {
	number: number;
	label: string;
	href?: string;
	isCurrent: boolean;
	isGap: boolean;
	spanClass: string;
}

export interface ReadlistCountsDisplayModel {
	countHtml: string;
	showingLabel: string;
	pages: readonly ReadlistPageLink[];
}

export function showingLabel(input: { rowsOnPage: number; total?: number }): string {
	return input.total === undefined
		? t("readlistCounts.showing", { count: input.rowsOnPage })
		: t("readlistCounts.showingOf", { count: input.rowsOnPage, total: input.total });
}

function pageNumbersToShow(current: number, totalPages: number): number[] {
	const wanted = new Set<number>([1, totalPages]);
	for (let page = current - PAGE_WINDOW; page <= current + PAGE_WINDOW; page += 1) {
		if (page >= 1 && page <= totalPages) wanted.add(page);
	}
	return [...wanted].sort((a, b) => a - b);
}

export function buildReadlistPageLinks(input: {
	page: number;
	totalPages: number;
	hrefFor: (page: number) => string;
}): ReadlistPageLink[] {
	assert(input.totalPages >= 1, "a listing always has at least one page");
	const current = Math.min(input.page, input.totalPages);
	const links: ReadlistPageLink[] = [];
	let previous = 0;
	for (const number of pageNumbersToShow(current, input.totalPages)) {
		if (number - previous > 1) {
			links.push({
				number: 0,
				label: "…",
				isCurrent: false,
				isGap: true,
				spanClass: "pagination__gap",
			});
		}
		const isCurrent = number === current;
		links.push({
			number,
			label: String(number),
			isCurrent,
			isGap: false,
			spanClass: "pagination__page pagination__page--current",
			...(isCurrent ? {} : { href: input.hrefFor(number) }),
		});
		previous = number;
	}
	return links;
}

export function toReadlistCountsDisplayModel(input: {
	filters: ReadlistUrlState;
	tabTotal: number;
	pageSize: number;
}): ReadlistCountsDisplayModel {
	const totalPages = Math.max(1, Math.ceil(input.tabTotal / input.pageSize));
	const current = Math.min(input.filters.page, totalPages);
	const rowsBefore = (current - 1) * input.pageSize;
	const rowsOnPage = Math.max(0, Math.min(input.pageSize, input.tabTotal - rowsBefore));
	return {
		countHtml: renderReadlistTabTotal({ total: input.tabTotal, oob: true }),
		showingLabel: showingLabel({ rowsOnPage, total: input.tabTotal }),
		pages: buildReadlistPageLinks({
			page: input.filters.page,
			totalPages,
			hrefFor: (page) =>
				withInternalTracking(buildReadlistUrl({ ...input.filters, page }), {
					source: "queue-pagination",
					content: `page-${page}`,
				}),
		}),
	};
}

export function renderReadlistCounts(displayModel: ReadlistCountsDisplayModel): string {
	return render(TEMPLATE, displayModel);
}
