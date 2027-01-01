import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, withInternalTracking } from "@packages/web-shell";
import type { PageBody } from "@packages/web-shell";
import { renderEmbedCopyable } from "./embed-copyable.component";
import { EMBED_PAGE_STYLES } from "./embed.styles";

import {
	PAGE_URL_PLACEHOLDER,
	SNIPPET_MAX_BYTES,
	type SnippetVariant,
	byteLength,
	renderCanonicalSnippet,
	renderLiveSnippet,
} from "./snippet.component";
import { formatTagOf } from "@packages/translations/locale";
import { currentReaderLocale, readerTranslator } from "@packages/translations/reader-locale";
import { webEmbed } from "@packages/translations/web-embed";

const { t } = readerTranslator(webEmbed);

const EMBED_TEMPLATE = readFileSync(join(__dirname, "embed.template.html"), "utf-8");

const CANONICAL_EMBED_ORIGIN = "https://readplace.com/embed";

function privacyStatement(): string {
	return t("embed.privacy.statement");
}

function invalidPageUrlMessage(): string {
	return t("embed.variants.invalidUrl");
}

function snippetSizeLimit(): string {
	return t("embed.sizeLimit", { kilobytes: SNIPPET_MAX_BYTES / 1024 });
}

interface EmbedVariant {
	id: SnippetVariant;
	name: string;
	note: string;
}

function embedVariants(): readonly EmbedVariant[] {
	return [
		{
			id: "a",
			name: t("embed.variants.a.name"),
			note: t("embed.variants.a.note"),
		},
		{
			id: "b",
			name: t("embed.variants.b.name"),
			note: t("embed.variants.b.note"),
		},
		{
			id: "c",
			name: t("embed.variants.c.name"),
			note: t("embed.variants.c.note"),
		},
	];
}

const CUSTOMISE_SNIPPETS_HREF = withInternalTracking("/embed", {
	source: "embed-variants",
	content: "customise-snippets",
});

const CUSTOMISE_SNIPPETS_INPUTS = Array.from(
	new URLSearchParams(CUSTOMISE_SNIPPETS_HREF.slice(CUSTOMISE_SNIPPETS_HREF.indexOf("?"))),
	([name, value]) => ({ name, value }),
);

export type EmbedPageUrl = { kind: "empty" } | { kind: "valid"; url: string } | { kind: "invalid"; raw: string };

interface PageUrlView {
	snippetPageUrl: string;
	field: { value: string; ariaInvalid: "true" | "false"; error: string };
}

function pageUrlView(pageUrl: EmbedPageUrl): PageUrlView {
	if (pageUrl.kind === "valid") {
		return {
			snippetPageUrl: pageUrl.url,
			field: { value: pageUrl.url, ariaInvalid: "false", error: "" },
		};
	}
	if (pageUrl.kind === "invalid") {
		return {
			snippetPageUrl: PAGE_URL_PLACEHOLDER,
			field: { value: pageUrl.raw, ariaInvalid: "true", error: invalidPageUrlMessage() },
		};
	}
	return {
		snippetPageUrl: PAGE_URL_PLACEHOLDER,
		field: { value: "", ariaInvalid: "false", error: "" },
	};
}

function bytesLabel(source: string): string {
	return t("embed.variants.bytes", { size: byteLength(source).toLocaleString(formatTagOf(currentReaderLocale())) });
}

export interface EmbedPageInput {
	embedOrigin: string;
	pageUrl: EmbedPageUrl;
}

export function EmbedPage(input: EmbedPageInput): PageBody {
	const livePageUrl = `${input.embedOrigin}/`;
	const view = pageUrlView(input.pageUrl);

	const variants = embedVariants().map((variant) => {
		const source = renderCanonicalSnippet({ variant: variant.id, pageUrl: view.snippetPageUrl });
		const codeId = `snippet-${variant.id}-code`;
		return {
			...variant,
			codeId,
			bytes: bytesLabel(source),
			preview: renderLiveSnippet({
				variant: variant.id,
				pageUrl: livePageUrl,
				embedOrigin: input.embedOrigin,
				tracking: { source: "embed-variants", content: `save-variant-${variant.id}` },
			}),
			copyable: renderEmbedCopyable({
				kind: "code",
				targetId: codeId,
				bodyTestId: `source-${variant.id}`,
				copyTestId: `copy-${variant.id}`,
				text: source,
				template: renderCanonicalSnippet({ variant: variant.id, pageUrl: PAGE_URL_PLACEHOLDER }),
			}),
		};
	});

	const content = render(EMBED_TEMPLATE, {
		heroDemo: renderLiveSnippet({
			variant: "b",
			pageUrl: livePageUrl,
			embedOrigin: input.embedOrigin,
			tracking: { source: "embed-hero", content: "save-demo" },
		}),
		sizeLimit: snippetSizeLimit(),
		customiseInputs: CUSTOMISE_SNIPPETS_INPUTS,
		field: view.field,
		variants,
		privacyCopyable: renderEmbedCopyable({
			kind: "prose",
			targetId: "privacy-text",
			bodyTestId: "privacy-text",
			copyTestId: "copy-privacy",
			text: privacyStatement(),
		}),
	});

	return {
		seo: {
			title: t("embed.seo.title"),
			description: t("embed.seo.description", { sizeLimit: snippetSizeLimit() }),
			canonicalUrl: `${CANONICAL_EMBED_ORIGIN}/`,
		},
		styles: EMBED_PAGE_STYLES,
		bodyClass: "page-embed",
		content: { html: content },
		scripts: '<script src="/embed/embed.client.js" defer></script>',
	};
}
