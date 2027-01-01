import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchIntegrations } from "@packages/translations/hutch-integrations";
import type { EmailDeliveryMode } from "@packages/domain/inbox";
import { type AlertVariant, type AppSurface, withSurface } from "@packages/web-shell";
import type {
	DiscoveredGmailSender,
	ForwardableSender,
	GmailConfirmFailureReason,
	GmailConnection,
	GmailConnectionState,
	GmailDiscovery,
	GmailHistoryImportJob,
	GmailMapping,
} from "@packages/domain/gmail";
import { gmailConnectionState, pickerDeliveryMode } from "@packages/domain/gmail";
import type { InboxAddressEntry } from "@packages/domain/inbox";
import type { NewsletterDetection } from "@packages/domain/newsletter-catalog";
import {
	DEFAULT_READLIST,
	DEFAULT_READLIST_SLUG,
	READLIST_LABEL_MAX_LENGTH,
	READLIST_MAX_PER_USER,
	type ReadlistRef,
} from "@packages/domain/readlist";
import type { UserId } from "@packages/domain/user";
import { shownReadlistName } from "../readlist/built-in-readlists";
import { INTEGRATIONS_PATH } from "./gmail-connect.url";
import type { UpgradeOffer } from "../../shared/upgrade-offer/upgrade-offer";
import { gmailModifyReconnect, gmailUpgradeMessage } from "./gmail-connection-access";
import { type GmailConnectionPrompt, gmailConnectionPrompt } from "./gmail-connection-prompt";
import { gmailDeliveryCopy } from "./gmail-delivery-copy";
import { type FormField, type GmailSurfaceLinks, gmailActionOnSurface, gmailBodyFields, gmailLinksOn } from "./gmail-form-fields";
import { gmailMappingDestination, type GmailMappingsViewModel, toGmailMappingsViewModel } from "./gmail-mappings.viewmodel";
import { type GmailChecklistCommand, type GmailChecklistGroup, type GmailSenderChecklist, toGmailSenderChecklist } from "./gmail-sender-checklist.viewmodel";
import {
	type GmailSenderCandidate,
	gmailSenderCandidates,
	gmailSenderName,
	toGmailSenderResults,
} from "./gmail-sender-picker.viewmodel";
import type { GmailSenderResultsView } from "./gmail-sender-widget.component";
import { type GmailSenderStatusViewModel, toGmailSenderStatus } from "./gmail-sender-status.viewmodel";
import {
	buildGmailMailboxUrl,
	buildGmailUrl,
	buildGmailStatusUrl,
	GMAIL_CONFIRM_MAX_POLLS,
	GMAIL_DISCONNECT_PATH,
	GMAIL_DISCOVERY_START_PATH,
	GMAIL_PATH,
	GMAIL_READLIST_CREATE_PATH,
	GMAIL_SENDER_ADD_PATH,
	GMAIL_SENDERS_PATH,
	gmailSelectedReadlists,
	type GmailPageError,
	type GmailPageNotice,
	type GmailPickerState,
	type GmailPollState,
} from "./gmail.url";

const { t } = readerTranslator(hutchIntegrations);

export interface GmailBannerViewModel { key: string; message: string }
export interface GmailNoticeViewModel extends GmailBannerViewModel { variant: AlertVariant }

export interface GmailPageInput {
	userId: UserId;
	canConnectGmail: boolean;
	paidFeaturesLocked: boolean;
	offer: UpgradeOffer | undefined;
	connection: GmailConnection;
	senders: readonly GmailMapping[];
	destinations: ReadonlyMap<string, InboxAddressEntry>;
	readlists: readonly ReadlistRef[];
	readlistLimitReached: boolean;
	gatewayLive: boolean;
	metadataScopeGranted: boolean;
	readScopeGranted: boolean;
	modifyScopeGranted: boolean;
	discoveredSenders: readonly DiscoveredGmailSender[];
	discovery: {
		state: "idle" | GmailDiscovery["state"];
		mode: GmailDiscovery["mode"];
		checkedMessageCount: number;
		requiresReconnect?: boolean;
	};
	detection: NewsletterDetection;
	imports: readonly GmailHistoryImportJob[];
	state: GmailPickerState;
	command: GmailChecklistCommand;
	listed: number | undefined;
	discoveryStarted: boolean;
	discoveryPending: boolean;
	pollCount: number;
	importsPollCount: number;
	error: string | undefined;
	notice: string | undefined;
	saved: number | undefined;
	notification?: boolean;
	focusOnOpen: boolean;
	surface: AppSurface;
}

