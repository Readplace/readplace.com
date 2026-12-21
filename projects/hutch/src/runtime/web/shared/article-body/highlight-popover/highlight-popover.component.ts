import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { HighlightId } from "@packages/domain/article";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchReader } from "@packages/translations/hutch-reader";
import { render } from "@packages/web-shell";
import {
	highlightNoteEditPopoverId,
	renderHighlightNoteDeleteTrigger,
} from "../highlights/highlight-note-dialog.component";
import {
	type HighlightsRailRowView,
	highlightDeletePopoverId,
} from "../highlights-rail/highlights-rail.component";
import type { ArticleSharing } from "../../../pages/reader/article-sharing";
import {
	ALL_SHARE_TARGETS,
	type ShareCampaign,
	type ShareTarget,
	type ShareTargetKey,
	buildShareTargets,
	taggedReaderViewUrl,
} from "../../share-dialog/share-dialog.component";
import type { HighlightTextFragment } from "./highlight-text-fragment";

const { t } = readerTranslator(hutchReader);

const TEMPLATE = readFileSync(join(__dirname, "highlight-popover.template.html"), "utf-8");

const PANEL_TEMPLATE = readFileSync(join(__dirname, "highlight-popover-panel.template.html"), "utf-8");

const COPY_STATUS_TEMPLATE = readFileSync(join(__dirname, "highlight-copy-status.template.html"), "utf-8");

const HINT_TEMPLATE = `<p id="manage-highlight-hint" hidden>{{t "articleBody.highlightPopover.hint"}}</p>`;

export function renderHighlightPopoverHint(): string {
	return render(HINT_TEMPLATE, {});
}

export function renderHighlightCopyStatus(): string {
	return render(COPY_STATUS_TEMPLATE, {}).trim();
}

export interface HighlightShareInput {
	title: string;
	sharing: ArticleSharing;
	campaign: ShareCampaign;
}

export type HighlightShareLinked = "view" | "original" | "none";

export interface HighlightSharePayload {
	text: string;
	title: string | undefined;
	native: { url: string | undefined; fragment: boolean };
	linked: HighlightShareLinked;
	targets: readonly (ShareTarget & { fragment: boolean })[];
	beaconUrl: string;
}

const QUOTE_ONLY_TARGETS: readonly ShareTargetKey[] = ["whatsapp", "x", "email"];

export function highlightSharePayload(input: {
	share: HighlightShareInput;
	passage: string;
	fragment: HighlightTextFragment | undefined;
	beaconUrl: string;
}): HighlightSharePayload {
	const { share, beaconUrl } = input;
	const sharing = share.sharing;
	const text = t("articleBody.highlightPopover.quote", { quote: input.passage });
	if (sharing.kind === "quote-only") {
		return {
			text,
			title: undefined,
			native: { url: undefined, fragment: false },
			linked: "none",
			targets: buildShareTargets({ quote: text, targets: QUOTE_ONLY_TARGETS }).map((target) => ({
				...target,
				fragment: false,
			})),
			beaconUrl,
		};
	}
	const fragment = sharing.kind === "view" ? input.fragment : undefined;
	const fragmentFor = (medium: ShareTargetKey | "native-share") =>
		medium === "native-share" || medium === "whatsapp" ? fragment?.opening : fragment?.full;
	const linkFor = (medium: ShareTargetKey | "native-share"): string =>
		sharing.kind === "view"
			? `${taggedReaderViewUrl({ readerViewUrl: sharing.url, campaign: share.campaign, source: "highlight-share", medium })}${fragmentFor(medium) ?? ""}`
			: sharing.url;
	return {
		text,
		title: share.title,
		native: { url: linkFor("native-share"), fragment: fragmentFor("native-share") !== undefined },
		linked: sharing.kind,
		targets: buildShareTargets({ title: share.title, quote: text, linkFor, targets: ALL_SHARE_TARGETS }).map((target) => ({
			...target,
			fragment: fragmentFor(target.key) !== undefined,
		})),
		beaconUrl,
	};
}

export function renderHighlightPopoverPanel(input: {
	highlightId: HighlightId;
	note: string | undefined;
	quote: string;
	share: HighlightSharePayload | undefined;
}): string {
	const { highlightId, note, quote, share } = input;
	return render(PANEL_TEMPLATE, {
		highlightId,
		note,
		quote,
		share,
		noteLabel:
			note === undefined ? t("articleBody.highlightsRail.addNote") : t("articleBody.highlightsRail.editNote"),
		notePopoverId: highlightNoteEditPopoverId(highlightId),
		deletePopoverId: highlightDeletePopoverId(highlightId),
		noteDeleteTriggerHtml:
			note === undefined ? "" : renderHighlightNoteDeleteTrigger({ highlightId, placement: "panel" }),
	}).trim();
}

export function renderHighlightPopovers(input: {
	views: readonly HighlightsRailRowView[];
	shares: ReadonlyMap<HighlightId, HighlightSharePayload> | undefined;
}): string {
	const panelsHtml = input.views.flatMap(({ highlightId, note, quote, marked, edit }) =>
		marked && edit !== undefined
			? [renderHighlightPopoverPanel({ highlightId, note, quote, share: input.shares?.get(highlightId) })]
			: [],
	);
	return render(TEMPLATE, { panelsHtml, hintHtml: renderHighlightPopoverHint() }).trim();
}
