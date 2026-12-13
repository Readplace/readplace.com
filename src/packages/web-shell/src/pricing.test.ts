import { DEFAULT_BILLING_PLAN } from "@packages/provider-contracts/subscription-providers";
import {
	FEATURED_PLAN,
	PLAN_OFFERS,
	type PlanOffer,
	type PricingPlan,
	dueTodayLine,
	offerPrice,
	pricingPanels,
	pricingPlans,
	statedPrice,
	statedPricingPanels,
	statedPricingPlans,
	upgradeCtaLabel,
} from "./pricing";

const NOV_15_2026 = new Date("2026-11-15T00:00:00.000Z");

function monthlyAmountOf(plan: PricingPlan): number {
	return Number(plan.monthlyDisplay.slice(1));
}

const firstYear49ForEveryone: PlanOffer = {
	id: "first-year-49",
	plan: "yearly",
	amountOffUsd: 11,
	duration: "once",
	audience: "everyone",
	endsAt: new Date("2027-02-01T00:00:00.000Z"),
};

describe("statedPrice", () => {
	it("states the list price when no offer exists", () => {
		expect(statedPrice({ plan: "yearly", offers: [], now: NOV_15_2026 })).toEqual({
			firstChargeUsd: 60,
			renewalUsd: 60,
			firstCharge: "$60",
			renewal: "$60",
		});
	});

	it("states the first charge after a once-off discount for everyone, then the list price", () => {
		expect(statedPrice({ plan: "yearly", offers: [firstYear49ForEveryone], now: NOV_15_2026 })).toEqual({
			firstChargeUsd: 49,
			renewalUsd: 60,
			firstCharge: "$49",
			renewal: "$60",
		});
	});

	it("states the discounted price on every charge for a forever discount with no end date", () => {
		const { endsAt: _endsAt, ...openEnded } = firstYear49ForEveryone;
		expect(
			statedPrice({ plan: "yearly", offers: [{ ...openEnded, duration: "forever" }], now: NOV_15_2026 }),
		).toEqual({ firstChargeUsd: 49, renewalUsd: 49, firstCharge: "$49", renewal: "$49" });
	});

	it("states the list price when the offer is only for eligible readers", () => {
		expect(
			statedPrice({ plan: "yearly", offers: [{ ...firstYear49ForEveryone, audience: "eligible-readers" }], now: NOV_15_2026 }),
		).toEqual({ firstChargeUsd: 60, renewalUsd: 60, firstCharge: "$60", renewal: "$60" });
	});

	it("states the list price once the offer for everyone has ended", () => {
		expect(
			statedPrice({ plan: "yearly", offers: [firstYear49ForEveryone], now: new Date("2027-02-01T00:00:00.000Z") }),
		).toEqual({ firstChargeUsd: 60, renewalUsd: 60, firstCharge: "$60", renewal: "$60" });
	});

	it("states the list price on a plan the offer does not apply to", () => {
		expect(statedPrice({ plan: "monthly", offers: [firstYear49ForEveryone], now: NOV_15_2026 }).firstCharge).toBe("$10");
	});

	it("refuses two offers for everyone on one plan, since the copy could state only one", () => {
		expect(() =>
			statedPrice({ plan: "yearly", offers: [firstYear49ForEveryone, firstYear49ForEveryone], now: NOV_15_2026 }),
		).toThrow("at most one offer for everyone may apply to the yearly plan at once");
	});
});

describe("offerPrice", () => {
	it("advertises $49 for the keep offer's first year, matching the $11 Stripe coupon on the $60 yearly plan", () => {
		expect(PLAN_OFFERS.firstYear49.amountOffUsd).toBe(11);
		expect(offerPrice(PLAN_OFFERS.firstYear49)).toEqual({
			firstChargeUsd: 49,
			renewalUsd: 60,
			firstCharge: "$49",
			renewal: "$60",
		});
	});

	it("keeps the keep offer for eligible readers until 2027-02-01, so public copy states list prices", () => {
		expect(PLAN_OFFERS.firstYear49.audience).toBe("eligible-readers");
		expect(PLAN_OFFERS.firstYear49.endsAt.toISOString()).toBe("2027-02-01T00:00:00.000Z");
	});
});

