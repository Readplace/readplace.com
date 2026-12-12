import assert from "node:assert";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import Handlebars from "handlebars";

const { t } = translator(hutchReadlist, DEFAULT_LOCALE);

export function staleNoticeHtml(params: {
	url: string;
	siteName: string;
	hasOrigin: boolean;
	kindNoun: string | undefined;
}): string {
	const { escapeExpression } = Handlebars.Utils;
	if (!params.hasOrigin) {
		assert(params.kindNoun, "a private item always carries a media kind");
		return `Taking a while — we're still preparing this ${escapeExpression(params.kindNoun)}.`;
	}
	const link = params.siteName ? t("readlistCard.stale.link.site", { site: params.siteName }) : t("readlistCard.stale.link.source");
	return `${escapeExpression(t("readlistCard.stale.before"))}<a href="${escapeExpression(params.url)}" target="_blank" rel="noopener">${escapeExpression(link)}</a>`;
}
