import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchAccount } from "@packages/translations/hutch-account";
import { iconSvg } from "@packages/ui-icons";
import {
	CONFIRM_POPOVER_STYLES,
	render,
	renderAlert,
	renderConfirmPopover,
	renderInFlightDots,
	withInternalTracking,
} from "@packages/web-shell";
import { type PageBody, renderToast } from "@packages/web-shell";
import { STATUS_TOAST_DISMISS_MS } from "../readlist/readlist-mutation-fragments";

import { CHANGE_PASSWORD_CLIENT_SCRIPT } from "../../auth/auth.component";
import { renderConnectedApps } from "./account-connected-apps.component";
import type { ConnectedAppsSectionViewModel } from "./account-connected-apps.view-model";
import { renderAccountProfileEdit, renderAccountProfileFallbackForm } from "./account-profile.component";
import { renderSecuritySection } from "./account-security.component";
import { ACCOUNT_STYLES } from "./account.styles";
import { ACCOUNT_EXPORT_URL, ACCOUNT_IMPORT_URL } from "./account.url";
import type {
	AccountAction,
	AccountActionKey,
	AccountViewModel,
	AppearanceSectionViewModel,
	BillingHistoryViewModel,
	LanguageSectionViewModel,
	ManagePanelState,
	PaymentSectionState,
	PriceViewModel,
	ProfileLine,
	ProfileSectionViewModel,
	SecuritySectionViewModel,
} from "./account.view-model";

const ACCOUNT_TEMPLATE = readFileSync(join(__dirname, "account.template.html"), "utf-8");
const ACCOUNT_CARD_TEMPLATE = readFileSync(join(__dirname, "account-card.template.html"), "utf-8");
const ACCOUNT_BILLING_TEMPLATE = readFileSync(join(__dirname, "account-billing.template.html"), "utf-8");
const ACCOUNT_DANGER_FORM_TEMPLATE = readFileSync(join(__dirname, "account-danger-form.template.html"), "utf-8");

const ACCOUNT_ACTION_FORM_TEMPLATE = readFileSync(join(__dirname, "account-action-form.template.html"), "utf-8").trimEnd();

const ACCOUNT_ADD_CARD_FORM_TEMPLATE = readFileSync(join(__dirname, "account-add-card-form.template.html"), "utf-8").trimEnd();

/** Same-origin glue bundle (Stripe.js itself loads from js.stripe.com inside it).
 * Loaded on every /account render; it no-ops unless the Elements container is
 * present, so the list/manage views pay nothing for it. */
const ACCOUNT_CARDS_SCRIPT = `<script src="/client-dist/account-cards.client.js" defer></script>`;

const ACCOUNT_DIALOGS_SCRIPT = `<script src="/client-dist/account-dialogs.client.js" defer></script>`;

const ACCOUNT_LOCALE_SCRIPT = `<script src="/client-dist/account-locale.client.js" defer></script>`;

export function accountPageScripts(surface: { appShell: boolean }): string {
	return surface.appShell
		? `${ACCOUNT_DIALOGS_SCRIPT}${ACCOUNT_LOCALE_SCRIPT}${CHANGE_PASSWORD_CLIENT_SCRIPT}`
		: `${ACCOUNT_CARDS_SCRIPT}${ACCOUNT_DIALOGS_SCRIPT}${ACCOUNT_LOCALE_SCRIPT}${CHANGE_PASSWORD_CLIENT_SCRIPT}`;
}

/** Export left the header nav; the account page is where it lives now. */
const EXPORT_HREF = withInternalTracking(ACCOUNT_EXPORT_URL, {
	source: "account",
	content: "export",
});

const IMPORT_HREF = withInternalTracking(ACCOUNT_IMPORT_URL, {
	source: "account",
	content: "import",
});

/** The app-shell rendering of this page: hosted in the iOS web sheet, so the web
 * chrome is gone and the page supplies its own way back — a deep link the sheet's
 * navigation delegate intercepts. Passed as a page option rather than folded into
 * the view model because the view model is a pure function of subscription state. */
export interface AccountSurface {
	backLink: { href: string; label: string };
}

const ACCOUNT_ACTION_FORM_CLASS = "account-card__action-form";

