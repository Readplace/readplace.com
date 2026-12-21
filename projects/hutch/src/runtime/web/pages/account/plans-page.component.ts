import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SubscribePlansSource } from "@packages/provider-contracts/hosted-checkout";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchAccount } from "@packages/translations/hutch-account";
import { render } from "@packages/web-shell";
import type { PageBody } from "@packages/web-shell";

import {
	SUBSCRIBE_PLANS_STYLES,
	renderSubscribePlansForm,
} from "../../shared/subscribe-plans/subscribe-plans.component";
import { savesStayStatement } from "../../price-statement";
import { ACCOUNT_PLANS_URL } from "./account.url";
import { PLANS_PAGE_STYLES } from "./plans-page.styles";
import type { PlansPageViewModel } from "./plans-page.view-model";

const PLANS_PAGE_TEMPLATE = readFileSync(join(__dirname, "plans-page.template.html"), "utf-8");

const { t } = readerTranslator(hutchAccount);

const PLANS_PAGE_TITLE_ID = "plans-page-title";

export function PlansPage(vm: PlansPageViewModel, input: { entrySource: SubscribePlansSource }): PageBody {
	return {
		seo: {
			title: t("plans.seoTitle"),
			description: t("plans.seoDescription"),
			canonicalUrl: ACCOUNT_PLANS_URL,
			robots: "noindex, nofollow",
		},
		styles: `${PLANS_PAGE_STYLES}\n${SUBSCRIBE_PLANS_STYLES}`,
		bodyClass: "page-plans",
		content: {
			html: render(PLANS_PAGE_TEMPLATE, {
				heading: t("plans.heading"),
				titleId: PLANS_PAGE_TITLE_ID,
				terms: vm.terms,
				termsNote: vm.termsNote,
				savesStayStatement: savesStayStatement(),
				plansFormHtml: renderSubscribePlansForm({
					source: input.entrySource,
					labelledBy: PLANS_PAGE_TITLE_ID,
					surface: "inline",
					checkedPlan: vm.checkedPlan,
				}),
			}),
		},
	};
}
