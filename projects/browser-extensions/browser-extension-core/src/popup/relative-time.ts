import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { browserExtension } from "@packages/translations/browser-extension";

const { t } = translator(browserExtension, DEFAULT_LOCALE);

export function relativeTime(date: Date): string {
	const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
	if (seconds < 60) return t("popup.relativeTime.justNow");
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return t("popup.relativeTime.minutes", { count: minutes });
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return t("popup.relativeTime.hours", { count: hours });
	const days = Math.floor(hours / 24);
	if (days < 30) return t("popup.relativeTime.days", { count: days });
	const months = Math.floor(days / 30);
	if (months < 12) return t("popup.relativeTime.months", { count: months });
	return t("popup.relativeTime.years", { count: Math.floor(months / 12) });
}
