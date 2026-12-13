import assert from "node:assert";
import type { BillingPlan, SubscriptionRecord } from "@packages/provider-contracts/subscription-providers";
import { type EffectiveAccess, resolveEffectiveAccess } from "@packages/subscription-access";
import { readerTranslator } from "@packages/translations/reader-locale";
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

const { t } = readerTranslator(hutchAccount);

function chargeTodayNote(): string {
	return t("plans.termsNote.chargeToday");
}

function cardOnFileNote(): string {
	return t("plans.termsNote.cardOnFile");
}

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
			viewModel: { terms: PLANS_PAGE_TERMS.chargeToday, tier, termsNote: chargeTodayNote(), checkedPlan },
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
				termsNote: row.customerId ? cardOnFileNote() : chargeTodayNote(),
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
