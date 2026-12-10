
import type { EmailDeliveryMode } from "@packages/domain/inbox";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchIntegrations } from "@packages/translations/hutch-integrations";

const { t } = translator(hutchIntegrations, DEFAULT_LOCALE);

export const GMAIL_DELIVERY_COPY: Record<EmailDeliveryMode, { option: string; description: string; row: string }> = {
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
