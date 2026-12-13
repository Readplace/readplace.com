import assert from "node:assert";
import type {
	EmailLinkOrdinal,
	InboxEmailEntry,
	InboxEmailLinkCounts,
	InboxEmailLinkEntry,
	InboxEmailLinksMeta,
	InboxLinkSaveState,
	InboxReadlistOutcome,
} from "@packages/domain/inbox";
import { INBOX_PATH, isExcludedLink } from "@packages/domain/inbox";
import {
	DEFAULT_READLIST_LABEL,
	type ReadlistSlug,
} from "@packages/domain/readlist";
import {
	type LocalTime,
	toAbsoluteDateTime,
	withInternalTracking,
} from "@packages/web-shell";
import {
	ARTICLES_PAGE_SIZE,
	buildInboxArticlesMoreUrl,
} from "./inbox-articles-more.url";
import { buildInboxArticlesPollUrl } from "./inbox-articles-poll-url";
import {
	buildInboxEmailDetailUrl,
	type InboxEmailPageState,
	type MailTabKey,
} from "./inbox-email-detail.url";
import {
	type ExcludedLinkViewModel,
	toInboxExcludedLinkViewModel,
} from "./inbox-excluded-link.viewmodel";
import { buildInboxExcludedPollUrl } from "./inbox-excluded-poll-url";
import type { InboxEmailFilter } from "./inbox-email-filter";
import {
	type InboxLinkCardViewModel,
	type LinkCardSavePollContext,
	toInboxLinkCardViewModel,
} from "./inbox-link-card.viewmodel";
import { buildInboxLinkFitUrl } from "./inbox-link-fit-url";
import { type InboxPanelStatus, panelStatusFor } from "./inbox-panel-status";
import {
	readlistOutcomeFor,
	cardReadlistFits,
	fitsReadlist,
	type ReadlistFitOverridesByReadlist,
} from "./inbox-readlist-fit";
import { buildMailTabs, type MailTab } from "./mail-tabs";
import { currentReaderLocale, readerTranslator } from "@packages/translations/reader-locale";
import { inbox } from "@packages/translations/inbox";

/** Initial poll count for a card on first page render: the first htmx tick then
 * requests `?poll=1` and the poll route increments from there. */
const INITIAL_POLL_COUNT = 1;

const { t, tPlural } = readerTranslator(inbox);

export interface AlertCopy {
	title: string;
	body: string;
}

export interface PanelAlert extends AlertCopy {
	key: "failed" | "stale";
}

export interface PanelNotice {
	key: "extracting" | "deciding" | "truncated" | "decided" | "skipped-note" | "held" | "paid-plan-locked";
	text: string;
	iconName: "loader" | undefined;
}

export interface PanelEmptyState {
	title: string;
	body: string | undefined;
}

export interface PanelListing {
	countLabel: string;
	emptyStates: PanelEmptyState[];
}

function noLinksEmptyState(): PanelEmptyState {
	return {
		title: t("emailDetail.emptyStates.noLinks"),
		body: undefined,
	};
}
function allSkippedEmptyState(): PanelEmptyState {
	return {
		title: t("emailDetail.emptyStates.allSkipped.title"),
		body: t("emailDetail.emptyStates.allSkipped.body"),
	};
}
function nothingSkippedEmptyState(): PanelEmptyState {
	return {
		title: t("emailDetail.emptyStates.nothingSkipped"),
		body: undefined,
	};
}

// Both panels report the same extractor run, so they say these in one voice from
// one place — two copies would drift, and each is a claim about the run rather
// than about the panel showing it.
function extractingNotice(): PanelNotice {
	return {
		key: "extracting",
		text: t("emailDetail.extracting"),
		iconName: "loader",
	};
}
function staleAlert(): AlertCopy {
	return {
		title: t("emailDetail.staleAlert.title"),
		body: t("emailDetail.staleAlert.body"),
	};
}

function skippedNoteNotice(): PanelNotice {
	return {
		key: "skipped-note",
		text: t("emailDetail.skippedNote"),
		iconName: undefined,
	};
}

function heldLinksNotice(): PanelNotice {
	return {
		key: "held",
		text: t("emailDetail.savesHeld.links"),
		iconName: undefined,
	};
}

