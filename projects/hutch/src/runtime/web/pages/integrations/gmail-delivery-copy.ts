
import type { EmailDeliveryMode } from "@packages/domain/inbox";
import { hutchIntegrations } from "@packages/translations/hutch-integrations";
import { readerTranslator } from "@packages/translations/reader-locale";

const { t } = readerTranslator(hutchIntegrations);

export function gmailDeliveryCopy(): Record<EmailDeliveryMode, { option: string; description: string; row: string }> {
	return {
		issue: {
			option: t("gmailDeliveryOption.issue"),
			description: t("gmailDelivery.issue"),
			row: t("gmailDeliveryRow.issue"),
		},
		links: {
			option: t("gmailDeliveryOption.links"),
			description: t("gmailDelivery.links"),
			row: t("gmailDeliveryRow.links"),
		},
		both: {
			option: t("gmailDeliveryOption.both"),
			description: t("gmailDelivery.both"),
			row: t("gmailDeliveryRow.both"),
		},
	};
}
