import { type AppSurface, withSurface } from "@packages/web-shell";
import assert from "node:assert";
import type {
	ForwardableSender,
	GmailConnection,
	GmailFilterError,
	GmailHistoryImportCounts,
	GmailHistoryImportFailureReason,
	GmailHistoryImportJob,
	GmailHistoryImportSummary,
	GmailMapping,
} from "@packages/domain/gmail";
import {
	GMAIL_HISTORY_IMPORT_MAX_POLLS,
	GMAIL_IMPORTED_LABEL_NAME,
	resolveGmailDeliveryMode,
	summarizeGmailHistoryImport,
} from "@packages/domain/gmail";
import { type InboxAddressEntry, isLiveAddress, type EmailDeliveryMode } from "@packages/domain/inbox";
import { DEFAULT_READLIST, DEFAULT_READLIST_SLUG, type ReadlistRef } from "@packages/domain/readlist";
import type { UserId } from "@packages/domain/user";
import { formatTagOf } from "@packages/translations/locale";
import { currentReaderLocale, readerTranslator } from "@packages/translations/reader-locale";
import { hutchIntegrations } from "@packages/translations/hutch-integrations";
import { shownReadlistName } from "../readlist/built-in-readlists";
import { buildReadlistUrl } from "../readlist/readlist.url";
import type { UpgradeOffer } from "../../shared/upgrade-offer/upgrade-offer";
import { type GmailConnectionPrompt, gmailConnectionPrompt } from "./gmail-connection-prompt";
import { gmailDeliveryCopy } from "./gmail-delivery-copy";
import { type FormField, type GmailFormAction, gmailActionOnSurface, gmailBodyFields, gmailGetFields, gmailLinkFields, trackGmail } from "./gmail-form-fields";
import { importFollowsMapping, latestGmailImportsBySender } from "./gmail-import-actions";
import type { GmailSenderCandidate } from "./gmail-sender-picker.viewmodel";
import {
	buildGmailUrl,
	closeGmailDialog,
	GMAIL_FILTER_RETRY_PATH,
	GMAIL_IMPORT_CANCEL_PATH,
	GMAIL_IMPORT_RETRY_PATH,
	GMAIL_IMPORT_START_PATH,
	GMAIL_PATH,
	GMAIL_SENDER_REMOVE_PATH,
	type GmailPickerState,
} from "./gmail.url";

const { t, tPlural } = readerTranslator(hutchIntegrations);

export type GmailMappingDestination =
	| { kind: "readlist"; readlists: readonly ReadlistRef[] }
	| { kind: "unresolved"; reason: "missing" | "disabled" | "legacy" };

export type GmailForwardingState = "pending" | "live" | "failed" | "confirmation-required";

export type GmailImportState = GmailHistoryImportSummary["status"] | "none";

export interface GmailImportCount {
	key: "imported" | "already-imported" | "skipped-no-message-id" | "skipped-sender-mismatch" | "failed" | "cancelled";
	label: string;
}

export interface GmailMappingRow {
	sender: ForwardableSender;
	newsletterName: string | undefined;
	destinationKind: GmailMappingDestination["kind"];
	destinationLabel: string | undefined;
	destinationLinks: readonly { label: string; href: string }[];
	destinationNote: string | undefined;
	deliveryMode: EmailDeliveryMode;
	deliveryLabel: string;
	forwarding: GmailForwardingState;
	forwardingLabel: string;
	importState: GmailImportState;
	importMessage: string;
	importCounts: GmailImportCount[];
	consent: GmailConnectionPrompt | undefined;
	actions: GmailFormAction[];
}

type GmailFilterState = "reconnect" | "waiting-confirmation" | "failed" | "updating" | "live" | "none";

export interface GmailFilterViewModel {
	state: GmailFilterState;
	message: string;
	presentation: "alert" | "copy";
	actions: GmailFormAction[];
}

