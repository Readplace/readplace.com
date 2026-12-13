import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { shell } from "@packages/translations/shell";
import type { SeoMetadata } from "./page-body.types";

const { t } = translator(shell, DEFAULT_LOCALE);

export interface MarkdownFrontmatterOpts {
	formattedDate?: string;
}

export function buildMarkdownFrontmatter(
	seo: SeoMetadata,
	opts: MarkdownFrontmatterOpts = {},
): string {
	const lines: string[] = [`# ${seo.title}`, "", seo.description];
	const meta: string[] = [];
	if (seo.author) meta.push(t("markdownFrontmatter.author", { author: seo.author }));
	if (opts.formattedDate) meta.push(t("markdownFrontmatter.date", { date: opts.formattedDate }));
	if (seo.canonicalUrl) meta.push(t("markdownFrontmatter.canonical", { url: seo.canonicalUrl }));
	if (meta.length > 0) {
		lines.push("", meta.join("  \n"));
	}
	return lines.join("\n");
}