const ACTION_LOADER_HTML = renderInFlightDots("account__action-loader in-flight-dots");

const ACTION_SWAP: Record<AccountActionKey, string> = {
	subscribe: "outerHTML show:none",
	"cancel-form": "outerHTML show:none",
	"reactivate-form": "outerHTML show:none",
	"delete-account": "outerHTML show:none",
	"manage-subscription": "outerHTML show:none",
	"update-payment": "outerHTML show:none",
	"view-invoices": "outerHTML show:none scroll:html:top",
	done: "outerHTML show:none",
};

const PRICE_CLASS: Record<PriceViewModel["state"], string> = {
	visible: "account-billing__price",
	hidden: "account-billing__price account-billing__price--hidden",
};

const PANEL_CLASS: Record<ManagePanelState, string> = {
	open: "account-billing__panel",
	closed: "account-billing__panel account-billing__panel--closed",
};

const PAYMENT_CLASS: Record<PaymentSectionState, string> = {
	card: "account-billing__payment",
	"no-card": "account-billing__payment",
	"provider-error": "account-billing__payment",
	hidden: "account-billing__payment account-billing__payment--hidden",
};

const HISTORY_CLASS: Record<BillingHistoryViewModel["state"], string> = {
	visible: "account-billing__history account-billing__history--visible",
	hidden: "account-billing__history account-billing__history--hidden",
};

const PROFILE_LINE_CLASS: Record<ProfileLine["role"], string> = {
	title: "account-row__title",
	description: "account-row__description",
};

const DELETE_ACCOUNT_POPOVER_ID = "delete-account";

type DangerPresentation = "inline" | "dialog";

const DANGER_CARD_CLASS: Record<DangerPresentation, string> = {
	inline: "account-section__card account-danger account-danger--inline",
	dialog: "account-section__card account-danger account-danger--dialog",
};

const DANGER_PAGE_FORM_PLACEMENT: Record<DangerPresentation, "inline" | "fallback"> = {
	inline: "inline",
	dialog: "fallback",
};

interface DangerFormButton {
	type: "submit" | "button";
	buttonClass: string;
	testAction: string;
	popoverTargetAttrs: string;
	labelHtml: string;
}

function submitLabelHtml(label: string): string {
	return render('<span class="account__action-label">{{label}}</span>{{{loader}}}', {
		label,
		loader: ACTION_LOADER_HTML,
	});
}

function buildDangerZone(vm: AccountViewModel) {
	const confirmation = vm.dangerConfirmation;
	const presentation: DangerPresentation = confirmation.hasNotice ? "inline" : "dialog";
	const commitLabelHtml = submitLabelHtml(vm.dangerAction.name);
	const sharedFormFields = {
		method: vm.dangerAction.method,
		href: vm.dangerAction.href,
		phrase: confirmation.phrase,
		pattern: confirmation.pattern,
		title: confirmation.title,
		field: confirmation.field,
		notice: confirmation.notice,
	};
	const pageFormButtons: DangerFormButton[] = [
		{
			type: "submit",
			buttonClass: "btn btn--destructive btn--m",
			testAction: "delete-account-submit",
			popoverTargetAttrs: "",
			labelHtml: commitLabelHtml,
		},
	];
	const dialogFormButtons: DangerFormButton[] = [
		{
			type: "button",
			buttonClass: "btn btn--neutral",
			testAction: "delete-account-cancel",
			popoverTargetAttrs: render(' popovertarget="{{id}}" popovertargetaction="hide"', {
				id: DELETE_ACCOUNT_POPOVER_ID,
			}),
			labelHtml: render("{{label}}", { label: t("account.danger.dialog.cancel") }),
		},
		{
			type: "submit",
			buttonClass: "btn btn--primary",
			testAction: "delete-account-confirm",
			popoverTargetAttrs: "",
			labelHtml: commitLabelHtml,
		},
	];
	return {
		cardClass: DANGER_CARD_CLASS[presentation],
		presentation,
		popoverId: DELETE_ACCOUNT_POPOVER_ID,
		triggerLabel: vm.dangerAction.name,
		inlineFormHtml: render(ACCOUNT_DANGER_FORM_TEMPLATE, {
			...sharedFormFields,
			placement: DANGER_PAGE_FORM_PLACEMENT[presentation],
			formClass: "account-danger__form",
			buttonsClass: "account-danger__buttons",
			inputId: "delete-account-confirmation",
			autofocus: false,
			hasNotice: confirmation.hasNotice,
			buttons: pageFormButtons,
		}),
		dialogHtml: renderConfirmPopover({
			id: DELETE_ACCOUNT_POPOVER_ID,
			key: "delete-account",
			title: t("account.danger.dialog.title"),
			body: t("account.danger.dialog.body"),
			actionsHtml: render(ACCOUNT_DANGER_FORM_TEMPLATE, {
				...sharedFormFields,
				placement: "dialog",
				formClass: "confirm-popover__actions account-danger__dialog-form",
				buttonsClass: "confirm-popover__buttons",
				inputId: "delete-account-confirmation-dialog",
				autofocus: true,
				hasNotice: false,
				buttons: dialogFormButtons,
			}),
		}),
	};
}

