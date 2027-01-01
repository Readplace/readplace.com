import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReadlistSlug } from "@packages/domain/readlist";
import type { IconName } from "@packages/ui-icons";
import type { SaveClient } from "@packages/web-analytics";
import {
	type Component,
	DISTRACTION_FREE_BODY_CLASS,
	HtmlPage,
	render,
	renderInFlightDots,
} from "@packages/web-shell";
import { DOWNLOAD_GUIDE_POPOVER_ID, renderDownloadGuideFallback } from "../../download-guide/download-guide.component";
import type { EpubDownloadGuide } from "../../epub/epub-download-guide";
import { articleEpubHref } from "../../epub/epub-link";
import { renderSendEpubForms, type SendEpubActions } from "../../epub/send-epub-actions.component";

export const READLIST_PICKER_SCRIPT = `<script src="/client-dist/readlist-picker.client.js" defer></script>`;

const TOP_TEMPLATE = readFileSync(join(__dirname, "reader-actions-top.template.html"), "utf-8");
const READLISTS_SLOT_TEMPLATE = readFileSync(join(__dirname, "reader-readlists-slot.template.html"), "utf-8");
const DOWNLOADS_TEMPLATE = readFileSync(join(__dirname, "reader-downloads.template.html"), "utf-8");
const SHARE_TEMPLATE = readFileSync(join(__dirname, "reader-share.template.html"), "utf-8");
const MARK_READ_LOADER = renderInFlightDots("article-body__mark-read-loader in-flight-dots");

export interface MarkReadAction {
	position: "top";
	postUrl: string;
	label: string;
	iconName: IconName;
	testAction: string;
	fields: ReadonlyArray<{ name: string; value: string }>;
	confirmPopoverId?: string;
}

export interface ReaderReadlistPicker {
	assignUrl: string;
	returnTo: string;
	choice: "single" | "several";
	options: readonly { slug: ReadlistSlug; label: string; iconName: IconName; smart?: boolean; accessibleName?: string }[];
	filterHtml: string;
	create:
		| { createUrl: string; maxLength: number; popoverId: string; nameLabel: string; namePlaceholder: string }
		| undefined;
}

type ReaderControlPlacement = "toolbar" | "menu";

export type DownloadEmphasis = "icon" | "labelled";

interface DialogTrigger {
	popoverId: string;
	fallbackHtml: string;
}

interface ShareTrigger {
	popoverId: string;
	fallbackHtml: Record<ReaderControlPlacement, string>;
}

interface OfferedSharing {
	share?: ShareTrigger;
	epubDownloadHref?: string;
	epubDownloadGuide?: EpubDownloadGuide;
	epubSend?: SendEpubActions;
	withheld?: never;
	shareWithheld?: never;
}

interface WithheldSharing {
	withheld: DialogTrigger;
	share?: never;
	shareWithheld?: never;
	epubDownloadHref?: never;
	epubDownloadGuide?: never;
	epubSend?: never;
}

interface ShareWithheldSharing {
	shareWithheld: DialogTrigger;
	share?: never;
	withheld?: never;
	epubDownloadHref?: string;
	epubDownloadGuide?: EpubDownloadGuide;
	epubSend?: SendEpubActions;
}

export type ReaderSharing = OfferedSharing | WithheldSharing | ShareWithheldSharing;

export type ActionButtons = {
	backLink?: { topHref: string; label: string };
	epubDownloadEmphasis?: DownloadEmphasis;
	markReadActions?: ReadonlyArray<MarkReadAction>;
	readlistPicker: ReaderReadlistPicker | undefined;
	menu?: { textSizeHtml: string; deleteItemsHtml: string; listen?: { articleId: string } };
	bookPanel?: { popoverId: string };
} & ReaderSharing;

export type RenderReaderActions = (params: { actionBtns: ActionButtons }) => {
	top: Component;
	/** The page body class for this variant. */
	bodyClass: string;
};

function markReadFields(action: MarkReadAction | undefined) {
	if (action === undefined) return undefined;
	const confirmPopoverId = action.confirmPopoverId;
	return {
		loaderHtml: MARK_READ_LOADER,
		postUrl: action.postUrl,
		label: action.label,
		iconName: action.iconName,
		fields: action.fields,
		testAction:
			confirmPopoverId === undefined ? action.testAction : `${action.testAction}-fallback`,
		formClass:
			confirmPopoverId === undefined
				? "article-body__mark-read-form"
				: "article-body__mark-read-form article-body__mark-read-fallback",
		confirmTriggers:
			confirmPopoverId === undefined
				? []
				: [
						{
							popoverId: confirmPopoverId,
							label: action.label,
							iconName: action.iconName,
							testAction: action.testAction,
						},
					],
	};
}

function downloadsSlotView(params: {
	href: string | undefined;
	guide: EpubDownloadGuide | undefined;
	emphasis: DownloadEmphasis;
	send: SendEpubActions | undefined;
}) {
	if (params.href === undefined) return { visible: false, send: undefined };
	const labelled = params.emphasis === "labelled";
	if (params.guide === undefined) return { visible: true, labelled, link: { href: params.href }, send: params.send };
	return {
		visible: true,
		labelled,
		send: params.send,
		popover: {
			popoverId: DOWNLOAD_GUIDE_POPOVER_ID,
			fallbackHtml: renderDownloadGuideFallback(params.guide),
			testAction: "download-open",
			disabled: false,
		},
	};
}

