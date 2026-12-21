import type { SavedArticle } from "@packages/domain/article";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchReader } from "@packages/translations/hutch-reader";

const { t } = readerTranslator(hutchReader);

export function cardSuggestionLabel(article: Pick<SavedArticle, "provenance">): string | undefined {
	return article.provenance?.kind === "hn-suggestion" ? t("articleBody.provenance.hnSuggestion") : undefined;
}
