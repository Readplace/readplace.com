import { APP_SHELL_QUERY, APP_SHELL_VALUE, PLATFORM_QUERY } from "@packages/web-shell";
import type { NativeClientPlatform } from "@packages/web-shell";
import { escapeRegExp } from "@packages/escape-regexp";
import {
	APPEARANCE_PREFERENCES,
	type AppearancePreference,
	DISPLAY_NAME_MAX_LENGTH,
	type DisplayName,
} from "@packages/domain/user";
import type { PasswordStatus } from "@packages/provider-contracts/auth";
import type { SavedCard } from "@packages/provider-contracts/payment-methods";
import type { BillingPlan } from "@packages/provider-contracts/subscription-providers";
import type { SubscriptionNextCharge } from "@packages/provider-contracts/subscription-billing";
import type { EffectiveAccess } from "@packages/subscription-access";
import { SUPPORTED_LOCALES, type SupportedLocale } from "@packages/translations/locale";
import { currentReaderLocale, readerTranslator } from "@packages/translations/reader-locale";
import { hutchAccount } from "@packages/translations/hutch-account";
import type { IconName } from "@packages/ui-icons";
import {
	type LocalTime,
	initialsFor,
	parsePollParam,
	pricingPlans,
	toAbsoluteDate,
	toRelativePhrase,
	trackedGetForm,
	upgradeCtaLabel,
	withInternalTracking,
} from "@packages/web-shell";
import { SUBSCRIBE_PLANS_POPOVER_ID } from "../../shared/subscribe-plans/subscribe-plans.component";
import { TIER_CAN_UPGRADE } from "../../shared/upgrade-offer/upgrade-offer";
import {
	ACCOUNT_APPEARANCE_URL,
	ACCOUNT_CANCEL_URL,
	ACCOUNT_CARDS_CONFIRM_URL,
	ACCOUNT_CARDS_NEW_URL,
	ACCOUNT_DELETE_URL,
	ACCOUNT_INVOICES_URL,
	ACCOUNT_PROFILE_URL,
	ACCOUNT_REACTIVATE_URL,
	ACCOUNT_SUBSCRIBE_URL,
	buildAccountPasswordUrl,
	buildAccountStatusPollUrl,
	buildAccountUrl,
	buildCardPrimaryUrl,
	buildCardRemoveUrl,
} from "./account.url";
import {
	HIDDEN_NEXT_CHARGE,
	type NextChargeViewModel,
	buildNextChargeViewModel,
} from "./next-charge.view-model";

const ACCOUNT_SOURCE = "account";

export const ACCOUNT_CANCEL_MAX_POLLS = 20;

/** Server-authoritative card cap. The web layer never trusts the client: every
 * add/remove/promote re-reads the live card set and re-checks these rules. */
export const MAX_CARDS = 3;

const { t, tPlural } = readerTranslator(hutchAccount);

export const DELETE_ACCOUNT_CONFIRMATION_PHRASE = "delete my account permanently";
export const DELETE_ACCOUNT_CONFIRMATION_FIELD = "confirmation";

function deleteConfirmationNotice(): string {
	return t("account.danger.confirmNotice", { phrase: DELETE_ACCOUNT_CONFIRMATION_PHRASE });
}

function deleteConfirmationTitle(): string {
	return t("account.danger.confirmTitle", { phrase: DELETE_ACCOUNT_CONFIRMATION_PHRASE });
}

const DELETE_CONFIRMATION_PATTERN = escapeRegExp(DELETE_ACCOUNT_CONFIRMATION_PHRASE);

export type AccountCardState =
	| "founding"
	| "active"
	| "trial"
	| "cancellation-scheduled"
	| "free"
	| "error-paid-not-applied"
	| "error-reactivate-failed"
	| "error-subscribe-failed";

export type AccountActionKey =
	| "subscribe"
	| "cancel-form"
	| "reactivate-form"
	| "delete-account"
	| "manage-subscription"
	| "update-payment"
	| "view-invoices"
	| "done";

export type AccountActionVariant = "primary" | "secondary" | "neutral" | "destructive";

export type AccountPollState = "polling" | "idle";

export interface AccountHiddenField {
	name: string;
	value: string;
}

export interface AccountAction {
	key: AccountActionKey;
	name: string;
	variant: AccountActionVariant;
	buttonClass: string;
	method: "GET" | "POST";
	href: string;
	hiddenFields: AccountHiddenField[];
	leadingIcon: IconName | undefined;
	trailingIcon: IconName | undefined;
	isPending: boolean;
	popoverTarget?: string;
}

export interface AccountChip {
	label: string;
	className: string;
}

export interface DangerConfirmationViewModel {
	phrase: string;
	pattern: string;
	title: string;
	field: string;
	hasNotice: boolean;
	notice: string;
}

export type ManagePanelState = "open" | "closed";

export interface PriceViewModel {
	state: "visible" | "hidden";
	text: string;
}

