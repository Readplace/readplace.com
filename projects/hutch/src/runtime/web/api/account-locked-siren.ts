import { VERIFICATION_CONTACT_EMAIL } from "@packages/web-shell";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchApi } from "@packages/translations/hutch-api";
import { type SirenEntity, sirenMessages, sirenWarning } from "./siren";

const { t } = translator(hutchApi, DEFAULT_LOCALE);

/**
 * The refusal a locked account receives. The
 * server authors a single warning message; the client renders it generically
 * (the refusal carries no feature-specific code and no action). The HTML body
 * names the address to email — restoring access is something the user reads and
 * acts on, not a transition the client invokes.
 */
export function accountLockedSirenError(): SirenEntity {
	return sirenMessages([
		sirenWarning(
			`${t("accountLocked.lead")}<a href="mailto:${VERIFICATION_CONTACT_EMAIL}">${VERIFICATION_CONTACT_EMAIL}</a>${t("accountLocked.tail")}`,
		),
	]);
}
