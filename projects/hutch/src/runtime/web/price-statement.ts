import { hutchAccount } from "@packages/translations/hutch-account";
import { readerTranslator } from "@packages/translations/reader-locale";
import { shell } from "@packages/translations/shell";
import { pricingPlans } from "@packages/web-shell";

import { STRIPE_TRIAL_PERIOD_DAYS } from "../domain/stripe/stripe-trial-config";

const { t } = readerTranslator(shell);
const { t: tAccount } = readerTranslator(hutchAccount);

export function renewalPrices(): string {
	return tAccount("priceStatement.renewalPrices", {
		yearlyPeriod: pricingPlans().yearly.periodDisplay,
		yearlyMonthly: pricingPlans().yearly.monthlyDisplay,
		monthlyPeriod: pricingPlans().monthly.periodDisplay,
	});
}

export function priceStatement(): string {
	return t("pricing.trialChoice", { days: STRIPE_TRIAL_PERIOD_DAYS, prices: renewalPrices() });
}

export function savesStayStatement(): string {
	return tAccount("priceStatement.savesStay");
}

export function freePlanStatement(): string {
	return t("pricing.freePlan");
}

export function firstDaysStatement(): string {
	return t("pricing.firstDays", { days: STRIPE_TRIAL_PERIOD_DAYS });
}

export function upgradeStatement(): string {
	return t("pricing.upgrade", { prices: renewalPrices() });
}

export function freePriceStatement(): string {
	return `${freePlanStatement()} ${firstDaysStatement()} ${upgradeStatement()}`;
}
