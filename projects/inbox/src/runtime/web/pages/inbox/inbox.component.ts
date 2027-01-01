import { buildCustomEmailsUrl, CUSTOM_EMAILS_PATH, INBOX_PATH, NEWSLETTERS_PATH } from "@packages/domain/inbox";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	type AppSurface,
	CONFIRM_POPOVER_STYLES,
	EMAIL_DELIVERY_CHOICE_STYLES,
	render,
	renderAlert,
	renderEmailDeliveryChoice,
	renderIllustration,
	renderToast,
	withInternalTracking,
	withSurface,
} from "@packages/web-shell";
import type { PageBody } from "@packages/web-shell";
import type { CustomEmailsOrigin, EmailDeliveryMode, InboxAddressEntry } from "@packages/domain/inbox";
import { INBOX_STYLES } from "./inbox.styles";
import { INBOX_COPYABLE_ADDRESS_STYLES } from "./inbox-copyable-address.styles";
import { renderCopyableAddress } from "./inbox-copyable-address.component";
import { renderInboxEditDelivery } from "./inbox-edit-delivery.component";
import { toInboxAddressesViewModel, toInboxAlerts, toInboxNameErrors } from "./inbox.viewmodel";
import { readerTranslator } from "@packages/translations/reader-locale";
import { inbox } from "@packages/translations/inbox";

const { t } = readerTranslator(inbox);

const PLANS_PATH = "/account/plans";

const INBOX_TEMPLATE = readFileSync(join(__dirname, "inbox.template.html"), "utf-8");

const INBOX_SCRIPT = `<script src="/client-dist/clipboard-copy.client.js" defer></script>`;

const INBOX_ADDRESSES_SOURCE = "inbox-addresses";

const STATUS_TOAST_DISMISS_MS = 6000;

function backLinks(): Record<CustomEmailsOrigin, { href: string; label: string; content: string }> {
	return {
		inbox: { href: INBOX_PATH, label: t("customEmails.page.back.inbox"), content: "back-to-inbox" },
		newsletters: { href: NEWSLETTERS_PATH, label: t("customEmails.page.back.newsletters"), content: "back-to-newsletters" },
	};
}

function trackAddresses(href: string, content: string): string {
	return withInternalTracking(href, { source: INBOX_ADDRESSES_SOURCE, content });
}

export function InboxPage(params: {
	addresses: InboxAddressEntry[];
	createFailed?: boolean;
	nameInvalid?: boolean;
	nameTaken?: boolean;
	limitReached: boolean;
	createdName?: string;
	updatedName?: string;
	submittedName: string;
	submittedDelivery: EmailDeliveryMode;
	origin: CustomEmailsOrigin;
	paidFeaturesLocked: boolean;
	surface: AppSurface;
}): PageBody {
	const back = backLinks()[params.surface.appShell ? "newsletters" : params.origin];
	const onSurface = (href: string, content: string) => withSurface(trackAddresses(href, content), params.surface);
	const actionUrl = (subpath: string) => buildCustomEmailsUrl({ origin: params.origin, subpath, params: {} });
	const addresses = toInboxAddressesViewModel(params.addresses);
	const alerts = toInboxAlerts({
		createFailed: params.createFailed === true,
		limitReached: params.limitReached,
	});
	const nameErrors = toInboxNameErrors({
		nameInvalid: params.nameInvalid === true,
		nameTaken: params.nameTaken === true,
	});
	const statusToastHtml = [
		...(params.createdName === undefined ? [] : [t("customEmails.page.createdToast", { name: params.createdName })]),
		...(params.updatedName === undefined ? [] : [t("customEmails.page.edit.savedToast", { name: params.updatedName })]),
	]
		.map((message) => renderToast({ message, dismissMs: STATUS_TOAST_DISMISS_MS, actions: [] }))
		.join("");
	const deliveryAction = onSurface(actionUrl("/delivery"), "edit-delivery");
	const paidPlanAlertHtml = params.paidFeaturesLocked
		? params.surface.appShell
			? renderAlert({
				key: "paid-plan-locked",
				content: {
					variant: "info",
					title: { text: t("customEmails.notIncluded.title"), element: "p" },
					message: { text: t("customEmails.paidPlanLocked.body") },
				},
			})
			: renderAlert({
				key: "paid-plan-locked",
				content: {
					variant: "info",
					title: { text: t("customEmails.paidPlanLocked.title"), element: "p" },
					message: {
						html: render(
							'{{body}} <a href="{{href}}" data-test-inbox-plans-link>{{link}}</a>',
							{
								body: t("customEmails.paidPlanLocked.body"),
								href: trackAddresses(PLANS_PATH, "upgrade-custom-emails"),
								link: t("customEmails.paidPlanLocked.link"),
							},
						),
					},
				},
			})
		: "";
	const content = render(INBOX_TEMPLATE, {
		...addresses,
		paidFeaturesLocked: params.paidFeaturesLocked,
		paidPlanAlertHtml,
		activeAddresses: addresses.activeAddresses.map((row, position) => ({
			...row,
			copyableHtml: renderCopyableAddress(row),
			edit:
				row.delivery === undefined || params.paidFeaturesLocked
					? undefined
					: renderInboxEditDelivery({ ...row, delivery: row.delivery, action: deliveryAction, position }),
		})),
		createDeliveryChoiceHtml: renderEmailDeliveryChoice({ idPrefix: "inbox-create-delivery", chosen: params.submittedDelivery }),
		alertsHtml: alerts
			.map(({ key, title, body }) =>
				renderAlert({
					key,
					content: {
						variant: "error",
						title: { text: title, element: "p" },
						message: { text: body },
					},
				}),
			)
			.join(""),
		nameErrors,
		nameError: nameErrors.length > 0,
		statusToastHtml,
		emptyIllustrationHtml: renderIllustration("book-lightbulb"),
		submittedName: params.submittedName,
		backHref: onSurface(back.href, back.content),
		backLabel: back.label,
		createAction: onSurface(actionUrl("/create"), "create-address"),
		disableAction: onSurface(actionUrl("/disable"), "disable-address"),
		enableAction: onSurface(actionUrl("/enable"), "enable-address"),
	});

	return {
		seo: {
			title: t("customEmails.page.seo.title"),
			description: t("customEmails.page.seo.description"),
			canonicalUrl: CUSTOM_EMAILS_PATH,
			robots: "noindex, nofollow",
		},
		styles: [CONFIRM_POPOVER_STYLES, EMAIL_DELIVERY_CHOICE_STYLES, INBOX_STYLES, INBOX_COPYABLE_ADDRESS_STYLES].join("\n"),
		bodyClass: "page-inbox",
		content: { html: content },
		scripts: INBOX_SCRIPT,
	};
}