export type GmailDialogMode = "none" | "add" | "edit";

interface GmailReadlistOption { slug: string; label: string; selected: boolean; locked: boolean }

interface GmailReadlistPickerViewModel {
	open: boolean;
	showSmartMatchingHint: boolean;
	choiceLabel: string;
	options: GmailReadlistOption[];
	pagePath: string;
	canCreate: boolean;
	createAction: string;
	fields: FormField[];
	confirmLabel: string;
	readlistName: string;
	nameMaxLength: number;
	limitMessage: string;
}

interface GmailSaveViewModel {
	action: string;
	offerImport: boolean;
	importChecked: boolean;
	disabled: boolean;
	autofocus: boolean;
}

interface GmailSenderPickerViewModel {
	open: boolean;
	searchAutofocus: boolean;
}

interface GmailDialogViewModel {
	mode: GmailDialogMode;
	key: string;
	title: string;
	opener: string;
	closeHref: string;
	cancelHref: string;
	senderFields: FormField[];
	alerts: GmailBannerViewModel[];
	notices: GmailNoticeViewModel[];
}

interface GmailDeliveryOption {
	value: EmailDeliveryMode;
	label: string;
	description: string;
	checked: boolean;
}

interface GmailDeliveryChoiceViewModel {
	options: GmailDeliveryOption[];
}

export interface GmailPageViewModel {
	state: GmailConnectionState;
	stateModifier: string;
	statusLabel: string;
	accountEmail: string | undefined;
	pollState: GmailPollState | undefined;
	integrationsPath: string;
	inboxPath: string;
	surface: AppSurface;
	gatewayAddress: string;
	mailboxUrl: string;
	pagePath: string;
	pageUrl: string;
	pickerState: GmailPickerState;
	searchPath: string;
	discoveryAction: string;
	discoveryFields: FormField[];
	disconnectAction: string;
	reconnect: GmailConnectionPrompt;
	metadataReconnect: GmailConnectionPrompt;
	modifyReconnect: GmailConnectionPrompt;
	upgrade: GmailConnectionPrompt;
	showStep: boolean;
	showUpgrade: boolean;
	showSenders: boolean;
	showReconnect: boolean;
	showMetadataReconnect: boolean;
	showModifyReconnect: boolean;
	autoDiscoverAction: string | undefined;
	dialog: GmailDialogViewModel;
	senderPicker: GmailSenderPickerViewModel;
	search: string;
	searchFields: FormField[];
	notificationSender: string | undefined;
	status: GmailSenderStatusViewModel;
	checklist: GmailSenderChecklist;
	results: GmailSenderResultsView;
	readlistPicker: GmailReadlistPickerViewModel;
	delivery: GmailDeliveryChoiceViewModel;
	save: GmailSaveViewModel;
	mappings: GmailMappingsViewModel;
	alerts: GmailBannerViewModel[];
	notices: GmailNoticeViewModel[];
}

export interface GmailPollViewModel { pollUrl: string | undefined; message: string }

function statusLabels(): Record<GmailConnectionState, string> {
	return {
		disconnected: t("gmailPage.status.notConnected"), disconnecting: t("gmailPage.status.disconnecting"), revoked: t("gmailPage.status.reconnectNeeded"),
		"filter-failed": t("gmailPage.status.needsAttention"), "confirm-failed": t("gmailPage.status.needsAttention"),
		"awaiting-confirmation": t("gmailPage.status.stepTwoOfTwo"),
		"ready-to-filter": t("gmailPage.status.notForwardingYet"), filtering: t("gmailPage.status.forwarding"),
	};
}

