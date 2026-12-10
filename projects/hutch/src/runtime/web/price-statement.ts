import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchAccount } from "@packages/translations/hutch-account";
import { shell } from "@packages/translations/shell";
import { PRICING_PLANS } from "@packages/web-shell";

import { STRIPE_TRIAL_PERIOD_DAYS } from "../domain/stripe/stripe-trial-config";

const { t } = translator(shell, DEFAULT_LOCALE);
const { t: tAccount } = translator(hutchAccount, DEFAULT_LOCALE);

export const RENEWAL_PRICES = tAccount("priceStatement.renewalPrices", {
	yearlyPeriod: PRICING_PLANS.yearly.periodDisplay,
	yearlyMonthly: PRICING_PLANS.yearly.monthlyDisplay,
	monthlyPeriod: PRICING_PLANS.monthly.periodDisplay,
});

export const PRICE_STATEMENT = t("pricing.trialChoice", { days: STRIPE_TRIAL_PERIOD_DAYS, prices: RENEWAL_PRICES });

export const SAVES_STAY_STATEMENT = tAccount("priceStatement.savesStay");

export const FREE_PLAN_STATEMENT = t("pricing.freePlan");

export const FIRST_DAYS_STATEMENT = t("pricing.firstDays", { days: STRIPE_TRIAL_PERIOD_DAYS });

export const UPGRADE_STATEMENT = t("pricing.upgrade", { prices: RENEWAL_PRICES });

export const FREE_PRICE_STATEMENT = `${FREE_PLAN_STATEMENT} ${FIRST_DAYS_STATEMENT} ${UPGRADE_STATEMENT}`;
