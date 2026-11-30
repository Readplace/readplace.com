import assert from "node:assert";
import type { BillingPlan, SubscriptionRecord } from "@packages/provider-contracts/subscription-providers";
import { type EffectiveAccess, resolveEffectiveAccess } from "@packages/subscription-access";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchAccount } from "@packages/translations/hutch-account";
import { PLANS_PAGE_TERMS, type PlansPageTerms } from "@packages/web-analytics";
import { planChargedWithoutChoice } from "../../shared/subscribe-plans/subscribe-plans.component";
import type { SubscribeBranchKey } from "./account.page";

export interface PlansPageViewModel {
	terms: PlansPageTerms;
	tier: EffectiveAccess["tier"];
	termsNote: string;
	checkedPlan: BillingPlan;
}

export type PlansPageOutcome =
	| { kind: "render"; viewModel: PlansPageViewModel }
	| { kind: "redirect-to-account" };

const { t } = translator(hutchAccount, DEFAULT_LOCALE);

const CHARGE_TODAY_NOTE = t("plans.termsNote.chargeToday");
const CARD_ON_FILE_NOTE = t("plans.termsNote.cardOnFile");

const REDIRECT_TO_ACCOUNT: PlansPageOutcome = { kind: "redirect-to-account" };

type PlansPageOutcomeFor = (input: { row: SubscriptionRecord | undefined; now: Date }) => PlansPageOutcome;

const PLANS_PAGE_OUTCOMES: Record<SubscribeBranchKey, PlansPageOutcomeFor> = {
	trialing: ({ row, now }) => {
		assert(row, "the trialing branch requires a subscription row");
		const access = resolveEffectiveAccess(row, now);
		const tier = access.tier;
		const checkedPlan = planChargedWithoutChoice(access);
		return {
			kind: "render",
			viewModel: { terms: PLANS_PAGE_TERMS.chargeToday, tier, termsNote: CHARGE_TODAY_NOTE, checkedPlan },
		};
	},
	cancelled: ({ row, now }) => {
		assert(row, "the cancelled branch requires a subscription row");
		const access = resolveEffectiveAccess(row, now);
		return {
			kind: "render",
			viewModel: {
				terms: PLANS_PAGE_TERMS.chargeToday,
				tier: access.tier,
				termsNote: row.customerId ? CARD_ON_FILE_NOTE : CHARGE_TODAY_NOTE,
				checkedPlan: planChargedWithoutChoice(access),
			},
		};
	},
	noop: () => REDIRECT_TO_ACCOUNT,
	forbidden: () => REDIRECT_TO_ACCOUNT,
};

export function toPlansPageOutcome(input: {
	branch: SubscribeBranchKey;
	row: SubscriptionRecord | undefined;
	now: Date;
}): PlansPageOutcome {
	return PLANS_PAGE_OUTCOMES[input.branch]({ row: input.row, now: input.now });
}