export interface GmailAddNewslettersAction {
	method: "GET";
	action: string;
	label: string;
	variant: "primary" | "neutral";
	fields: FormField[];
}

export interface GmailMappingsViewModel {
	rows: GmailMappingRow[];
	hasRows: boolean;
	headerActions: GmailAddNewslettersAction[];
	emptyActions: GmailAddNewslettersAction[];
	polling: boolean;
	pollUrl: string | undefined;
	exhausted: boolean;
	filter: GmailFilterViewModel;
}

export interface GmailMappingsInput {
	userId: UserId;
	canConnectGmail: boolean;
	paidFeaturesLocked: boolean;
	offer: UpgradeOffer | undefined;
	connection: GmailConnection;
	senders: readonly GmailMapping[];
	destinations: ReadonlyMap<string, InboxAddressEntry>;
	readlists: readonly ReadlistRef[];
	candidates: ReadonlyMap<ForwardableSender, GmailSenderCandidate>;
	imports: readonly GmailHistoryImportJob[];
	readScopeGranted: boolean;
	readlistChoiceShown: boolean;
	state: GmailPickerState;
	importsPollCount: number;
	discoveryStarted: boolean;
	addVariant: GmailAddNewslettersAction["variant"];
	surface: AppSurface;
}

function forwardingLabels(): Record<GmailForwardingState, string> {
	return {
		pending: t("gmailMappings.forwarding.pending"),
		live: t("gmailMappings.forwarding.live"),
		failed: t("gmailMappings.forwarding.failed"),
		"confirmation-required": t("gmailMappings.forwarding.confirmationRequired"),
	};
}

type UnresolvedReason = Extract<GmailMappingDestination, { kind: "unresolved" }>["reason"];

function unresolvedReasons(): Record<UnresolvedReason, string> {
	return {
		legacy: t("gmailMappings.unresolved.legacy"),
		missing: t("gmailMappings.unresolved.missing"),
		disabled: t("gmailMappings.unresolved.disabled"),
	};
}

function unresolvedNote(input: { reason: UnresolvedReason; readlistChoiceShown: boolean }): string {
	const remedy = input.readlistChoiceShown ? t("gmailMappings.unresolved.editToChoose") : t("gmailMappings.unresolved.reconnectToChoose");
	return `${unresolvedReasons()[input.reason]} ${remedy}`;
}

function failureMessages(): Record<GmailHistoryImportFailureReason, string> {
	return {
		"gmail-rejected": t("gmailMappings.importFailure.gmailRejected"),
		"permission-revoked": t("gmailMappings.importFailure.permissionRevoked"),
		"dead-lettered": t("gmailMappings.importFailure.deadLettered"),
	};
}

function inboxNote(counts: GmailHistoryImportCounts): string {
	return counts.imported + counts.alreadyImported > 0
		? ` ${t("gmailMappings.importStatus.inboxNote")}`
		: "";
}

function importMessage(summary: GmailHistoryImportSummary | undefined): string {
	if (summary === undefined) return "";
	switch (summary.status) {
		case "awaiting-permission": return t("gmailMappings.importStatus.awaitingPermission");
		case "queued": return t("gmailMappings.importStatus.queued");
		case "running": return t("gmailMappings.importStatus.running");
		case "no-unread": return t("gmailMappings.importStatus.noUnread");
		case "complete": return `${t("gmailMappings.importStatus.complete")}${inboxNote(summary.counts)}`;
		case "partial-failure": return `${t("gmailMappings.importStatus.partialFailure")}${inboxNote(summary.counts)}`;
		case "failed": return failureMessages()[summary.reason];
		case "cancelled":
			assert(summary.reason === "user-cancelled", "only the reader's own cancel leaves a stopped import on its current mapping");
			return t("gmailMappings.importStatus.cancelled");
	}
}

