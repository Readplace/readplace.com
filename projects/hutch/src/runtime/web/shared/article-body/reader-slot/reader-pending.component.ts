import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { CrawlRemainingEstimate } from "@packages/domain/article";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchReader } from "@packages/translations/hutch-reader";
import { render } from "@packages/web-shell";
import { renderCrawlEstimate } from "../../crawl-estimate/crawl-estimate.component";
import { renderHiddenProgressBar, renderProgressBar } from "../progress-bar.component";

const TEMPLATE = readFileSync(
	join(__dirname, "reader-pending.template.html"),
	"utf-8",
);

const { t } = translator(hutchReader, DEFAULT_LOCALE);

const READER_PENDING_TITLE = t("articleBody.readerPending.title");
export const READER_PENDING_DESCRIPTION = t("articleBody.readerPending.description");
const READER_CAPTURING_TITLE = t("articleBody.readerPending.capturingTitle");
const TITLE_ID = "article-body-reader-pending-title";
const ESTIMATE_KEY = "reader";

export type ReaderPendingInput =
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
	const panel =
		input.kind === "crawl"
			? {
					title: READER_PENDING_TITLE,
					descriptions: input.descriptions,
					progressHtml: renderProgressBar({ axis: "reader", pct: input.pct, labelledBy: TITLE_ID }),
					estimateHtml: renderCrawlEstimate({ key: ESTIMATE_KEY, estimate: input.estimate }),
				}
			: {
					title: READER_CAPTURING_TITLE,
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