const GMAIL_POLL_STATE_BY_STATE: Record<GmailConnectionState, GmailPollState | undefined> = {
	disconnected: undefined, disconnecting: undefined, revoked: undefined,
	"filter-failed": undefined, "confirm-failed": "confirm-failed",
	"awaiting-confirmation": "awaiting-confirmation",
	"ready-to-filter": undefined, filtering: undefined,
};

export function gmailPollState(state: GmailConnectionState): GmailPollState | undefined {
	return GMAIL_POLL_STATE_BY_STATE[state];
}

export function gmailPageErrors(): Record<GmailPageError, string> {
	return {
		sender_invalid: t("gmailPage.errors.senderInvalid"),
		sender_unknown: t("gmailPage.errors.senderUnknown"),
		metadata_required: t("gmailPage.errors.metadataRequired"),
		readlist_invalid: t("gmailPage.errors.readlistInvalid"),
		readlist_choice_required: t("gmailPage.errors.readlistChoiceRequired"),
		readlist_name_invalid: t("gmailPage.errors.readlistNameInvalid", { max: READLIST_LABEL_MAX_LENGTH }),
		readlist_limit: t("gmailPage.errors.readlistLimit", { max: READLIST_MAX_PER_USER }),
		import_in_progress: t("gmailPage.errors.importInProgress"),
		import_unavailable: t("gmailPage.errors.importUnavailable"),
		import_reconnect_required: t("gmailPage.errors.importReconnectRequired"),
		import_revoked: t("gmailPage.errors.importRevoked"),
	};
}

export function gmailGatewayDisabledMessage() {
	return t("gmailPage.gatewayDisabled");
}

export function gmailConfirmFailedMessages(): Record<GmailConfirmFailureReason, string> {
	return {
		"token-rejected":
			t("gmailPage.confirmFailed.tokenRejected"),
		"not-confirmed":
			t("gmailPage.confirmFailed.notConfirmed"),
		"invalid-url":
			t("gmailPage.confirmFailed.invalidUrl"),
	};
}

export function gmailPageNotices(): Record<GmailPageNotice, { message: string; awaitingConfirmation?: string; variant: AlertVariant }> {
	return {
		connected: { message: t("gmailPage.notices.connected"), variant: "success" },
		confirmed: { message: t("gmailPage.notices.confirmed"), variant: "success" },
		sender_removed: { message: t("gmailPage.notices.senderRemoved"), variant: "success" },
		sender_mapped: {
			message: t("gmailPage.notices.senderMapped.message"),
			awaitingConfirmation: t("gmailPage.notices.senderMapped.awaitingConfirmation"),
			variant: "success",
		},
		sender_remapped: {
			message: t("gmailPage.notices.senderRemapped.message"),
			awaitingConfirmation: t("gmailPage.notices.senderRemapped.awaitingConfirmation"),
			variant: "success",
		},
		senders_saved: {
			message: t("gmailPage.notices.sendersSaved.message", { count: "{count}" }),
			awaitingConfirmation: t("gmailPage.notices.sendersSaved.awaitingConfirmation", { count: "{count}" }),
			variant: "success",
		},
		readlist_created: { message: t("gmailPage.notices.readlistCreated"), variant: "success" },
		readlist_reused: { message: t("gmailPage.notices.readlistReused"), variant: "info" },
		import_started: { message: t("gmailPage.notices.importStarted"), variant: "success" },
		import_permission_needed: { message: t("gmailPage.notices.importPermissionNeeded"), variant: "info" },
		import_permission_refused: { message: t("gmailPage.notices.importPermissionRefused"), variant: "warning" },
		import_permission_granted: { message: t("gmailPage.notices.importPermissionGranted"), variant: "success" },
		mark_permission_refused: { message: t("gmailPage.notices.markPermissionRefused"), variant: "warning" },
		import_cancelled: { message: t("gmailPage.notices.importCancelled"), variant: "success" },
		filter_retry_requested: { message: t("gmailPage.notices.filterRetryRequested"), variant: "info" },
	};
}