export interface ManagePanelViewModel {
	state: ManagePanelState;
	body: string;
	actions: AccountAction[];
	showCancellingNotice: boolean;
	cancellingNotice: string;
}

export type CardActionKey = "promote" | "remove";

export interface CardActionView {
	key: CardActionKey;
	name: string;
	variant: "toggle" | "destructive";
	buttonClass: string;
	href: string;
}

export interface CardViewItem {
	tileLabel: string;
	title: string;
	expiry: string;
	actions: CardActionView[];
}

export type PaymentSectionState = "card" | "no-card" | "provider-error" | "hidden";

export interface PaymentPanelViewModel {
	state: ManagePanelState;
	hasNotice: boolean;
	notice: string;
	backups: CardViewItem[];
	hint: string;
	showAddButton: boolean;
	showLimitHint: boolean;
	limitHint: string;
	isAdding: boolean;
	adding: { publishableKey: string; clientSecret: string; setupId: string } | undefined;
}

export interface PaymentSectionViewModel {
	state: PaymentSectionState;
	isShown: boolean;
	primary: { tileLabel: string; title: string; expiry: string; chips: AccountChip[] } | undefined;
	noCard: { title: string; line: string } | undefined;
	actions: AccountAction[];
	showRowAddForm: boolean;
	addUrl: string;
	confirmUrl: string;
	cancelAddUrl: string;
	isError: boolean;
	message: string;
	panel: PaymentPanelViewModel;
}

export interface BillingHistoryViewModel {
	state: "visible" | "hidden";
	isVisible: boolean;
	actions: AccountAction[];
}

export interface AccountViewModel {
	state: AccountCardState;
	stateClass: string;
	heading: string;
	lede: string;
	subscriptionHeading: string;
	title: string;
	chips: AccountChip[];
	price: PriceViewModel;
	/** Leading sentence text. For the trial-countdown and cancellation-scheduled
	 * states this is only the text before the date — `statusDate`/`statusDateTail`
	 * carry the rest so the date renders as a localisable `<time>` element. */
	statusLine: string;
	statusDate?: LocalTime;
	statusDateTail?: string;
	/** What the reader keeps once the current state ends; empty where nothing changes. */
	statusNote: string;
	/** Only the active state overrides this; every other state keeps the hidden value
	 * from `baseFor`, so a state cannot start announcing a charge by accident. */
	nextCharge: NextChargeViewModel;
	managePanel: ManagePanelViewModel;
	pollState: AccountPollState;
	pollUrl?: string;
	stateIsErrorPaidNotApplied: boolean;
	stateIsErrorReactivateFailed: boolean;
	stateIsErrorSubscribeFailed: boolean;
	actions: AccountAction[];
	/** The irreversible "delete account" control. Kept out of the state-dependent
	 * `actions` array so the danger zone renders in every subscription state. */
	dangerAction: AccountAction;
	dangerConfirmation: DangerConfirmationViewModel;
	payment: PaymentSectionViewModel;
	billingHistory: BillingHistoryViewModel;
}

function formatTrialDaysLeft(trialEndsAt: string, now: Date): number {
	const remaining = new Date(trialEndsAt).getTime() - now.getTime();
	return Math.max(1, Math.ceil(Math.floor(remaining / 1000) / 86_400));
}

export type CardError =
	| "card_limit"
	| "cannot_remove_primary"
	| "add_card_failed"
	| "card_setup_failed"
	| "card_setup_unverified";

export type AccountManage = "subscription" | "payment" | undefined;

export interface AccountUrlState {
	cancelling: boolean;
	pollCount: number;
	errorPaidNotApplied: boolean;
	errorReactivateFailed: boolean;
	errorSubscribeFailed: boolean;
	deleteConfirmationError: boolean;
	passwordChanged: boolean;
	cardError: CardError | undefined;
	manage: AccountManage;
}

function parseCardError(error: unknown): CardError | undefined {
	if (error === "card_limit") return "card_limit";
	if (error === "cannot_remove_primary") return "cannot_remove_primary";
	if (error === "add_card_failed") return "add_card_failed";
	if (error === "card_setup_failed") return "card_setup_failed";
	if (error === "card_setup_unverified") return "card_setup_unverified";
	return undefined;
}

function parseManage(manage: unknown): AccountManage {
	if (manage === "subscription") return "subscription";
	if (manage === "payment") return "payment";
	return undefined;
}

export function parseAccountQuery(query: Record<string, unknown> | undefined): AccountUrlState {
	return {
		cancelling: query?.cancelling === "1",
		pollCount: parsePollParam(query?.poll, ACCOUNT_CANCEL_MAX_POLLS),
		errorPaidNotApplied: query?.error === "paid_not_applied",
		errorReactivateFailed: query?.error === "reactivate_failed",
		errorSubscribeFailed: query?.error === "subscribe_failed",
		deleteConfirmationError: query?.error === "delete_confirmation",
		passwordChanged: query?.password === "changed",
		cardError: parseCardError(query?.error),
		manage: parseManage(query?.manage),
	};
}

