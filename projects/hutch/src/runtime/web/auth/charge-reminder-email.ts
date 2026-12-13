import { renderEmailCardMessage } from "../email-card";
import { formatLocalInstant, pricingPlans } from "@packages/web-shell";
import type { BillingPlan } from "@packages/provider-contracts/subscription-providers";
import type { SupportedLocale } from "@packages/translations/locale";
import { readerTranslator, withReaderLocale } from "@packages/translations/reader-locale";
import { hutchEmails } from "@packages/translations/hutch-emails";
import type { SubscriptionNextCharge } from "@packages/provider-contracts/subscription-billing";
import { formatChargeAmount } from "../billing-amount";

interface ChargeReminderEmailParams {
	locale: SupportedLocale;
	founderAvatarUrl: string;
	chargeAt: string;
	ctaUrl: string;
	plan?: BillingPlan;
	charge?: SubscriptionNextCharge;
}

const { t } = readerTranslator(hutchEmails);

const LIST_PRICE_CURRENCY = "usd";
const US_CENTS_PER_DOLLAR = 100;

interface ChargeReminderEmailComponent {
	subject: string;
	to: (mediaType: "text/html" | "text/plain") => string;
}

function chargeDateLabel(input: { chargeAt: string; locale: SupportedLocale }): string {
	return formatLocalInstant({ iso: input.chargeAt, style: "date", timeZone: "UTC", locale: input.locale });
}

type ChargeInput = { chargeDate: string; plan: BillingPlan | undefined; charge: SubscriptionNextCharge | undefined };

function isListPrice(input: { charge: SubscriptionNextCharge; plan: BillingPlan }): boolean {
	const listPriceMinor = Number(pricingPlans()[input.plan].totalAmount) * US_CENTS_PER_DOLLAR;
	return input.charge.currency === LIST_PRICE_CURRENCY && input.charge.amountMinor === listPriceMinor;
}

function chargeSentence(input: ChargeInput): string {
	const { chargeDate, plan, charge } = input;
	if (plan !== undefined && (charge === undefined || isListPrice({ charge, plan }))) {
		return t("chargeReminder.charge.stated", {
			chargeDate,
			amount: pricingPlans()[plan].totalDisplay,
			renewal: t(`chargeReminder.renewal.samePrice.${plan}`),
		});
	}
	if (charge === undefined) return t("chargeReminder.charge.unstated", { chargeDate });
	return t("chargeReminder.charge.stated", {
		chargeDate,
		amount: formatChargeAmount(charge),
		renewal:
			plan === undefined
				? t("chargeReminder.renewal.unknownPlan")
				: t(`chargeReminder.renewal.atListPrice.${plan}`, { listPrice: pricingPlans()[plan].totalDisplay }),
	});
}

function bodyParagraphs(input: ChargeInput): string[] {
	return [
		chargeSentence(input),
		t("chargeReminder.cancel", { chargeDate: input.chargeDate }),
		t("chargeReminder.questions"),
	];
}

export function ChargeReminderEmail(
	params: ChargeReminderEmailParams,
): ChargeReminderEmailComponent {
	return withReaderLocale(params.locale, () => {
		const chargeDate = chargeDateLabel({ chargeAt: params.charge?.at ?? params.chargeAt, locale: params.locale });
		const signoff = t("chargeReminder.signoff");
		const paragraphs = bodyParagraphs({ chargeDate, plan: params.plan, charge: params.charge });
		const render = (mediaType: "text/html" | "text/plain"): string => {
			if (mediaType === "text/html") {
				return renderEmailCardMessage({
					titleHtml: t("chargeReminder.title"),
					founderAvatarUrl: params.founderAvatarUrl,
					paragraphs: paragraphs.map((html) => ({ html })),
					cta: { url: params.ctaUrl, label: t("chargeReminder.cta") },
					signoff,
				});
			}

			return [...paragraphs, t("chargeReminder.ctaPlain", { ctaUrl: params.ctaUrl }), signoff].join("\n\n");
		};
		return {
			subject: t("chargeReminder.subject", { chargeDate }),
			to: (mediaType) => withReaderLocale(params.locale, () => render(mediaType)),
		};
	});
}
