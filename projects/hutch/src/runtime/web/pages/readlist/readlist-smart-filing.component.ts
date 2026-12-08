import { readFileSync } from "node:fs";
import { join } from "node:path";
import { READLIST_PURPOSE_MAX_LENGTH, type ReadlistSlug } from "@packages/domain/readlist";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import { render } from "@packages/web-shell";

import { type UpgradeOffer, type UpgradeStanding, renderedLockFor } from "../../shared/upgrade-offer/upgrade-offer";
import { GMAIL_PATH } from "../integrations/gmail.url";
import { READLIST_SMART_SECTION_ID, readlistPreferencesPath } from "./readlist.url";

const TEMPLATE = readFileSync(join(__dirname, "readlist-smart-filing.template.html"), "utf-8");

const NEWSLETTERS_PATH = "/inbox";

export type ReadlistSmartView = "regular" | "draft" | "smart" | "confirm-off";

export function readlistSmartRulePath(slug: ReadlistSlug): string {
	return `${readlistPreferencesPath(slug)}/smart`;
}

export function readlistSmartOffPath(slug: ReadlistSlug): string {
	return `${readlistPreferencesPath(slug)}/smart/off`;
}

const TOGGLED_VIEWS: Record<"smart" | "regular", Record<"ticked" | "unticked", ReadlistSmartView>> = {
	smart: { ticked: "smart", unticked: "confirm-off" },
	regular: { ticked: "draft", unticked: "regular" },
};

export function readlistSmartViewOf(input: {
	smart: boolean;
	standing: UpgradeStanding;
	toggle: { submitted: boolean; ticked: boolean };
}): ReadlistSmartView {
	const kind = input.smart ? "smart" : "regular";
	if (!input.toggle.submitted) return kind;
	if (!input.smart && input.standing !== "open") return "regular";
	return TOGGLED_VIEWS[kind][input.toggle.ticked ? "ticked" : "unticked"];
}

const { t } = translator(hutchReadlist, DEFAULT_LOCALE);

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

export function renderReadlistSmartFiling(vm: {
	slug: ReadlistSlug;
	view: ReadlistSmartView;
	standing: UpgradeStanding;
	offer: UpgradeOffer | undefined;
	error: string | undefined;
}): string {
	const smart = vm.view === "smart" || vm.view === "confirm-off";
	const toggle = smart || vm.standing === "open";
	return render(TEMPLATE, {
		sectionId: READLIST_SMART_SECTION_ID,
		view: vm.view,
		toggle,
		ticked: vm.view === "smart" || vm.view === "draft",
		rule: vm.view === "smart",
		draft: vm.view === "draft",
		confirmOff: vm.view === "confirm-off",
		paused: vm.view === "smart" && vm.standing !== "open",
		convertLocks: smart ? [] : CONVERT_LOCKS[vm.standing](vm.offer),
		error: vm.error,
		maxLength: READLIST_PURPOSE_MAX_LENGTH,
		toggleAction: readlistPreferencesPath(vm.slug),
		ruleAction: readlistSmartRulePath(vm.slug),
		turnOffAction: readlistSmartOffPath(vm.slug),
		newslettersHref: NEWSLETTERS_PATH,
		gmailHref: GMAIL_PATH,
	});
}
