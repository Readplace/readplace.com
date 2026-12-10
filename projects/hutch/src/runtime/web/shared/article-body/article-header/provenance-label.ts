import type { SaveProvenance } from "@packages/domain/article";
import { SUPPORTED_CLIENTS } from "@packages/supported-clients";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchReader } from "@packages/translations/hutch-reader";
import { iconSvg } from "@packages/ui-icons";
import { findRosterAssistant } from "../../assistant-roster";
import { CLIENT_ICON_SVG } from "../../client-icons";

const { t } = translator(hutchReader, DEFAULT_LOCALE);

export type ReaderProvenance = SaveProvenance | { kind: "newsletter"; name: string; senderEmail: string };

export interface ProvenanceLabel {
	label: string;
	iconSvg?: string;
	sender?: { name: string; address: string };
}

export function provenanceTitle(label: ProvenanceLabel): string {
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
		case "email": {
			const sender = provenance.senderEmail.trim();
			return { label: sender === "" ? t("articleBody.provenance.email") : t("articleBody.provenance.via", { name: sender }), iconSvg: iconSvg("envelope") };
		}
		case "newsletter":
			return { label: t("articleBody.provenance.via", { name: provenance.name }), iconSvg: iconSvg("envelope"), sender: { name: provenance.name, address: provenance.senderEmail } };
		default:
			return labelForAssistant(provenance.registeredName);
	}
}