function paidPlanLockedNotice(): PanelNotice {
	return {
		key: "paid-plan-locked",
		text: t("emailDetail.paidPlanLocked"),
		iconName: undefined,
	};
}

function readlistSaveNotices(input: {
	selectedReadlists: NonNullable<InboxEmailLinksMeta["selectedReadlists"]>;
	outcomes: InboxEmailLinksMeta["readlistOutcomes"];
	articles: number;
	issueOnly: boolean;
	savesHeld: boolean;
	withinPollBudget: boolean;
}): PanelNotice[] {
	const notices: PanelNotice[] =
		input.articles > 0 && !input.savesHeld && !input.issueOnly
			? [{ key: "decided", text: t("emailDetail.savedToAll"), iconName: undefined }]
			: [];
	for (const { readlist, label, qualification } of input.selectedReadlists) {
		if (input.savesHeld) {
			notices.push({
				key: "decided",
				text: t("emailDetail.savesHeld.readlist", { label }),
				iconName: undefined,
			});
			continue;
		}
		const outcome = readlistOutcomeFor({ outcomes: input.outcomes ?? [], readlist });
		if (outcome === undefined) {
			notices.push({
				key: "deciding",
				text: input.withinPollBudget
					? t("emailDetail.readlistLine.choosing", { label })
					: t("emailDetail.readlistLine.stillChoosing", { label }),
				iconName: input.withinPollBudget ? "loader" : undefined,
			});
		} else if (outcome.decision === "no-purpose" && qualification !== "preferences") {
			const dropped = outcome.fit.filter(
				({ verdict }) => verdict !== "keep",
			).length;
			const saved = Math.max(0, input.articles - dropped);
			notices.push({
				key: "decided",
				text: tPlural("emailDetail.readlistLine.savedDropped", { count: saved, label: outcome.readlistLabel, dropped }),
				iconName: undefined,
			});
		}
	}
	return notices;
}

export interface ReadlistLineFilter {
	show: InboxEmailFilter["show"];
	text: string;
	href: string;
	current: boolean;
}

export interface ReadlistLineViewModel {
	readlist: ReadlistSlug;
	elementId: string;
	text: string;
	filters: ReadlistLineFilter[];
}

interface ReadlistFitContext {
	emailId: string;
	cards: InboxEmailLinkEntry[];
	selectedReadlists: NonNullable<InboxEmailLinksMeta["selectedReadlists"]>;
	outcomes: InboxReadlistOutcome[];
	fitOverrides: ReadlistFitOverridesByReadlist;
}

function readlistFitContext(input: {
	emailId: string;
	cards: InboxEmailLinkEntry[];
	meta: InboxEmailLinksMeta | undefined;
	fitOverrides: ReadlistFitOverridesByReadlist;
}): ReadlistFitContext {
	return {
		emailId: input.emailId,
		cards: input.cards,
		selectedReadlists:
			input.meta?.savesHeld === true
				? []
				: (input.meta?.selectedReadlists ?? []),
		outcomes: input.meta?.readlistOutcomes ?? [],
		fitOverrides: input.fitOverrides,
	};
}

function fittingCards(input: {
	context: ReadlistFitContext;
	readlist: ReadlistSlug;
	outcome: InboxReadlistOutcome;
}): Set<InboxEmailLinkEntry> {
	const overrides = input.context.fitOverrides.get(input.readlist) ?? [];
	return new Set(
		input.context.cards.filter((card) =>
			fitsReadlist({
				outcome: input.outcome,
				overrides,
				emailId: input.context.emailId,
				ordinal: card.ordinal,
			}),
		),
	);
}

function filteredOutcome(input: {
	context: ReadlistFitContext;
	readlist: ReadlistSlug;
}): InboxReadlistOutcome | undefined {
	const routed = input.context.selectedReadlists.some(
		({ readlist }) => readlist === input.readlist,
	);
	const outcome = readlistOutcomeFor({ outcomes: input.context.outcomes, readlist: input.readlist });
	return routed && outcome?.decision === "filtered" ? outcome : undefined;
}

