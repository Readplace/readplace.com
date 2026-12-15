import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ArticleStatus, NextReadDismissal } from "@packages/domain/article";
import { decideNextReadSlot } from "@packages/domain/article";
import type {
	RelatedArticleDisplay,
	RelatedArticles,
} from "@packages/provider-contracts/related-articles";
import { currentReaderLocale, readerTranslator } from "@packages/translations/reader-locale";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import { render, toRelativeOrDate, toRelativePhrase, withInternalTracking } from "@packages/web-shell";
import type { LocalTime } from "@packages/web-shell/local-time.format";
import { NEXT_READ_TRACKING } from "./next-read.tracking";

const NEXT_READ_TEMPLATE = readFileSync(
	join(__dirname, "next-read.template.html"),
	"utf-8",
);

const { t } = readerTranslator(hutchReadlist);

const READY_CLASS = "next-read--ready";
const HIDDEN_CLASS = "next-read--hidden";

function statusCopy() {
	return {
		unread: {
			heading: t("readlistNextRead.unread.heading"),
			statusLabel: t("readlistNextRead.unread.statusLabel"),
			startLabel: t("readlistNextRead.unread.startLabel"),
		},
		read: {
			heading: t("readlistNextRead.read.heading"),
			statusLabel: t("readlistNextRead.read.statusLabel"),
			startLabel: t("readlistNextRead.read.startLabel"),
		},
	} satisfies Record<
		ArticleStatus,
		{
			heading: string;
			statusLabel: string;
			startLabel: string;
		}
	>;
}

export interface NextReadContext {
	articles: RelatedArticles;
	sourceArticleId: string;
	now: Date;
	dismissal: NextReadDismissal | undefined;
}

export interface NextReadInput {
	related?: NextReadContext;
	pollUrl?: string;
	returnTo: string;
	readerPathFor: (articleId: string) => string;
}

interface DatedLine {
	lead: string;
	time: LocalTime;
}

interface NextReadCard {
	id: string;
	href: string;
	dismissUrl: string;
	returnTo: string;
	title: string;
	siteName: string;
	reason: string;
	heading: string;
	readStatus: ArticleStatus;
	statusLabel: string;
	startLabel: string;
	dated: DatedLine;
}

function pickOf(input: {
	items: readonly RelatedArticleDisplay[];
	dismissal: NextReadDismissal | undefined;
	now: Date;
}): RelatedArticleDisplay | undefined {
	const slot = decideNextReadSlot({
		dismissal: input.dismissal,
		related: input.items,
		now: input.now,
	});
	if (slot === "suppress") return undefined;
	return input.items.find((item) => item.status === "unread") ?? input.items[0];
}

function datedOf(item: RelatedArticleDisplay, now: Date): DatedLine {
	if (item.status === "read" && item.readAt !== undefined) {
		return {
			lead: t("readlistNextRead.dated.read.lead"),
			time: toRelativePhrase({ iso: item.readAt.toISOString(), now }),
		};
	}
	const time = toRelativeOrDate({ iso: item.savedAt.toISOString(), now, locale: currentReaderLocale() });
	return {
		lead: time.mode === "date" ? t("readlistNextRead.dated.savedOn.lead") : t("readlistNextRead.dated.saved.lead"),
		time,
	};
}

function cardsOf(input: NextReadInput): NextReadCard[] {
	const related = input.related;
	if (related?.articles.status !== "ready") return [];
	const item = pickOf({
		items: related.articles.items,
		dismissal: related.dismissal,
		now: related.now,
	});
	if (!item) return [];
	const copy = statusCopy()[item.status];
	const tracking = NEXT_READ_TRACKING[item.status];
	return [
		{
			id: item.id.value,
			href: withInternalTracking(input.readerPathFor(item.id.value), {
				source: "reader",
				content: tracking.clickContent,
				term: related.sourceArticleId,
			}),
			dismissUrl: withInternalTracking(
				`/queue/${related.sourceArticleId}/related-dismiss`,
				{
					source: "reader",
					content: tracking.dismissContent,
					term: related.sourceArticleId,
				},
			),
			returnTo: input.returnTo,
			title: item.title,
			siteName: item.siteName,
			reason: item.reason,
			readStatus: item.status,
			heading: copy.heading,
			statusLabel: copy.statusLabel,
			startLabel: copy.startLabel,
			dated: datedOf(item, related.now),
		},
	];
}

export function renderNextRead(input: NextReadInput): string {
	const cards = cardsOf(input);
	const status = input.related?.articles.status ?? "pending";
	return render(NEXT_READ_TEMPLATE, {
		status,
		stateClass: cards.length > 0 ? READY_CLASS : HIDDEN_CLASS,
		pollUrl: status === "pending" ? input.pollUrl : undefined,
		cards,
	});
}

export function renderLockedNextRead(input: { locks: readonly string[] }): string {
	return render(NEXT_READ_TEMPLATE, {
		status: "locked",
		stateClass: input.locks.length > 0 ? READY_CLASS : HIDDEN_CLASS,
		cards: [],
		locks: input.locks,
		lockedHeading: statusCopy().unread.heading,
	});
}
