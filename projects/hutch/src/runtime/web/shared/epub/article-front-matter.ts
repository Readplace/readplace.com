import type { ArticleFrontMatter } from "../../../domain/readlist/book-chapter.types";
import { pickExcerpt } from "../../../providers/article-summary/article-summary.helpers";
import { hutchReader } from "@packages/translations/hutch-reader";
import { readerTranslator } from "@packages/translations/reader-locale";
import { escapeXmlAttribute, escapeXmlText, paragraphXhtml } from "./epub-xhtml";

const { t } = readerTranslator(hutchReader);

const PARAGRAPH_BREAK = "\n\n";

const colophonLink = new URL("https://readplace.com/article-to-epub");
colophonLink.searchParams.set("utm_source", "epub-colophon");
colophonLink.searchParams.set("utm_medium", "epub");
colophonLink.searchParams.set("utm_content", "made-with");

export function colophonXhtml(): string {
	return `<hr /><p>${escapeXmlText(t("articleBody.epubColophon.tagline"))}</p><p>${escapeXmlText(t("articleBody.epubColophon.madeWith"))} · <a href="${escapeXmlAttribute(colophonLink.toString())}">readplace.com</a></p>`;
}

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
			`<h2>${t("articleBody.epubFrontMatter.summaryHeading")}</h2>`,
			...input.summary.summary.split(PARAGRAPH_BREAK).map(paragraphXhtml),
		);
	}
	elements.push("<hr />");
	return elements.join("");
}