const ACCOUNT_ACTION_BUTTON_CLASS: Record<AccountActionVariant, string> = {
	primary: "btn btn--primary btn--m",
	secondary: "btn btn--secondary btn--m",
	neutral: "btn btn--neutral btn--m",
	destructive: "btn btn--destructive btn--m",
};

/** Origin for parsing root-relative action hrefs; `.invalid` is reserved by RFC
 * 2606 so it can never resolve, and only `pathname`/`search` are read back. */
const APP_HREF_PARSE_ORIGIN = "https://internal.invalid";

type ActionInput = Omit<AccountAction, "isPending" | "buttonClass" | "method" | "hiddenFields">;

function postAction(input: ActionInput): AccountAction {
	return {
		...input,
		method: "POST",
		isPending: false,
		buttonClass: ACCOUNT_ACTION_BUTTON_CLASS[input.variant],
		href: withInternalTracking(input.href, { source: ACCOUNT_SOURCE, content: input.key }),
		hiddenFields: [],
	};
}

function getAction(input: ActionInput & { fields: AccountHiddenField[] }): AccountAction {
	const { fields, ...rest } = input;
	const form = trackedGetForm(input.href, { source: ACCOUNT_SOURCE, content: input.key });
	return {
		...rest,
		method: "GET",
		isPending: false,
		buttonClass: ACCOUNT_ACTION_BUTTON_CLASS[input.variant],
		href: form.action,
		hiddenFields: [...form.fields, ...fields],
	};
}

function subscribeAction(): AccountAction {
	return postAction({
		key: "subscribe",
		name: upgradeCtaLabel(),
		variant: "primary",
		href: ACCOUNT_SUBSCRIBE_URL,
		leadingIcon: undefined,
		trailingIcon: undefined,
		popoverTarget: SUBSCRIBE_PLANS_POPOVER_ID,
	});
}

function cancelFormAction(): AccountAction {
	return postAction({
		key: "cancel-form",
		name: t("billing.actions.cancel"),
		variant: "destructive",
		href: ACCOUNT_CANCEL_URL,
		leadingIcon: undefined,
		trailingIcon: undefined,
	});
}

function cancelPendingAction(): AccountAction {
	return {
		...cancelFormAction(),
		name: t("billing.actions.cancelling"),
		isPending: true,
	};
}

function reactivateFormAction(): AccountAction {
	return postAction({
		key: "reactivate-form",
		name: t("billing.actions.reactivate"),
		variant: "primary",
		href: ACCOUNT_REACTIVATE_URL,
		leadingIcon: undefined,
		trailingIcon: undefined,
	});
}

function deleteAccountAction(): AccountAction {
	return postAction({
		key: "delete-account",
		name: t("account.danger.action"),
		variant: "destructive",
		href: ACCOUNT_DELETE_URL,
		leadingIcon: undefined,
		trailingIcon: undefined,
	});
}

function manageSubscriptionAction(): AccountAction {
	return getAction({
		key: "manage-subscription",
		name: t("billing.actions.manage"),
		variant: "primary",
		href: buildAccountUrl(),
		fields: [{ name: "manage", value: "subscription" }],
		leadingIcon: undefined,
		trailingIcon: undefined,
	});
}

function updatePaymentAction(): AccountAction {
	return getAction({
		key: "update-payment",
		name: t("billing.actions.updatePayment"),
		variant: "neutral",
		href: buildAccountUrl(),
		fields: [{ name: "manage", value: "payment" }],
		leadingIcon: "pencil",
		trailingIcon: undefined,
	});
}

function viewInvoicesAction(): AccountAction {
	return getAction({
		key: "view-invoices",
		name: t("billing.actions.viewInvoices"),
		variant: "neutral",
		href: ACCOUNT_INVOICES_URL,
		fields: [],
		leadingIcon: undefined,
		trailingIcon: "chevron-right",
	});
}

function doneAction(): AccountAction {
	return getAction({
		key: "done",
		name: t("billing.actions.done"),
		variant: "neutral",
		href: buildAccountUrl(),
		fields: [],
		leadingIcon: undefined,
		trailingIcon: undefined,
	});
}

function activeChip(): AccountChip {
	return { label: t("billing.chips.active"), className: "chip chip--status chip--success" };
}

function cancelledChip(): AccountChip {
	return { label: t("billing.chips.cancelled"), className: "chip chip--status chip--error" };
}

function freeChip(): AccountChip {
	return { label: t("billing.freeChip"), className: "chip chip--status chip--error" };
}

function primaryCardChip(): AccountChip {
	return { label: t("billing.chips.primaryCard"), className: "chip chip--badge chip--accent" };
}

const HIDDEN_PRICE: PriceViewModel = { state: "hidden", text: "" };

function manageSubscriptionBody(): string {
	return t("billing.manageBody");
}

