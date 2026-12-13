import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render } from "@packages/web-shell";
import type { PageBody } from "@packages/web-shell";
import { PREVIEW_PAGE_STYLES } from "./preview.styles";

import { SNIPPET_VARIANTS, renderLiveSnippet } from "./snippet.component";
import { readerTranslator } from "@packages/translations/reader-locale";
import { webEmbed } from "@packages/translations/web-embed";

const { t } = readerTranslator(webEmbed);

const PREVIEW_TEMPLATE = readFileSync(join(__dirname, "preview.template.html"), "utf-8");

function previewStages() {
	return [
		{ key: "white", title: t("embedPreview.stage.white"), stageClass: "embed-preview__stage--white" },
		{ key: "surface", title: t("embedPreview.stage.surface"), stageClass: "embed-preview__stage--surface" },
		{ key: "dark", title: t("embedPreview.stage.dark"), stageClass: "embed-preview__stage--dark" },
	] as const;
}

export interface PreviewPageInput {
	embedOrigin: string;
}

export function PreviewPage(input: PreviewPageInput): PageBody {
	const pageUrl = `${input.embedOrigin}/preview`;
	const stages = previewStages().map((stage) => ({
		...stage,
		rows: SNIPPET_VARIANTS.map((variant) => ({
			label: t("embedPreview.rowLabel", { variant: variant.toUpperCase() }),
			preview: renderLiveSnippet({
				variant,
				pageUrl,
				embedOrigin: input.embedOrigin,
				tracking: { source: `embed-preview-${stage.key}`, content: `save-variant-${variant}` },
			}),
		})),
	}));

	return {
		seo: {
			title: t("embedPreview.seo.title"),
			description: t("embedPreview.seo.description"),
			canonicalUrl: pageUrl,
			robots: "noindex, nofollow",
		},
		styles: PREVIEW_PAGE_STYLES,
		bodyClass: "page-embed-preview",
		content: { html: render(PREVIEW_TEMPLATE, { stages }) },
	};
}
