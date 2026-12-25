import { parseHTML } from "linkedom";
import { decodeHtml } from "./decode-html";
import { ALLOWED_PROTOCOLS } from "./follow-redirects";
import { MAX_HTML_BYTES } from "./html-body-limit";
import { classifyMediaType } from "./media-type";
import { publisherPublicRefreshTarget } from "./publisher-public-refresh";

const REFRESH_DECLARATION = /^\s*[\d.]+(?:\s*[;,]\s*|\s+)url\s*=\s*(.+)$/is;
const LEADING_QUOTE = /^['"]/;

export function isTextlessOnceHidden(document: ReturnType<typeof parseHTML>["document"]): boolean {
	for (const hidden of document.querySelectorAll("title, script")) {
		hidden.remove();
	}
	return [...document.childNodes].map((node) => node.textContent).join("").trim() === "";
}

function attributeValue(element: { attributes: Iterable<{ name: string; value: string }> }, name: string): string {
	const attribute = [...element.attributes].find((candidate) => candidate.name.toLowerCase() === name);
	return attribute === undefined ? "" : attribute.value;
}

export function htmlDocumentOf(page: { response: Response; buffer: Buffer }): ReturnType<typeof parseHTML>["document"] | undefined {
	const { response, buffer } = page;
	if (buffer.byteLength > MAX_HTML_BYTES.bytes) return undefined;
	const contentType = response.headers.get("content-type") ?? "";
	if (classifyMediaType({ contentType, buffer }) !== "html") return undefined;
	return parseHTML(decodeHtml({ buffer, contentType })).document;
}

export function metaRefreshTarget(page: { response: Response; buffer: Buffer; documentUrl: string }): string | undefined {
	const { response, buffer, documentUrl } = page;
	if (!response.ok) return undefined;
	const document = htmlDocumentOf({ response, buffer });
	if (document === undefined) return undefined;
	const refreshes = [...document.querySelectorAll("meta")].filter((meta) => attributeValue(meta, "http-equiv").toLowerCase() === "refresh");
	const [refresh] = refreshes;
	if (refresh === undefined) return undefined;
	const declared = REFRESH_DECLARATION.exec(attributeValue(refresh, "content"))?.[1];
	if (declared === undefined) return undefined;
	const quote = LEADING_QUOTE.exec(declared)?.[0];
	const declaredTarget = quote === undefined ? declared : declared.slice(1).split(quote)[0];
	const target = URL.parse(declaredTarget, documentUrl);
	if (target === null) return undefined;
	if (!ALLOWED_PROTOCOLS.has(target.protocol)) return undefined;
	const publicTarget = publisherPublicRefreshTarget({ document, documentUrl, httpStatus: response.status, refreshCount: refreshes.length, declaration: attributeValue(refresh, "content"), declaredTarget, target });
	if (publicTarget !== undefined) return publicTarget;
	if (!isTextlessOnceHidden(document)) return undefined;
	return target.href;
}