function applyReadlistFilter(input: {
	context: ReadlistFitContext;
	filter: InboxEmailFilter | undefined;
}): { cards: InboxEmailLinkEntry[]; filter: InboxEmailFilter | undefined } {
	const unfiltered = { cards: input.context.cards, filter: undefined };
	const filter = input.filter;
	if (filter === undefined) return unfiltered;
	const outcome = filteredOutcome({
		context: input.context,
		readlist: filter.readlist,
	});
	if (outcome === undefined) return unfiltered;
	const fitting = fittingCards({
		context: input.context,
		readlist: filter.readlist,
		outcome,
	});
	const cards = input.context.cards.filter(
		(card) => fitting.has(card) === (filter.show === "fit"),
	);
	return cards.length === 0 ? unfiltered : { cards, filter };
}

function readlistFilterLink(input: {
	emailId: string;
	filter: InboxEmailFilter;
	text: string;
	activeFilter: InboxEmailFilter | undefined;
}): ReadlistLineFilter {
	return {
		show: input.filter.show,
		text: input.text,
		href: withInternalTracking(
			buildInboxEmailDetailUrl({
				emailId: input.emailId,
				tab: "articles",
				filter: input.filter,
			}),
			{
				source: "inbox-email-detail",
				content: `readlist-filter-${input.filter.show}`,
			},
		),
		current:
			input.activeFilter?.readlist === input.filter.readlist &&
			input.activeFilter.show === input.filter.show,
	};
}

function readlistLines(input: {
	context: ReadlistFitContext;
	activeFilter: InboxEmailFilter | undefined;
}): ReadlistLineViewModel[] {
	const lines: ReadlistLineViewModel[] = [];
	for (const { readlist, label } of input.context.selectedReadlists) {
		const outcome = readlistOutcomeFor({ outcomes: input.context.outcomes, readlist });
		const line = {
			readlist,
			elementId: `inbox-readlist-line-${readlist}`,
		};
		if (outcome?.decision === "failed") {
			lines.push({
				...line,
				text: t("emailDetail.readlistLine.failed", { label }),
				filters: [],
			});
		} else if (outcome?.decision === "filtered") {
			const total = input.context.cards.length;
			const fit = fittingCards({
				context: input.context,
				readlist,
				outcome,
			}).size;
			if (fit === 0) {
				lines.push({
					...line,
					text: t("emailDetail.readlistLine.noneFit", { label }),
					filters: [],
				});
			} else if (fit === total) {
				lines.push({
					...line,
					text: t("emailDetail.readlistLine.allFit", { total, label }),
					filters: [],
				});
			} else {
				lines.push({
					...line,
					text: t("emailDetail.readlistLine.someFit", { fit, total, label }),
					filters: [
						readlistFilterLink({
							emailId: input.context.emailId,
							filter: { readlist, show: "fit" },
							text: t("emailDetail.readlistLine.showFit", { count: fit }),
							activeFilter: input.activeFilter,
						}),
						readlistFilterLink({
							emailId: input.context.emailId,
							filter: { readlist, show: "rest" },
							text: t("emailDetail.readlistLine.showRest", { count: total - fit }),
							activeFilter: input.activeFilter,
						}),
					],
				});
			}
		}
	}
	return lines;
}

function issueSaveNotice(
	issueSave: NonNullable<InboxEmailLinksMeta["issueSave"]>,
): PanelNotice {
	return {
		key: "decided",
		text: issueSave.held
			? t("emailDetail.savesHeld.issue")
			: t("emailDetail.issueSaved", {
					readlists: new Intl.ListFormat(currentReaderLocale(), { type: "conjunction" }).format([
						DEFAULT_READLIST_LABEL,
						...issueSave.readlists.map(({ label }) => label),
					]),
				}),
		iconName: undefined,
	};
}

function unavailableAlert(): AlertCopy {
	return {
		title: t("emailDetail.unavailable.title"),
		body: t("emailDetail.unavailable.body"),
	};
}

// Present tense on purpose: the save route only publishes SubmitLinkCommand, and
// the queue write happens in a downstream subscriber. Claiming "Saved" would
// promise a row a reader jumping straight to /queue might not find yet.
function savedToastMessage() {
	return t("emailDetail.toast.saved");
}
function feedbackToastMessage() {
	return t("emailDetail.toast.feedback");
}

export interface InboxStatusToastUndo {
	url: string;
	fields: { name: string; value: string }[];
}

export interface InboxStatusToast {
	message: string;
	undo: InboxStatusToastUndo | undefined;
}

