import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hutchReader } from "@packages/translations/hutch-reader";
import { readerTranslator } from "@packages/translations/reader-locale";
import type { PageBody } from "@packages/web-shell";
import { PAGINATION_STYLES, render, renderIllustration } from "@packages/web-shell";
import { HIGHLIGHT_NOTE_STYLES } from "../../shared/article-body/highlights/highlight-note.styles";
import { ALL_HIGHLIGHTS_STYLES } from "./all-highlights.styles";
import type { AllHighlightsPagerState, AllHighlightsViewModel } from "./all-highlights.view-model";

const { t } = readerTranslator(hutchReader);

const ALL_HIGHLIGHTS_TEMPLATE = readFileSync(join(__dirname, "all-highlights.template.html"), "utf-8");

const PAGER_CLASS: Record<AllHighlightsPagerState, string> = {
	visible: "pagination pagination--visible",
	hidden: "pagination pagination--hidden",
};

export function AllHighlightsPage(vm: AllHighlightsViewModel): PageBody {
	return {
		seo: {
			title: t("highlightsPage.seoTitle"),
			description: t("highlightsPage.seoDescription"),
			canonicalUrl: "/highlights",
			robots: "noindex, nofollow",
		},
		styles: `${HIGHLIGHT_NOTE_STYLES}\n${PAGINATION_STYLES}\n${ALL_HIGHLIGHTS_STYLES}`,
		bodyClass: "page-highlights",
		content: {
			html: render(ALL_HIGHLIGHTS_TEMPLATE, {
				...vm,
				pagerClass: PAGER_CLASS[vm.pager.state],
				emptyIllustrationHtml: renderIllustration("book-lightbulb"),
			}),
		},
	};
}
