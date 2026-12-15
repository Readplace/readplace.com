import assert from "node:assert";
import { readerTranslator } from "@packages/translations/reader-locale";
import { shell } from "@packages/translations/shell";
import type { CheckoutOffer } from "@packages/provider-contracts/hosted-checkout";
import {
	BILLING_PLANS,
	type BillingPlan,
} from "@packages/provider-contracts/subscription-providers";

interface ListPrice {
	readonly totalUsd: number;
	readonly months: number;
	readonly cadence: string;
}

const LIST_PRICES: Record<BillingPlan, ListPrice> = {
	monthly: {
		totalUsd: 10,
		months: 1,
		cadence: "every month",
	},
	yearly: {
		totalUsd: 60,
		months: 12,
		cadence: "once a year",
	},
	triennial: {
		totalUsd: 108,
		months: 36,
		cadence: "every 3 years",
	},
};

export interface PlanOffer {
	readonly id: Exclude<CheckoutOffer, "none">;
	readonly plan: BillingPlan;
	readonly amountOffUsd: number;
	readonly duration: "once" | "forever";
	readonly audience: "everyone" | "eligible-readers";
	readonly endsAt?: Date;
}

export const PLAN_OFFERS = {
	firstYear49: {
		id: "first-year-49",
		plan: "yearly",
		amountOffUsd: 11,
		duration: "once",
		audience: "eligible-readers",
		endsAt: new Date("2027-02-01T00:00:00.000Z"),
	},
} as const satisfies Record<string, PlanOffer & { endsAt: Date }>;

const { t } = readerTranslator(shell);

const OFFER_CATALOG: readonly PlanOffer[] = Object.values(PLAN_OFFERS);

export interface StatedPrice {
	readonly firstChargeUsd: number;
	readonly renewalUsd: number;
	readonly firstCharge: string;
	readonly renewal: string;
}

function toAmount(usd: number): string {
	return Number.isInteger(usd) ? `${usd}` : usd.toFixed(2);
}

function toStatedPrice(input: { firstChargeUsd: number; renewalUsd: number }): StatedPrice {
	return {
		...input,
		firstCharge: `$${toAmount(input.firstChargeUsd)}`,
		renewal: `$${toAmount(input.renewalUsd)}`,
	};
}

export function offerPrice(offer: PlanOffer): StatedPrice {
	const listUsd = LIST_PRICES[offer.plan].totalUsd;
	const firstChargeUsd = listUsd - offer.amountOffUsd;
	const renewalUsd = offer.duration === "forever" ? firstChargeUsd : listUsd;
	return toStatedPrice({ firstChargeUsd, renewalUsd });
}

export function statedPrice(input: {
	plan: BillingPlan;
	offers: readonly PlanOffer[];
	now: Date;
}): StatedPrice {
	const applicable = input.offers.filter(
		(offer) =>
			offer.plan === input.plan &&
			offer.audience === "everyone" &&
			(offer.endsAt === undefined || input.now < offer.endsAt),
	);
	assert(applicable.length <= 1, `at most one offer for everyone may apply to the ${input.plan} plan at once`);
	const [offer] = applicable;
	if (offer) return offerPrice(offer);
	const listUsd = LIST_PRICES[input.plan].totalUsd;
	return toStatedPrice({ firstChargeUsd: listUsd, renewalUsd: listUsd });
}

export function dueTodayLine(input: { plan: BillingPlan; price: StatedPrice }): string {
	const { plan, price } = input;
	const params = { amount: price.firstCharge, renewal: price.renewal };
	return price.renewalUsd === price.firstChargeUsd
		? t(`pricing.dueToday.${plan}`, params)
		: t(`pricing.dueTodayFirstPeriod.${plan}`, params);
}

export interface PricingPlan {
	readonly name: string;
	readonly monthlyDisplay: string;
	readonly totalAmount: string;
	readonly totalDisplay: string;
	readonly periodDisplay: string;
	readonly billedNote: string;
	readonly summaryName: string;
	readonly cadenceDisplay: string;
	readonly dueTodayLine: string;
}

function toPricingPlan(plan: BillingPlan, price: StatedPrice): PricingPlan {
	const list = LIST_PRICES[plan];
	const monthlyAmount = toAmount(price.firstChargeUsd / list.months);
	const totalDisplay = price.firstCharge;
	const sameEveryPeriod = price.renewalUsd === price.firstChargeUsd;
	const first = { amount: price.firstCharge };
	const firstThenRenewal = { amount: price.firstCharge, renewal: price.renewal };
	return {
		name: t(`pricing.planName.${plan}`),
		monthlyDisplay: `$${monthlyAmount}`,
		totalAmount: toAmount(price.firstChargeUsd),
		totalDisplay,
		periodDisplay: sameEveryPeriod
			? t(`pricing.periodDisplay.${plan}`, first)
			: t(`pricing.periodDisplayFirstPeriod.${plan}`, firstThenRenewal),
		billedNote: sameEveryPeriod
			? t(`pricing.billedNote.${plan}`, first)
			: t(`pricing.billedNoteFirstPeriod.${plan}`, firstThenRenewal),
		summaryName: t(`pricing.summaryName.${plan}`),
		cadenceDisplay: sameEveryPeriod
			? t(`pricing.cadenceDisplay.${plan}`, first)
			: t(`pricing.cadenceDisplayFirstPeriod.${plan}`, firstThenRenewal),
		dueTodayLine: dueTodayLine({ plan, price }),
	};
}

export function statedPricingPlans(input: {
	offers: readonly PlanOffer[];
	now: Date;
}): Record<BillingPlan, PricingPlan> {
	const stated = (plan: BillingPlan) =>
		toPricingPlan(plan, statedPrice({ plan, offers: input.offers, now: input.now }));
	return { monthly: stated("monthly"), yearly: stated("yearly"), triennial: stated("triennial") };
}

export function pricingPlans(): Record<BillingPlan, PricingPlan> {
	return statedPricingPlans({ offers: OFFER_CATALOG, now: new Date() });
}

export const FEATURED_PLAN: BillingPlan = "yearly";

export interface PricingPanel {
	readonly key: BillingPlan;
	readonly name: string;
	readonly monthlyDisplay: string;
	readonly billedNote: string;
	readonly dueTodayLine: string;
	readonly featured: boolean;
	readonly badge?: string;
}

export function pricingPanels(): readonly PricingPanel[] {
	const plans = pricingPlans();
	return BILLING_PLANS.map((key) => {
		const plan = plans[key];
		const featured = key === FEATURED_PLAN;
		return {
			key,
			name: plan.name,
			monthlyDisplay: plan.monthlyDisplay,
			billedNote: plan.billedNote,
			dueTodayLine: plan.dueTodayLine,
			featured,
			...(featured ? { badge: t("pricing.featuredBadge") } : {}),
		};
	});
}

export function statedPricingPanels(): readonly PricingPanel[] {
	return pricingPanels().filter((panel) => panel.key !== "triennial");
}

export function upgradeCtaLabel(): string {
	return t("pricing.upgradeCta");
}