function shareTriggerView(actionBtns: ActionButtons, placement: ReaderControlPlacement) {
	if (actionBtns.withheld !== undefined) {
		return { ...actionBtns.withheld, testAction: "share-withheld", disabled: true };
	}
	if (actionBtns.shareWithheld !== undefined) {
		return { ...actionBtns.shareWithheld, testAction: "share-withheld", disabled: true };
	}
	if (actionBtns.share === undefined) return undefined;
	return {
		popoverId: actionBtns.share.popoverId,
		fallbackHtml: actionBtns.share.fallbackHtml[placement],
		testAction: "share-open",
		disabled: false,
	};
}

function downloadsView(actionBtns: ActionButtons) {
	if (actionBtns.withheld !== undefined) {
		return {
			visible: true,
			send: undefined,
			popover: { ...actionBtns.withheld, testAction: "download-withheld", disabled: true },
		};
	}
	return downloadsSlotView({
		href: actionBtns.epubDownloadHref,
		guide: actionBtns.epubDownloadGuide,
		emphasis: actionBtns.epubDownloadEmphasis ?? "icon",
		send: actionBtns.epubSend,
	});
}

function renderReaderDownloads(params: {
	view: ReturnType<typeof downloadsView>;
	placement: ReaderControlPlacement;
	oob: boolean;
}): string {
	const { send, ...view } = params.view;
	return render(DOWNLOADS_TEMPLATE, {
		...view,
		menu: params.placement === "menu",
		oob: params.oob,
		sendHtml: send === undefined || params.placement !== "menu" ? "" : renderSendEpubForms({ actions: send, placement: "menu" }),
	});
}

function renderReaderShare(params: { actionBtns: ActionButtons; placement: ReaderControlPlacement }): string {
	const share = shareTriggerView(params.actionBtns, params.placement);
	if (share === undefined) return "";
	return render(SHARE_TEMPLATE, { ...share, menu: params.placement === "menu" });
}

export function renderReaderDownloadsSlotOob(params: {
	downloadHref: string;
	guide: EpubDownloadGuide | undefined;
	emphasis: DownloadEmphasis;
	send: SendEpubActions | undefined;
	placements: readonly ReaderControlPlacement[];
}): string {
	return params.placements
		.map((placement) =>
			renderReaderDownloads({
				view: downloadsSlotView({ href: params.downloadHref, guide: params.guide, emphasis: params.emphasis, send: params.send }),
				placement,
				oob: true,
			}),
		)
		.join("");
}

export function renderReaderDownloadsOob(params: {
	articleUrl: string;
	appClient: SaveClient | undefined;
	guide: EpubDownloadGuide | undefined;
	send: SendEpubActions | undefined;
}): string {
	return renderReaderDownloadsSlotOob({
		downloadHref: articleEpubHref({ articleUrl: params.articleUrl, utmSource: "reader", appClient: params.appClient }),
		guide: params.guide,
		emphasis: "icon",
		send: params.send,
		placements: ["toolbar", "menu"],
	});
}

function renderReaderReadlistsSlot(input: { readlistPicker: ReaderReadlistPicker | undefined; oob: boolean }): string {
	return render(READLISTS_SLOT_TEMPLATE, {
		...input,
		several: input.readlistPicker?.choice === "several",
	});
}

export function renderReaderReadlistsSlotOob(readlistPicker: ReaderReadlistPicker | undefined): string {
	return renderReaderReadlistsSlot({ readlistPicker, oob: true });
}

function topBar(actionBtns: ActionButtons): string {
	const downloads = downloadsView(actionBtns);
	const downloadsAt = (placement: ReaderControlPlacement): string =>
		renderReaderDownloads({ view: downloads, placement, oob: false });
	return render(TOP_TEMPLATE, {
		backLink: actionBtns.backLink
			? { href: actionBtns.backLink.topHref, label: actionBtns.backLink.label }
			: undefined,
		readlistsSlotHtml: renderReaderReadlistsSlot({ readlistPicker: actionBtns.readlistPicker, oob: false }),
		shareHtml: renderReaderShare({ actionBtns, placement: "toolbar" }),
		downloadsHtml: downloadsAt("toolbar"),
		bookPanel: actionBtns.bookPanel,
		menu:
			actionBtns.menu === undefined
				? undefined
				: {
						listen: actionBtns.menu.listen,
						textSizeHtml: actionBtns.menu.textSizeHtml,
						shareHtml: renderReaderShare({ actionBtns, placement: "menu" }),
						downloadsHtml: downloadsAt("menu"),
						deleteItemsHtml: actionBtns.menu.deleteItemsHtml,
					},
		markRead: markReadFields(actionBtns.markReadActions?.find((action) => action.position === "top")),
	});
}

function toolbar(actionBtns: ActionButtons): string {
	return `<div class="article-body__toolbar">${topBar(actionBtns)}</div>`;
}

export const WebReader: RenderReaderActions = ({ actionBtns }) => ({
	top: HtmlPage(toolbar(actionBtns)),
	bodyClass: `page-reader ${DISTRACTION_FREE_BODY_CLASS}`,
});

export const ChromelessReader: RenderReaderActions = ({ actionBtns }) => ({
	top: HtmlPage(toolbar(actionBtns)),
	bodyClass: "page-reader page-reader--chromeless",
});