const READLIST_PICKER_ERRORS: ReadonlySet<string> = new Set(["readlist_invalid", "readlist_name_invalid", "readlist_limit"]);

type GmailBannerSurface = "dialog" | "page";

const GMAIL_ERROR_SURFACES: Record<GmailPageError, GmailBannerSurface> = {
	sender_invalid: "dialog",
	sender_unknown: "dialog",
	metadata_required: "page",
	readlist_invalid: "dialog",
	readlist_choice_required: "dialog",
	readlist_name_invalid: "dialog",
	readlist_limit: "dialog",
	import_in_progress: "page",
	import_unavailable: "page",
	import_reconnect_required: "page",
	import_revoked: "page",
};

const GMAIL_NOTICE_SURFACES: Record<GmailPageNotice, GmailBannerSurface> = {
	connected: "page",
	confirmed: "page",
	sender_removed: "page",
	sender_mapped: "page",
	sender_remapped: "page",
	senders_saved: "page",
	readlist_created: "dialog",
	readlist_reused: "dialog",
	import_started: "page",
	import_permission_needed: "page",
	import_permission_refused: "page",
	import_permission_granted: "page",
	import_cancelled: "page",
	mark_permission_refused: "page",
	filter_retry_requested: "page",
};

function isGmailPageError(key: string | undefined): key is GmailPageError {
	return key !== undefined && Object.hasOwn(GMAIL_ERROR_SURFACES, key);
}

function isGmailPageNotice(key: string | undefined): key is GmailPageNotice {
	return key !== undefined && Object.hasOwn(GMAIL_NOTICE_SURFACES, key);
}

interface GmailBannerKeys {
	error: GmailPageError | undefined;
	notice: GmailPageNotice | undefined;
}

function bannerKeys(input: { error: string | undefined; notice: string | undefined; mode: GmailDialogMode }): Record<GmailBannerSurface, GmailBannerKeys> {
	const error = isGmailPageError(input.error) ? input.error : undefined;
	const notice = isGmailPageNotice(input.notice) ? input.notice : undefined;
	const open = input.mode !== "none";
	const errorOnDialog = open && error !== undefined && GMAIL_ERROR_SURFACES[error] === "dialog";
	const noticeOnDialog = open && notice !== undefined && GMAIL_NOTICE_SURFACES[notice] === "dialog";
	return {
		dialog: { error: errorOnDialog ? error : undefined, notice: noticeOnDialog ? notice : undefined },
		page: { error: errorOnDialog ? undefined : error, notice: noticeOnDialog ? undefined : notice },
	};
}

function errorBanners(key: string | undefined): GmailBannerViewModel[] {
	return Object.entries(gmailPageErrors())
		.filter(([errorKey]) => errorKey === key)
		.map(([errorKey, message]) => ({ key: errorKey, message }));
}

function noticeBanners(input: { key: string | undefined; awaitingConfirmation: boolean; saved: number | undefined }): GmailNoticeViewModel[] {
	return Object.entries(gmailPageNotices())
		.filter(([noticeKey, notice]) => noticeKey === input.key && (input.saved !== undefined || !notice.message.includes("{count}")))
		.map(([noticeKey, notice]) => ({
			key: noticeKey,
			message: (input.awaitingConfirmation ? notice.awaitingConfirmation ?? notice.message : notice.message).replace("{count}", String(input.saved)),
			variant: notice.variant,
		}));
}

function gmailPollCopy(): Record<GmailPollState, { watching: string; exhausted: string }> {
	return {
		"awaiting-confirmation": {
			watching: t("gmailPage.poll.awaitingConfirmation.watching"),
			exhausted: t("gmailPage.poll.awaitingConfirmation.exhausted"),
		},
		"confirm-failed": {
			watching: t("gmailPage.poll.confirmFailed.watching"),
			exhausted: t("gmailPage.poll.confirmFailed.exhausted"),
		},
	};
}