export type InboxFitConfirmation = {
	verdict: "keep" | "drop";
	readlist: ReadlistSlug;
	ordinal: EmailLinkOrdinal;
};

export function fitStatusToast(input: {
	emailId: string;
	pageState: InboxEmailPageState;
	confirmation: InboxFitConfirmation;
	label: string;
}): InboxStatusToast {
	const { confirmation, label } = input;
	return {
		message:
			confirmation.verdict === "keep"
				? t("emailDetail.toast.fitKeep", { label })
				: t("emailDetail.toast.fitDrop", { label }),
		undo: {
			url: withInternalTracking(
				buildInboxLinkFitUrl({
					emailId: input.emailId,
					ordinal: confirmation.ordinal,
					pageState: input.pageState,
				}),
				{ source: "inbox-toast", content: "undo-fit" },
			),
			fields: [
				{ name: "readlist", value: confirmation.readlist },
				{ name: "verdict", value: "undo" },
			],
		},
	};
}

function fitConfirmationToast(input: {
	context: ReadlistFitContext;
	confirmation: InboxFitConfirmation | undefined;
	pageState: InboxEmailPageState;
}): InboxStatusToast | undefined {
	const confirmation = input.confirmation;
	if (confirmation === undefined) return undefined;
	const routed = input.context.selectedReadlists.find(
		(entry) => entry.readlist === confirmation.readlist,
	);
	if (routed === undefined) return undefined;
	return fitStatusToast({
		emailId: input.context.emailId,
		pageState: input.pageState,
		confirmation,
		label: routed.label,
	});
}

export interface ArticleShowMore {
	detailHref: string;
	moreUrl: string;
	count: number;
}

export interface ArticleCardsPage {
	cards: InboxLinkCardViewModel[];
	showMore: ArticleShowMore | undefined;
}

/** The extraction-driven state every tab panel shares: both panels describe the
 * same one extractor run, so neither may claim a terminal answer before it has
 * written its meta barrier. */
interface ExtractionPanelViewModel {
	isEmpty: boolean;
	alerts: PanelAlert[];
	notices: PanelNotice[];
	listing: PanelListing | undefined;
	/** True while extraction has not yet written its meta barrier (a just-received
	 * email) and the poll budget is unspent: the panel shows a polling "Looking for
	 * links…" state instead of a terminal answer, so a non-terminal state is never
	 * shown as terminal. Goes false once `isStalePending` takes over. */
	isExtracting: boolean;
	/** True when the poll budget is spent but extraction never wrote its meta
	 * barrier — a pre-feature email that predates the meta row, or an extractor
	 * that died without reaching its dead-letter queue. The panel gives up on
	 * "Looking for links…" and shows a terminal notice instead of polling forever. */
	isStalePending: boolean;
	/** True when the dead-letter handler recorded that extraction gave up. Terminal
	 * like any other barrier — the panel stops polling immediately rather than
	 * burning the whole budget first — and carries the same wording as
	 * `isStalePending`, since the reader's situation is identical. */
	isExtractionFailed: boolean;
	/** Drives the page-level htmx poll that swaps the finished panel in on
	 * completion. Each panel polls its own fragment route: a shared URL would swap
	 * the other panel's markup in over this one. */
	panelPollUrl: string | undefined;
}

export interface ArticlesPanelViewModel extends ExtractionPanelViewModel {
	/** Only the cards shown so far — the panel reveals them a page at a time, so
	 * this is a slice of the email's kept links, not all of them. */
	cards: InboxLinkCardViewModel[];
	showMore: ArticleShowMore | undefined;
	readlistLines: ReadlistLineViewModel[];
}

export interface ExcludedPanelViewModel extends ExtractionPanelViewModel {
	links: ExcludedLinkViewModel[];
}

