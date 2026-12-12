import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { inbox } from "@packages/translations/inbox";

const { t, tPlural } = translator(inbox, DEFAULT_LOCALE);

/** "12 links" / "1 link" / "200+ links" (truncated). `undefined` when there are
 * no links, so the inbox list row omits the count entirely. */
export function buildLinkCountLabel(input: { count: number; truncated: boolean }): string | undefined {
	if (input.count === 0) return undefined;
	// "N+" already implies more than N, so the truncated form is always plural.
	if (input.truncated) return t("inboxEmails.linkCount.truncated", { count: input.count });
	return tPlural("inboxEmails.linkCount.exact", { count: input.count });
}