export function toGmailPollViewModel(input: { pollCount: number; state: GmailPollState; picker?: GmailPickerState; surface: AppSurface }): GmailPollViewModel {
	const canPoll = input.pollCount < GMAIL_CONFIRM_MAX_POLLS;
	const copy = gmailPollCopy()[input.state];
	return {
		pollUrl: canPoll ? withSurface(buildGmailStatusUrl({ pollCount: input.pollCount + 1, state: input.state, picker: input.picker }), input.surface) : undefined,
		message: canPoll ? copy.watching : copy.exhausted,
	};
}

function readlistPicker(input: {
	page: GmailPageInput;
	state: GmailPickerState;
	selected: readonly ReadlistRef[];
	pending: boolean;
	links: GmailSurfaceLinks;
}): GmailReadlistPickerViewModel {
	const { readlist: _readlist, import: _import, readlist_name: _name, delivery: _delivery, sender: _sender, added: _added, search: _search, ...fieldsState } = input.state;
	return {
		open: input.page.error !== undefined && READLIST_PICKER_ERRORS.has(input.page.error),
		showSmartMatchingHint: !input.page.paidFeaturesLocked && input.page.readlists.some((readlist) => readlist.smart),
		choiceLabel: input.selected.map(shownReadlistName).join(", "),
		options: [DEFAULT_READLIST, ...input.page.readlists.filter((readlist) => readlist.slug !== DEFAULT_READLIST_SLUG)].map((readlist) => ({
			slug: readlist.slug,
			label: shownReadlistName(readlist),
			selected: input.selected.some((selected) => selected.slug === readlist.slug),
			locked: readlist.slug === DEFAULT_READLIST_SLUG,
		})),
		pagePath: GMAIL_PATH,
		canCreate: !input.page.readlistLimitReached,
		createAction: input.links.track(GMAIL_READLIST_CREATE_PATH, "create-readlist"),
		fields: input.links.getFields(fieldsState, "choose-readlists"),
		confirmLabel: input.pending ? t("gmailPage.confirmReadlists") : t("gmailPage.applyReadlists"),
		readlistName: input.page.state.readlist_name ?? "",
		nameMaxLength: READLIST_LABEL_MAX_LENGTH,
		limitMessage: gmailPageErrors().readlist_limit,
	};
}

function saveFor(input: {
	state: GmailPickerState;
	offerImport: boolean;
	pending: boolean;
	invalid: boolean;
	autofocus: boolean;
	links: GmailSurfaceLinks;
}): GmailSaveViewModel {
	return {
		action: input.links.track(GMAIL_SENDER_ADD_PATH, "save-mapping"),
		offerImport: input.offerImport,
		importChecked: input.state.import === "1",
		disabled: input.pending || input.invalid,
		autofocus: input.autofocus,
	};
}

function dialogMode(input: { page: GmailPageInput; showSenders: boolean; ticked: readonly string[] }): GmailDialogMode {
	if (!input.showSenders) return "none";
	const [only, ...others] = input.ticked;
	const editingMapped = others.length === 0 && input.page.senders.some((sender) => sender.senderEmail === only && sender.addedToFilterAt !== undefined);
	if (input.page.state.edit === "1" && editingMapped) return "edit";
	if (input.page.state.add === "1" || input.page.notification === true || input.page.state.edit === "1") return "add";
	return "none";
}

type GmailOpeningFocus = "none" | "save" | "checklist" | "search";

function openingFocus(input: { mode: GmailDialogMode; focusOnOpen: boolean; checklist: GmailSenderChecklist }): GmailOpeningFocus {
	if (!input.focusOnOpen || input.mode === "none") return "none";
	if (input.mode === "edit") return "save";
	return input.checklist.groups.length > 0 ? "checklist" : "search";
}

function focusChecklist(groups: readonly GmailChecklistGroup[]): GmailChecklistGroup[] {
	const rows = groups.flatMap((group) => group.rows);
	const target = rows.find((row) => row.checked) ?? rows.at(0);
	return groups.map((group) => ({ ...group, rows: group.rows.map((row) => ({ ...row, autofocus: row === target })) }));
}

