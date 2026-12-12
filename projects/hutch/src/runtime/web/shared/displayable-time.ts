import assert from "node:assert";
import { parseYouTubeEmbed } from "@packages/crawl-article";
import type { DisplayableReadTime, EnclosureRead } from "@packages/domain/article";
import { MEDIA_KINDS } from "@packages/media-contracts";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import { displayableReadTime } from "./displayable-read-time";

const { t } = translator(hutchReadlist, DEFAULT_LOCALE);

function listenTimeOf(mediaType: string): (seconds: number) => number {
	const manifest = [...MEDIA_KINDS.values()].find((kind) => mediaType in kind.accepts);
	assert(manifest?.listenTime, `no media kind gives ${mediaType} a listen time`);
	return manifest.listenTime;
}

type TimedArticle = Parameters<typeof displayableReadTime>[0] & { url: string };

export function displayableArticleReadTime(article: TimedArticle): DisplayableReadTime | undefined {
	if (parseYouTubeEmbed(article.url)?.kind === "video") return undefined;
	return displayableReadTime(article);
}

export function displayableTime(input: {
	article: TimedArticle;
	enclosure: EnclosureRead;
}): DisplayableReadTime | undefined {
	if (input.enclosure.kind === "absent") return displayableArticleReadTime(input.article);
	const { mediaType, durationSeconds } = input.enclosure.enclosure;
	const minutes = String(listenTimeOf(mediaType)(durationSeconds));
	return { value: minutes, label: t("readlistCard.listenTime", { minutes }) };
}