const SETTLED_COUNTS: readonly [GmailImportCount["key"], Exclude<keyof GmailHistoryImportCounts, "listed">, `gmailMappings.importCounts.${Exclude<keyof GmailHistoryImportCounts, "listed">}`][] = [
	["imported", "imported", "gmailMappings.importCounts.imported"],
	["already-imported", "alreadyImported", "gmailMappings.importCounts.alreadyImported"],
	["skipped-no-message-id", "skippedNoMessageId", "gmailMappings.importCounts.skippedNoMessageId"],
	["skipped-sender-mismatch", "skippedSenderMismatch", "gmailMappings.importCounts.skippedSenderMismatch"],
	["failed", "failed", "gmailMappings.importCounts.failed"],
];

function importCounts(summary: GmailHistoryImportSummary | undefined): GmailImportCount[] {
	if (summary === undefined || !("counts" in summary)) return [];
	const shown = summary.status === "cancelled"
		? [...SETTLED_COUNTS, ["cancelled", "cancelled", "gmailMappings.importCounts.cancelled"] as const]
		: SETTLED_COUNTS;
	return shown.map(([key, field, label]) => ({ key, label: t(label, { count: summary.counts[field].toLocaleString(formatTagOf(currentReaderLocale())) }) }));
}

function resolveEntry(entry: InboxAddressEntry, readlists: readonly ReadlistRef[]): ReadlistRef {
	const slug = entry.readlist ?? DEFAULT_READLIST_SLUG;
	return readlists.find((readlist) => readlist.slug === slug) ?? DEFAULT_READLIST;
}

export function gmailMappingDestination(input: {
	sender: GmailMapping;
	userId: UserId;
	destinations: ReadonlyMap<string, InboxAddressEntry>;
	readlists: readonly ReadlistRef[];
}): GmailMappingDestination {
	if (input.sender.mappedAddresses === undefined) return { kind: "unresolved", reason: "legacy" };
	const selected: ReadlistRef[] = [DEFAULT_READLIST];
	for (const address of input.sender.mappedAddresses) {
		const entry = input.destinations.get(address);
		if (entry === undefined || entry.userId !== input.userId) return { kind: "unresolved", reason: "missing" };
		if (!isLiveAddress(entry)) return { kind: "unresolved", reason: "disabled" };
		const readlist = resolveEntry(entry, input.readlists);
		if (!selected.some((current) => current.slug === readlist.slug)) selected.push(readlist);
	}
	return { kind: "readlist", readlists: selected };
}

function forwardingPending(connection: GmailConnection, sender: GmailMapping): boolean {
	const filterUpdatedAt = connection.filterUpdatedAt;
	return filterUpdatedAt === undefined
		|| (sender.addedToFilterAt !== undefined && sender.addedToFilterAt > filterUpdatedAt)
		|| (sender.mappedAt !== undefined && sender.mappedAt > filterUpdatedAt);
}

function forwardingState(input: { connection: GmailConnection; destination: GmailMappingDestination; pending: boolean }): GmailForwardingState {
	const { connection, pending } = input;
	if (input.destination.kind === "unresolved") return "failed";
	if (connection.revokedAt !== undefined || connection.lastFilterError !== undefined) return "failed";
	if (connection.forwardingConfirmedAt === undefined) return "confirmation-required";
	return pending ? "pending" : "live";
}

function postAction(input: {
	key: string;
	content: string;
	path: string;
	label: string;
	variant: GmailFormAction["variant"];
	fields: FormField[];
}): GmailFormAction {
	return {
		key: input.key,
		method: "POST",
		action: trackGmail(input.path, input.content),
		label: input.label,
		variant: input.variant,
		fields: input.fields,
	};
}

const RESTARTABLE: ReadonlySet<GmailImportState> = new Set(["awaiting-permission", "failed", "partial-failure"]);
const UNFINISHED: ReadonlySet<GmailImportState> = new Set(["awaiting-permission", "queued", "running"]);
const STARTABLE: ReadonlySet<GmailImportState> = new Set(["none", "no-unread", "complete", "cancelled"]);