function dialogFor(input: {
	mode: GmailDialogMode;
	state: GmailPickerState;
	ticked: readonly ForwardableSender[];
	banners: Record<GmailBannerSurface, GmailBannerKeys>;
	saved: number | undefined;
	awaitingConfirmation: boolean;
	candidates: ReadonlyMap<ForwardableSender, GmailSenderCandidate>;
	links: GmailSurfaceLinks;
}): GmailDialogViewModel {
	const page = input.banners.page;
	const closed = buildGmailUrl({
		error: page.error,
		notice: page.notice,
		saved: page.notice === undefined ? undefined : input.saved,
		search: input.state.search,
		discovery: "started",
	});
	const edited = input.mode === "edit" ? input.ticked.at(0) : undefined;
	const editedCandidate = edited === undefined ? undefined : input.candidates.get(edited);
	return {
		mode: input.mode,
		key: edited === undefined ? "gmail-add" : "gmail-edit",
		title: edited === undefined ? t("gmailPage.dialogTitle.add") : t("gmailPage.dialogTitle.edit", { sender: (editedCandidate === undefined ? undefined : gmailSenderName(editedCandidate)) ?? edited }),
		opener: edited ?? "add",
		closeHref: input.links.track(closed, "close-dialog"),
		cancelHref: input.links.track(closed, "cancel-dialog"),
		senderFields: edited === undefined ? [] : [{ name: "sender", value: edited }, ...(input.state.search === undefined ? [] : [{ name: "search", value: input.state.search }])],
		alerts: errorBanners(input.banners.dialog.error),
		notices: noticeBanners({ key: input.banners.dialog.notice, awaitingConfirmation: input.awaitingConfirmation, saved: input.saved }),
	};
}

const DELIVERY_ORDER: readonly EmailDeliveryMode[] = ["issue", "links", "both"];

function deliveryChoice(input: { state: GmailPickerState; sender: GmailMapping | undefined }): GmailDeliveryChoiceViewModel {
	const chosen = input.state.delivery ?? pickerDeliveryMode(input.sender);
	return {
		options: DELIVERY_ORDER.map((value) => ({
			value,
			label: gmailDeliveryCopy()[value].option,
			description: gmailDeliveryCopy()[value].description,
			checked: value === chosen,
		})),
	};
}

function readlistChoice(input: GmailPageInput, sender: GmailMapping | undefined): readonly ReadlistRef[] {
	if (input.state.readlist !== undefined) {
		const selected = new Set(gmailSelectedReadlists(input.state));
		return [DEFAULT_READLIST, ...input.readlists.filter((readlist) => readlist.slug !== DEFAULT_READLIST_SLUG && selected.has(readlist.slug))];
	}
	if (sender?.mappedAddresses !== undefined) {
		const destination = gmailMappingDestination({ ...input, sender });
		if (destination.kind === "readlist") return destination.readlists;
	}
	return [DEFAULT_READLIST];
}

const LIVE_FIELDS: ReadonlySet<string> = new Set(["sender", "added"]);

