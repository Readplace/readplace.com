import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inbox } from "@packages/translations/inbox";
import { readerTranslator } from "@packages/translations/reader-locale";
import { render, renderConfirmPopover, renderEmailDeliveryChoice } from "@packages/web-shell";
import type { InboxAddressRowViewModel } from "./inbox.viewmodel";

const { t } = readerTranslator(inbox);

const FORM_TEMPLATE = readFileSync(join(__dirname, "inbox-edit-delivery.template.html"), "utf-8");

export interface InboxEditDelivery {
	popoverId: string;
	formId: string;
	popoverHtml: string;
	fallbackFormHtml: string;
}

export function renderInboxEditDelivery(
	input: Pick<InboxAddressRowViewModel, "address" | "name"> & {
		delivery: NonNullable<InboxAddressRowViewModel["delivery"]>;
		action: string;
		position: number;
	},
): InboxEditDelivery {
	const popoverId = `inbox-edit-delivery-${input.position}`;
	const formId = (surface: "popover" | "fallback") => `${popoverId}-${surface}`;
	const form = (surface: { name: "popover" | "fallback"; dismissTargets: string[] }) =>
		render(FORM_TEMPLATE, {
			formId: formId(surface.name),
			action: input.action,
			address: input.address,
			surface: surface.name,
			dismissTargets: surface.dismissTargets,
			deliveryChoiceHtml: renderEmailDeliveryChoice({
				idPrefix: formId(surface.name),
				chosen: input.delivery.mode,
			}),
		});
	return {
		popoverId,
		formId: formId("popover"),
		popoverHtml: renderConfirmPopover({
			id: popoverId,
			key: "inbox-edit-delivery",
			subject: input.address,
			title: t("customEmails.page.edit.title", { name: input.name }),
			body: t("customEmails.page.edit.body"),
			actionsHtml: form({ name: "popover", dismissTargets: [popoverId] }),
		}),
		fallbackFormHtml: form({ name: "fallback", dismissTargets: [] }),
	};
}
