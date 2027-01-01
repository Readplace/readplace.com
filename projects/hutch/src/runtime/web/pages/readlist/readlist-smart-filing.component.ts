import { readFileSync } from "node:fs";
import { join } from "node:path";
import { READLIST_PURPOSE_MAX_LENGTH, type ReadlistSlug, type UnreadCheckView } from "@packages/domain/readlist";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import { type AppSurface, render, surfaceFields, withInternalTracking, withSurface } from "@packages/web-shell";

import { type UpgradeOffer, type UpgradeStanding, renderedLockFor } from "../../shared/upgrade-offer/upgrade-offer";
import { GMAIL_PATH } from "../integrations/gmail.url";
import { renderReadlistSmartUnread } from "./readlist-smart-unread.component";
import { READLIST_SMART_SECTION_ID, readlistPreferencesPath } from "./readlist.url";

const TEMPLATE = readFileSync(join(__dirname, "readlist-smart-filing.template.html"), "utf-8");

const NEWSLETTERS_PATH = "/inbox";

export type ReadlistSmartView = "regular" | "draft" | "smart";

export function readlistSmartRulePath(slug: ReadlistSlug): string {
	return `${readlistPreferencesPath(slug)}/smart`;
}

export function readlistSmartOffPath(slug: ReadlistSlug): string {
	return `${readlistPreferencesPath(slug)}/smart/off`;
}

export function readlistSmartOnPath(slug: ReadlistSlug): string {
	return `${readlistPreferencesPath(slug)}/smart/on`;
}

export function readlistSmartViewOf(input: {
	smart: boolean;
	standing: UpgradeStanding;
	toggle: { submitted: boolean; ticked: boolean };
}): ReadlistSmartView {
	if (input.smart) return "smart";
	const previewed = input.toggle.submitted && input.toggle.ticked;
	return previewed && input.standing === "open" ? "draft" : "regular";
}

function toggleWriteOf(vm: { slug: ReadlistSlug; view: ReadlistSmartView; restorable: boolean; surface: AppSurface }): string | undefined {
	if (vm.view === "smart") {
		return withSurface(withInternalTracking(readlistSmartOffPath(vm.slug), { source: "queue-preferences", content: "smart-off" }), vm.surface);
	}
	if (vm.view === "regular" && vm.restorable) {
		return withSurface(withInternalTracking(readlistSmartOnPath(vm.slug), { source: "queue-preferences", content: "smart-on" }), vm.surface);
	}
	return undefined;
}

const { t } = readerTranslator(hutchReadlist);

const CONVERT_LOCKS: Record<UpgradeStanding, (offer: UpgradeOffer | undefined) => readonly string[]> = {
	open: () => [],
	"needs-upgrade": (offer) =>
		renderedLockFor({
			offer,
			gated: true,
			key: "make-smart-readlist",
			label: t("readlistSmart.convert.submit"),
			controlClass: "btn btn--primary btn--m",
			source: "queue-preferences",
		}),
	withheld: () => [],
};

const PAUSED_BODIES: Record<UpgradeStanding, string> = {
	open: t("readlistSmart.paused.body"),
	"needs-upgrade": t("readlistSmart.paused.body"),
	withheld: t("readlistSmart.paused.notIncludedBody"),
};

export function renderReadlistSmartFiling(vm: {
	slug: ReadlistSlug;
	view: ReadlistSmartView;
	restorable: boolean;
	standing: UpgradeStanding;
	offer: UpgradeOffer | undefined;
	error: string | undefined;
	unreadCheck: UnreadCheckView | undefined;
	surface: AppSurface;
}): string {
	const smart = vm.view === "smart";
	const paused = smart && vm.standing !== "open";
	const toggleWrite = toggleWriteOf(vm);
	return render(TEMPLATE, {
		sectionId: READLIST_SMART_SECTION_ID,
		view: vm.view,
		toggle: smart || vm.standing === "open",
		ticked: smart || vm.view === "draft",
		rule: smart,
		draft: vm.view === "draft",
		paused,
		pausedBody: PAUSED_BODIES[vm.standing],
		unreadHtml:
			paused || vm.unreadCheck === undefined
				? ""
				: renderReadlistSmartUnread({ slug: vm.slug, view: vm.unreadCheck, surface: vm.surface }),
		convertLocks: smart ? [] : CONVERT_LOCKS[vm.standing](vm.offer),
		error: vm.error,
		maxLength: READLIST_PURPOSE_MAX_LENGTH,
		toggleWrites: toggleWrite !== undefined,
		toggleMethod: toggleWrite === undefined ? "get" : "post",
		toggleAction: toggleWrite ?? readlistPreferencesPath(vm.slug),
		surfaceFields: surfaceFields(vm.surface),
		ruleAction: withSurface(readlistSmartRulePath(vm.slug), vm.surface),
		newslettersHref: withSurface(NEWSLETTERS_PATH, vm.surface),
		gmailHref: withSurface(GMAIL_PATH, vm.surface),
	});
}
