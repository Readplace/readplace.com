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
import { DEFAULT_LOCALE } from "@packages/translations/locale";
import { translator } from "@packages/translations";
import { webEmbed } from "@packages/translations/web-embed";

const { t } = translator(webEmbed, DEFAULT_LOCALE);

const EMBED_TEMPLATE = readFileSync(join(__dirname, "embed.template.html"), "utf-8");

const CANONICAL_EMBED_ORIGIN = "https://readplace.com/embed";

const PRIVACY_STATEMENT = t("embed.privacy.statement");

const INVALID_PAGE_URL_MESSAGE = t("embed.variants.invalidUrl");

const SNIPPET_SIZE_LIMIT = t("embed.sizeLimit", { kilobytes: SNIPPET_MAX_BYTES / 1024 });

interface EmbedVariant {
	id: SnippetVariant;
	name: string;
	note: string;
}

const EMBED_VARIANTS: readonly EmbedVariant[] = [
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
			field: { value: pageUrl.raw, ariaInvalid: "true", error: INVALID_PAGE_URL_MESSAGE },
		};
	}
	return {
		snippetPageUrl: PAGE_URL_PLACEHOLDER,
		field: { value: "", ariaInvalid: "false", error: "" },
	};
}

function bytesLabel(source: string): string {
	return t("embed.variants.bytes", { size: byteLength(source).toLocaleString(DEFAULT_LOCALE) });
}

export interface EmbedPageInput {
	embedOrigin: string;
	pageUrl: EmbedPageUrl;
}

export function EmbedPage(input: EmbedPageInput): PageBody {
	const livePageUrl = `${input.embedOrigin}/`;
	const view = pageUrlView(input.pageUrl);

	const variants = EMBED_VARIANTS.map((variant) => {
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
		sizeLimit: SNIPPET_SIZE_LIMIT,
		customiseInputs: CUSTOMISE_SNIPPETS_INPUTS,
		field: view.field,
		variants,
		privacyCopyable: renderEmbedCopyable({
			kind: "prose",
			targetId: "privacy-text",
			bodyTestId: "privacy-text",
			copyTestId: "copy-privacy",
			text: PRIVACY_STATEMENT,
		}),
	});

	return {
		seo: {
			title: t("embed.seo.title"),
			description: t("embed.seo.description", { sizeLimit: SNIPPET_SIZE_LIMIT }),
			canonicalUrl: `${CANONICAL_EMBED_ORIGIN}/`,
		},
		styles: EMBED_PAGE_STYLES,
		bodyClass: "page-embed",
		content: { html: content },
		scripts: '<script src="/embed/embed.client.js" defer></script>',
	};
}