describe("statedPricingPlans", () => {
	it("states every plan field at list price with today's catalog", () => {
		expect(statedPricingPlans({ offers: Object.values(PLAN_OFFERS), now: NOV_15_2026 })).toEqual(pricingPlans());
	});

	it("names the period with the charge", () => {
		expect(pricingPlans().monthly.periodDisplay).toBe("$10 a month");
		expect(pricingPlans().yearly.periodDisplay).toBe("$60 a year");
		expect(pricingPlans().triennial.periodDisplay).toBe("$108 every 3 years");
	});

	it("states the discounted first year and the renewal on every yearly field under a once-off offer for everyone", () => {
		const { yearly, monthly } = statedPricingPlans({ offers: [firstYear49ForEveryone], now: NOV_15_2026 });

		expect(yearly).toEqual({
			name: "Yearly",
			monthlyDisplay: "$4.08",
			totalAmount: "49",
			totalDisplay: "$49",
			periodDisplay: "$49 for the first year, then $60 a year",
			billedNote: "$49 for the first year, then $60 billed once a year",
			summaryName: "Yearly plan",
			cadenceDisplay: "$49 for the first year, then $60/year",
			dueTodayLine: "$49 today for your first year. Renews at $60 a year until you cancel.",
		});
		expect(monthly).toEqual(pricingPlans().monthly);
	});

	it("states the discounted price as the plan's price under a forever offer for everyone", () => {
		const { yearly } = statedPricingPlans({
			offers: [{ ...firstYear49ForEveryone, duration: "forever" }],
			now: NOV_15_2026,
		});

		expect(yearly.periodDisplay).toBe("$49 a year");
		expect(yearly.billedNote).toBe("$49 billed once a year");
		expect(yearly.dueTodayLine).toBe("$49 today. Renews at $49 a year until you cancel.");
		expect(yearly.cadenceDisplay).toBe("$49/year");
	});
});

describe("pricingPlans()", () => {
	it("quotes a whole-dollar monthly figure for every plan, so no surface has to round one", () => {
		expect(pricingPlans().monthly.monthlyDisplay).toBe("$10");
		expect(pricingPlans().yearly.monthlyDisplay).toBe("$5");
		expect(pricingPlans().triennial.monthlyDisplay).toBe("$3");
	});

	it("charges the card the whole billing period, not the monthly figure", () => {
		expect(pricingPlans().monthly.totalDisplay).toBe("$10");
		expect(pricingPlans().yearly.totalDisplay).toBe("$60");
		expect(pricingPlans().triennial.totalDisplay).toBe("$108");
	});

	it("names the charge and its cadence together, so a monthly figure never stands alone", () => {
		expect(pricingPlans().monthly.billedNote).toBe("$10 billed monthly");
		expect(pricingPlans().yearly.billedNote).toBe("$60 billed once a year");
		expect(pricingPlans().triennial.billedNote).toBe("$108 billed once every 3 years");
	});

	it("states the amount due today and the renewal cadence on a plan row", () => {
		expect(pricingPlans().monthly.dueTodayLine).toBe("$10 today. Renews at $10 a month until you cancel.");
		expect(pricingPlans().yearly.dueTodayLine).toBe("$60 today. Renews at $60 a year until you cancel.");
		expect(pricingPlans().triennial.dueTodayLine).toBe("$108 today. Renews at $108 every 3 years until you cancel.");
	});

	it("states the discounted first year and its renewal for the first-year offer", () => {
		expect(dueTodayLine({ plan: "yearly", price: offerPrice(PLAN_OFFERS.firstYear49) })).toBe(
			"$49 today for your first year. Renews at $60 a year until you cancel.",
		);
	});

	it("names each plan for the account page's plan summary", () => {
		expect(pricingPlans().monthly.summaryName).toBe("Monthly plan");
		expect(pricingPlans().yearly.summaryName).toBe("Yearly plan");
		expect(pricingPlans().triennial.summaryName).toBe("3-year plan");
	});

	it("quotes the whole-period charge with its cadence in the brand's price format", () => {
		expect(pricingPlans().monthly.cadenceDisplay).toBe("$10/month");
		expect(pricingPlans().yearly.cadenceDisplay).toBe("$60/year");
		expect(pricingPlans().triennial.cadenceDisplay).toBe("$108 every 3 years");
		expect(pricingPlans().monthly.cadenceDisplay.startsWith(pricingPlans().monthly.totalDisplay)).toBe(true);
		expect(pricingPlans().yearly.cadenceDisplay.startsWith(pricingPlans().yearly.totalDisplay)).toBe(true);
		expect(pricingPlans().triennial.cadenceDisplay.startsWith(pricingPlans().triennial.totalDisplay)).toBe(true);
	});

	it("derives each monthly figure from the amount actually charged, so the two cannot drift", () => {
		expect(monthlyAmountOf(pricingPlans().monthly) * 1).toBe(
			Number(pricingPlans().monthly.totalAmount),
		);
		expect(monthlyAmountOf(pricingPlans().yearly) * 12).toBe(
			Number(pricingPlans().yearly.totalAmount),
		);
		expect(monthlyAmountOf(pricingPlans().triennial) * 36).toBe(
			Number(pricingPlans().triennial.totalAmount),
		);
	});

	it("gets cheaper per month the longer the commitment, and dearer per charge", () => {
		const perMonth = [
			monthlyAmountOf(pricingPlans().monthly),
			monthlyAmountOf(pricingPlans().yearly),
			monthlyAmountOf(pricingPlans().triennial),
		];
		const perCharge = [
			Number(pricingPlans().monthly.totalAmount),
			Number(pricingPlans().yearly.totalAmount),
			Number(pricingPlans().triennial.totalAmount),
		];
		expect(perMonth).toEqual([...perMonth].sort((a, b) => b - a));
		expect(perCharge).toEqual([...perCharge].sort((a, b) => a - b));
	});

	it("carries symbol-free amounts matching the displayed ones, so a surface that sets the currency itself cannot quote a different price", () => {
		expect(pricingPlans().yearly.monthlyDisplay).toBe("$5");
		expect(pricingPlans().yearly.totalAmount).toBe("60");
		expect(pricingPlans().yearly.totalDisplay).toBe(`$${pricingPlans().yearly.totalAmount}`);
	});
});