export interface InboxEmailDetailViewModel {
	subject: string;
	sender: string;
	recipient: string;
	received: LocalTime;
	backHref: string;
	activeTab: MailTabKey;
	tabs: MailTab[];
	/** One-shot confirmation for a write that just completed, rendered as the
	 * shared toast — a fixed, self-dismissing overlay, so it is seen wherever the
	 * reader was scrolled to. Undefined on a plain page view. */
	statusToast: InboxStatusToast | undefined;
	/** True once extraction has finished and its counts are trustworthy. The poll
	 * route emits its out-of-band tab strip only then: while this is false the strip
	 * it would send is byte-identical to the one on screen, and re-sending it every
	 * tick would tear down and rebuild the tab links — taking keyboard focus with
	 * them every few seconds. An extraction that gave up has no counts to report, so
	 * it never ships a strip either. */
	extractionReported: boolean;
	/** A `received` email with its body present renders in the iframe; every
	 * other case (rejected, unparsed, or a body not yet readable from S3) shows
	 * the graceful unavailable panel instead of an empty frame. */
	canRenderBody: boolean;
	bodyHtml: string;
	/** The CDN origin rehosted email images are served from — pinned into the
	 * iframe's per-document CSP so only our copies (never a sender host) load. */
	imagesCdnBaseUrl: string;
	unavailableAlert: AlertCopy;
	articles: ArticlesPanelViewModel;
	excluded: ExcludedPanelViewModel;
}

function buildArticleCardsPage(input: {
	allCards: InboxEmailLinkEntry[];
	emailId: string;
	from: number;
	to: number;
	maxPolls: number;
	linkSaveStates: ReadonlyMap<string, InboxLinkSaveState>;
	savedDestinations: ReadonlyMap<string, string>;
	filter: InboxEmailFilter | undefined;
	meta: InboxEmailLinksMeta | undefined;
	fitOverrides: ReadlistFitOverridesByReadlist;
	paidFeaturesLocked: boolean;
}): ArticleCardsPage {
	const cards = input.allCards.slice(input.from, input.to).map((link) =>
		toInboxLinkCardViewModel({
			link,
			emailId: input.emailId,
			pollCount: INITIAL_POLL_COUNT,
			maxPolls: input.maxPolls,
			shown: input.to,
			filter: input.filter,
			fit: cardReadlistFits({
				meta: input.meta,
				fitOverrides: input.fitOverrides,
				emailId: input.emailId,
				ordinal: link.ordinal,
			}),
			linkSaveStates: input.linkSaveStates,
			savedDestinations: input.savedDestinations,
			savePollContext: { mode: "static" },
			paidFeaturesLocked: input.paidFeaturesLocked,
		}),
	);
	const shown = Math.min(input.to, input.allCards.length);
	const remaining = input.allCards.length - shown;
	if (remaining <= 0) return { cards, showMore: undefined };
	const next = shown + ARTICLES_PAGE_SIZE;
	return {
		cards,
		showMore: {
			detailHref: withInternalTracking(
				buildInboxEmailDetailUrl({
					emailId: input.emailId,
					tab: "articles",
					shown: next,
					filter: input.filter,
				}),
				{ source: "inbox-email-detail", content: "show-more-articles" },
			),
			moreUrl: withInternalTracking(
				buildInboxArticlesMoreUrl({
					emailId: input.emailId,
					shown: next,
					filter: input.filter,
				}),
				{ source: "inbox-email-detail", content: "show-more-articles" },
			),
			count: Math.min(ARTICLES_PAGE_SIZE, remaining),
		},
	};
}

function buildPanelRegions(input: {
	status: InboxPanelStatus;
	terminalAlerts: PanelAlert[];
	terminalNotices: PanelNotice[];
	countLabel: string;
	emptyStates: PanelEmptyState[];
}): Pick<ExtractionPanelViewModel, "alerts" | "notices" | "listing"> {
	if (input.status === "extracting") {
		return { alerts: [], notices: [extractingNotice()], listing: undefined };
	}
	if (input.status !== "terminal") {
		return {
			alerts: [{ key: input.status, ...staleAlert() }],
			notices: [],
			listing: undefined,
		};
	}
	return {
		alerts: input.terminalAlerts,
		notices: input.terminalNotices,
		listing: { countLabel: input.countLabel, emptyStates: input.emptyStates },
	};
}

