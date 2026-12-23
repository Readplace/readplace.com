import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchReader } from "@packages/translations/hutch-reader";
import { parseFragmentRoot } from "../parse-fragment-root";
import { MEDIA_SELECTOR, visibleText } from "./visible-text";

const { t } = readerTranslator(hutchReader);

const UNSAVED_IMAGE_SELECTOR = "img:not([src]):not([srcset])";
const UNSAVED_IMAGE_LINK_ATTRIBUTE = "data-reader-image-unsaved";
const IMAGE_DESCRIPTION_ATTRIBUTE = "data-reader-image-description";
const MAX_ICON_WIDTH_PX = 64;

function isIcon(image: Element): boolean {
	const width = Number(image.getAttribute("width"));
	return width > 0 && width <= MAX_ICON_WIDTH_PX;
}

function isOnlyContentOf(link: Element): boolean {
	return visibleText(link.textContent) === "" && link.querySelectorAll(MEDIA_SELECTOR).length === 1;
}

function labelLink(input: { link: Element; description: string }): void {
	const { link, description } = input;
	link.setAttribute(UNSAVED_IMAGE_LINK_ATTRIBUTE, "");
	link.setAttribute(
		"aria-label",
		description === ""
			? t("articleBody.unsavedImage.label")
			: t("articleBody.unsavedImage.describedLabel", { description }),
	);
}

function describeImage(input: { image: Element; description: string }): void {
	const described = input.image.ownerDocument.createElement("span");
	described.setAttribute(IMAGE_DESCRIPTION_ATTRIBUTE, "");
	described.setAttribute("role", "img");
	described.setAttribute("aria-label", input.description);
	input.image.replaceWith(described);
}

function labelImage(image: Element): boolean {
	const link = image.closest("a[href]");
	const description = visibleText(image.getAttribute("alt") ?? "");
	if (link === null) {
		if (description === "") return false;
		describeImage({ image, description });
		return true;
	}
	if (isIcon(image) || !isOnlyContentOf(link)) return false;
	labelLink({ link, description });
	return true;
}

export function serialiseWithEscapedAttributes(root: Element): string {
	for (const element of Array.from(root.querySelectorAll("*"))) {
		for (const attribute of Array.from(element.attributes)) {
			if (attribute.value.includes("&")) attribute.value = attribute.value.replaceAll("&", "&amp;");
		}
	}
	return root.innerHTML;
}

export function labelUnsavedImages(html: string): string {
	const root = parseFragmentRoot(html);
	const labelled = Array.from(root.querySelectorAll(UNSAVED_IMAGE_SELECTOR)).filter(labelImage);
	return labelled.length === 0 ? html : serialiseWithEscapedAttributes(root);
}