function rowActions(input: {
	sender: GmailMapping;
	destination: GmailMappingDestination;
	importable: boolean;
	importState: GmailImportState;
	job: GmailHistoryImportJob | undefined;
	readScopeGranted: boolean;
	readlistChoiceShown: boolean;
	paidFeaturesLocked: boolean;
	state: GmailPickerState;
}): GmailFormAction[] {
	const { sender: _picked, ...listState } = closeGmailDialog(input.state);
	const senderFields = [...gmailBodyFields(listState), { name: "sender", value: input.sender.senderEmail }];
	const jobFields = (job: GmailHistoryImportJob) => [...gmailBodyFields(closeGmailDialog(input.state)), { name: "job", value: job.jobId }];
	const editState: GmailPickerState = {
		...listState,
		sender: [input.sender.senderEmail],
		readlist: input.destination.kind === "readlist" ? input.destination.readlists.map((readlist) => readlist.slug) : undefined,
		delivery: undefined,
		edit: "1",
	};
	const actions: GmailFormAction[] = [];
	if (input.readlistChoiceShown) {
		actions.push({
			key: "edit",
			method: "GET",
			action: buildGmailUrl(),
			label: t("gmailMappings.actions.edit"),
			variant: "neutral",
			fields: gmailGetFields(editState, "edit-mapping"),
			opener: input.sender.senderEmail,
		});
	}
	if (!input.paidFeaturesLocked && input.importable && STARTABLE.has(input.importState)) {
		actions.push(postAction({ key: "start-import", content: "start-import", path: GMAIL_IMPORT_START_PATH, label: t("gmailMappings.actions.startImport"), variant: "neutral", fields: senderFields }));
	}
	if (!input.paidFeaturesLocked && input.importable && input.readScopeGranted && input.job !== undefined && RESTARTABLE.has(input.importState)) {
		actions.push(postAction({ key: "retry-import", content: "retry-import", path: GMAIL_IMPORT_RETRY_PATH, label: t("gmailMappings.actions.retryImport"), variant: "neutral", fields: jobFields(input.job) }));
	}
	if (input.job !== undefined && UNFINISHED.has(input.importState)) {
		actions.push(postAction({ key: "cancel-import", content: "cancel-import", path: GMAIL_IMPORT_CANCEL_PATH, label: t("gmailMappings.actions.cancelImport"), variant: "neutral", fields: jobFields(input.job) }));
	}
	actions.push(postAction({ key: "remove", content: "remove-mapping", path: GMAIL_SENDER_REMOVE_PATH, label: t("gmailMappings.actions.remove"), variant: "secondary", fields: senderFields }));
	return actions;
}

function consentFor(input: {
	sender: ForwardableSender;
	canConnectGmail: boolean;
	offer: UpgradeOffer | undefined;
	importable: boolean;
	importState: GmailImportState;
	readScopeGranted: boolean;
	state: GmailPickerState;
}): GmailMappingRow["consent"] {
	if (!input.importable || input.readScopeGranted || !RESTARTABLE.has(input.importState)) return undefined;
	const { sender: _picked, ...listState } = closeGmailDialog(input.state);
	return gmailConnectionPrompt({
		canConnectGmail: input.canConnectGmail,
		message: t("gmailMappings.importConsent", { label: GMAIL_IMPORTED_LABEL_NAME }),
		content: "grant-import-permission",
		label: t("gmailMappings.actions.grantPermission"),
		variant: "neutral",
		fields: [...gmailBodyFields(listState), { name: "intent", value: "import" }, { name: "sender", value: input.sender }],
		lock: { offer: input.offer, controlClass: "btn btn--neutral btn--s" },
	});
}