const CLOSED_MANAGE_PANEL: ManagePanelViewModel = {
	state: "closed",
	body: "",
	actions: [],
	showCancellingNotice: false,
	cancellingNotice: "",
};

function openManagePanel(): ManagePanelViewModel {
	return {
		state: "open",
		body: manageSubscriptionBody(),
		actions: [cancelFormAction()],
		showCancellingNotice: false,
		cancellingNotice: "",
	};
}

export type PaymentSectionInput =
	| { kind: "no-customer" }
	| { kind: "provider-error" }
	| {
			kind: "loaded";
			cards: SavedCard[];
			publishableKey: string | undefined;
			cardError: CardError | undefined;
			adding: { clientSecret: string; setupId: string } | undefined;
		};

function cardNotices(): Record<CardError, string> {
	return {
		card_limit: t("billing.cardNotices.cardLimit"),
		cannot_remove_primary: t("billing.cardNotices.cannotRemovePrimary"),
		add_card_failed: t("billing.cardNotices.addCardFailed"),
		card_setup_failed: t("billing.cardNotices.cardSetupFailed"),
		card_setup_unverified: t("billing.cardNotices.cardSetupUnverified"),
	};
}

function providerErrorMessage(): string {
	return t("billing.cardsLoadFailed");
}

function limitHint(): string {
	return t("billing.cardLimitHint");
}

function backupCardHint(): string {
	return t("billing.backupCardHint");
}

function noCardRow(): { title: string; line: string } {
	return { title: t("billing.noCard.title"), line: t("billing.noCard.line") };
}

function noPrimaryCardRow(): { title: string; line: string } {
	return {
		title: t("billing.noPrimaryCard.title"),
		line: t("billing.noPrimaryCard.line"),
	};
}

const CARD_BRAND_LABELS: Record<string, { tile: string; name: string }> = {
	visa: { tile: "VISA", name: "Visa" },
	mastercard: { tile: "MASTERCARD", name: "Mastercard" },
	amex: { tile: "AMEX", name: "American Express" },
	discover: { tile: "DISCOVER", name: "Discover" },
	diners: { tile: "DINERS", name: "Diners Club" },
	jcb: { tile: "JCB", name: "JCB" },
	unionpay: { tile: "UNIONPAY", name: "UnionPay" },
	eftpos_au: { tile: "EFTPOS", name: "eftpos" },
};

function unknownCardBrand(): { tile: string; name: string } {
	return { tile: t("billing.unknownCardBrand.tile"), name: t("billing.unknownCardBrand.name") };
}

function cardBrandLabel(brand: string): { tile: string; name: string } {
	return Object.hasOwn(CARD_BRAND_LABELS, brand) ? CARD_BRAND_LABELS[brand] : unknownCardBrand();
}

function formatExpiry(card: SavedCard): string {
	const month = String(card.expMonth).padStart(2, "0");
	const year = String(card.expYear % 100).padStart(2, "0");
	return `${month}/${year}`;
}

const CARD_ACTION_BUTTON_CLASS: Record<CardActionView["variant"], string> = {
	toggle: "btn btn--secondary btn--s",
	destructive: "btn btn--destructive btn--s",
};

function cardAction(input: Omit<CardActionView, "buttonClass">): CardActionView {
	return {
		...input,
		buttonClass: CARD_ACTION_BUTTON_CLASS[input.variant],
		href: withInternalTracking(input.href, { source: ACCOUNT_SOURCE, content: `${input.key}-card` }),
	};
}

function cardActions(card: SavedCard): CardActionView[] {
	if (card.isPrimary) return [];
	return [
		cardAction({ key: "promote", name: t("billing.cardActions.makePrimary"), variant: "toggle", href: buildCardPrimaryUrl(card.id) }),
		cardAction({ key: "remove", name: t("billing.cardActions.remove"), variant: "destructive", href: buildCardRemoveUrl(card.id) }),
	];
}

const ADD_CARD_URL = withInternalTracking(ACCOUNT_CARDS_NEW_URL, {
	source: ACCOUNT_SOURCE,
	content: "add-card",
});

const CONFIRM_CARD_URL = withInternalTracking(ACCOUNT_CARDS_CONFIRM_URL, {
	source: ACCOUNT_SOURCE,
	content: "save-card",
});

const CANCEL_ADD_CARD_URL = withInternalTracking(buildAccountUrl({ manage: "payment" }), {
	source: ACCOUNT_SOURCE,
	content: "cancel-add-card",
});

function toCardViewItem(card: SavedCard): CardViewItem {
	const brand = cardBrandLabel(card.brand);
	return {
		tileLabel: brand.tile,
		title: `${brand.name} •••• ${card.last4}`,
		expiry: t("billing.cardExpiry", { expiry: formatExpiry(card) }),
		actions: cardActions(card),
	};
}

const CLOSED_PAYMENT_PANEL: PaymentPanelViewModel = {
	state: "closed",
	hasNotice: false,
	notice: "",
	backups: [],
	hint: "",
	showAddButton: false,
	showLimitHint: false,
	limitHint: "",
	isAdding: false,
	adding: undefined,
};

