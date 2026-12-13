import type { DisplayableReadTime, ItemMedia, Minutes } from "@packages/domain/article";
import type { MediaKindName } from "@packages/media-contracts";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import type { IconName } from "@packages/ui-icons";
import { readTimeLabel } from "../../../shared/displayable-read-time";

export interface CardKind {
	name: MediaKindName;
	label: string;
	icon: IconName;
}

interface KindLabelInput {
	label: string;
	estimatedReadTime: Minutes;
	wordCount: number;
	sectionCount: number | undefined;
	readTime: DisplayableReadTime | undefined;
}

type KindLabel = (input: KindLabelInput) => string;

const { t, tPlural } = readerTranslator(hutchReadlist);

const KIND_BADGE_ICON: Record<MediaKindName, IconName> = { book: "book", audio: "headphones", video: "video" };

function kindLabel(): Record<MediaKindName, string> {
	return {
		book: t("readlistCard.kind.book"),
		audio: t("readlistCard.kind.audio"),
		video: t("readlistCard.kind.video"),
	};
}

const timedKindLabel: KindLabel = ({ label, readTime }) =>
	[label, readTime?.label].filter((part) => part !== undefined).join(" · ");

const CARD_KIND_LABEL: Record<MediaKindName, KindLabel> = {
	book: ({ label, estimatedReadTime, wordCount, sectionCount }) =>
		[label, sectionCount === undefined ? undefined : tPlural("readlistCard.chapters", { count: sectionCount }), wordCount > 0 ? readTimeLabel(estimatedReadTime) : undefined]
			.filter((part) => part !== undefined)
			.join(" · "),
	audio: timedKindLabel,
	video: timedKindLabel,
};

export function cardKindOf(article: { media?: ItemMedia }): { kind: CardKind } | undefined {
	if (article.media === undefined) return undefined;
	const name = article.media.kind;
	return { kind: { name, label: kindLabel()[name], icon: KIND_BADGE_ICON[name] } };
}

export function cardKindLabel(input: Omit<KindLabelInput, "label"> & { kind: CardKind }): string {
	const { kind, ...rest } = input;
	return CARD_KIND_LABEL[kind.name]({ ...rest, label: kind.label });
}
