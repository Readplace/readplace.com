import type { AdvertisedClientNameInGroup } from "@packages/supported-clients";
import { common } from "@packages/translations/common";
import { formatTagOf } from "@packages/translations/locale";
import { currentReaderLocale, readerTranslator } from "@packages/translations/reader-locale";
import type { ClickSurface } from "../../internal-link-tracking";
import { render } from "../../render";
import { EXTENSION_SUGGESTION_BANNER_TEMPLATE } from "./extension-suggestion-banner.template";

export const EXTENSION_SUGGESTION_BANNER_SCRIPT = `<script src="/client-dist/extension-suggestion-banner.client.js" defer></script>`;

const { t } = readerTranslator(common);

/**
 * How this banner names the save surfaces it points at. It pitches only the
 * content-capture clients — they are the only ones that grab the full page a
 * url-only save missed; an AI assistant over MCP saves URLs too, so it can't
 * help here. Keyed per ADVERTISED client rather than per group, so a client
 * starting or stopping being advertised is a compile error here until the
 * banner's wording is reconsidered — a group-level noun once had this banner
 * pitching "phone apps" while the only phone app anyone could install was the
 * iPhone one.
 */
function contentCapturePhrase(): string {
	const nouns = {
		firefox: t("clients.fullPageCaptureNouns.firefox"),
		chrome: t("clients.fullPageCaptureNouns.chrome"),
		iphone: t("clients.fullPageCaptureNouns.iphone"),
		android: t("clients.fullPageCaptureNouns.android"),
	} satisfies Record<
		AdvertisedClientNameInGroup<"browserExtension"> | AdvertisedClientNameInGroup<"nativeApp">,
		string
	>;
	return new Intl.ListFormat(formatTagOf(currentReaderLocale()), { type: "disjunction" }).format([...new Set(Object.values(nouns))]);
}

function renderTemplate(input: {
	show: boolean;
	extensionInstalled: boolean;
	oob: boolean;
	clickSurface: ClickSurface | undefined;
}): string {
	return render(EXTENSION_SUGGESTION_BANNER_TEMPLATE, {
		show: input.show ? "true" : "false",
		extensionInstalled: input.extensionInstalled,
		clientsPhrase: contentCapturePhrase(),
		oob: input.oob,
		clickSurface: input.clickSurface,
	});
}

export function renderExtensionSuggestionBanner(input: {
	show: boolean;
	extensionInstalled: boolean;
	clickSurface: ClickSurface | undefined;
}): string {
	return renderTemplate({
		show: input.show,
		extensionInstalled: input.extensionInstalled,
		oob: false,
		clickSurface: input.clickSurface,
	});
}

export function renderExtensionSuggestionBannerOob(input: {
	show: boolean;
	extensionInstalled: boolean;
}): string {
	return renderTemplate({
		show: input.show,
		extensionInstalled: input.extensionInstalled,
		oob: true,
		clickSurface: undefined,
	});
}