function unavailableSection(state: "hidden" | "provider-error"): PaymentSectionViewModel {
	return {
		state,
		isShown: state !== "hidden",
		primary: undefined,
		noCard: undefined,
		actions: [],
		showRowAddForm: false,
		addUrl: ADD_CARD_URL,
		confirmUrl: CONFIRM_CARD_URL,
		cancelAddUrl: CANCEL_ADD_CARD_URL,
		isError: state === "provider-error",
		message: state === "provider-error" ? providerErrorMessage() : "",
		panel: CLOSED_PAYMENT_PANEL,
	};
}

function buildPaymentSectionViewModel(
	input: PaymentSectionInput,
	manage: AccountManage,
): PaymentSectionViewModel {
	if (input.kind === "no-customer") {
		return unavailableSection("hidden");
	}
	if (input.kind === "provider-error") {
		return unavailableSection("provider-error");
	}

	const primaryCard = input.cards.find((card) => card.isPrimary);
	const canAddCard = input.cards.length < MAX_CARDS;
	const hasKey = input.publishableKey !== undefined && input.publishableKey.length > 0;
	const isAdding = input.adding !== undefined && hasKey;
	const notice = input.cardError ? cardNotices()[input.cardError] : "";
	const isOpen = manage === "payment" || input.cardError !== undefined || isAdding;

	const panel: PaymentPanelViewModel = isOpen
		? {
				state: "open",
				hasNotice: notice.length > 0,
				notice,
				backups: input.cards.filter((card) => !card.isPrimary).map(toCardViewItem),
				hint: backupCardHint(),
				// The add button only appears when there's room AND a publishable key to
				// drive Elements; without a key (local dev) the list/manage actions still render.
				showAddButton: canAddCard && hasKey && !isAdding,
				showLimitHint: !canAddCard,
				limitHint: limitHint(),
				isAdding,
				adding:
					isAdding && input.adding !== undefined && input.publishableKey !== undefined
						? {
								publishableKey: input.publishableKey,
								clientSecret: input.adding.clientSecret,
								setupId: input.adding.setupId,
							}
						: undefined,
			}
		: CLOSED_PAYMENT_PANEL;

	const primaryView = primaryCard === undefined ? undefined : toCardViewItem(primaryCard);
	const hasSavedCards = input.cards.length > 0;
	const closedRowActions = hasSavedCards ? [updatePaymentAction()] : [];

	return {
		state: primaryView === undefined ? "no-card" : "card",
		isShown: true,
		primary:
			primaryView === undefined
				? undefined
				: {
						tileLabel: primaryView.tileLabel,
						title: primaryView.title,
						expiry: primaryView.expiry,
						chips: [primaryCardChip()],
					},
		noCard: primaryView !== undefined ? undefined : hasSavedCards ? noPrimaryCardRow() : noCardRow(),
		actions: isOpen ? [doneAction()] : closedRowActions,
		showRowAddForm: !hasSavedCards && !isOpen && hasKey,
		addUrl: ADD_CARD_URL,
		confirmUrl: CONFIRM_CARD_URL,
		cancelAddUrl: CANCEL_ADD_CARD_URL,
		isError: false,
		message: "",
		panel,
	};
}

const HIDDEN_BILLING_HISTORY: BillingHistoryViewModel = {
	state: "hidden",
	isVisible: false,
	actions: [],
};

function visibleBillingHistory(): BillingHistoryViewModel {
	return {
		state: "visible",
		isVisible: true,
		actions: [viewInvoicesAction()],
	};
}

function planTitle(plan: BillingPlan | undefined): string {
	return plan === undefined ? t("billing.planFallbackTitle") : pricingPlans()[plan].summaryName;
}

function planPrice(plan: BillingPlan | undefined): PriceViewModel {
	return plan === undefined
		? HIDDEN_PRICE
		: { state: "visible", text: pricingPlans()[plan].cadenceDisplay };
}

type AccountCardBase = Omit<
	AccountViewModel,
	| "dangerConfirmation"
	| "statusLine"
	| "statusDate"
	| "statusDateTail"
	| "payment"
	| "billingHistory"
>;

function baseFor(input: {
	state: AccountCardState;
	title: string;
	chips: AccountChip[];
	actions: AccountAction[];
}): AccountCardBase {
	return {
		state: input.state,
		stateClass: `account-card account-card--${input.state}`,
		heading: t("account.heading"),
		lede: t("account.lede"),
		subscriptionHeading: t("billing.sectionHeading"),
		title: input.title,
		chips: input.chips,
		price: HIDDEN_PRICE,
		statusNote: "",
		nextCharge: HIDDEN_NEXT_CHARGE,
		managePanel: CLOSED_MANAGE_PANEL,
		pollState: "idle",
		stateIsErrorPaidNotApplied: false,
		stateIsErrorReactivateFailed: false,
		stateIsErrorSubscribeFailed: false,
		actions: input.actions,
		dangerAction: deleteAccountAction(),
	};
}