describe("pricingPanels()", () => {
	it("reads dearest-per-month first, so the plan the page wants picked sits in the middle", () => {
		expect(pricingPanels().map((panel) => panel.key)).toEqual([
			"monthly",
			"yearly",
			"triennial",
		]);
	});

	it("badges the middle plan alone", () => {
		expect(pricingPanels().map((panel) => panel.badge)).toEqual([
			undefined,
			"Most popular",
			undefined,
		]);
		expect(pricingPanels().map((panel) => panel.featured)).toEqual([false, true, false]);
	});

	it("features the plan every no-choice path charges", () => {
		expect(FEATURED_PLAN).toBe(DEFAULT_BILLING_PLAN);
		expect(FEATURED_PLAN).toBe("yearly");
	});

	it("carries the same copy the plan table holds, so a panel cannot quote its own price", () => {
		expect(pricingPanels().map((panel) => panel.monthlyDisplay)).toEqual([
			pricingPlans().monthly.monthlyDisplay,
			pricingPlans().yearly.monthlyDisplay,
			pricingPlans().triennial.monthlyDisplay,
		]);
		expect(pricingPanels().map((panel) => panel.billedNote)).toEqual([
			pricingPlans().monthly.billedNote,
			pricingPlans().yearly.billedNote,
			pricingPlans().triennial.billedNote,
		]);
		expect(pricingPanels().map((panel) => panel.dueTodayLine)).toEqual([
			pricingPlans().monthly.dueTodayLine,
			pricingPlans().yearly.dueTodayLine,
			pricingPlans().triennial.dueTodayLine,
		]);
		expect(pricingPanels().map((panel) => panel.name)).toEqual([
			"Monthly",
			"Yearly",
			"Every 3 years",
		]);
	});
});

describe("statedPricingPanels()", () => {
	it("lists only the plans the price statement names", () => {
		expect(statedPricingPanels().map((panel) => panel.key)).toEqual(["monthly", "yearly"]);
	});

	it("leaves the 3-year plan on the full list the plans page renders", () => {
		expect(pricingPanels().map((panel) => panel.key)).toEqual(["monthly", "yearly", "triennial"]);
	});
});

describe("upgradeCtaLabel()", () => {
	it("names the action and leaves the price to the sentence beside it", () => {
		expect(upgradeCtaLabel()).toBe("Upgrade");
	});
});