interface AccountCardPopoverTrigger {
	popoverTarget: string;
	buttonClass: string;
	label: string;
	testAction: string;
}

interface AccountCardAction {
	popoverTriggers: readonly AccountCardPopoverTrigger[];
	html: string;
}

function toAccountCardAction(action: AccountAction): AccountCardAction {
	const popoverTarget = action.popoverTarget;
	const html = render(ACCOUNT_ACTION_FORM_TEMPLATE, {
		...action,
		formClass: popoverTarget === undefined ? ACCOUNT_ACTION_FORM_CLASS : `${ACCOUNT_ACTION_FORM_CLASS} subscribe-plans__fallback`,
		hxSwap: ACTION_SWAP[action.key],
		leadingIconHtml: action.leadingIcon === undefined ? "" : iconSvg(action.leadingIcon),
		trailingIconHtml: action.trailingIcon === undefined ? "" : iconSvg(action.trailingIcon),
		loaderHtml: ACTION_LOADER_HTML,
	});
	if (popoverTarget === undefined) {
		return { popoverTriggers: [], html };
	}
	return {
		html,
		popoverTriggers: [
			{
				popoverTarget,
				buttonClass: `${action.buttonClass} subscribe-plans__trigger`,
				label: action.name,
				testAction: `${popoverTarget}-open`,
			},
		],
	};
}

const { t } = readerTranslator(hutchAccount);

const SUPPORT_LINK_TEMPLATE = '{{before}} <a href="mailto:support@readplace.com" data-test-account-support-link>support@readplace.com</a>{{after}}';

function subscriptionAlert(input: { title: string; before: string; after: string }): string {
	return renderAlert({
		key: "account-subscription",
		content: {
			variant: "error",
			title: { text: input.title, element: "p" },
			message: { html: render(SUPPORT_LINK_TEMPLATE, { before: input.before, after: input.after }) },
		},
	});
}

function errorAlertFor(vm: AccountViewModel): string {
	if (vm.stateIsErrorPaidNotApplied) {
		return subscriptionAlert({
			title: t("billing.errors.paidNotApplied.title"),
			before: t("billing.errors.paidNotApplied.before"),
			after: t("billing.errors.paidNotApplied.after"),
		});
	}
	if (vm.stateIsErrorReactivateFailed) {
		return subscriptionAlert({
			title: t("billing.errors.reactivateFailed.title"),
			before: t("billing.errors.reactivateFailed.before"),
			after: t("billing.errors.reactivateFailed.after"),
		});
	}
	if (vm.stateIsErrorSubscribeFailed) {
		return subscriptionAlert({
			title: t("billing.errors.subscribeFailed.title"),
			before: t("billing.errors.subscribeFailed.before"),
			after: t("billing.errors.subscribeFailed.after"),
		});
	}
	return "";
}

export function renderAccountCard(vm: AccountViewModel): string {
	const errorAlertHtml = errorAlertFor(vm);
	return render(ACCOUNT_CARD_TEMPLATE, {
		...vm,
		errorAlertHtml,
		priceClass: PRICE_CLASS[vm.price.state],
		panelClass: PANEL_CLASS[vm.managePanel.state],
		actions: vm.actions.map(toAccountCardAction),
		panelActions: vm.managePanel.actions.map(toAccountCardAction),
	});
}

