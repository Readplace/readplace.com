import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReadlistSlug } from "@packages/domain/readlist";
import type { PastReads } from "@packages/provider-contracts/related-articles";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import { render, toRelativePhrase, withInternalTracking } from "@packages/web-shell";
import type { LocalTime } from "@packages/web-shell/local-time.format";

const PAST_READS_TEMPLATE = readFileSync(
	join(__dirname, "past-reads.template.html"),
	"utf-8",
);

const { t, tPlural } = translator(hutchReadlist, DEFAULT_LOCALE);

const READY_CLASS = "past-reads--ready";
const HIDDEN_CLASS = "past-reads--hidden";

/** The internal-click `utm_content` for a topic-read row, distinct from the
 * end-of-article Next-read card so the dashboard can tell the two surfaces
 * apart. */
const TOPIC_READ_CLICK_CONTENT = "topic-read";

export interface PastReadsSectionInput {
	/** The independent past-reads selection for the current article; `undefined`
	 * is treated as pending (the owner reader always supplies it). */
	pastReads?: PastReads;
	sourceArticleId: string;
	/** Anchors the relative "last read" phrase, exactly as Next read anchors its
	 * saved/read line. */
	now: Date;
	readerPathForReadlist: (articleId: string, readlist?: ReadlistSlug) => string;
}

interface RailPlacement {
	kind: "rail";
	/** Present only while the result is still pending, so the section polls until
	 * it settles and then stops. */
	pollUrl?: string;
	/** POST endpoint that requests (re)computation. Owner reader only. */
	computeUrl?: string;
}

interface InlinePlacement {
	kind: "inline";
	oob: boolean;
	computeUrl?: string;
}

type PastReadsPlacement = RailPlacement | InlinePlacement;

interface PastReadRow {
	id: string;
	href: string;
	title: string;
	siteName: string;
	reason: string;
	accessibleLabel: string;
	/** Mirrors Next read's dated line; absent for a match whose read row carries
	 * no timestamp, so the row omits it rather than inventing one. */
	readDated?: { lead: string; time: LocalTime };
}

function readDatedOf(
	readAt: Date | undefined,
	now: Date,
): { lead: string; time: LocalTime } | undefined {
	if (readAt === undefined) return undefined;
	return { lead: t("readlistPastReads.readDated.lead"), time: toRelativePhrase({ iso: readAt.toISOString(), now }) };
}

function rowsOf(input: PastReadsSectionInput): PastReadRow[] {
	const pastReads = input.pastReads;
	if (pastReads?.status !== "ready") return [];
	return pastReads.items.map((item) => {
		const readDated = readDatedOf(item.readAt, input.now);
		return {
			id: item.id.value,
			href: withInternalTracking(
				input.readerPathForReadlist(item.id.value, item.readlist),
				{
					source: "reader",
					content: TOPIC_READ_CLICK_CONTENT,
					term: input.sourceArticleId,
				},
			),
			title: item.title,
			siteName: item.siteName,
			reason: item.reason,
			accessibleLabel: `${item.title} — ${item.siteName}`,
			...(readDated !== undefined ? { readDated } : {}),
		};
	});
}

interface PastReadsPreview {
	title: string;
	siteName: string;
	othersLabel?: string;
}

function othersLabelOf(othersCount: number): string | undefined {
	if (othersCount === 0) return undefined;
	return tPlural("readlistPastReads.others", { count: othersCount });
}

function previewOf(rows: PastReadRow[]): PastReadsPreview | undefined {
	const first = rows.at(0);
	if (first === undefined) return undefined;
	const othersLabel = othersLabelOf(rows.length - 1);
	return {
		title: first.title,
		siteName: first.siteName,
		...(othersLabel !== undefined ? { othersLabel } : {}),
	};
}

export function hasVisiblePastReads(input: PastReadsSectionInput): boolean {
	return rowsOf(input).length > 0;
}

export function renderPastReadsSection(
	input: PastReadsSectionInput & { placement: PastReadsPlacement },
): string {
	const rows = rowsOf(input);
	const status = input.pastReads?.status ?? "pending";
	const hasRows = hasVisiblePastReads(input);
	const placement = input.placement;
	const rail =
		placement.kind === "rail"
			? {
					pollUrl: status === "pending" ? placement.pollUrl : undefined,
					computeUrl: placement.computeUrl,
				}
			: undefined;
	// The no-JS fallback only appears when there is nothing to show, so a
	// reader with results never sees a stray "find" button beneath them.
	const noscriptFallback =
		placement.computeUrl !== undefined && !hasRows
			? { computeUrl: placement.computeUrl, inline: placement.kind === "inline" }
			: undefined;
	return render(PAST_READS_TEMPLATE, {
		status,
		stateClass: hasRows ? READY_CLASS : HIDDEN_CLASS,
		preview: previewOf(rows),
		rows,
		rail,
		noscriptFallback,
		oob: placement.kind === "inline" && placement.oob,
		sourceArticleId: input.sourceArticleId,
	});
}
