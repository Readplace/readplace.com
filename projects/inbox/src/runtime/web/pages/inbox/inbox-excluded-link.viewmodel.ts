import { readerTranslator } from "@packages/translations/reader-locale";
import { inbox } from "@packages/translations/inbox";
import { withInternalTracking } from "@packages/web-shell";
import { decodeTrackerDestination } from "../../../domain/inbox/decode-tracker-destination";
import { validateSaveableInboxLink } from "../../../domain/inbox/saveable-inbox-link";
import type { EmailLinkSkipReason, InboxEmailLinkEntry } from "@packages/domain/inbox";
import type { InboxCardSaveAction } from "./inbox-link-card.viewmodel";
import { buildInboxLinkSaveUrl } from "./inbox-link-save-url";

const { t } = readerTranslator(inbox);

function skipReasonLabels(): Record<EmailLinkSkipReason, string> {
	return {
		"list-unsubscribe": t("excludedLink.reason.listUnsubscribe"),
		"action-link-pattern": t("excludedLink.reason.actionLink"),
		"llm-noise": t("excludedLink.reason.notAnArticle"),
		"llm-ad": t("excludedLink.reason.ad"),
		"llm-menu": t("excludedLink.reason.menu"),
		"llm-subscription": t("excludedLink.reason.subscription"),
		"social-host": t("excludedLink.reason.socialHost"),
		"repeated-link": t("excludedLink.reason.repeatedLink"),
		"paid-plan": t("excludedLink.reason.paidPlan"),
	};
}

function genericExcludedLabel() {
	return t("excludedLink.reason.notAnArticle");
}

function reasonLabelFor(link: InboxEmailLinkEntry): string {
	return link.skipReason === undefined ? genericExcludedLabel() : skipReasonLabels()[link.skipReason];
}

export interface ExcludedLinkViewModel {
	ordinal: string;
	url: string;
	reasonLabel: string;
	domId: string;
	actions: InboxCardSaveAction[];
}

export function toInboxExcludedLinkUrl(link: InboxEmailLinkEntry): string {
	return decodeTrackerDestination(link.url) ?? link.url;
}

export function toInboxExcludedLinkViewModel(input: {
	link: InboxEmailLinkEntry;
	emailId: string;
	savedDestinations: ReadonlyMap<string, string>;
	paidFeaturesLocked: boolean;
}): ExcludedLinkViewModel {
	const { link, emailId } = input;
	const url = input.savedDestinations.get(link.url) ?? toInboxExcludedLinkUrl(link);
	const domId = `inbox-skipped-${link.ordinal}`;
	const actions: InboxCardSaveAction[] = [];
	if (!input.paidFeaturesLocked && validateSaveableInboxLink(link.url).status === "SUCCESS") {
		actions.push({
			key: "save",
			label: t("excludedLink.save.label"),
			ariaLabel: t("excludedLink.save.ariaLabel", { url }),
			saveState: "unsaved",
			iconName: undefined,
			buttonId: `${domId}-save`,
			href: withInternalTracking(buildInboxLinkSaveUrl({ emailId, ordinal: link.ordinal }), {
				source: "inbox-excluded-link",
				content: "save-link",
			}),
			method: "POST",
			inPlaceTargetId: domId,
		});
	}
	return {
		ordinal: link.ordinal,
		url,
		reasonLabel: reasonLabelFor(link),
		domId,
		actions,
	};
}
