import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, renderAlert } from "@packages/web-shell";
import type { PageBody } from "@packages/web-shell";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchIntegrations } from "@packages/translations/hutch-integrations";
import { renderGmailConnectDisclaimer } from "./gmail-connect-disclaimer.component";
import { INTEGRATIONS_PATH } from "./gmail-connect.url";
import { INTEGRATIONS_INDEX_STYLES } from "./integrations-index.styles";
import type { IntegrationActionViewModel, IntegrationRowViewModel, IntegrationsIndexViewModel } from "./integrations-index.viewmodel";

const { t } = translator(hutchIntegrations, DEFAULT_LOCALE);

const INTEGRATIONS_INDEX_TEMPLATE = readFileSync(
	join(__dirname, "integrations-index.template.html"),
	"utf-8",
);

function hasConfirmPopover(
	action: IntegrationActionViewModel,
): action is IntegrationActionViewModel & { confirmPopoverId: string } {
	return action.confirmPopoverId !== undefined;
}

const ACCOUNT_CLASSES = {
	shown: "integrations__account integrations__account--shown",
	hidden: "integrations__account integrations__account--hidden",
} as const;

function withAccountState(service: IntegrationRowViewModel) {
	const accountState = service.accountEmail === undefined ? "hidden" : "shown";
	return { ...service, accountState, accountClass: ACCOUNT_CLASSES[accountState] };
}

const INTEGRATIONS_COPY_SCRIPT = `<script src="/client-dist/clipboard-copy.client.js" defer></script>`;

export function IntegrationsIndexPage(vm: IntegrationsIndexViewModel): PageBody {
	return {
		seo: {
			title: t("integrationsIndex.meta.title"),
			description: t("integrationsIndex.meta.description"),
			canonicalUrl: INTEGRATIONS_PATH,
			robots: "noindex, nofollow",
		},
		styles: INTEGRATIONS_INDEX_STYLES,
		bodyClass: "page-integrations",
		content: { html: render(INTEGRATIONS_INDEX_TEMPLATE, {
			...vm,
			services: vm.services.map(withAccountState),
			alertsHtml: vm.alerts.map(({ key, message }) => renderAlert({ key, content: { variant: "error", message: { text: message } } })).join(""),
			disclaimersHtml: vm.services
				.flatMap((service) => service.actions)
				.filter(hasConfirmPopover)
				.map(renderGmailConnectDisclaimer)
				.join(""),
			noticesHtml: vm.notices.map(({ key, message }) => renderAlert({ key, content: { variant: "info", message: { text: message } } })).join(""),
		}) },
		scripts: INTEGRATIONS_COPY_SCRIPT,
	};
}
