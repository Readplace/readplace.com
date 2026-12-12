import { type DisplayableReadTime, type Minutes, readTimeMinutes } from "@packages/domain/article";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchReadlist } from "@packages/translations/hutch-readlist";

const { t } = translator(hutchReadlist, DEFAULT_LOCALE);

export function readTimeLabel(minutes: Minutes): string {
	const hours = Math.floor(minutes / 60);
	const rest = minutes % 60;
	if (hours === 0) return t("readlistCard.readTime.minutes", { minutes: rest });
	if (rest === 0) return t("readlistCard.readTime.hours", { hours });
	return t("readlistCard.readTime.hoursAndMinutes", { hours, minutes: rest });
}

export function displayableReadTime(article: {
	metadata: { wordCount: number };
	estimatedReadTime: Minutes;
}): DisplayableReadTime | undefined {
	const minutes = readTimeMinutes(article);
	if (minutes === undefined) return undefined;
	return { value: String(minutes), label: readTimeLabel(minutes) };
}
