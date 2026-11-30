import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CHECKOUT_OFFERS, type CheckoutOffer } from "@packages/provider-contracts/hosted-checkout";
import { PLAN_OFFERS, PRICING_PLANS, dueTodayLine, offerPrice, render } from "@packages/web-shell";
import type { KeepOfferEligibility } from "../../../domain/engagement/keep-offer";

const TEMPLATE = readFileSync(join(__dirname, "readlist-keep-offer.template.html"), "utf-8");

type ReadlistKeepOfferDisplayModel =
	| { stateClass: "readlist-keep-offer--hidden"; isShown: false }
	| {
			stateClass: "readlist-keep-offer--shown";
			isShown: true;
			savesCount: number;
			dueToday: string;
			offer: CheckoutOffer;
		};

function dueTodayFor(offer: CheckoutOffer): string {
	return offer === CHECKOUT_OFFERS.firstYear49
		? dueTodayLine({ plan: "yearly", price: offerPrice(PLAN_OFFERS.firstYear49) })
		: PRICING_PLANS.yearly.dueTodayLine;
}

export function toReadlistKeepOfferDisplayModel(eligibility: KeepOfferEligibility): ReadlistKeepOfferDisplayModel {
	if (!eligibility.shown) return { stateClass: "readlist-keep-offer--hidden", isShown: false };
	return {
		stateClass: "readlist-keep-offer--shown",
		isShown: true,
		savesCount: eligibility.savesCount,
		dueToday: dueTodayFor(eligibility.offer),
		offer: eligibility.offer,
	};
}

export function renderReadlistKeepOffer(model: ReadlistKeepOfferDisplayModel, returnQuery = ""): string {
	return render(TEMPLATE, { ...model, dismissPath: `/queue/keep-offer/dismiss${returnQuery}` });
}
