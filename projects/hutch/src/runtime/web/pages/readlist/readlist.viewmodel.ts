import { handPicked, HAND_PICKED_SCOPE, withHandPicked, withHandPickedHolding } from "./built-in-readlists";
import {
	ABSENT_ENCLOSURE,
	type CrawlRemainingEstimate,
	type EnclosureRead,
	isPrivateItemUrl,
	type DisplayableReadTime,
	type SavedArticle,
	type SavedBookmark,
	type SearchMatch,
	type SearchMatchPiece,
	type SaveableUrlErrorCode,
} from "@packages/domain/article";
import { displayableTime } from "../../shared/displayable-time";
import {
	DEFAULT_READLIST_SLUG,
	READLIST_MAX_PER_USER,
	type ReadlistRef,
	type ReadlistSlug,
	readlistsHoldingArticle,
} from "@packages/domain/readlist";
import {
	type LocalTime,
	type TrialRemaining,
	formatTrialRemaining,
	toAbsoluteDate,
	toRelativeOrDate,
} from "@packages/web-shell";
import type { FindArticlesResult } from "@packages/provider-contracts/article-store";
import {
	type PickedExcerpt,
	pickExcerpt,
} from "../../../providers/article-summary/article-summary.helpers";
import type { ArticleCrawl } from "@packages/provider-contracts/article-crawl";
import type { GeneratedSummary } from "@packages/provider-contracts/article-summary";
import type { ComponentError } from "../../shared/component-error.types";
import { TRIAL_COUNTDOWN_LEAD_DAYS } from "../../../domain/stripe/stripe-trial-config";
import type { UpgradeOffer } from "../../shared/upgrade-offer/upgrade-offer";
import { MAX_POLLS } from "@packages/web-shell";
import { buildCardPollUrl } from "./readlist-card/readlist-card-poll-url";
import {
	type ArticleDeletion,
	buildArticleDeletion,
} from "./readlist-card/delete-confirm.component";
import {
	markStatusConfirmPopoverId,
	type MarkStatusConfirmViewModel,
} from "./mark-status-confirm.component";
import {
	type ArticleMoveViewModel,
	moveCreatePopoverId,
	moveDialogPopoverId,
} from "./readlist-card/move-dialog.component";
import { cardProcessingOf } from "./readlist-card/card-processing";
import type { ContentState } from "./readlist-card/content-state";
import { type CardKind, cardKindLabel, cardKindOf } from "./readlist-card/card-kind-label";
import { readlistCardVia } from "./readlist-card/readlist-card-via";
import { cardSuggestionLabel } from "./readlist-card/card-suggestion";
import { searchMatchLine } from "./search-match-line";
import type {
	ProvenanceLabel,
	ReaderProvenance,
} from "../../shared/article-body/article-header/provenance-label";
import type { ReadlistUrlState } from "./readlist.url";
import { ALL_READLIST_PATH, READLIST_PATH, buildReadlistCountsUrl, buildReadlistUrl, readlistReturnQuery } from "./readlist.url";
import { computeArticleContentVersion } from "../../shared/article-content-version";
import type { MoveFlash, StatusFlash } from "./readlist.error";
import { pickGestureFields } from "./pick-gesture";
import type { MoveUndoFields } from "./readlist-mutation-fragments";
import { type EffectiveAccess, hasPaidFeatures } from "@packages/subscription-access";
import { currentReaderLocale, readerTranslator } from "@packages/translations/reader-locale";
import { hutchReadlist } from "@packages/translations/hutch-readlist";

const { t } = readerTranslator(hutchReadlist);

export type SubscriptionBannerState =
	| { state: "none" }
	| { state: "trial-status"; daysLeft: number; daysLeftWord: "day" | "days" }
	| {
			state: "trial-countdown";
			daysLeft: number;
			daysLeftWord: "day" | "days";
			remaining: TrialRemaining;
			upgradeOffer: UpgradeOffer | undefined;
		}
	| { state: "cancellation-scheduled"; cancellationEffectiveAt: LocalTime }
	| { state: "free"; upgradeOffer: UpgradeOffer | undefined };

export interface ArticleActionField {
	name: string;
	value: string;
}

