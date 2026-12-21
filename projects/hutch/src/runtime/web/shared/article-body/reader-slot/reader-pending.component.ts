import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { CrawlRemainingEstimate } from "@packages/domain/article";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchReader } from "@packages/translations/hutch-reader";
import { render } from "@packages/web-shell";
import { renderCrawlEstimate } from "../../crawl-estimate/crawl-estimate.component";
import { renderHiddenProgressBar, renderProgressBar } from "../progress-bar.component";

const TEMPLATE = readFileSync(
	join(__dirname, "reader-pending.template.html"),
	"utf-8",
);

const { t } = readerTranslator(hutchReader);

function readerPendingTitle(): string {
	return t("articleBody.readerPending.title");
}
export function readerPendingDescription(): string {
	return t("articleBody.readerPending.description");
}
function readerCapturingTitle(): string {
	return t("articleBody.readerPending.capturingTitle");
}
const TITLE_ID = "article-body-reader-pending-title";
const ESTIMATE_KEY = "reader";

export type ReaderPendingInput =
	| { kind: "bookmark"; pollUrl: string; url: string; oob?: boolean }
	| {
			kind: "crawl";
			/** The next polling URL. Required: pending-without-poll is now handled
			 * by the slot dispatcher routing to `renderReaderFailed({ variant: "slow" })`. */
			pollUrl: string;
			pct: number;
			estimate: CrawlRemainingEstimate | undefined;
			descriptions: readonly string[];
			oob?: boolean;
		}
	| { kind: "capture"; pollUrl: string; oob?: boolean };

export function renderReaderPending(input: ReaderPendingInput): string {
	if (input.kind === "bookmark") {
		return render(TEMPLATE, {
			title: t("articleBody.readerFailed.title.linkSaved"),
			titleId: TITLE_ID,
			descriptions: [t("articleBody.readerPending.bookmark")],
			pollUrl: input.pollUrl,
			oob: input.oob === true,
			originalUrl: input.url,
		});
	}
	const panel =
		input.kind === "crawl"
			? {
					title: readerPendingTitle(),
					descriptions: input.descriptions,
					progressHtml: renderProgressBar({ axis: "reader", pct: input.pct, labelledBy: TITLE_ID }),
					estimateHtml: renderCrawlEstimate({ key: ESTIMATE_KEY, estimate: input.estimate }),
				}
			: {
					title: readerCapturingTitle(),
					descriptions: [],
					progressHtml: renderHiddenProgressBar({ axis: "reader" }),
					estimateHtml: renderCrawlEstimate({ key: ESTIMATE_KEY, estimate: undefined }),
				};
	return render(TEMPLATE, {
		pollUrl: input.pollUrl,
		oob: input.oob === true,
		titleId: TITLE_ID,
		...panel,
	});
}