function toRow(input: GmailMappingsInput & { sender: GmailMapping; job: GmailHistoryImportJob | undefined }): GmailMappingRow {
	const destination = gmailMappingDestination({ ...input, sender: input.sender });
	const currentJob = input.job !== undefined && importFollowsMapping({ job: input.job, mapping: input.sender, connection: input.connection }) ? input.job : undefined;
	const summary = currentJob === undefined ? undefined : summarizeGmailHistoryImport(currentJob);
	const importState: GmailImportState = summary?.status ?? "none";
	const forwarding = forwardingState({ connection: input.connection, destination, pending: forwardingPending(input.connection, input.sender) });
	const importable = destination.kind === "readlist" && input.connection.revokedAt === undefined;
	const deliveryMode = resolveGmailDeliveryMode(input.sender);
	return {
		sender: input.sender.senderEmail,
		newsletterName: input.candidates.get(input.sender.senderEmail)?.newsletterName,
		destinationKind: destination.kind,
		destinationLabel: destination.kind === "readlist" ? undefined : t("gmailMappings.chooseReadlist"),
		destinationLinks: destination.kind === "readlist" ? destination.readlists.map((readlist) => ({ label: shownReadlistName(readlist), href: trackGmail(buildReadlistUrl({ readlist: readlist.slug }), "open-readlist") })) : [],
		destinationNote: destination.kind === "readlist" ? undefined : unresolvedNote({ reason: destination.reason, readlistChoiceShown: input.readlistChoiceShown }),
		deliveryMode,
		deliveryLabel: gmailDeliveryCopy()[deliveryMode].row,
		forwarding,
		forwardingLabel: forwardingLabels()[forwarding],
		importState,
		importMessage: importMessage(summary),
		importCounts: importCounts(summary),
		consent: consentFor({
			sender: input.sender.senderEmail,
			canConnectGmail: input.canConnectGmail,
			offer: input.offer,
			importable,
			importState,
			readScopeGranted: input.readScopeGranted,
			state: input.state,
		}),
		actions: rowActions({
			sender: input.sender,
			destination,
			importable,
			importState,
			job: currentJob,
			readScopeGranted: input.readScopeGranted,
			readlistChoiceShown: input.readlistChoiceShown,
			paidFeaturesLocked: input.paidFeaturesLocked,
			state: input.state,
		}),
	};
}

function retryFilterAction(): GmailFormAction {
	return {
		key: "retry",
		method: "POST",
		action: trackGmail(GMAIL_FILTER_RETRY_PATH, "retry-filter"),
		label: t("gmailMappings.actions.tryAgain"),
		variant: "neutral",
		fields: [],
	};
}

function filterActionsByState(): Record<GmailFilterState, GmailFormAction[]> {
	return {
		reconnect: [],
		"waiting-confirmation": [],
		failed: [retryFilterAction()],
		updating: [retryFilterAction()],
		live: [],
		none: [],
	};
}

export function gmailWaitingConfirmationMessage() {
	return t("gmailMappings.filter.waitingConfirmation");
}

function filterMessages(): Record<Exclude<GmailFilterState, "failed" | "live">, string> {
	return {
		reconnect: t("gmailMappings.filter.reconnect"),
		"waiting-confirmation": gmailWaitingConfirmationMessage(),
		updating: t("gmailMappings.filter.updating"),
		none: t("gmailMappings.filter.none"),
	};
}

function filterTargetLabel(input: {
	error: Extract<GmailFilterError, { code: "query-too-long" }>;
	connection: GmailConnection;
	destinations: ReadonlyMap<string, InboxAddressEntry>;
	readlists: readonly ReadlistRef[];
}): string {
	if (input.error.forwardTo === input.connection.gatewayAddress) return t("gmailMappings.filter.sendersWithoutReadlist");
	const entry = input.destinations.get(input.error.forwardTo);
	assert(entry, "a readlist filter error must target a known address");
	return shownReadlistName(resolveEntry(entry, input.readlists));
}

export function gmailFilterErrorMessage(input: {
	error: GmailFilterError;
	connection: GmailConnection;
	destinations: ReadonlyMap<string, InboxAddressEntry>;
	readlists: readonly ReadlistRef[];
}): string {
	const { error } = input;
	if (error.code === "rejected") return t("gmailMappings.filter.rejected", { message: error.message });
	const label = filterTargetLabel({ ...input, error });
	return t("gmailMappings.filter.outOfRoom", { label, capacity: error.senderCapacity, count: error.senderCount });
}