export interface ArticleAction {
	method: string;
	url: string;
	text: string;
	title: string;
	testAction: string;
	fields: ArticleActionField[];
	confirmPopoverId?: string;
}

export interface ReadlistArticleViewModel {
	suggestionLabel?: string;
	id: string;
	title: string;
	siteName: string;
	excerpt: string;
	excerptSource: PickedExcerpt["source"];
	matchLine?: readonly SearchMatchPiece[];
	url: string;
	status: string;
	readTime: DisplayableReadTime | undefined;
	via?: ProvenanceLabel;
	saved: LocalTime;
	actions: ArticleAction[];
	deletion: ArticleDeletion;
	markStatusConfirm?: MarkStatusConfirmViewModel;
	move?: ArticleMoveViewModel;
	/**
	 * Set when the row's crawl/summary state machines are still in flight.
	 * The card renders an htmx poll against this URL every 3s; once both
	 * pipelines reach a terminal state the field is undefined and the card
	 * stops ticking. See isCardTerminal for the rules.
	 */
	cardPollUrl?: string;
	contentState: ContentState;
	readerHref: string;
	/**
	 * True when the card stopped polling because the poll cap was reached
	 * (not because the pipelines hit a terminal state). The card is sitting
	 * on a hostname stub indefinitely; the user gets an inline hint pointing
	 * them at the source URL so they're not stuck staring at a half-loaded
	 * card waiting for something that may never land.
	 */
	isStalePending: boolean;
	bookmarkStatus?: SavedBookmark["status"];
	processingNotice?: string;
	kind: CardKind | undefined;
	kindLabel: string | undefined;
	processingLabel: string;
	crawlEstimate: CrawlRemainingEstimate | undefined;
	hasOrigin: boolean;
}

export interface ImportSkippedViewModel {
	readonly entries: ReadonlyArray<{ readonly url: string; readonly reasonLabel: string }>;
	readonly andMore: number;
}

export interface ReadlistViewModel {
	articles: ReadlistArticleViewModel[];
	filters: ReadlistUrlState;
	isEmpty: boolean;
	currentPage: number;
	countsUrl: string;
	paginationUrls: {
		prev?: string;
		next?: string;
	};
	errors?: ComponentError[];
	saveErrorCode?: SaveableUrlErrorCode;
	importFlash?: string;
	importSkipped?: ImportSkippedViewModel;
	statusFlash?: {
		message: string;
		undoUrl: string;
		undoStatus: "read" | "unread";
	};
	moveFlash?: {
		pickFields?: ReturnType<typeof pickGestureFields>;
		message: string;
		undoUrl: string;
		undoFields: MoveUndoFields;
	};
	subscriptionBanner: SubscriptionBannerState;
	paidFeaturesLocked: boolean;
}

const CANCELLATION_WARNING_LEAD_MS = 30 * 86_400_000;

function formatTrialDaysLeft(trialEndsAt: string, now: Date): { daysLeft: number; daysLeftWord: "day" | "days" } {
	const remaining = new Date(trialEndsAt).getTime() - now.getTime();
	const daysLeft = Math.max(1, Math.ceil(remaining / 86_400_000));
	return { daysLeft, daysLeftWord: daysLeft === 1 ? "day" : "days" };
}

export function toSubscriptionBannerState(
	access: EffectiveAccess,
	now: Date,
	options: { upgradeOffer: UpgradeOffer | undefined; freePlanBannerDismissed: boolean },
): SubscriptionBannerState {
	const { upgradeOffer } = options;
	switch (access.banner) {
		case "none":
			return { state: "none" };
		case "trial-countdown": {
			const { daysLeft, daysLeftWord } = formatTrialDaysLeft(access.trialEndsAt, now);
			if (daysLeft > TRIAL_COUNTDOWN_LEAD_DAYS) {
				return { state: "trial-status", daysLeft, daysLeftWord };
			}
			return {
				state: "trial-countdown",
				daysLeft,
				daysLeftWord,
				remaining: formatTrialRemaining(access.trialEndsAt, now),
				upgradeOffer,
			};
		}
		case "cancellation-scheduled":
			if (Date.parse(access.cancellationEffectiveAt) - now.getTime() > CANCELLATION_WARNING_LEAD_MS) {
				return { state: "none" };
			}
			return {
				state: "cancellation-scheduled",
				cancellationEffectiveAt: toAbsoluteDate({ iso: access.cancellationEffectiveAt, locale: currentReaderLocale() }),
			};
		case "free":
			return options.freePlanBannerDismissed ? { state: "none" } : { state: "free", upgradeOffer };
	}
}

