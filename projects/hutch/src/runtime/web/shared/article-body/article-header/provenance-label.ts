import type { EmailDelivery, SaveProvenance } from "@packages/domain/article";
import { emailIssueReceivedAt, inboxEmailPath } from "@packages/domain/inbox";
import { SUPPORTED_CLIENTS } from "@packages/supported-clients";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchReader } from "@packages/translations/hutch-reader";
import { iconSvg } from "@packages/ui-icons";
import { findRosterAssistant } from "../../assistant-roster";
import { CLIENT_ICON_SVG } from "../../client-icons";

const { t } = readerTranslator(hutchReader);

export type ReaderProvenance = SaveProvenance | { kind: "newsletter"; name: string; senderEmail: string; subject?: string; delivery?: EmailDelivery };

export interface SourceEmail {
	href: string;
	subject?: string;
	from?: { name?: string; address: string };
	arrival: { channel: "gmail" } | { channel: "inbox"; address: string };
	receivedAt: string;
}

export interface ProvenanceLabel {
	label: string;
	iconSvg?: string;
	sender?: { name: string; address: string };
	sourceEmail?: SourceEmail;
}

export function provenanceTitle(label: ProvenanceLabel): string {
	if (label.sourceEmail !== undefined) return label.label;
	return label.sender?.address ?? label.label;
}

/** Absent rather than a raw slug: the name is a stored value, so a client that
 * has since left the registry has no display name to stand behind and the
 * reader says nothing instead of leaking the wire value. */
function labelForClient(clientName: string): ProvenanceLabel | undefined {
	const client = SUPPORTED_CLIENTS.find((candidate) => candidate.name === clientName);
	if (!client) return undefined;
	return { label: t("articleBody.provenance.via", { name: client.displayName }), iconSvg: CLIENT_ICON_SVG[client.name] };
}

/** The registered name is supplied by the client itself, so it is matched against
 * the roster and never rendered — an assistant we don't recognise gets the
 * generic label. */
function labelForAssistant(registeredName: string): ProvenanceLabel {
	const assistant = findRosterAssistant(registeredName);
	if (!assistant) return { label: t("articleBody.provenance.connectedApp") };
	return { label: t("articleBody.provenance.via", { name: assistant.displayName }), iconSvg: CLIENT_ICON_SVG[assistant.name] };
}

interface EmailSave {
	name?: string;
	address: string;
	subject: string | undefined;
	delivery: EmailDelivery | undefined;
}

function arrivalOf(delivery: EmailDelivery): SourceEmail["arrival"] {
	return delivery.channel === "gmail" ? { channel: "gmail" } : { channel: "inbox", address: delivery.inboxAddress };
}

function emailLabel(email: EmailSave): Pick<ProvenanceLabel, "label" | "iconSvg" | "sourceEmail"> {
	const { name, address, delivery } = email;
	const envelope = iconSvg("envelope");
	if (delivery === undefined) {
		const shownName = name ?? address;
		return {
			label: shownName === "" ? t("articleBody.provenance.email") : t("articleBody.provenance.via", { name: shownName }),
			iconSvg: envelope,
		};
	}
	const subject = email.subject?.trim();
	const named = name === undefined ? {} : { name };
	return {
		label: subject ? t("articleBody.provenance.fromEmail", { subject }) : t("articleBody.provenance.fromUnnamedEmail"),
		iconSvg: envelope,
		sourceEmail: {
			href: inboxEmailPath(delivery.receivedAtMessageId),
			...(subject ? { subject } : {}),
			...(address === "" ? {} : { from: { ...named, address } }),
			arrival: arrivalOf(delivery),
			receivedAt: emailIssueReceivedAt(delivery.receivedAtMessageId),
		},
	};
}

export function provenanceLabel(provenance: ReaderProvenance): ProvenanceLabel | undefined {
	switch (provenance.kind) {
		case "web":
			return { label: t("articleBody.provenance.web") };
		case "import":
			return { label: t("articleBody.provenance.import") };
		case "upload":
			return { label: t("articleBody.provenance.upload") };
		case "hn-suggestion":
			return { label: t("articleBody.provenance.hnSuggestion") };
		case "founder-seed":
			return { label: t("articleBody.provenance.founderSeed") };
		case "client":
			return labelForClient(provenance.clientName);
		case "email":
			return emailLabel({ address: provenance.senderEmail.trim(), subject: provenance.subject, delivery: provenance.delivery });
		case "newsletter":
			return {
				...emailLabel({
					name: provenance.name,
					address: provenance.senderEmail.trim(),
					subject: provenance.subject,
					delivery: provenance.delivery,
				}),
				sender: { name: provenance.name, address: provenance.senderEmail },
			};
		default:
			return labelForAssistant(provenance.registeredName);
	}
}
