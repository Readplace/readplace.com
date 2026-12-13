import { type UpgradeOffer, renderedLockFor } from "../../shared/upgrade-offer/upgrade-offer";
import { GMAIL_CONNECT_PATH } from "./gmail-connect.url";
import { GMAIL_NOT_INCLUDED_MESSAGE, GMAIL_UPGRADE_MESSAGE } from "./gmail-connection-access";
import { type FormField, type GmailFormAction, trackGmail } from "./gmail-form-fields";

export interface GmailConnectionPrompt {
	message: string;
	actions: GmailFormAction[];
	locks: readonly string[];
}

interface GmailConnectionPromptInput {
	canConnectGmail: boolean;
	message: string;
	content: string;
	label: string;
	variant: GmailFormAction["variant"];
	fields: FormField[];
}

interface GmailConnectionLock {
	offer: UpgradeOffer | undefined;
	controlClass: string;
}

export function gmailConnectionPrompt(input: GmailConnectionPromptInput & { lock: GmailConnectionLock }): GmailConnectionPrompt {
	return buildLockableGmailConnectionPrompt({ ...input, track: ({ href, content }) => trackGmail(href, content) });
}

export function buildLockableGmailConnectionPrompt(
	input: GmailConnectionPromptInput & { lock: GmailConnectionLock; track: (link: { href: string; content: string }) => string },
): GmailConnectionPrompt {
	const prompt = buildGmailConnectionPrompt(input);
	const locks = renderedLockFor({
		offer: input.lock.offer,
		gated: !input.canConnectGmail,
		key: "connect-gmail",
		label: input.label,
		controlClass: input.lock.controlClass,
		source: "connectors",
	});
	return locks.length === 0 ? prompt : { message: GMAIL_UPGRADE_MESSAGE, actions: [], locks };
}

function buildGmailConnectionPrompt(
	input: GmailConnectionPromptInput & { track: (link: { href: string; content: string }) => string },
): GmailConnectionPrompt {
	if (input.canConnectGmail) {
		return {
			message: input.message,
			actions: [{
				key: input.content,
				method: "POST",
				action: input.track({ href: GMAIL_CONNECT_PATH, content: input.content }),
				label: input.label,
				variant: input.variant,
				fields: input.fields,
			}],
			locks: [],
		};
	}
	return { message: GMAIL_NOT_INCLUDED_MESSAGE, actions: [], locks: [] };
}