function toStatusActions(
	article: { id: string; status: string },
	returnQuery: string,
	confirmPopoverId: string | undefined,
): ArticleAction[] {
	const actions: ArticleAction[] = [];
	const confirm = confirmPopoverId === undefined ? {} : { confirmPopoverId };

	/** `swap=card` marks a status URL as the card affordance so the shared
	 * status route answers an htmx submit with the card-scoped fragment, while
	 * the Undo, reader and Siren callers (which build their own hrefs without it)
	 * keep the full-listing 303. It is a representation hint the server never
	 * trusts as state; delete keeps its full-<main> confirm flow, so only the
	 * status URLs carry it. */
	const cardQuery = `${returnQuery}${returnQuery ? "&" : "?"}swap=card`;

	if (article.status !== "read") {
		actions.push({
			method: "POST",
			url: `/queue/${article.id}/status${cardQuery}`,
			text: t("readlistActions.markRead"),
			title: t("readlistActions.markRead"),
			testAction: "mark-read",
			fields: [{ name: "status", value: "read" }],
			...confirm,
		});
	}

	if (article.status !== "unread") {
		actions.push({
			method: "POST",
			url: `/queue/${article.id}/status${cardQuery}`,
			text: t("readlistActions.markUnread"),
			title: t("readlistActions.markUnread"),
			testAction: "mark-unread",
			fields: [{ name: "status", value: "unread" }],
			...confirm,
		});
	}

	return actions;
}

interface ArticleFiling {
	readlists: readonly ReadlistRef[];
	saves: readonly { readlist?: ReadlistSlug; picked?: true; personalDecision?: string }[] | undefined;
}

function articleMoveOf(input: {
	articleId: string;
	from: ReadlistSlug;
	returnQuery: string;
	filing: ArticleFiling;
	personallyPicked: boolean;
	now: Date;
	personalDecision?: string;
}): ArticleMoveViewModel | undefined {
	const { filing } = input;
	const saves = filing.saves ?? [];
	const picked = input.personallyPicked || saves.some((save) => save.picked === true);
	const custom = filing.readlists.filter((readlist) => readlist.slug !== DEFAULT_READLIST_SLUG);
	const holders = new Set(
		readlistsHoldingArticle({
			saves: withHandPickedHolding(saves, picked),
			readlists: withHandPicked(filing.readlists),
		}).map((readlist) => readlist.slug),
	);
	const candidates: readonly ReadlistRef[] = [handPicked(), ...custom];
	const destinations = candidates
		.filter((readlist) => readlist.slug !== input.from && !holders.has(readlist.slug))
		.map((readlist) => ({ slug: readlist.slug, label: readlist.label, smart: readlist.smart }));
	const create =
		custom.length < READLIST_MAX_PER_USER ? { popoverId: moveCreatePopoverId(input.articleId) } : undefined;
	const popoverId = moveDialogPopoverId(input.articleId);
	const opens = destinations.length > 0 ? popoverId : create?.popoverId;
	if (opens === undefined) return undefined;
	return {
		articleId: input.articleId,
		popoverId,
		mode: input.from === DEFAULT_READLIST_SLUG ? "add" : "move",
		from: input.from,
		url: `/queue/${input.articleId}/move${input.returnQuery}`,
		destinations,
		...(destinations.some((dest) => dest.slug === HAND_PICKED_SCOPE) ? { pickFields: pickGestureFields(input.now, input.personalDecision ?? saves.find((save) => !save.readlist)?.personalDecision) } : {}),
		...(create === undefined ? {} : { create }),
		opens,
	};
}

