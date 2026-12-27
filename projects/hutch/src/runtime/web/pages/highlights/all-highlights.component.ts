import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hutchReader } from "@packages/translations/hutch-reader";
import { readerTranslator } from "@packages/translations/reader-locale";
import type { PageBody } from "@packages/web-shell";
import { render, renderIllustration } from "@packages/web-shell";
import { HIGHLIGHT_NOTE_STYLES } from "../../shared/article-body/highlights/highlight-note.styles";
import { ALL_HIGHLIGHTS_STYLES } from "./all-highlights.styles";
import type { AllHighlightsViewModel } from "./all-highlights.view-model";

const { t } = readerTranslator(hutchReader);

const ALL_HIGHLIGHTS_TEMPLATE = readFileSync(join(__dirname, "all-highlights.template.html"), "utf-8");

export function AllHighlightsPage(vm: AllHighlightsViewModel): PageBody {
	return {
		seo: {
			title: t("highlightsPage.seoTitle"),
			description: t("highlightsPage.seoDescription"),
			canonicalUrl: "/highlights",
			robots: "noindex, nofollow",
		},
		styles: `${HIGHLIGHT_NOTE_STYLES}\n${ALL_HIGHLIGHTS_STYLES}`,
		bodyClass: "page-highlights",
		content: {
			html: render(ALL_HIGHLIGHTS_TEMPLATE, {
				...vm,
				emptyIllustrationHtml: renderIllustration("book-lightbulb"),
			}),
		},
	};
}