export function toInboxArticlesMoreViewModel(input: {
	links: InboxEmailLinkEntry[];
	meta: InboxEmailLinksMeta | undefined;
	emailId: string;
	shown: number;
	maxPolls: number;
	linkSaveStates: ReadonlyMap<string, InboxLinkSaveState>;
	savedDestinations: ReadonlyMap<string, string>;
	fitOverrides: ReadlistFitOverridesByReadlist;
	filter: InboxEmailFilter | undefined;
	paidFeaturesLocked: boolean;
}): ArticleCardsPage {
	const filtered = applyReadlistFilter({
		context: readlistFitContext({
			emailId: input.emailId,
			cards: input.links.filter((link) => !isExcludedLink(link)),
			meta: input.meta,
			fitOverrides: input.fitOverrides,
		}),
		filter: input.filter,
	});
	return buildArticleCardsPage({
		allCards: filtered.cards,
		filter: filtered.filter,
		emailId: input.emailId,
		from: input.shown - ARTICLES_PAGE_SIZE,
		to: input.shown,
		maxPolls: input.maxPolls,
		linkSaveStates: input.linkSaveStates,
		savedDestinations: input.savedDestinations,
		meta: input.meta,
		fitOverrides: input.fitOverrides,
		paidFeaturesLocked: input.paidFeaturesLocked,
	});
}

export function toInboxLinkFitViewModel(input: {
	links: InboxEmailLinkEntry[];
	meta: InboxEmailLinksMeta | undefined;
	link: InboxEmailLinkEntry;
	emailId: string;
	readlist: ReadlistSlug;
	shown: number;
	filter: InboxEmailFilter | undefined;
	maxPolls: number;
	linkSaveStates: ReadonlyMap<string, InboxLinkSaveState>;
	savedDestinations: ReadonlyMap<string, string>;
	fitOverrides: ReadlistFitOverridesByReadlist;
	savePollContext: LinkCardSavePollContext;
}): { card: InboxLinkCardViewModel | undefined; line: ReadlistLineViewModel } {
	const context = readlistFitContext({
		emailId: input.emailId,
		cards: input.links.filter((link) => !isExcludedLink(link)),
		meta: input.meta,
		fitOverrides: input.fitOverrides,
	});
	const filtered = applyReadlistFilter({ context, filter: input.filter });
	const line = readlistLines({
		context,
		activeFilter: filtered.filter,
	}).find((entry) => entry.readlist === input.readlist);
	assert(line, "a readlist the reader can change carries a readlist line");
	if (!filtered.cards.includes(input.link)) return { card: undefined, line };
	return {
		card: toInboxLinkCardViewModel({
			link: input.link,
			emailId: input.emailId,
			pollCount: INITIAL_POLL_COUNT,
			maxPolls: input.maxPolls,
			shown: input.shown,
			filter: filtered.filter,
			fit: cardReadlistFits({
				meta: input.meta,
				fitOverrides: input.fitOverrides,
				emailId: input.emailId,
				ordinal: input.link.ordinal,
			}),
			linkSaveStates: input.linkSaveStates,
			savedDestinations: input.savedDestinations,
			savePollContext: input.savePollContext,
			paidFeaturesLocked: false,
		}),
		line,
	};
}

type InboxEmailLinkRows = {
	source: "rows";
	links: InboxEmailLinkEntry[];
	meta: InboxEmailLinksMeta | undefined;
};

/** Where the tab counts come from. Tabs that fetch the link rows derive them
 * from the same single query that carries the meta barrier, so a count is never
 * shown that the rendered panel cannot back; the View tab fetches no rows and
 * reads the tally the extraction barrier stamped onto the email row instead. */
export type InboxEmailLinkData = InboxEmailLinkRows | { source: "entry" };

