import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import { type PageBody, render } from "@packages/web-shell";

import { APP_BACK_LINK } from "../../shared/native-app-links";
import { READLIST_PREFERENCES_STYLES } from "./readlist-preferences.styles";

const TEMPLATE = readFileSync(join(__dirname, "readlist-gone-app.template.html"), "utf-8");

const { t } = translator(hutchReadlist, DEFAULT_LOCALE);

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
		content: { html: render(TEMPLATE, { backLink: { href: APP_BACK_LINK.topHref, label: APP_BACK_LINK.label } }) },
	};
}