export function toGmailPageViewModel(input: GmailPageInput): GmailPageViewModel {
	const links = gmailLinksOn(input.surface);
	const prompt = (built: GmailConnectionPrompt): GmailConnectionPrompt => ({
		...built,
		actions: built.actions.map((action) => gmailActionOnSurface(action, input.surface)),
	});
	const state = gmailConnectionState(input.connection);
	const pollState = gmailPollState(state);
	const revoked = state === "revoked";
	const candidates = gmailSenderCandidates(input);
	const checklist = toGmailSenderChecklist({
		state: input.state,
		candidates,
		catalogAvailable: input.detection.status === "available",
		command: input.command,
	});
	const ticked = checklist.sender;
	const entryFor = (email: string) => input.senders.find((sender) => sender.senderEmail === email);
	const tickedEntries = input.senders.filter((sender) => ticked.includes(sender.senderEmail));
	const tickedMapped = tickedEntries.filter((sender) => sender.addedToFilterAt !== undefined);
	const anchor = tickedEntries.length === 1 ? tickedEntries[0] : undefined;
	const selectedReadlists = readlistChoice(input, anchor);
	const notified = input.notification ? ticked.at(0) : undefined;
	const choiceFor = input.state.readlist_choice_for ?? (notified !== undefined && entryFor(notified)?.mappedAddresses === undefined ? notified : undefined);
	const pending = choiceFor !== undefined && ticked.some((email) => email === choiceFor) && entryFor(choiceFor)?.mappedAddresses === undefined && input.readlists.some((readlist) => readlist.slug !== DEFAULT_READLIST_SLUG);
	const invalid = gmailSelectedReadlists(input.state).some((slug) => !input.readlists.some((readlist) => readlist.slug === slug));
	const showSenders = !input.paidFeaturesLocked && !revoked && input.metadataScopeGranted && !input.discovery.requiresReconnect;
	const mode = dialogMode({ page: input, showSenders, ticked });
	const focus = openingFocus({ mode, focusOnOpen: input.focusOnOpen, checklist });
	const banners = bannerKeys({ error: input.error, notice: input.notice, mode });
	const pickerState: GmailPickerState = {
		...input.state,
		add: mode === "add" ? "1" : undefined,
		edit: mode === "edit" ? "1" : undefined,
		sender: ticked,
		added: checklist.added,
		readlist: ticked.length === 0 ? input.state.readlist : selectedReadlists.map((readlist) => readlist.slug),
		readlist_choice_for: choiceFor,
		readlist_name: undefined,
	};
	const results = toGmailSenderResults({ state: pickerState, candidates });
	const { sender: _sender, added: _added, ...pollPicker } = pickerState;
	const { search: _search, discovery_after: _after, ...discoveryState } = pollPicker;
	const pollUrl = (nextPoll: number) => {
		const poll = new URL(buildGmailUrl({ ...pollPicker, discovery: "started" }), "https://readplace.com");
		poll.pathname = GMAIL_SENDERS_PATH;
		poll.searchParams.set("poll", String(nextPoll));
		return links.mark(`${poll.pathname}${poll.search}`);
	};
	const showStep = pollState !== undefined && input.gatewayLive;
	const commitVariant = showStep ? "neutral" : "primary";
	const offerImport = ticked.length === 0 || ticked.some((email) => !tickedMapped.some((sender) => sender.senderEmail === email));
	const save = saveFor({ state: pickerState, offerImport, pending, invalid, autofocus: focus === "save", links });
	const searchFields = links.getFields(pickerState, "search-senders");
	return {
		state, stateModifier: `gmail__status--${state}`, statusLabel: statusLabels()[state], accountEmail: input.connection.accountEmail, pollState,
		integrationsPath: links.track(INTEGRATIONS_PATH, "back-to-newsletters"),
		inboxPath: links.track("/inbox", "inbox"),
		surface: input.surface,
		gatewayAddress: input.connection.gatewayAddress, mailboxUrl: buildGmailMailboxUrl(input.connection.accountEmail),
		pickerState, pagePath: GMAIL_PATH, pageUrl: links.mark(buildGmailUrl({ ...pickerState, discovery: "started" })), searchPath: GMAIL_SENDERS_PATH,
		discoveryAction: links.track(GMAIL_DISCOVERY_START_PATH, "load-senders"),
		discoveryFields: gmailBodyFields(discoveryState),
		disconnectAction: links.track(GMAIL_DISCONNECT_PATH, "disconnect"),
		reconnect: prompt(gmailConnectionPrompt({
			canConnectGmail: input.canConnectGmail,
			message: t("gmailPage.reconnect.revoked"),
			content: "reconnect", label: t("gmailPage.reconnect.action"), variant: "primary", fields: [],
			lock: { offer: input.offer, controlClass: "btn btn--primary" },
		})),
		metadataReconnect: prompt(gmailConnectionPrompt({
			canConnectGmail: input.canConnectGmail,
			message: t("gmailPage.reconnect.senderAccess"),
			content: "grant-sender-access", label: t("gmailPage.reconnect.action"), variant: commitVariant, fields: [],
			lock: { offer: input.offer, controlClass: `btn btn--${commitVariant}` },
		})),
		modifyReconnect: prompt(gmailConnectionPrompt({
			canConnectGmail: input.canConnectGmail,
			message: gmailModifyReconnect().message,
			content: "grant-modify-access", label: gmailModifyReconnect().label, variant: commitVariant, fields: [{ name: "intent", value: "modify" }],
			lock: { offer: input.offer, controlClass: `btn btn--${commitVariant}` },
		})),
		upgrade: prompt(gmailConnectionPrompt({
			canConnectGmail: false,
			message: gmailUpgradeMessage(),
			content: "add-newsletters", label: t("gmailPage.addNewsletters"), variant: "primary", fields: [],
			lock: { offer: input.offer, controlClass: "btn btn--primary" },
		})),
		showStep,
		showUpgrade: input.paidFeaturesLocked,
		showSenders,
		showReconnect: revoked,
		showMetadataReconnect: !input.paidFeaturesLocked && !revoked && (!input.metadataScopeGranted || input.discovery.requiresReconnect === true),
		showModifyReconnect: !input.paidFeaturesLocked && !revoked && input.metadataScopeGranted && input.discovery.requiresReconnect !== true && !input.modifyScopeGranted,
		autoDiscoverAction: input.paidFeaturesLocked || input.discoveryStarted || input.discovery.state !== "idle" ? undefined : links.mark(GMAIL_DISCOVERY_START_PATH),
		dialog: dialogFor({ mode, state: pickerState, ticked, banners, saved: input.saved, awaitingConfirmation: pollState !== undefined, candidates, links }),
		senderPicker: { open: focus === "search", searchAutofocus: focus === "search" },
		search: pickerState.search ?? "",
		searchFields: searchFields.filter((field) => field.name !== "search" && field.name !== "discovery_after" && !LIVE_FIELDS.has(field.name)),
		notificationSender: notified,
		status: toGmailSenderStatus({
			canConnectGmail: input.canConnectGmail,
			offer: input.offer,
			discovery: input.discovery,
			discoveredCount: input.discoveredSenders.length,
			discoveryStarted: input.discoveryStarted,
			discoveryPending: input.discoveryPending,
			discoveryAfter: pickerState.discovery_after,
			pollCount: input.pollCount,
			listed: input.listed,
			knownCount: checklist.knownCount,
			pollUrl,
			track: ({ href, content }) => links.track(href, content),
		}),
		checklist: focus === "checklist" ? { ...checklist, groups: focusChecklist(checklist.groups) } : checklist,
		results,
		readlistPicker: readlistPicker({ page: input, state: pickerState, selected: selectedReadlists, pending, links }),
		delivery: deliveryChoice({ state: pickerState, sender: anchor }),
		save,
		mappings: toGmailMappingsViewModel({
			userId: input.userId,
			canConnectGmail: input.canConnectGmail,
			paidFeaturesLocked: input.paidFeaturesLocked,
			offer: input.offer,
			connection: input.connection,
			senders: input.senders,
			destinations: input.destinations,
			readlists: input.readlists,
			candidates,
			imports: input.imports,
			readScopeGranted: input.readScopeGranted,
			readlistChoiceShown: showSenders,
			state: pickerState,
			importsPollCount: input.importsPollCount,
			discoveryStarted: input.discoveryStarted,
			addVariant: commitVariant,
			surface: input.surface,
		}),
		alerts: [
			...(input.gatewayLive ? [] : [{ key: "gateway_disabled", message: gmailGatewayDisabledMessage() }]),
			...errorBanners(banners.page.error),
			...(input.connection.lastConfirmError === undefined ? [] : [{ key: "confirm_failed", message: gmailConfirmFailedMessages()[input.connection.lastConfirmError.reason] }]),
		],
		notices: noticeBanners({ key: banners.page.notice, awaitingConfirmation: pollState !== undefined, saved: input.saved }),
	};
}
