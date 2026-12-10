import type { ForwardableSender } from "@packages/domain/gmail";
import type { FormField } from "./gmail-form-fields";
import { byRecognitionThenName, type GmailSenderCandidate, gmailSenderName } from "./gmail-sender-picker.viewmodel";
import type { GmailPickerState } from "./gmail.url";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchIntegrations } from "@packages/translations/hutch-integrations";

const { t } = translator(hutchIntegrations, DEFAULT_LOCALE);

export type GmailChecklistState = "listed" | "catalog-unavailable" | "no-discovered-senders" | "no-known-newsletters" | "all-known-mapped";

export type GmailChecklistSelect = "all" | "none";

export interface GmailChecklistCommand {
	pick: ForwardableSender | undefined;
	select: GmailChecklistSelect | undefined;
	dismiss: ForwardableSender | undefined;
}

export interface GmailChecklistRow {
	email: ForwardableSender;
	name: string | undefined;
	checked: boolean;
	autofocus: boolean;
	fields: FormField[];
	notes: string[];
}

export interface GmailChecklistGroup {
	key: "editing" | "known" | "added";
	title: string;
	rows: GmailChecklistRow[];
	actions: { name: "dismiss"; label: string }[];
}

export interface GmailChecklistAction {
	key: "select" | "retry";
	name: string | undefined;
	value: string;
	label: string;
	formaction?: string;
}

export interface GmailSenderChecklist {
	state: GmailChecklistState;
	intro: string;
	message: string;
	groups: GmailChecklistGroup[];
	total: number;
	knownCount: number;
	actions: GmailChecklistAction[];
	sender: ForwardableSender[];
	added: ForwardableSender[];
}

const GMAIL_CHECKLIST_INTRO = t("gmailSenderChecklist.intro");

const GMAIL_CHECKLIST_MESSAGES: Record<GmailChecklistState, string> = {
	listed: "",
	"catalog-unavailable": t("gmailSenderChecklist.messages.catalogUnavailable"),
	"no-discovered-senders": t("gmailSenderChecklist.messages.noDiscoveredSenders"),
	"no-known-newsletters": t("gmailSenderChecklist.messages.noKnownNewsletters"),
	"all-known-mapped": t("gmailSenderChecklist.messages.allKnownMapped"),
};

const GMAIL_CHECKLIST_TITLES: Record<GmailChecklistGroup["key"], string> = {
	editing: t("gmailSenderChecklist.titles.editing"),
	known: t("gmailSenderChecklist.titles.known"),
	added: t("gmailSenderChecklist.titles.added"),
};

const SELECT_TOGGLE: Record<GmailChecklistSelect, GmailChecklistAction> = {
	all: { key: "select", name: "select", value: "all", label: t("gmailSenderChecklist.selectAll") },
	none: { key: "select", name: "select", value: "none", label: t("gmailSenderChecklist.clearSelection") },
};

const RETRY_ACTION: GmailChecklistAction = { key: "retry", name: undefined, value: "", label: t("gmailSenderChecklist.tryAgain") };

function chooseState(input: { candidates: readonly GmailSenderCandidate[]; catalogAvailable: boolean; known: readonly GmailSenderCandidate[] }): GmailChecklistState {
	if (input.candidates.length === 0) return "no-discovered-senders";
	if (!input.catalogAvailable) return "catalog-unavailable";
	if (input.known.length > 0) return "listed";
	return input.candidates.some((candidate) => candidate.recognized) ? "all-known-mapped" : "no-known-newsletters";
}

export function tickedEmails(input: { requested: readonly string[]; select: GmailChecklistSelect | undefined; listed: readonly GmailSenderCandidate[] }): Set<string> {
	if (input.select === "all") return new Set(input.listed.map((candidate) => candidate.email));
	if (input.select === "none") return new Set();
	return new Set(input.requested);
}

export function assembleGmailChecklist<G extends { rows: readonly GmailChecklistRow[] }>(input: {
	candidates: readonly GmailSenderCandidate[];
	catalogAvailable: boolean;
	known: readonly GmailSenderCandidate[];
	listed: readonly GmailSenderCandidate[];
	ticked: ReadonlySet<string>;
	groups: readonly G[];
	intro: string;
	toggleFormaction?: string;
}): {
	state: GmailChecklistState;
	intro: string;
	message: string;
	groups: G[];
	total: number;
	knownCount: number;
	actions: GmailChecklistAction[];
	sender: ForwardableSender[];
} {
	const { listed, ticked, toggleFormaction } = input;
	const state = chooseState(input);
	const allTicked = listed.every((candidate) => ticked.has(candidate.email));
	const select = SELECT_TOGGLE[allTicked ? "none" : "all"];
	const toggle = listed.length === 0 ? [] : [toggleFormaction === undefined ? select : { ...select, formaction: toggleFormaction }];
	return {
		state,
		intro: input.intro,
		message: GMAIL_CHECKLIST_MESSAGES[state],
		groups: input.groups.filter((group) => group.rows.length > 0),
		total: listed.length,
		knownCount: input.known.length,
		actions: state === "catalog-unavailable" ? [RETRY_ACTION, ...toggle] : toggle,
		sender: listed.filter((candidate) => ticked.has(candidate.email)).map((candidate) => candidate.email),
	};
}

export function toGmailSenderChecklist(input: {
	state: GmailPickerState;
	candidates: ReadonlyMap<ForwardableSender, GmailSenderCandidate>;
	catalogAvailable: boolean;
	command: GmailChecklistCommand;
}): GmailSenderChecklist {
	const candidates = [...input.candidates.values()].sort(byRecognitionThenName);
	const picked = input.command.pick === undefined ? [] : [input.command.pick];
	const tickRequests = [...(input.state.sender ?? []), ...picked];
	const requested = new Set([...tickRequests, ...(input.state.added ?? [])]);
	const known = candidates.filter((candidate) => !candidate.mapped && candidate.recognized);
	const editing = candidates.filter((candidate) => candidate.mapped && requested.has(candidate.email));
	const added = candidates.filter((candidate) => !candidate.mapped && requested.has(candidate.email) && !known.includes(candidate) && candidate.email !== input.command.dismiss);
	const listed = [...editing, ...known, ...added];
	const ticked = tickedEmails({ requested: tickRequests, select: input.command.select, listed });
	const row = (fields: (candidate: GmailSenderCandidate) => FormField[]) => (candidate: GmailSenderCandidate): GmailChecklistRow => ({
		email: candidate.email,
		name: gmailSenderName(candidate),
		checked: ticked.has(candidate.email),
		autofocus: false,
		fields: fields(candidate),
		notes: [],
	});
	const groups: GmailChecklistGroup[] = [
		{ key: "editing", title: GMAIL_CHECKLIST_TITLES.editing, rows: editing.map(row(() => [])), actions: [] },
		{ key: "known", title: GMAIL_CHECKLIST_TITLES.known, rows: known.map(row(() => [])), actions: [] },
		{
			key: "added",
			title: GMAIL_CHECKLIST_TITLES.added,
			rows: added.map(row((candidate) => [{ name: "added", value: candidate.email }])),
			actions: [{ name: "dismiss", label: t("gmailSenderChecklist.remove") }],
		},
	];
	return {
		...assembleGmailChecklist({ candidates, catalogAvailable: input.catalogAvailable, known, listed, ticked, groups, intro: GMAIL_CHECKLIST_INTRO }),
		added: added.map((candidate) => candidate.email),
	};
}
