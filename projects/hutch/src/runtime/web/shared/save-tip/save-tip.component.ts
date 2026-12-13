import type { Request } from "express";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchIntegrations } from "@packages/translations/hutch-integrations";
import { type ClickSurface, render, renderConfirmPopover, renderIllustration, withClickSurface, withInternalTracking } from "@packages/web-shell";
import {
	buildExtensionInstallUrl,
	advertisedPlatformOf,
	detectPlatform,
	isExtensionInstalled,
	type PitchablePlatform,
} from "../../onboarding/extension-install";
import { isNativeSurface } from "../../onboarding/native-client";
import { fullPageCapturePhrase } from "../client-surface-phrases";
import { type SaveTipState, saveTipState } from "./save-tip";
import {
	SAVE_TIP_ELEMENTS,
	SAVE_TIP_EVENT_PATH,
	SAVE_TIP_UTM_SOURCE,
	type SaveTipElement,
} from "./save-tip-tracking";

const { t } = readerTranslator(hutchIntegrations);

export const SAVE_TIP_PANEL_ID = "save-tip";
export const SAVE_TIP_SCRIPT = `<script src="/client-dist/save-tip.client.js" defer></script>`;

/** What the visitor is about to hand Readplace: one article's URL, or a page
 * whose outbound links are all about to be fetched the same way. */
export type SaveTipKind = "article" | "import";

/** How the panel meets the decision it describes: `advisory` opens beside a URL
 * box the reader has just focused and holds nothing back, while `gating` stands
 * in front of a link whose navigation waits on the proceed control. */
export type SaveTipMode = "advisory" | "gating";

/** Only a link can be gated, and the only gated link is the reader view's save
 * call to action — an import has no navigation to hold back. */
export type SaveTipSpec =
	| { kind: SaveTipKind; mode: "advisory" }
	| { kind: "article"; mode: "gating"; clickSurface: ClickSurface };

/** The content-capture client this visitor already has, which decides whether
 * the panel pitches an install or tells them to use what they have. */
type SaveTipClient = "extension" | "app" | "none";

interface SaveTipCopy {
	title: string;
	body: (req: Request, client: SaveTipClient) => string;
}

function saveWayByPlatform() {
	return {
		chrome: t("saveTip.article.body.chrome"),
		firefox: t("saveTip.article.body.firefox"),
		iphone: t("saveTip.article.body.iphone"),
		android: t("saveTip.article.body.android"),
	} satisfies Record<Exclude<PitchablePlatform, "other">, string>;
}

const SAVE_WAY_BY_CLIENT = {
	extension: (_req: Request) => saveWayByPlatform().chrome,
	app: (_req: Request) => t("saveTip.article.body.shareSheet"),
	none: (req: Request) => {
		const platform = advertisedPlatformOf(req);
		return platform === undefined ? t("saveTip.article.body.otherPlatform") : saveWayByPlatform()[platform];
	},
} satisfies Record<SaveTipClient, (req: Request) => string>;

function importAdvice() {
	return {
		extension: t("saveTip.import.advice.extension"),
		app: t("saveTip.import.advice.app"),
		none: t("saveTip.import.advice.none", { clients: fullPageCapturePhrase() }),
	} satisfies Record<SaveTipClient, string>;
}

function saveTipCopy() {
	return {
		article: {
			title: t("saveTip.article.title"),
			body: (req, client) => SAVE_WAY_BY_CLIENT[client](req),
		},
		import: {
			title: t("saveTip.import.title"),
			body: (_req, client) => `${t("saveTip.import.blocked")} ${importAdvice()[client]}`,
		},
	} satisfies Record<SaveTipKind, SaveTipCopy>;
}

function beaconUrl(element: SaveTipElement): string {
	return withInternalTracking(SAVE_TIP_EVENT_PATH, {
		source: SAVE_TIP_UTM_SOURCE,
		content: element,
	});
}

const OPEN_BEACON_URL = beaconUrl(SAVE_TIP_ELEMENTS.opened);
const CONTINUE_BEACON_URL = beaconUrl(SAVE_TIP_ELEMENTS.continued);

/** The advisory control needs no script of its own: a popover target hides the
 * panel and hands focus back to the box the reader was already typing into. */
function continueControl() {
	return {
		advisory: `<button class="btn {{tierClass}}" type="button" popovertarget="${SAVE_TIP_PANEL_ID}" popovertargetaction="hide" data-beacon-url="{{continueBeaconUrl}}" data-test-action="save-tip-continue" autofocus>${t("saveTip.continue")}</button>`,
		gating: `<button class="btn {{tierClass}}" type="button" data-save-tip-proceed data-test-action="save-tip-proceed" autofocus>${t("saveTip.proceedAnyway")}</button>`,
	} satisfies Record<SaveTipMode, string>;
}

function installControl() {
	return `<a class="btn btn--primary" href="{{installUrl}}" data-test-action="save-tip-install">${t("saveTip.explore")}</a>`;
}

const SAVE_TIP_ACTIONS_TEMPLATE = `<div class="confirm-popover__actions confirm-popover__buttons" data-test-save-tip-variant="{{client}}" data-test-save-tip-mode="{{mode}}">
	{{#each controls}}{{{this}}}{{/each}}
</div>`;

function resolveSaveTipClient(req: Request): SaveTipClient {
	if (isNativeSurface(req)) return "app";
	if (isExtensionInstalled(req)) return "extension";
	return "none";
}

const INSTALL_URL_BY_CLIENT = {
	extension: () => undefined,
	app: () => undefined,
	none: (req: Request) =>
		withInternalTracking(buildExtensionInstallUrl(detectPlatform(req)), {
			source: SAVE_TIP_UTM_SOURCE,
			content: SAVE_TIP_ELEMENTS.install,
		}),
} satisfies Record<SaveTipClient, (req: Request) => string | undefined>;

export interface SaveTip {
	/** Rendered on the control the panel answers for, so the client script can
	 * tell a visitor still owed the warning from one who has had it this session. */
	state: SaveTipState;
	html: string;
}

export function buildSaveTip(req: Request, spec: SaveTipSpec): SaveTip {
	return { state: saveTipState(req), html: renderSaveTip(req, spec) };
}

function renderSaveTip(req: Request, spec: SaveTipSpec): string {
	const client = resolveSaveTipClient(req);
	const copy = saveTipCopy()[spec.kind];
	const surface = spec.mode === "gating" ? spec.clickSurface : undefined;
	const installUrl = INSTALL_URL_BY_CLIENT[client](req);
	const controls = [
		render(continueControl()[spec.mode], {
			tierClass: installUrl === undefined ? "btn--primary" : "btn--neutral",
			continueBeaconUrl: CONTINUE_BEACON_URL,
		}),
		...(installUrl === undefined ? [] : [render(installControl(), { installUrl: withClickSurface(installUrl, surface) })]),
	];
	return renderConfirmPopover({
		id: SAVE_TIP_PANEL_ID,
		key: "save-tip",
		subject: spec.kind,
		title: copy.title,
		body: copy.body(req, client),
		illustrationHtml: renderIllustration("book-lightbulb"),
		openBeaconUrl: withClickSurface(OPEN_BEACON_URL, surface),
		actionsHtml: render(SAVE_TIP_ACTIONS_TEMPLATE, {
			client,
			mode: spec.mode,
			controls,
		}),
	});
}
