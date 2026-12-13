import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchAccount } from "@packages/translations/hutch-account";
import { type PageBody, VERIFICATION_CONTACT_EMAIL, render } from "@packages/web-shell";
import { ACCOUNT_NOT_INCLUDED_URL, type NotIncludedReason } from "./account.url";

const TEMPLATE = readFileSync(join(__dirname, "account-not-included.template.html"), "utf-8");
const STYLES = readFileSync(join(__dirname, "account-not-included.styles.css"), "utf-8");

const { t } = translator(hutchAccount, DEFAULT_LOCALE);

export function AccountNotIncludedPage(input: {
	reason: NotIncludedReason;
	backLink: { href: string; label: string } | undefined;
}): PageBody {
	return {
		seo: {
			title: t("accountNotIncluded.seoTitle"),
			description: t("accountNotIncluded.body"),
			canonicalUrl: ACCOUNT_NOT_INCLUDED_URL,
			robots: "noindex, nofollow",
		},
		styles: STYLES,
		bodyClass: "page-not-included",
		content: {
			html: render(TEMPLATE, {
				reason: input.reason,
				locked: input.reason === "locked",
				contactEmail: VERIFICATION_CONTACT_EMAIL,
				backLink: input.backLink,
			}),
		},
	};
}
