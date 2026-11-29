import sanitizeHtml from "sanitize-html";
import { HighlightIdSchema } from "./highlight/highlight";
import { NEWSLETTER_IMAGE_SIZE_ATTRIBUTE, newsletterImageBox } from "./newsletter-image-size";
import { READER_IMAGE_SIZE_ATTRIBUTE, readerImageBox } from "./reader-image-size";

const ALLOWED_TAGS = [
	"p",
	"br",
	"strong",
	"b",
	"em",
	"i",
	"u",
	"s",
	"del",
	"ins",
	"mark",
	"small",
	"sub",
	"sup",
	"abbr",
	"cite",
	"q",
	"time",
	"dfn",
	"kbd",
	"samp",
	"var",
	"a",
	"h1",
	"h2",
	"h3",
	"h4",
	"h5",
	"h6",
	"blockquote",
	"pre",
	"code",
	"ul",
	"ol",
	"li",
	"dl",
	"dt",
	"dd",
	"table",
	"caption",
	"thead",
	"tbody",
	"tfoot",
	"tr",
	"th",
	"td",
	"figure",
	"figcaption",
	"img",
	"hr",
	"div",
	"span",
];

const PARAGRAPH_CLASSES = [
	"reader-video-placeholder",
	"reader-embed-facade",
	"ocr-tesseract",
	"ocr-failed",
];

const RULE_CLASSES = ["ocr-page-break"];

export const ARTICLE_SECTION_ID_PREFIX = "section-";

export const ARTICLE_HIGHLIGHT_ID_PREFIX = "highlight-";

const CHAPTER_SECTION_ID_PATTERN = new RegExp(`^${ARTICLE_SECTION_ID_PREFIX}ch-[1-9][0-9]*$`);

export function chapterSectionId(chapter: number): string {
	return `${ARTICLE_SECTION_ID_PREFIX}ch-${chapter}`;
}

export function isChapterSectionId(id: string): boolean {
	return CHAPTER_SECTION_ID_PATTERN.test(id);
}

export const READER_CELL_LABEL_ATTRIBUTE = "data-label";
export const READER_HEADER_ROW_ATTRIBUTE = "data-reader-header";
export const READER_TABLE_FITS_ATTRIBUTE = "data-reader-fits";
export const READER_TABLE_FLOW_ATTRIBUTE = "data-reader-flow";

const keepOnlySectionId: sanitizeHtml.Transformer = (tagName, attribs) => {
	const { id = "", ...rest } = attribs;
	return {
		tagName,
		attribs: id.startsWith(ARTICLE_SECTION_ID_PREFIX) ? { ...rest, id } : rest,
	};
};

const keepOnlyHighlightIds: sanitizeHtml.Transformer = (tagName, attribs) => {
	const { id = "", "data-highlight-id": highlightId = "", ...rest } = attribs;
	return {
		tagName,
		attribs: {
			...rest,
			...(id.startsWith(ARTICLE_HIGHLIGHT_ID_PREFIX) ? { id } : {}),
			...(HighlightIdSchema.safeParse(highlightId).success ? { "data-highlight-id": highlightId } : {}),
		},
	};
};

const keepOnlyMeasuredImageBox: sanitizeHtml.Transformer = (tagName, attribs) => {
	const { style: _publisherStyle, [READER_IMAGE_SIZE_ATTRIBUTE]: stored, ...rest } = attribs;
	const box = readerImageBox(stored);
	return {
		tagName,
		attribs: box ? { ...rest, [READER_IMAGE_SIZE_ATTRIBUTE]: box.attribute, style: box.style } : rest,
	};
};

export const NEWSLETTER_IMAGE_LINK_ATTRIBUTE = "data-reader-image-link";

const keepLinkOrSpan: sanitizeHtml.Transformer = (tagName, attribs) =>
	"href" in attribs ? { tagName, attribs } : { tagName: "span", attribs: {} };

const keepOnlyMintedImageLinkLabel: sanitizeHtml.Transformer = (tagName, attribs) => {
	const { "aria-label": label, [NEWSLETTER_IMAGE_LINK_ATTRIBUTE]: marker, ...rest } = attribs;
	const minted = marker === "" && label !== undefined && label === rest.title;
	return keepLinkOrSpan(tagName, minted ? { ...rest, "aria-label": label, [NEWSLETTER_IMAGE_LINK_ATTRIBUTE]: "" } : rest);
};

const keepDeclaredNewsletterImageBox: sanitizeHtml.Transformer = (tagName, attribs) => {
	const { [NEWSLETTER_IMAGE_SIZE_ATTRIBUTE]: declared, ...rest } = attribs;
	const measured = keepOnlyMeasuredImageBox(tagName, rest);
	const box = newsletterImageBox(declared);
	return box === undefined
		? measured
		: { tagName, attribs: { ...measured.attribs, [NEWSLETTER_IMAGE_SIZE_ATTRIBUTE]: box.attribute, style: box.style } };
};