function renderBillingSections(vm: AccountViewModel): string {
	const payment = vm.payment;
	return render(ACCOUNT_BILLING_TEMPLATE, {
		payment,
		billingHistory: vm.billingHistory,
		paymentClass: PAYMENT_CLASS[payment.state],
		paymentPanelClass: PANEL_CLASS[payment.panel.state],
		historyClass: HISTORY_CLASS[vm.billingHistory.state],
		paymentActions: payment.actions.map(toAccountCardAction),
		historyActions: vm.billingHistory.actions.map(toAccountCardAction),
		actionLoaderHtml: ACTION_LOADER_HTML,
		addCardFormHtml: render(ACCOUNT_ADD_CARD_FORM_TEMPLATE, { addUrl: payment.addUrl, loaderHtml: ACTION_LOADER_HTML }),
		alertHtml: payment.isError
			? renderAlert({ key: "payment-methods", content: { variant: "error", message: { text: payment.message } } })
			: "",
		noticeAlertHtml: payment.panel.hasNotice
			? renderAlert({ key: "card-notice", content: { variant: "error", message: { text: payment.panel.notice } } })
			: "",
	});
}

export function renderLanguageSavedToast(): string {
	return renderToast({ message: t("account.language.saved"), dismissMs: STATUS_TOAST_DISMISS_MS, actions: [] });
}

/** A share extension can show the plan, but cannot act on changes to the app's session. */
export function AccountSummaryPage(vm: AccountViewModel, closeHref: string | undefined): PageBody {
	return {
		seo: {
			title: t("account.seoTitle"),
			description: vm.subscriptionHeading,
			canonicalUrl: "/account",
			robots: "noindex, nofollow",
		},
		styles: ACCOUNT_STYLES,
		bodyClass: "page-account page-account--chromeless",
		content: {
			html: render(ACCOUNT_TEMPLATE, {
				summary: true,
				heading: vm.heading,
				subscriptionHeading: vm.subscriptionHeading,
				cardHtml: renderAccountCard({ ...vm, actions: [] }),
				backLink: closeHref ? { href: closeHref, label: t("billing.actions.done") } : undefined,
			}),
		},
	};
}

export function AccountPage(
	vm: AccountViewModel,
	page: {
		profile: ProfileSectionViewModel;
		security: SecuritySectionViewModel;
		appearance: AppearanceSectionViewModel;
		language: LanguageSectionViewModel;
		connectedApps: ConnectedAppsSectionViewModel;
		kindleSectionHtml: string;
		statusToastHtml: string;
		surface?: AccountSurface;
	},
): PageBody {
	const surface = page.surface;
	return {
		seo: {
			title: t("account.seoTitle"),
			description: t("account.seoDescription"),
			canonicalUrl: "/account",
			robots: "noindex, nofollow",
		},
		styles: `${ACCOUNT_STYLES}\n${CONFIRM_POPOVER_STYLES}`,
		bodyClass: surface ? "page-account page-account--chromeless" : "page-account",
		content: {
			html: render(ACCOUNT_TEMPLATE, {
				...vm,
				cardHtml: renderAccountCard(vm),
				billingHtml: renderBillingSections(vm),
				profile: {
					...page.profile,
					lines: page.profile.lines.map((line) => ({ ...line, className: PROFILE_LINE_CLASS[line.role] })),
				},
				profileEditHtml: page.profile.edits.map(renderAccountProfileEdit).join(""),
				profileFallbackFormHtml: page.profile.edits.map(renderAccountProfileFallbackForm).join(""),
				securitySectionHtml: renderSecuritySection(page.security),
				connectedAppsHtml: renderConnectedApps(page.connectedApps),
				kindleSectionHtml: page.kindleSectionHtml,
				statusToastHtml: page.statusToastHtml,
				appearance: page.appearance,
				language: page.language,
				exportHref: EXPORT_HREF,
				importHref: IMPORT_HREF,
				danger: buildDangerZone(vm),
				backLink: surface?.backLink,
			}),
		},
		// The app surface renders no Elements container (withoutCommerce hides the
		// whole card section), so the Stripe glue would have nothing to mount.
		scripts: accountPageScripts({ appShell: surface !== undefined }),
	};
}