export function toInboxEmailDetailViewModel(input: {
	entry: InboxEmailEntry;
	activeTab: MailTabKey;
	bodyHtml: string | undefined;
	imagesCdnBaseUrl: string;
	linkData: InboxEmailLinkData;
	/** Empty for the View tab, which fetches no link rows to look up. */
	linkSaveStates: ReadonlyMap<string, InboxLinkSaveState>;
	savedDestinations: ReadonlyMap<string, string>;
	maxPolls: number;
	shown?: number;
	/** The page-level poll tick: the full render starts at the initial count; the
	 * panel fragment routes pass the incremented count back. */
	panelPollCount?: number;
	feedbackConfirmed?: boolean;
	savedConfirmed?: boolean;
	fitConfirmed?: InboxFitConfirmation;
	fitOverrides: ReadlistFitOverridesByReadlist;
	filter?: InboxEmailFilter;
	paidFeaturesLocked: boolean;
}): InboxEmailDetailViewModel {
	const emailId = input.entry.receivedAtMessageId;
	const canRenderBody =
		input.entry.status === "received" && input.bodyHtml !== undefined;
	const links = input.linkData.source === "rows" ? input.linkData.links : [];
	const linksMeta =
		input.linkData.source === "rows" ? input.linkData.meta : undefined;
	const allCards = links.filter((link) => !isExcludedLink(link));
	const totalCards = allCards.length;
	const fitContext = readlistFitContext({
		emailId,
		cards: allCards,
		meta: linksMeta,
		fitOverrides: input.fitOverrides,
	});
	const filtered = applyReadlistFilter({
		context: fitContext,
		filter: input.filter,
	});
	const cardsPage = buildArticleCardsPage({
		allCards: filtered.cards,
		filter: filtered.filter,
		emailId,
		from: 0,
		to: input.shown ?? ARTICLES_PAGE_SIZE,
		maxPolls: input.maxPolls,
		linkSaveStates: input.linkSaveStates,
		savedDestinations: input.savedDestinations,
		meta: linksMeta,
		fitOverrides: input.fitOverrides,
		paidFeaturesLocked: input.paidFeaturesLocked,
	});
	const excludedEntries = links.filter(isExcludedLink);
	const excludedLinks = excludedEntries.map((link) =>
		toInboxExcludedLinkViewModel({
			link,
			emailId,
			savedDestinations: input.savedDestinations,
			paidFeaturesLocked: input.paidFeaturesLocked,
		}),
	);
	const truncated = linksMeta?.truncated === true;
	// No meta row yet means the async extractor has not finished for this received
	// email — keep polling rather than asserting it has zero links. Non-received
	// emails never run extraction, so they are terminal immediately.
	const awaitingMeta =
		input.entry.status === "received" && linksMeta === undefined;
	// A barrier written by the dead-letter handler reports a scan that never
	// completed, so its zero rows are not an answer about the email's contents.
	const isExtractionFailed = linksMeta?.extractionFailed === true;
	const panelPollCount = input.panelPollCount ?? INITIAL_POLL_COUNT;
	const withinPollBudget = panelPollCount <= input.maxPolls;
	let linkCounts: InboxEmailLinkCounts | undefined;
	if (input.linkData.source === "rows") {
		linkCounts =
			awaitingMeta || isExtractionFailed
				? undefined
				: { kept: allCards.length, skipped: excludedLinks.length, truncated };
	} else if (input.entry.status === "received") {
		linkCounts = input.entry.linkCounts;
	} else {
		linkCounts = { kept: 0, skipped: 0, truncated: false };
	}
	// Once the budget is spent without a meta barrier the extractor is never coming
	// back (permanent extract-DLQ failure, or a pre-feature email with no meta row),
	// so we give up on the spinner and show a terminal notice instead of polling on.
	const isStalePending = awaitingMeta && !withinPollBudget;
	const isExtracting = awaitingMeta && withinPollBudget;
	// Save wins a tie: the two flags only ever arrive together on a hand-typed
	// URL, and a save is the more consequential of the two to confirm.
	const fitToast = fitConfirmationToast({
		context: fitContext,
		confirmation: input.fitConfirmed,
		pageState: {
			tab: input.activeTab,
			shown: input.shown,
			filter: input.filter,
		},
	});
	const statusToast: InboxStatusToast | undefined =
		input.savedConfirmed === true
			? { message: savedToastMessage(), undo: undefined }
			: (fitToast ??
				(input.feedbackConfirmed === true
					? { message: feedbackToastMessage(), undo: undefined }
					: undefined));
	const panelStatus = panelStatusFor({
		isExtracting,
		isExtractionFailed,
		isStalePending,
	});
	const gmailPending =
		linksMeta?.selectedReadlists?.some(
			({ readlist }) =>
				!linksMeta.readlistOutcomes?.some(
					(outcome) => outcome.readlist === readlist && (outcome.startIndex ?? 0) === (linksMeta.extractionWindow?.start ?? 0),
				),
		) === true;
	const isPolling =
		isExtracting ||
		(gmailPending && linksMeta?.savesHeld !== true && withinPollBudget);
	const truncatedNotices: PanelNotice[] = truncated
		? [
				{
					key: "truncated",
					text: t("emailDetail.truncated", { count: links.length }),
					iconName: undefined,
				},
			]
		: [];
	const decisionNotices: PanelNotice[] = [];
	if (linksMeta?.issueSave !== undefined) {
		decisionNotices.push(issueSaveNotice(linksMeta.issueSave));
	}
	if (linksMeta?.selectedReadlists !== undefined) {
		decisionNotices.push(
			...readlistSaveNotices({
				selectedReadlists: linksMeta.selectedReadlists,
				outcomes: linksMeta.readlistOutcomes,
				articles: linksMeta.eligibleArticleCount ?? totalCards,
				issueOnly: input.entry.gmailDeliveryMode === "issue",
				savesHeld: linksMeta.savesHeld === true,
				withinPollBudget,
			}),
		);
	}
	const skippedNotices = excludedEntries.some(
		(link) => link.status === "skipped" && link.skipReason !== "paid-plan",
	)
		? [skippedNoteNotice()]
		: [];
	const heldLinksNotices = linksMeta?.savesHeld === true ? [heldLinksNotice()] : [];
	const lockedNotices =
		input.paidFeaturesLocked && linksMeta?.savesHeld !== true ? [paidPlanLockedNotice()] : [];
	const shared = {
		isExtracting,
		isStalePending,
		isExtractionFailed,
	};
	return {
		subject: input.entry.subject === "" ? t("inboxEmails.noSubject") : input.entry.subject,
		sender:
			input.entry.senderEmail === ""
				? t("inboxEmails.unknownSender")
				: input.entry.senderEmail,
		recipient: input.entry.recipientAddress,
		received: toAbsoluteDateTime({ iso: input.entry.receivedAt, locale: currentReaderLocale() }),
		backHref: withInternalTracking(INBOX_PATH, {
			source: "inbox-email-detail",
			content: "back-to-inbox",
		}),
		activeTab: input.activeTab,
		statusToast,
		// Counts come from every kept/skipped link, not the page of cards on
		// screen, and are withheld until extraction writes its barrier — a tab
		// claiming "(0)" mid-extraction would read as "none found" rather than
		// "still looking".
		tabs: buildMailTabs({
			emailId,
			active: input.activeTab,
			counts:
				linkCounts === undefined
					? {}
					: { articles: linkCounts.kept, excluded: linkCounts.skipped },
		}),
		extractionReported: !awaitingMeta && !isExtractionFailed,
		canRenderBody,
		bodyHtml: input.bodyHtml ?? "",
		imagesCdnBaseUrl: input.imagesCdnBaseUrl,
		unavailableAlert: unavailableAlert(),
		articles: {
			...shared,
			cards: cardsPage.cards,
			showMore: cardsPage.showMore,
			readlistLines: readlistLines({
				context: fitContext,
				activeFilter: filtered.filter,
			}),
			// Every kept link, not the page of them on screen: a first page that is
			// merely unfilled is not an empty panel.
			isEmpty: totalCards === 0,
			...buildPanelRegions({
				status: panelStatus,
				terminalAlerts: [],
				terminalNotices: [
					...truncatedNotices,
					...decisionNotices,
					...(decisionNotices.length === 0 ? heldLinksNotices : []),
					...lockedNotices,
				],
				countLabel: tPlural("emailDetail.countLabel.articles", { count: totalCards }),
				emptyStates:
					totalCards > 0
						? []
						: [
								excludedLinks.length === 0
									? noLinksEmptyState()
									: allSkippedEmptyState(),
							],
			}),
			panelPollUrl: isPolling
				? buildInboxArticlesPollUrl({
						emailId,
						pollCount: panelPollCount,
						filter: filtered.filter,
					})
				: undefined,
		},
		excluded: {
			...shared,
			links: excludedLinks,
			isEmpty: excludedLinks.length === 0,
			...buildPanelRegions({
				status: panelStatus,
				terminalAlerts: [],
				terminalNotices: [...truncatedNotices, ...skippedNotices, ...heldLinksNotices, ...lockedNotices],
				countLabel: t("emailDetail.countLabel.excluded", { count: excludedLinks.length }),
				emptyStates:
					excludedLinks.length > 0
						? []
						: [
								totalCards === 0
									? noLinksEmptyState()
									: nothingSkippedEmptyState(),
							],
			}),
			panelPollUrl: isPolling
				? buildInboxExcludedPollUrl({ emailId, pollCount: panelPollCount })
				: undefined,
		},
	};
}
