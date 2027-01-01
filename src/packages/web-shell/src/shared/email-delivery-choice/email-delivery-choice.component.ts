import { readerTranslator } from "@packages/translations/reader-locale";
import { shell } from "@packages/translations/shell";
import { render } from "../../render";
import { EMAIL_DELIVERY_CHOICE_TEMPLATE } from "./email-delivery-choice.template";

const { t } = readerTranslator(shell);

const OPTIONS = ["issue", "links", "both"] as const;

type EmailDeliveryOption = (typeof OPTIONS)[number];

export function renderEmailDeliveryChoice(input: { idPrefix: string; chosen: EmailDeliveryOption }): string {
	return render(EMAIL_DELIVERY_CHOICE_TEMPLATE, {
		idPrefix: input.idPrefix,
		options: OPTIONS.map((value) => ({
			value,
			label: t(`emailDeliveryChoice.option.${value}`),
			description: t(`emailDeliveryChoice.description.${value}`),
			checked: value === input.chosen,
		})),
	});
}

export function emailDeliveryRowLabel(delivery: EmailDeliveryOption): string {
	return t(`emailDeliveryChoice.row.${delivery}`);
}
