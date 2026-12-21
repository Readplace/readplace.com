import { readFileSync } from "node:fs";
import { join } from "node:path";
import { validateSaveableUrl } from "@packages/domain/article";
import {
	type EmailLinkOrdinal,
	type InboxEmailLinkEntry,
	type InboxLinkSaveState,
	isExcludedLink,
	safeIssueLinkHref,
} from "@packages/domain/inbox";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchReader } from "@packages/translations/hutch-reader";
import { render } from "@packages/web-shell";

const ISSUE_LINKS_TEMPLATE = readFileSync(join(__dirname, "issue-links.template.html"), "utf-8");

const { t } = readerTranslator(hutchReader);

export interface IssueLinksSectionInput {
	links: readonly InboxEmailLinkEntry[];
	extraction: "pending" | "failed" | "finished";
	saveStates: ReadonlyMap<string, InboxLinkSaveState>;
	justSaved: EmailLinkOrdinal | undefined;
	dailyLimitReached: boolean;
	dailySaveNoticeHtml?: string;
	saveUrl: string;
	returnTo: string;
	inboxHref: string;
	checking: boolean;
	pollUrl: string | undefined;
}

type IssueLinksState = "extracting" | "failed" | "ready";

type IssueLinkSaveState = "unsaved" | InboxLinkSaveState;

const LEDE_KEYS = {
	extracting: "reader.issueLinks.lede.extracting",
	failed: "reader.issueLinks.lede.failed",
	ready: "reader.issueLinks.lede.ready",
} as const satisfies Record<IssueLinksState, string>;

const SAVE_KEYS = {
	unsaved: { label: "reader.issueLinks.save.unsaved.label", ariaLabel: "reader.issueLinks.save.unsaved.ariaLabel", iconName: undefined },
	saved: { label: "reader.issueLinks.save.saved.label", ariaLabel: "reader.issueLinks.save.saved.ariaLabel", iconName: "check" },
	failed: { label: "reader.issueLinks.save.failed.label", ariaLabel: "reader.issueLinks.save.failed.ariaLabel", iconName: undefined },
} as const satisfies Record<IssueLinkSaveState, { label: string; ariaLabel: string; iconName: string | undefined }>;

interface IssueLinkRow {
	ordinal: string;
	href: string;
	title: string;
	host: string;
	saveState: IssueLinkSaveState;
	label: string;
	ariaLabel: string;
	iconName: string | undefined;
}

function titleOf(link: InboxEmailLinkEntry, href: string): string {
	const stored = [link.title, link.anchorText].find((candidate) => candidate !== undefined && candidate !== "");
	return stored ?? href;
}

function rowOf(link: InboxEmailLinkEntry, input: IssueLinksSectionInput): IssueLinkRow {
	const href = safeIssueLinkHref(link);
	const title = titleOf(link, href);
	const saveState = link.ordinal === input.justSaved ? "saved" : (input.saveStates.get(link.url) ?? "unsaved");
	return {
		ordinal: link.ordinal,
		href,
		title,
		host: new URL(href).hostname,
		saveState,
		label: t(SAVE_KEYS[saveState].label),
		ariaLabel: t(SAVE_KEYS[saveState].ariaLabel, { title }),
		iconName: SAVE_KEYS[saveState].iconName,
	};
}

function ledeOf(params: { state: IssueLinksState; rows: readonly IssueLinkRow[]; checking: boolean }): string {
	if (params.state !== "ready") return t(LEDE_KEYS[params.state]);
	if (params.rows.length === 0) return t("reader.issueLinks.lede.empty");
	return t(params.checking ? "reader.issueLinks.lede.checking" : LEDE_KEYS.ready);
}

const EXTRACTION_STATES: Record<IssueLinksSectionInput["extraction"], IssueLinksState> = {
	pending: "extracting",
	failed: "failed",
	finished: "ready",
};

export function renderIssueLinksSection(input: IssueLinksSectionInput | undefined): string {
	if (input === undefined) {
		return render(ISSUE_LINKS_TEMPLATE, { state: "absent", stateClass: "issue-links--hidden", visible: false });
	}
	const state = EXTRACTION_STATES[input.extraction];
	const rows = input.links
		.filter((link) => !isExcludedLink(link) && validateSaveableUrl(link.url).status === "SUCCESS")
		.map((link) => rowOf(link, input));
	return render(ISSUE_LINKS_TEMPLATE, {
		state,
		stateClass: "issue-links--visible",
		visible: true,
		lede: ledeOf({ state, rows, checking: input.checking }),
		pollUrl: input.pollUrl,
		rows,
		dailyLimitReached: input.dailyLimitReached,
		dailySaveNoticeHtml: input.dailySaveNoticeHtml,
		saveUrl: input.saveUrl,
		returnTo: input.returnTo,
		inboxHref: input.inboxHref,
	});
}
