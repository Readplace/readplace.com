import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchReader } from "@packages/translations/hutch-reader";
import { ALERT_STYLES, render } from "@packages/web-shell";
import type { PageBody } from "@packages/web-shell";

import { VIEW_BOOK_STYLES } from "./book.styles";

const { t, tPlural } = readerTranslator(hutchReader);

const BOOK_TEMPLATE = readFileSync(join(__dirname, "book.template.html"), "utf-8");
const BOOK_STATUS_TEMPLATE = readFileSync(join(__dirname, "book-status.template.html"), "utf-8");
const BOOK_REFUSED_TEMPLATE = readFileSync(join(__dirname, "book-refused.template.html"), "utf-8");

export type BookLinkState = "reading" | "ready" | "failed" | "not-epub" | "waiting" | "not-link" | "stalled";

function stateLabels(): Record<BookLinkState, string> {
	return {
		reading: t("view.book.state.reading"),
		ready: t("view.book.state.ready"),
		failed: t("view.book.state.failed"),
		"not-epub": t("view.book.state.notEpub"),
		waiting: t("view.book.state.waiting"),
		"not-link": t("view.book.state.notLink"),
		stalled: t("view.book.state.stalled"),
	};
}

export interface BookLinkAction {
	readonly key: string;
	readonly label: string;
	readonly href: string;
}

export interface BookEntry {
	readonly label: string;
	readonly href: string | undefined;
	readonly state: BookLinkState;
	readonly notes: readonly string[];
	readonly actions: readonly BookLinkAction[];
}

export function renderBookStatus(input: {
	entries: readonly BookEntry[];
	pollUrl: string | undefined;
	downloadParams: readonly [string, string][];
}): string {
	const ready = input.entries.some((entry) => entry.state === "ready");
	const settled = !input.entries.some((entry) => entry.state === "reading");
	const leftOut = input.entries.filter((entry) => entry.state !== "ready").map((entry) => entry.label);
	const labels = stateLabels();
	return render(BOOK_STATUS_TEMPLATE, {
		status: settled ? "settled" : "reading",
		pollUrl: input.pollUrl,
		entries: input.entries.map((entry) => ({ ...entry, stateLabel: labels[entry.state] })),
		downloadClass: settled && ready ? "view-book__download--visible" : "view-book__download--hidden",
		downloadParams: input.downloadParams.map(([name, value]) => ({ name, value })),
		leftOutLine: tPlural("view.book.leftOut", { count: leftOut.length }),
		leftOut,
	});
}

function bookSeo() {
	return {
		title: t("view.book.seoTitle"),
		description: t("view.book.seoDescription"),
		canonicalUrl: "https://readplace.com/article-to-epub",
		robots: "noindex, nofollow",
	} as const;
}

export function ViewBookPage(input: { linkCount: number; status: string; notices: readonly string[]; dailySaveNoticeHtml?: string }): PageBody {
	return {
		seo: bookSeo(),
		styles: ALERT_STYLES + VIEW_BOOK_STYLES,
		bodyClass: "page-view-book",
		content: {
			html: render(BOOK_TEMPLATE, {
				lede: tPlural("view.book.lede", { count: input.linkCount }),
				notices: input.notices,
				dailySaveNoticeHtml: input.dailySaveNoticeHtml,
				status: input.status,
			}),
		},
	};
}

export type BookRefusal = "too-many" | "too-long" | "empty";

export function ViewBookRefusedPage(input: { reason: BookRefusal; cap: number; links: string }): PageBody {
	const refusals: Record<BookRefusal, string> = {
		"too-many": t("view.book.refused.tooMany", { cap: String(input.cap) }),
		"too-long": t("view.book.refused.tooLong"),
		empty: t("view.book.refused.empty"),
	};
	return {
		seo: bookSeo(),
		styles: VIEW_BOOK_STYLES,
		bodyClass: "page-view-book",
		content: {
			html: render(BOOK_REFUSED_TEMPLATE, { reason: input.reason, refusal: refusals[input.reason], links: input.links }),
		},
		statusCode: 422,
	};
}

export function bookEpubTitle(chapterCount: number): string {
	return tPlural("view.book.epubTitle", { count: chapterCount });
}

export function bookCopy() {
	return {
		tooLong: t("view.book.tooLong"),
		network: t("view.book.waiting.network"),
		later: t("view.book.waiting.later"),
		signup: t("view.book.waiting.signup"),
		login: t("view.book.waiting.login"),
		dailyLimit: t("reader.dailySaveLimit.body"),
		retry: (wait: string) => t("view.book.waiting.retry", { wait }),
	} as const;
}
