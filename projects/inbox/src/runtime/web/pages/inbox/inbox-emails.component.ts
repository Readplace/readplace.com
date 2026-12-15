import { INBOX_PATH } from "@packages/domain/inbox";
import { readerTranslator } from "@packages/translations/reader-locale";
import { inbox } from "@packages/translations/inbox";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, renderIllustration } from "@packages/web-shell";
import type { PageBody } from "@packages/web-shell";
import { INBOX_EMAILS_STYLES } from "./inbox-emails.styles";
import { INBOX_COPYABLE_ADDRESS_STYLES } from "./inbox-copyable-address.styles";
import { renderCopyableAddress } from "./inbox-copyable-address.component";
import { toInboxAddressAriaLabels } from "./inbox.viewmodel";
import type {
	InboxEmailsEmptyViewModel,
	InboxEmailsPaginationLink,
	InboxEmailsViewModel,
	InboxEmptyAddressViewModel,
} from "./inbox-emails.viewmodel";
import { renderNewsletterLinksLine } from "../newsletter-links/newsletter-links-line.component";
import { NEWSLETTER_LINKS_STYLES } from "../newsletter-links/newsletter-links.styles";
import type { NewsletterLinksLine } from "@packages/domain/article";

const { t } = readerTranslator(inbox);

const INBOX_EMAILS_TEMPLATE = readFileSync(
	join(__dirname, "inbox-emails.template.html"),
	"utf-8",
);

const INBOX_SCRIPT = `<script src="/client-dist/clipboard-copy.client.js" defer></script>`;

function emptyIllustrationHtml() {
	return renderIllustration("book-lightbulb");
}

const PAGINATION_DIRECTION_CLASS: Record<InboxEmailsPaginationLink["key"], string> = {
	newer: "inbox-emails__pagination-link--newer",
	older: "inbox-emails__pagination-link--older",
};

interface InboxEmptyAddressDisplayModel extends InboxEmptyAddressViewModel {
	copyableHtml: string;
}

interface InboxEmptyDisplayModel extends Omit<InboxEmailsEmptyViewModel, "addresses"> {
	addresses: InboxEmptyAddressDisplayModel[];
	illustrationHtml: string;
}

interface InboxEmailsPaginationDisplayLink extends InboxEmailsPaginationLink {
	directionClass: string;
}

interface InboxEmailsDisplayModel extends Omit<InboxEmailsViewModel, "empty" | "paginationLinks"> {
	empty: InboxEmptyDisplayModel | undefined;
	paginationLinks: InboxEmailsPaginationDisplayLink[];
}

function toDisplayModel(vm: InboxEmailsViewModel): InboxEmailsDisplayModel {
	return {
		...vm,
		empty:
			vm.empty === undefined
				? undefined
				: {
						...vm.empty,
						illustrationHtml: emptyIllustrationHtml(),
						addresses: vm.empty.addresses.map((entry) => ({
							...entry,
							copyableHtml: renderCopyableAddress({
								address: entry.address,
								...toInboxAddressAriaLabels(entry.name),
							}),
						})),
					},
		paginationLinks: vm.paginationLinks.map((link) => ({
			...link,
			directionClass: PAGINATION_DIRECTION_CLASS[link.key],
		})),
	};
}

export function InboxEmailsPage(
	vm: InboxEmailsViewModel,
	newsletterLinksLine: NewsletterLinksLine,
): PageBody {
	return {
		seo: {
			title: t("inboxEmails.seo.title"),
			description: t("inboxEmails.seo.description"),
			canonicalUrl: INBOX_PATH,
			// Personal data: never index a user's received mail.
			robots: "noindex, nofollow",
		},
		styles: `${INBOX_EMAILS_STYLES}\n${INBOX_COPYABLE_ADDRESS_STYLES}\n${NEWSLETTER_LINKS_STYLES}`,
		bodyClass: "page-inbox",
		content: {
			html: render(INBOX_EMAILS_TEMPLATE, {
				...toDisplayModel(vm),
				newsletterLinksLineHtml: renderNewsletterLinksLine(newsletterLinksLine),
			}),
		},
		scripts: INBOX_SCRIPT,
	};
}
