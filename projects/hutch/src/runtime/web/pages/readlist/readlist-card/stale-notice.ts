import assert from "node:assert";
import type { MediaKindName } from "@packages/media-contracts";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import Handlebars from "handlebars";

const { t } = translator(hutchReadlist, DEFAULT_LOCALE);

const STILL_PREPARING_NOTICE: Record<MediaKindName, string> = {
	book: t("readlistCard.stale.preparing.book"),
	audio: t("readlistCard.stale.preparing.audio"),
	video: t("readlistCard.stale.preparing.video"),
};

export function staleNoticeHtml(params: {
	url: string;
	siteName: string;
	hasOrigin: boolean;
	kind: MediaKindName | undefined;
}): string {
	const { escapeExpression } = Handlebars.Utils;
	if (!params.hasOrigin) {
		assert(params.kind, "a private item always carries a media kind");
		return escapeExpression(STILL_PREPARING_NOTICE[params.kind]);
	}
	const link = params.siteName ? t("readlistCard.stale.link.site", { site: params.siteName }) : t("readlistCard.stale.link.source");
	return `${escapeExpression(t("readlistCard.stale.before"))}<a href="${escapeExpression(params.url)}" target="_blank" rel="noopener">${escapeExpression(link)}</a>`;
}