function versionedReaderHref(input: {
	articleId: string;
	returnQuery: string;
	contentVersion: string;
}): string {
	const separator = input.returnQuery === "" ? "?" : "&";
	return `/queue/${input.articleId}/view${input.returnQuery}${separator}v=${input.contentVersion}`;
}

export function toReadlistArticleViewModel(params: {
	article: SavedArticle;
	now: Date;
	returnQuery: string;
	summary: GeneratedSummary | undefined;
	crawl: ArticleCrawl | undefined;
	readerProvenance: ReaderProvenance | undefined;
	filters: ReadlistUrlState;
	pollCount?: number;
	confirmReadlists?: readonly ReadlistRef[];
	deleteAcknowledged: boolean;
	filing: ArticleFiling;
	enclosure: EnclosureRead;
	searchMatch: SearchMatch | undefined;
}): ReadlistArticleViewModel {
	const { article, now, returnQuery, summary, crawl, filters, searchMatch } = params;
	const pollCount = params.pollCount ?? 1;
	const id = article.id.value;
	const processing = cardProcessingOf({ article, crawl, summary, now, pollCount, maxPolls: MAX_POLLS });
	const { phase } = processing;
	const isProcessing = phase.kind === "processing";
	const removePick = filters.readlist === HAND_PICKED_SCOPE;
	const moveInput = {
		articleId: id, now, returnQuery, filing: params.filing,
		from: removePick ? DEFAULT_READLIST_SLUG : filters.readlist,
		personallyPicked: article.personalPickedAt !== undefined,
		personalDecision: article.personalDecision,
	};
	const deletion = buildArticleDeletion({
		articleId: id, query: returnQuery, acknowledged: params.deleteAcknowledged, surface: "queue-card",
		pickFields: removePick ? pickGestureFields(now, article.personalDecision) : undefined,
	});
	const excerpt = pickExcerpt(summary, article.bookmark === undefined ? article.metadata.excerpt : "");
	const cardKind = cardKindOf(article);
	const readTime = displayableTime({ article, enclosure: params.enclosure });
	const markStatusConfirm =
		params.confirmReadlists === undefined
			? undefined
			: {
					articleId: id,
					popoverId: markStatusConfirmPopoverId(id),
					url: `/queue/${id}/status${returnQuery}`,
					status: article.status === "read" ? ("unread" as const) : ("read" as const),
					readlists: params.confirmReadlists,
				};
	return {
		id,
		title: article.metadata.title,
		siteName: article.metadata.siteName,
		excerpt: excerpt.text,
		excerptSource: excerpt.source,
		matchLine: searchMatch && searchMatchLine(searchMatch),
		url: article.destinationUrl,
		status: article.status,
		suggestionLabel: cardSuggestionLabel(article),
		readTime,
		via: readlistCardVia(params.readerProvenance),
		saved: toRelativeOrDate({ iso: article.savedAt.toISOString(), now, locale: currentReaderLocale() }),
		actions: toStatusActions({ id, status: article.status }, returnQuery, markStatusConfirm?.popoverId),
		deletion,
		markStatusConfirm,
		move: articleMoveOf(moveInput),
		cardPollUrl: isProcessing ? buildCardPollUrl({ articleId: id, pollCount: phase.pollCursor, filters }) : undefined,
		contentState: processing.contentState,
		readerHref: versionedReaderHref({
			articleId: id,
			returnQuery: readlistReturnQuery(filters),
			contentVersion: computeArticleContentVersion({ article, crawl, summary }),
		}),
		isStalePending: phase.kind === "stale",
		bookmarkStatus: phase.kind === "stale" ? undefined : article.bookmark?.status,
		processingNotice: article.processingNotice,
		kind: cardKind?.kind,
		kindLabel:
			cardKind === undefined
				? undefined
				: cardKindLabel({
						kind: cardKind.kind,
						estimatedReadTime: article.estimatedReadTime,
						wordCount: article.metadata.wordCount,
						sectionCount: article.media?.sectionCount,
						readTime,
					}),
		processingLabel: processing.label,
		crawlEstimate: isProcessing ? phase.estimate : undefined,
		hasOrigin: !isPrivateItemUrl(article.url),
	};
}