export function toAccountViewModel(input: {
	access: EffectiveAccess;
	queryState: AccountUrlState;
	now: Date;
	nextCharge: SubscriptionNextCharge | undefined;
	plan: BillingPlan | undefined;
	hasCustomer: boolean;
	payment: PaymentSectionInput;
	dailySaveLimit: number;
}): AccountViewModel {
	return {
		...stateViewModel(input),
		dangerConfirmation: {
			phrase: DELETE_ACCOUNT_CONFIRMATION_PHRASE,
			pattern: DELETE_CONFIRMATION_PATTERN,
			title: deleteConfirmationTitle(),
			field: DELETE_ACCOUNT_CONFIRMATION_FIELD,
			hasNotice: input.queryState.deleteConfirmationError,
			notice: deleteConfirmationNotice(),
		},
		payment: buildPaymentSectionViewModel(input.payment, input.queryState.manage),
		billingHistory: input.hasCustomer ? visibleBillingHistory() : HIDDEN_BILLING_HISTORY,
	};
}

function cancellingNotice(): string {
	return t("billing.cancellingNotice");
}

function cancellingStalledNotice(): string {
	return t("billing.cancellingStalledNotice");
}

function cancellingViewModel(
	queryState: AccountUrlState,
	plan: BillingPlan | undefined,
): AccountCardBase & { statusLine: string } {
	const canPoll = queryState.pollCount < ACCOUNT_CANCEL_MAX_POLLS;
	return {
		...baseFor({ state: "active", title: planTitle(plan), chips: [activeChip()], actions: [] }),
		price: planPrice(plan),
		statusLine: "",
		managePanel: {
			state: "open",
			body: manageSubscriptionBody(),
			actions: [cancelPendingAction()],
			showCancellingNotice: true,
			cancellingNotice: canPoll ? cancellingNotice() : cancellingStalledNotice(),
		},
		pollState: canPoll ? "polling" : "idle",
		pollUrl: canPoll ? buildAccountStatusPollUrl(queryState.pollCount + 1) : undefined,
	};
}

function stateViewModel(input: {
	access: EffectiveAccess;
	queryState: AccountUrlState;
	now: Date;
	nextCharge: SubscriptionNextCharge | undefined;
	plan: BillingPlan | undefined;
	dailySaveLimit: number;
}): Omit<AccountViewModel, "dangerConfirmation" | "payment" | "billingHistory"> {
	const { access, queryState, now, nextCharge, plan, dailySaveLimit } = input;
	if (queryState.errorPaidNotApplied) {
		return {
			...baseFor({ state: "error-paid-not-applied", title: planTitle(plan), chips: [], actions: [viewInvoicesAction()] }),
			statusLine: "",
			stateIsErrorPaidNotApplied: true,
		};
	}

	if (queryState.errorReactivateFailed) {
		return {
			...baseFor({ state: "error-reactivate-failed", title: planTitle(plan), chips: [], actions: [doneAction()] }),
			statusLine: "",
			stateIsErrorReactivateFailed: true,
		};
	}

	if (queryState.errorSubscribeFailed) {
		return {
			...baseFor({
				state: "error-subscribe-failed",
				title: t("billing.planFallbackTitle"),
				chips: [],
				actions: TIER_CAN_UPGRADE[access.tier] ? [subscribeAction()] : [],
			}),
			statusLine: "",
			stateIsErrorSubscribeFailed: true,
		};
	}

	switch (access.banner) {
		case "none": {
			if (access.tier === "founding") {
				return {
					...baseFor({ state: "founding", title: t("billing.founding.title"), chips: [], actions: [] }),
					statusLine: t("billing.founding.status"),
				};
			}
			if (queryState.cancelling) return cancellingViewModel(queryState, plan);
			const managing = queryState.manage === "subscription";
			return {
				...baseFor({
					state: "active",
					title: planTitle(plan),
					chips: [activeChip()],
					actions: [managing ? doneAction() : manageSubscriptionAction()],
				}),
				price: planPrice(plan),
				statusLine: "",
				nextCharge: buildNextChargeViewModel({ nextCharge, now }),
				managePanel: managing ? openManagePanel() : CLOSED_MANAGE_PANEL,
			};
		}
		case "trial-countdown": {
			const trialEndsAt = access.trialEndsAt;
			const daysLeft = formatTrialDaysLeft(trialEndsAt, now);
			return {
				...baseFor({ state: "trial", title: t("billing.trialTitle"), chips: [], actions: [subscribeAction()] }),
				statusLine: t("billing.trialEnds.lead"),
				statusDate: toAbsoluteDate({ iso: trialEndsAt, locale: currentReaderLocale() }),
				statusDateTail: tPlural("billing.trialEnds.tail", { count: daysLeft }),
				statusNote: t("billing.statusNote.trial", { limit: dailySaveLimit }),
			};
		}
		case "cancellation-scheduled":
			return {
				...baseFor({
					state: "cancellation-scheduled",
					title: planTitle(plan),
					chips: [cancelledChip()],
					actions: [reactivateFormAction()],
				}),
				statusLine: t("billing.renewalCancelled.lead"),
				statusDate: toAbsoluteDate({ iso: access.cancellationEffectiveAt, locale: currentReaderLocale() }),
				statusDateTail: t("billing.renewalCancelled.tail"),
				statusNote: t("billing.statusNote.cancellationScheduled", { limit: dailySaveLimit }),
			};
		case "free":
			return {
				...baseFor({
					state: "free",
					title: t("billing.planFallbackTitle"),
					chips: [freeChip()],
					actions: [subscribeAction()],
				}),
				statusLine: "",
				statusNote: t("billing.statusNote.free", { limit: dailySaveLimit }),
			};
	}
}

