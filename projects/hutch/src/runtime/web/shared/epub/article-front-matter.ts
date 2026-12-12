import type { ArticleFrontMatter } from "../../../domain/readlist/book-chapter.types";
import { pickExcerpt } from "../../../providers/article-summary/article-summary.helpers";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchReader } from "@packages/translations/hutch-reader";
import { escapeXmlAttribute, escapeXmlText, paragraphXhtml } from "./epub-xhtml";

const { t } = translator(hutchReader, DEFAULT_LOCALE);

const SUMMARY_HEADING = t("articleBody.epubFrontMatter.summaryHeading");
const PARAGRAPH_BREAK = "\n\n";

const colophonLink = new URL("https://readplace.com/article-to-epub");
colophonLink.searchParams.set("utm_source", "epub-colophon");
colophonLink.searchParams.set("utm_medium", "epub");
colophonLink.searchParams.set("utm_content", "made-with");

export const COLOPHON_XHTML = `<hr /><p>${escapeXmlText(t("articleBody.epubColophon.tagline"))}</p><p>${escapeXmlText(t("articleBody.epubColophon.madeWith"))} · <a href="${escapeXmlAttribute(colophonLink.toString())}">readplace.com</a></p>`;

export type { ArticleFrontMatter } from "../../../domain/readlist/book-chapter.types";

export function articleFrontMatterXhtml(input: ArticleFrontMatter): string {
	const elements = [
		`<h1>${escapeXmlText(input.title)}</h1>`,
		paragraphXhtml(input.siteName),
		`<p><a href="${escapeXmlAttribute(input.sourceUrl)}">${escapeXmlText(input.sourceUrl)}</a></p>`,
	];
	const excerpt = pickExcerpt(input.summary, input.excerpt).text;
	if (excerpt) elements.push(paragraphXhtml(excerpt));
	if (input.summary !== undefined && input.summary.status === "ready") {
		elements.push(
			`<h2>${SUMMARY_HEADING}</h2>`,
			...input.summary.summary.split(PARAGRAPH_BREAK).map(paragraphXhtml),
		);
	}
	elements.push("<hr />");
	return elements.join("");
}
