import type { EffectiveAccess } from "@packages/subscription-access";
import { hutchIntegrations } from "@packages/translations/hutch-integrations";
import { readerTranslator } from "@packages/translations/reader-locale";

const { t } = readerTranslator(hutchIntegrations);

export function gmailUpgradeMessage(): string {
	return t("gmailConnectionAccess.upgradeMessage");
}

export function gmailNotIncludedMessage(): string {
	return t("gmailConnectionAccess.notIncludedMessage");
}

export function canConnectGmail(access: EffectiveAccess): boolean {
	return access.tier === "founding" || access.tier === "paid";
}

export function gmailModifyReconnect(): { message: string; label: string } {
	return {
		message: t("connectors.gmailModifyReconnect.message"),
		label: t("connectors.gmailModifyReconnect.action"),
	};
}
