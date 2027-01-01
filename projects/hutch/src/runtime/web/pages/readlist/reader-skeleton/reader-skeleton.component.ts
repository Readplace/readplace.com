import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, withInternalTracking } from "@packages/web-shell";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import { readerTranslator } from "@packages/translations/reader-locale";
import type { CspNonce } from "@packages/web-shell";
import type { TextSize } from "@packages/domain/user";
import { ARTICLE_FRAME_STYLES } from "../../../shared/article-body/article-frame.styles";
import { CRAWL_ESTIMATE_SCRIPT } from "../../../shared/crawl-estimate/crawl-estimate.component";
import { READLIST_PICKER_SCRIPT } from "../../../shared/article-body/reader-actions/reader-actions.component";
import { TEXT_SIZE_SCRIPT } from "../../../shared/article-body/reader-actions/text-size-row.component";
import { HIGHLIGHT_TOOLBAR_SCRIPT } from "../../../shared/article-body/highlights/highlight-toolbar.component";
import {
	CAPTURE_FAILED_RELAY_SCRIPT,
	READER_IMAGE_BOXES_SCRIPT,
} from "../../../shared/article-body/reader-slot/reader-slot.component";
import { SUMMARY_TOGGLE_SCRIPT } from "../../../shared/article-body/summary-slot/summary-slot.component";
import { REPORT_ARTICLE_SCRIPT } from "../../../shared/report-article/report-article-dialog.component";
import { READING_PLACE_SCRIPT } from "../../../shared/article-body/reading-place/reading-place.component";
import { TABLE_OF_CONTENTS_SCRIPT } from "../../../shared/article-body/table-of-contents/table-of-contents.component";
import { RAIL_SCROLL_SCRIPT } from "../../../shared/reading-layout/rail-scroll-script";
import { READING_LAYOUT_STYLES } from "../../../shared/reading-layout/reading-layout.styles";
import { SHARE_DIALOG_SCRIPT } from "../../../shared/share-dialog/share-dialog.component";
import { PLAYER_SCRIPT } from "../../../shared/player/player.component";
import { OFFLINE_READER_SCRIPT } from "../../../shared/offline-reader/offline-reader-script";
import { READER_OPEN_SCRIPT } from "../../../shared/reader-open/reader-open-script";
import { READER_EXIT_CONFIRM_SCRIPT } from "../../reader/reader-exit-confirm.component";
import { READER_TOP_SCRIPT } from "../../reader/reader-top-script";
import { readerMainClass } from "../../reader/reader-main-class.component";
import { READER_ONLY_STYLES } from "../../reader/reader.styles";

const { t } = readerTranslator(hutchReadlist);

const TEMPLATE = readFileSync(join(__dirname, "reader-skeleton.template.html"), "utf-8");
const SKELETON_ONLY_STYLES = readFileSync(join(__dirname, "reader-skeleton.styles.css"), "utf-8");

const SKELETON_STYLES = ARTICLE_FRAME_STYLES + READING_LAYOUT_STYLES + READER_ONLY_STYLES + SKELETON_ONLY_STYLES;

const VIEW_BACK_HREF = withInternalTracking("/queue", { source: "reader", content: "back-top" });

export function viewBackLink() {
	return { topHref: VIEW_BACK_HREF, label: t("readlistReaderSkeleton.back") };
}

export const READER_PAGE_SCRIPTS =
	READER_IMAGE_BOXES_SCRIPT +
	SHARE_DIALOG_SCRIPT +
	SUMMARY_TOGGLE_SCRIPT +
	REPORT_ARTICLE_SCRIPT +
	CAPTURE_FAILED_RELAY_SCRIPT +
	CRAWL_ESTIMATE_SCRIPT +
	READLIST_PICKER_SCRIPT +
	TEXT_SIZE_SCRIPT +
	READER_EXIT_CONFIRM_SCRIPT +
	READER_OPEN_SCRIPT +
	OFFLINE_READER_SCRIPT +
	RAIL_SCROLL_SCRIPT +
	READER_TOP_SCRIPT +
	TABLE_OF_CONTENTS_SCRIPT +
	READING_PLACE_SCRIPT +
	HIGHLIGHT_TOOLBAR_SCRIPT +
	PLAYER_SCRIPT;

export function renderReaderSkeleton(options: { cspNonce: CspNonce; textSize: TextSize | undefined }): string {
	return render(TEMPLATE, {
		mainClass: readerMainClass(options.textSize),
		cspNonce: options.cspNonce,
		styles: SKELETON_STYLES,
		backHref: VIEW_BACK_HREF,
		backLabel: viewBackLink().label,
	});
}