function filterMessage(input: GmailMappingsInput, state: GmailFilterState): string {
	if (state === "failed") {
		const error = input.connection.lastFilterError;
		assert(error, "the failed filter state requires a stored filter error");
		return gmailFilterErrorMessage({ ...input, error });
	}
	if (state === "live") {
		const senderCount = input.connection.filterSenderCount;
		assert(senderCount !== undefined && senderCount > 0, "the live filter state requires senders");
		return tPlural("gmailMappings.filter.live", { count: senderCount });
	}
	return filterMessages()[state];
}

function filterState(input: GmailMappingsInput, mapped: readonly GmailMapping[]): GmailFilterState {
	if (input.connection.revokedAt !== undefined) return "reconnect";
	if (input.connection.forwardingConfirmedAt === undefined) return "waiting-confirmation";
	if (input.connection.lastFilterError !== undefined) return "failed";
	if (mapped.some((sender) => forwardingPending(input.connection, sender))) return "updating";
	const senderCount = input.connection.filterSenderCount;
	return senderCount !== undefined && senderCount > 0 ? "live" : "none";
}

function rowOrder(left: GmailMappingRow, right: GmailMappingRow): number {
	const byName = (left.newsletterName ?? left.sender).localeCompare(right.newsletterName ?? right.sender);
	return byName === 0 ? left.sender.localeCompare(right.sender) : byName;
}

function addNewslettersActions(input: GmailMappingsInput): GmailAddNewslettersAction[] {
	if (!input.readlistChoiceShown) return [];
	return [{
		method: "GET",
		action: GMAIL_PATH,
		label: t("gmailMappings.actions.addNewsletters"),
		variant: input.addVariant,
		fields: gmailLinkFields({
			state: { search: input.state.search, discovery_after: input.state.discovery_after, add: "1" },
			discoveryStarted: input.discoveryStarted,
		}, "add-newsletters"),
	}];
}

export function toGmailMappingsViewModel(input: GmailMappingsInput): GmailMappingsViewModel {
	const mapped = input.senders.filter((sender) => sender.addedToFilterAt !== undefined);
	const latest = latestGmailImportsBySender(input.imports);
	const rows = mapped.map((sender) => toRow({ ...input, sender, job: latest.get(sender.senderEmail) })).sort(rowOrder);
	const importing = rows.some((row) => row.importState === "queued" || row.importState === "running");
	const polling = importing && input.importsPollCount < GMAIL_HISTORY_IMPORT_MAX_POLLS;
	const state = filterState(input, mapped);
	const addActions = addNewslettersActions(input).map((action) => gmailActionOnSurface(action, input.surface));
	const onSurface = (action: GmailFormAction) => gmailActionOnSurface(action, input.surface);
	return {
		rows: rows.map((row) => ({
			...row,
			destinationLinks: row.destinationLinks.map((link) => ({ ...link, href: withSurface(link.href, input.surface) })),
			consent: row.consent === undefined ? undefined : { ...row.consent, actions: row.consent.actions.map(onSurface) },
			actions: row.actions.map(onSurface),
		})),
		hasRows: rows.length > 0,
		headerActions: rows.length > 0 ? addActions : [],
		emptyActions: rows.length > 0 ? [] : addActions,
		polling,
		pollUrl: polling
			? withSurface(`${buildGmailUrl({ ...closeGmailDialog(input.state), discovery: "started" })}&imports_poll=${input.importsPollCount + 1}`, input.surface)
			: undefined,
		exhausted: importing && !polling,
		filter: {
			state,
			message: filterMessage(input, state),
			presentation: state === "failed" ? "alert" : "copy",
			actions: input.paidFeaturesLocked ? [] : filterActionsByState()[state].map(onSurface),
		},
	};
}