const MATHML_TAGS = [
	"math", "mrow", "mi", "mn", "mo", "mtext", "mspace", "ms", "mfrac", "msqrt", "mroot",
	"msub", "msup", "msubsup", "munder", "mover", "munderover", "mmultiscripts", "mprescripts",
	"mtable", "mtr", "mtd", "mstyle", "mpadded", "mphantom", "semantics",
];
const MATHML_ATTRIBUTES: sanitizeHtml.AllowedAttribute[] = [
	{ name: "display", values: ["block", "inline"] },
	{ name: "mathvariant", values: ["normal"] },
	{ name: "displaystyle", values: ["true", "false"] },
];

const ARTICLE_ATTRIBUTES: Record<string, sanitizeHtml.AllowedAttribute[]> = {
	...Object.fromEntries(MATHML_TAGS.map((tag) => [tag, MATHML_ATTRIBUTES])),
	a: ["href", "target", "rel", "title"],
	img: ["src", "srcset", "sizes", "alt", "title", "width", "height", "loading", READER_IMAGE_SIZE_ATTRIBUTE, "style"],
	td: ["colspan", "rowspan", READER_CELL_LABEL_ATTRIBUTE],
	th: ["colspan", "rowspan", READER_CELL_LABEL_ATTRIBUTE],
	tr: [READER_HEADER_ROW_ATTRIBUTE],
	table: [READER_TABLE_FITS_ATTRIBUTE, READER_TABLE_FLOW_ATTRIBUTE],
	h2: ["id"],
	h3: ["id"],
	p: ["class"],
	hr: ["class"],
	mark: ["class", "id", "data-highlight-id"],
};

const MEASURED_IMAGE_STYLES: Record<string, RegExp[]> = {
	"--reader-image-width": [/^(?:[1-9]\d{0,4}px|100vw|min\(100vw,[1-9]\d{0,4}px\))$/],
	"--reader-image-ratio": [/^[1-9]\d{0,4} \/ [1-9]\d{0,4}$/],
};

const ARTICLE_TRANSFORMS: Record<string, sanitizeHtml.Transformer> = {
	a: keepLinkOrSpan,
	h2: keepOnlySectionId,
	h3: keepOnlySectionId,
	mark: keepOnlyHighlightIds,
	img: keepOnlyMeasuredImageBox,
};

const SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
	allowedTags: [...ALLOWED_TAGS, ...MATHML_TAGS],
	allowedAttributes: ARTICLE_ATTRIBUTES,
	allowedClasses: {
		p: PARAGRAPH_CLASSES,
		hr: RULE_CLASSES,
		mark: [
			"article-highlight",
			"article-highlight--has-note",
			"article-highlight--note-end",
		],
	},
	allowedStyles: { img: MEASURED_IMAGE_STYLES },
	allowedSchemes: ["http", "https", "mailto"],
	allowedSchemesByTag: { img: ["http", "https", "data"] },
	disallowedTagsMode: "discard",
	nonTextTags: ["style", "script", "iframe", "noscript", "xmp", "svg", "annotation", "annotation-xml"],
	transformTags: ARTICLE_TRANSFORMS,
};

const SANITIZE_NEWSLETTER_READER_OPTIONS: sanitizeHtml.IOptions = {
	...SANITIZE_OPTIONS,
	allowedAttributes: {
		...ARTICLE_ATTRIBUTES,
		a: ["href", "target", "rel", "title", "aria-label", NEWSLETTER_IMAGE_LINK_ATTRIBUTE],
		img: ["src", "srcset", "sizes", "alt", "title", "width", "height", "loading", READER_IMAGE_SIZE_ATTRIBUTE, NEWSLETTER_IMAGE_SIZE_ATTRIBUTE, "style"],
	},
	allowedStyles: {
		img: {
			...MEASURED_IMAGE_STYLES,
			"--reader-declared-width": [/^[1-9]\d{0,3}px$/],
			"--reader-declared-ratio": [/^[1-9]\d{0,3} \/ [1-9]\d{0,3}$/],
			"--reader-declared-height": [/^[1-9]\d{0,2}px$/],
		},
	},
	transformTags: {
		...ARTICLE_TRANSFORMS,
		a: keepOnlyMintedImageLinkLabel,
		img: keepDeclaredNewsletterImageBox,
	},
};

export function sanitizeArticleHtml(html: string): string {
	return sanitizeHtml(sanitizeHtml(html, SANITIZE_OPTIONS), SANITIZE_OPTIONS);
}

export function sanitizeNewsletterReaderHtml(html: string): string {
	return sanitizeHtml(sanitizeHtml(html, SANITIZE_NEWSLETTER_READER_OPTIONS), SANITIZE_NEWSLETTER_READER_OPTIONS);
}