function moveToastFor(flash: MoveFlash, returnQuery: string, now: Date): NonNullable<ReadlistViewModel["moveFlash"]> {
	const guard = flash.pickedDecision ? { pickFields: pickGestureFields(now, flash.pickedDecision) } : {};
	if ("undoQueues" in flash) {
		return {
			...guard,
			message: flash.message,
			undoUrl: `${READLIST_PATH}/${flash.articleId}/unassign`,
			undoFields: { queue: flash.undoQueues, returnTo: returnQuery ? `${READLIST_PATH}${returnQuery}` : ALL_READLIST_PATH },
		};
	}
	return {
		...guard,
		message: flash.message,
		undoUrl: `/queue/${flash.articleId}/move${returnQuery}`,
		undoFields: { from: flash.undoFrom, to: flash.undoTo },
	};
}

export function toReadlistViewModel(
	result: FindArticlesResult,
	filters: ReadlistUrlState,
	options: {
		now: Date;
		errors?: ComponentError[];
		saveErrorCode?: SaveableUrlErrorCode;
		importFlash?: string;
		importSkipped?: ImportSkippedViewModel;
		statusFlash?: StatusFlash;
		summaryByUrl?: ReadonlyMap<string, GeneratedSummary | undefined>;
		crawlByUrl?: ReadonlyMap<string, ArticleCrawl | undefined>;
		enclosureByUrl?: ReadonlyMap<string, EnclosureRead>;
		readerProvenanceByUrl?: ReadonlyMap<string, ReaderProvenance | undefined>;
		effectiveAccess: EffectiveAccess;
		upgradeOffer?: UpgradeOffer;
		freePlanBannerDismissed?: boolean;
		confirmReadlistsByUrl?: ReadonlyMap<string, readonly ReadlistRef[]>;
		deleteAcknowledged: boolean;
		readlists: readonly ReadlistRef[];
		savesByUrl?: ReadonlyMap<string, readonly { readlist?: ReadlistSlug }[]>;
		moveFlash?: MoveFlash;
	},
): ReadlistViewModel {
	const now = options.now;
	const returnQuery = readlistReturnQuery(filters);

	const access = options.effectiveAccess;

	return {
		articles: result.articles.map((a) =>
			toReadlistArticleViewModel({
				article: a,
				now,
				returnQuery,
				summary: options.summaryByUrl?.get(a.url),
				crawl: options.crawlByUrl?.get(a.url),
				enclosure: options.enclosureByUrl?.get(a.url) ?? ABSENT_ENCLOSURE,
				readerProvenance: options.readerProvenanceByUrl?.get(a.url),
				filters,
				confirmReadlists: options.confirmReadlistsByUrl?.get(a.url),
				deleteAcknowledged: options.deleteAcknowledged,
				filing: {
					readlists: options.readlists,
					saves: options.savesByUrl?.get(a.url),
				},
				searchMatch: result.searchMatches?.get(a.id.value),
			}),
		),
		filters,
		isEmpty: result.articles.length === 0,
		currentPage: result.page,
		countsUrl: buildReadlistCountsUrl(filters),
		paginationUrls: {
			prev:
				result.page > 1
					? buildReadlistUrl({ ...filters, page: result.page - 1 })
					: undefined,
			next: result.hasMore
				? buildReadlistUrl({ ...filters, page: result.page + 1 })
				: undefined,
		},
		errors: options.errors,
		saveErrorCode: options.saveErrorCode,
		importFlash: options.importFlash,
		importSkipped: options.importSkipped,
		statusFlash: options.statusFlash
			? {
				message: options.statusFlash.message,
				undoUrl: `/queue/${options.statusFlash.undoArticleId}/status${returnQuery}`,
				undoStatus: options.statusFlash.undoStatus,
			}
			: undefined,
		moveFlash: options.moveFlash ? moveToastFor(options.moveFlash, returnQuery, now) : undefined,
		subscriptionBanner: toSubscriptionBannerState(access, now, {
			upgradeOffer: options.upgradeOffer,
			freePlanBannerDismissed: options.freePlanBannerDismissed === true,
		}),
		paidFeaturesLocked: !hasPaidFeatures(access),
	};
}
