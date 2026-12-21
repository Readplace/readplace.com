import { isSupportedLocale } from "@packages/translations/locale";

export interface AccountLocaleDeps {
	document: Document;
}

function contentLanguageOf(event: Event): unknown {
	const request: unknown = Reflect.get(Object(Reflect.get(event, "detail")), "xhr");
	const readHeader: unknown = Reflect.get(Object(request), "getResponseHeader");
	return typeof readHeader === "function" ? Reflect.apply(readHeader, request, ["Content-Language"]) : undefined;
}

export function initAccountLocale(deps: AccountLocaleDeps): void {
	deps.document.addEventListener("htmx:beforeSwap", (event) => {
		const locale = contentLanguageOf(event);
		if (!isSupportedLocale(locale)) return;
		deps.document.documentElement.lang = locale;
	});
}