interface AppSurfaceOptions {
	appShell: boolean;
	/** Absent when the request named no platform — a shell-only build. Stamping a
	 * guessed one would send its POSTs to another app's surface, so the href
	 * carries only what the request actually declared. */
	platform: NativeClientPlatform | undefined;
}

function carryAppSurfaceHref(href: string, options: AppSurfaceOptions): string {
	const url = new URL(href, APP_HREF_PARSE_ORIGIN);
	if (options.platform) url.searchParams.set(PLATFORM_QUERY, options.platform);
	if (options.appShell) url.searchParams.set(APP_SHELL_QUERY, APP_SHELL_VALUE);
	return `${url.pathname}${url.search}`;
}

function appSurfaceFields(options: AppSurfaceOptions): AccountHiddenField[] {
	const url = new URL(carryAppSurfaceHref("/", options), APP_HREF_PARSE_ORIGIN);
	return Array.from(url.searchParams, ([name, value]) => ({ name, value }));
}

const CARRY_APP_SURFACE: Record<
	AccountAction["method"],
	(action: AccountAction, options: AppSurfaceOptions) => AccountAction
> = {
	POST: (action, options) => ({ ...action, href: carryAppSurfaceHref(action.href, options) }),
	GET: (action, options) => ({
		...action,
		hiddenFields: [...action.hiddenFields, ...appSurfaceFields(options)],
	}),
};

function carryAppSurface(action: AccountAction, options: AppSurfaceOptions): AccountAction {
	return CARRY_APP_SURFACE[action.method](action, options);
}

function withoutPurchaseActions(actions: AccountAction[], options: AppSurfaceOptions): AccountAction[] {
	return actions
		.filter((a) => a.key !== "subscribe" && a.key !== "reactivate-form")
		.map((a) => carryAppSurface(a, options));
}

export interface AppearanceOptionView {
	value: AppearancePreference;
	label: string;
	ariaPressed: "true" | "false";
}

export interface AppearanceSectionViewModel {
	formAction: string;
	options: AppearanceOptionView[];
}

function appearanceLabels(): Record<AppearancePreference, string> {
	return {
		system: t("account.appearance.options.system"),
		light: t("account.appearance.options.light"),
		dark: t("account.appearance.options.dark"),
	};
}

const APPEARANCE_OPTION_POSITION: Record<AppearancePreference, number> = {
	light: 0,
	dark: 1,
	system: 2,
};

export function buildAppearanceSection(input: {
	current: AppearancePreference;
	appShell: boolean;
	platform: NativeClientPlatform | undefined;
}): AppearanceSectionViewModel {
	return {
		formAction: withInternalTracking(
			carryAppSurfaceHref(ACCOUNT_APPEARANCE_URL, {
				appShell: input.appShell,
				platform: input.platform,
			}),
			{ source: ACCOUNT_SOURCE, content: "appearance" },
		),
		options: [...APPEARANCE_PREFERENCES]
			.sort((a, b) => APPEARANCE_OPTION_POSITION[a] - APPEARANCE_OPTION_POSITION[b])
			.map((value) => {
				const active = value === input.current;
				return {
					value,
					label: appearanceLabels()[value],
					ariaPressed: active ? "true" : "false",
				};
			}),
	};
}

export const ACCOUNT_LOCALE_URL = "/account/locale";

export const ACCOUNT_LANGUAGE_SECTION_ID = "account-section-language";

export interface LocaleOptionView {
	value: LocaleChoice;
	label: string;
	selected: boolean;
}

export const SYSTEM_LOCALE_CHOICE = "system";

export type LocaleChoice = typeof SYSTEM_LOCALE_CHOICE | SupportedLocale;

export interface LanguageSectionViewModel {
	formAction: string;
	options: LocaleOptionView[];
}

const LOCALE_PRESENTATION = {
	"en-US": { flag: "\u{1F1FA}\u{1F1F8}", country: () => t("account.language.countries.unitedStates") },
	"en-AU": { flag: "\u{1F1E6}\u{1F1FA}", country: () => t("account.language.countries.australia") },
} satisfies Record<SupportedLocale, { flag: string; country: () => string }>;

