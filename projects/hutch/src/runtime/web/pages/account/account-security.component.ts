import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchAccount } from "@packages/translations/hutch-account";
import { type AlertContent, type LocalTime, render, renderAlert } from "@packages/web-shell";
import type { SecuritySectionViewModel } from "./account.view-model";

const { t } = readerTranslator(hutchAccount);

const ACCOUNT_SECURITY_TEMPLATE = readFileSync(join(__dirname, "account-security.template.html"), "utf-8");

const HIDDEN_SECURITY_SECTION =
	'<section class="account-security account-security--hidden" data-test-account-section="security"></section>';

function passwordChangedAlert(): AlertContent {
	return {
		variant: "success",
		title: { text: t("accountSecurity.changed.title"), element: "p" },
		message: { text: t("accountSecurity.changed.message") },
	};
}

const UPDATED_LINE_CLASS = {
	visible: "account-row__description account-security__updated account-security__updated--visible",
	hidden: "account-row__description account-security__updated account-security__updated--hidden",
} as const;

function updatedLine(updated: LocalTime | undefined): { updatedClass: string; updatedHtml: string } {
	if (updated === undefined) return { updatedClass: UPDATED_LINE_CLASS.hidden, updatedHtml: "" };
	return {
		updatedClass: UPDATED_LINE_CLASS.visible,
		updatedHtml: render(
			'{{t "accountSecurity.password.updatedBefore"}} <time datetime="{{iso}}" data-local-time="{{mode}}" data-test-password-updated>{{label}}</time>{{t "accountSecurity.password.updatedAfter"}}',
			updated,
		),
	};
}

export function renderSecuritySection(section: SecuritySectionViewModel): string {
	if (section.state === "hidden") return HIDDEN_SECURITY_SECTION;
	return render(ACCOUNT_SECURITY_TEMPLATE, {
		changeHref: section.changeHref,
		alertHtml: renderAlert({ key: "password-changed", content: section.changed ? passwordChangedAlert() : undefined }),
		...updatedLine(section.updated),
	});
}
