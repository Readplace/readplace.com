import assert from "node:assert";
import { translator } from "@packages/translations";
import { browserExtension } from "@packages/translations/browser-extension";
import type { SupportedLocale } from "@packages/translations/locale";
import { iconSvg } from "@packages/ui-icons";
import { renderIllustration } from "@packages/web-shell";
import { SYSTEM_THEME_VARIABLES } from "@packages/web-shell/design-system.styles";

export type PopupUtmSource = "chrome-extension" | "firefox-extension";

const APP_ORIGIN = "https://readplace.com";

function escapedText(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#x27;");
}

function trackedHref(input: { path: string; utmSource: PopupUtmSource; utmContent: string }): string {
	const url = new URL(input.path, APP_ORIGIN);
	const tracking = {
		utm_source: input.utmSource,
		utm_medium: "extension",
		utm_content: input.utmContent,
	};
	for (const [key, value] of Object.entries(tracking)) url.searchParams.set(key, value);
	return url.href.replaceAll("&", "&amp;");
}

export function renderPopupTemplate(input: {
	template: string;
	utmSource: PopupUtmSource;
	locale: SupportedLocale;
}): string {
	const { t } = translator(browserExtension, input.locale);
	const values: Record<string, string> = {
		brandHomeHref: trackedHref({ path: "/", utmSource: input.utmSource, utmContent: "brand-home" }),
		allReadlistHref: trackedHref({ path: "/queue", utmSource: input.utmSource, utmContent: "save-all-result" }),
		openReadlistHref: trackedHref({ path: "/queue?queue=default", utmSource: input.utmSource, utmContent: "open-readlist" }),
		checkIcon: iconSvg("check"),
		errorIcon: iconSvg("x-circle"),
		warningIcon: iconSvg("alert-triangle"),
		searchIcon: iconSvg("search"),
		searchLabel: escapedText(t("popup.search.label")),
		noMatchesText: escapedText(t("popup.search.noMatches")),
		savingTabsTitle: escapedText(t("popup.saveAll.title.saving")),
		loadingText: escapedText(t("popup.list.loading")),
		countTwin: escapedText(t("popup.saveAll.count.capturing", { sent: 999, total: 999, capturing: 999 })),
		emptyArt: renderIllustration("book-lightbulb"),
		visitHomeLabel: escapedText(t("popup.login.visitHome")),
		signInLabel: escapedText(t("popup.login.signIn")),
		saveHintBefore: escapedText(t("popup.shortcutHint.save.before")),
		saveHintAfter: escapedText(t("popup.shortcutHint.save.after")),
		saveAllFailureBody: escapedText(t("popup.saveAll.failureBody")),
		continueLabel: escapedText(t("popup.saveAll.continueInBackground")),
		viewAllLabel: escapedText(t("popup.saveAll.viewAll")),
		saveAllHintBefore: escapedText(t("popup.shortcutHint.saveAll.before")),
		saveAllHintAfter: escapedText(t("popup.shortcutHint.saveAll.after")),
		saveAllButtonTitle: escapedText(t("popup.saveAll.buttonTitle")),
		saveAllButtonUncounted: escapedText(t("popup.saveAll.buttonUncounted")),
		saveAllButtonTail: escapedText(t("popup.saveAll.buttonTail")),
		signOutLabel: escapedText(t("popup.list.signOut")),
		listRetryLabel: escapedText(t("popup.listError.retry")),
		paginationLabel: escapedText(t("popup.pagination.label")),
		emptyTitle: escapedText(t("popup.list.emptyTitle")),
		saveFailedBody: escapedText(t("popup.save.failedBody")),
		saveRetryLabel: escapedText(t("popup.save.retry")),
		loginFailedTitle: escapedText(t("popup.login.failedTitle")),
		loginFailedBody: escapedText(t("popup.login.failedBody")),
		saveAllBackgroundHint: escapedText(t("popup.saveAll.backgroundHint")),
		emptyBody: escapedText(t("popup.list.emptyBody")),
		savingStatus: escapedText(t("popup.save.saving")),
		saveFailedTitle: escapedText(t("popup.save.failedTitle")),
		themeTokens: SYSTEM_THEME_VARIABLES,
	};
	const rendered = Object.entries(values).reduce(
		(html, [name, value]) => html.replaceAll(`{{${name}}}`, value),
		input.template,
	);
	assert(!rendered.includes("{{"), "the popup template names a placeholder the build does not fill");
	return rendered;
}