export function buildLanguageSection(input: {
	stored: SupportedLocale | undefined;
	appShell: boolean;
	platform: NativeClientPlatform | undefined;
}): LanguageSectionViewModel {
	return {
		formAction: withInternalTracking(
			carryAppSurfaceHref(ACCOUNT_LOCALE_URL, {
				appShell: input.appShell,
				platform: input.platform,
			}),
			{ source: ACCOUNT_SOURCE, content: "language" },
		),
		options: [
			{ value: SYSTEM_LOCALE_CHOICE, label: t("account.language.system"), selected: input.stored === undefined },
			...SUPPORTED_LOCALES.map((tag) => ({
				value: tag,
				label: t("account.language.optionLabel", {
					flag: LOCALE_PRESENTATION[tag].flag,
					country: LOCALE_PRESENTATION[tag].country(),
					tag,
				}),
				selected: tag === input.stored,
			})),
		],
	};
}

export interface ProfileLine {
	text: string;
	kind: "name" | "email";
	role: "title" | "description";
}

export interface ProfileEdit {
	popoverId: string;
	formAction: string;
	value: string;
	maxLength: number;
}

export interface ProfileSectionViewModel {
	initials: string;
	lines: ProfileLine[];
	edits: ProfileEdit[];
}

function profileLines(input: { email: string; displayName: DisplayName | undefined }): ProfileLine[] {
	if (input.displayName === undefined) return [{ text: input.email, kind: "email", role: "title" }];
	return [
		{ text: input.displayName, kind: "name", role: "title" },
		{ text: input.email, kind: "email", role: "description" },
	];
}

export function buildProfileSection(input: {
	email: string;
	displayName: DisplayName | undefined;
	nativeSurface: boolean;
}): ProfileSectionViewModel {
	return {
		initials: initialsFor({ email: input.email, displayName: input.displayName }),
		lines: profileLines(input),
		edits: input.nativeSurface
			? []
			: [
					{
						popoverId: "account-profile-edit",
						formAction: withInternalTracking(ACCOUNT_PROFILE_URL, {
							source: ACCOUNT_SOURCE,
							content: "edit-profile",
						}),
						value: input.displayName ?? "",
						maxLength: DISPLAY_NAME_MAX_LENGTH,
					},
				],
	};
}

export type SecuritySectionViewModel =
	| { state: "hidden" }
	| { state: "visible"; changeHref: string; updated: LocalTime | undefined; changed: boolean };

export function buildSecuritySection(input: {
	status: PasswordStatus;
	now: Date;
	changed: boolean;
	appShell: boolean;
	platform: NativeClientPlatform | undefined;
}): SecuritySectionViewModel {
	if (input.status.kind === "not-set") return { state: "hidden" };
	const { updatedAt } = input.status;
	return {
		state: "visible",
		changeHref: withInternalTracking(
			buildAccountPasswordUrl({ surfacePlatform: input.platform, appShell: input.appShell }),
			{ source: ACCOUNT_SOURCE, content: "change-password" },
		),
		updated: updatedAt === undefined ? undefined : toRelativePhrase({ iso: updatedAt, now: input.now }),
		changed: input.changed,
	};
}

/** Rewrites the account view model for the app's in-app web surface: strips
 * every in-app purchase path — the subscribe and reactivate CTAs and the whole
 * payment-methods section — so the build satisfies App Store review Guideline
 * 3.1.1. Kept: the subscription status line, the cancel control, and the
 * delete-account danger zone (Apple requires in-app account deletion; cancelling
 * buys nothing). Commerce-stripping itself is
 * keyed on the surface, not the app shell: a store build predating the shell
 * marker must keep satisfying Guideline 3.1.1. */
export function withoutCommerce(
	vm: AccountViewModel,
	options: AppSurfaceOptions,
): AccountViewModel {
	return {
		...vm,
		actions: withoutPurchaseActions(vm.actions, options),
		managePanel: {
			...vm.managePanel,
			actions: withoutPurchaseActions(vm.managePanel.actions, options),
		},
		dangerAction: carryAppSurface(vm.dangerAction, options),
		pollUrl: vm.pollUrl === undefined ? undefined : carryAppSurfaceHref(vm.pollUrl, options),
		/** Naming a price is the part of this page Guideline 3.1.1 objects to, so the
		 * renewal line is stripped here rather than relying on the route happening not
		 * to load one. */
		nextCharge: HIDDEN_NEXT_CHARGE,
		price: HIDDEN_PRICE,
		payment: buildPaymentSectionViewModel({ kind: "no-customer" }, undefined),
		billingHistory: HIDDEN_BILLING_HISTORY,
		lede: t("account.ledeWithoutBilling"),
		subscriptionHeading: t("billing.sectionHeadingWithoutBilling"),
	};
}
