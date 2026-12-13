import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import { type PageBody, render } from "@packages/web-shell";

import { appBackLink } from "../../shared/native-app-links";
import { READLIST_PREFERENCES_STYLES } from "./readlist-preferences.styles";

const TEMPLATE = readFileSync(join(__dirname, "readlist-gone-app.template.html"), "utf-8");

const { t } = readerTranslator(hutchReadlist);

export function ReadlistGoneAppPage(): PageBody {
	return {
		seo: {
			title: t("readlistGone.seoTitle"),
			description: t("readlistGone.body"),
			canonicalUrl: "/queue",
			robots: "noindex, nofollow",
		},
		styles: READLIST_PREFERENCES_STYLES,
		bodyClass: "page-readlist-gone",
		content: { html: render(TEMPLATE, { backLink: { href: appBackLink().topHref, label: appBackLink().label } }) },
	};
}
