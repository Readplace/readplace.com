import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render } from "@packages/web-shell";
import type { PageBody } from "@packages/web-shell";

import { savesStayStatement } from "../../price-statement";
import type { SaveTip } from "../../shared/save-tip/save-tip.component";
import { buildHomePageFrame, buildHomeView, trackedLink } from "../home/home-view.component";

import { homeCContent } from "./home-c.content";
import { HOME_C_STYLES } from "./home-c.styles";

const HOME_C_TEMPLATE = readFileSync(join(__dirname, "home-c.template.html"), "utf-8");

export function HomeVariantCPage(params: {
	staticBaseUrl: string;
	saveTip: SaveTip;
	lastViewUrl: string | undefined;
}): PageBody {
	const { hero, capabilities } = homeCContent();
	return {
		...buildHomePageFrame({ staticBaseUrl: params.staticBaseUrl, styles: HOME_C_STYLES }),
		content: {
			html: render(HOME_C_TEMPLATE, {
				...buildHomeView({ ...params, hero }),
				heroSavesStay: savesStayStatement(),
				capabilitiesAriaLabel: capabilities.ariaLabel,
				capabilitiesTitle: capabilities.title,
				capabilities: capabilities.items.map((item) => ({
					key: item.key,
					name: item.name,
					body: item.body,
					link:
						item.link === undefined
							? undefined
							: trackedLink({ ...item.link, source: "home-capabilities" }),
				})),
			}),
		},
	};
}
