import { pricingPlans } from "@packages/web-shell";
import { STRIPE_TRIAL_PERIOD_DAYS } from "../../../domain/stripe/stripe-trial-config";
import { firstDaysStatement, freePlanStatement } from "../../price-statement";

const AI_PLAN_MONTHLY_USD = 200;
const MONTHS_PER_YEAR = 12;
const CHECKED_ON = "Oct 13, 2026";

const AI_PLAN_MONTHLY = `$${AI_PLAN_MONTHLY_USD}`;
const AI_PLAN_YEARLY = `$${(AI_PLAN_MONTHLY_USD * MONTHS_PER_YEAR).toLocaleString("en-US")}`;

export type HomeCompareTone = "readplace" | "ai";

type HomeComparePrice = { readonly key: string; readonly label: string } & Readonly<Record<HomeCompareTone, string>>;

interface HomeCompareFeature {
	readonly key: string;
	readonly label: string;
}

export function homeComparePrices(): readonly HomeComparePrice[] {
	return [
		{ key: "month", label: "Per month", readplace: pricingPlans().yearly.monthlyDisplay, ai: AI_PLAN_MONTHLY },
		{ key: "year", label: "Per year", readplace: pricingPlans().yearly.totalDisplay, ai: AI_PLAN_YEARLY },
	];
}

export const HOME_COMPARE_FEATURES: readonly HomeCompareFeature[] = [
	{ key: "read-later", label: "Saves articles to read later" },
	{ key: "backup", label: "Backs up pages you save, automatically" },
	{ key: "offline", label: "Downloads saved articles to read offline" },
	{ key: "newsletters", label: "Saves links from your newsletters" },
];

export function homeCompareContent() {
	return {
		ariaLabel: "Readplace versus Claude and ChatGPT",
		titleLead: "Your reading list for ",
		titleHighlight: pricingPlans().yearly.monthlyDisplay,
		titleTail: ` a month, billed yearly — not ${AI_PLAN_MONTHLY} a month.`,
		lede: `Claude's and ChatGPT's ${AI_PLAN_MONTHLY}/month plans cost ${AI_PLAN_YEARLY}/year each, and neither has a reading list. Readplace gives you one for ${pricingPlans().yearly.totalDisplay}/year.`,
		caption: "Price and reading features of Readplace, Claude Max 20x and ChatGPT Pro 200",
		columns: {
			feature: "Price and features",
			readplace: "Readplace",
			claude: "Claude Max 20x",
			chatgpt: "ChatGPT Pro 200",
		},
		note: `Readplace prices show the yearly plan. Claude and ChatGPT bill these plans monthly only, as of ${CHECKED_ON}.`,
		ctaLabel: `Try Readplace free for ${STRIPE_TRIAL_PERIOD_DAYS} days`,
		ctaReassurance: `${freePlanStatement()} ${firstDaysStatement()}`,
	} as const;
}
