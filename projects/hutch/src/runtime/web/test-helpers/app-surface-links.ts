const URL_ATTRIBUTES = ["href", "action", "formaction", "hx-get", "hx-post", "hx-push-url"] as const;

type UrlAttribute = (typeof URL_ATTRIBUTES)[number];

const PARSE_ORIGIN = "https://readplace.test";

function isOwnPath(value: string): boolean {
	return value.startsWith("/") && !value.startsWith("//");
}

function owningForm(element: Element): HTMLFormElement | null {
	const formId = element.getAttribute("form");
	return formId === null ? element.closest("form") : element.ownerDocument.querySelector<HTMLFormElement>(`form[id="${formId}"]`);
}

function methodOf(element: Element, attribute: UrlAttribute): string {
	if (attribute === "hx-get") return "get";
	if (attribute === "formaction") return element.getAttribute("formmethod") ?? owningForm(element)?.method ?? "";
	if (attribute === "action") return element.getAttribute("method") ?? "get";
	return "";
}

function carried(params: Iterable<[string, string]>, expected: URLSearchParams): boolean {
	const present = new Set(Array.from(params, ([name, value]) => `${name}=${value}`));
	return Array.from(expected).every(([name, value]) => present.has(`${name}=${value}`));
}

function formFields(form: HTMLFormElement | null): [string, string][] {
	if (form === null) return [];
	const inside = Array.from(form.querySelectorAll<HTMLInputElement>("input[type=hidden]"));
	const outside = form.id === "" ? [] : Array.from(form.ownerDocument.querySelectorAll<HTMLInputElement>(`input[type=hidden][form="${form.id}"]`));
	return [...inside, ...outside].map((field) => [field.name, field.value]);
}

export function unmarkedDestinations(doc: Document, surfaceQuery: string): string[] {
	const expected = new URLSearchParams(surfaceQuery);
	const page = doc.querySelector("main") ?? doc.body;
	const elements = Array.from(page.querySelectorAll(URL_ATTRIBUTES.map((attribute) => `[${attribute}]`).join(",")));
	return elements.flatMap((element) =>
		URL_ATTRIBUTES.flatMap((attribute) => {
			const value = element.getAttribute(attribute) ?? "";
			if (!isOwnPath(value)) return [];
			const byQuery = carried(new URL(value, PARSE_ORIGIN).searchParams, expected);
			const byFields = methodOf(element, attribute).toLowerCase() === "get" && carried(formFields(owningForm(element)), expected);
			return byQuery || byFields ? [] : [`${element.tagName.toLowerCase()}[${attribute}="${value}"]`];
		}),
	);
}
