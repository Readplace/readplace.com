import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GMAIL_HISTORY_IMPORT_WINDOW_DAYS } from "@packages/domain/gmail";
import { render } from "@packages/web-shell";
import { GMAIL_NEWSLETTER_NOTICE_INTERVAL_DAYS, GMAIL_NEWSLETTER_NOTICE_MAX_NEWSLETTERS } from "../../domain/gmail/gmail-newsletter-notice-cadence";
import { EMAIL_COLORS } from "../email-colors";
import { emailReplyInvitation } from "../email-copy";
import Handlebars from "handlebars";
import { renderEmailCard } from "../email-card";
import type { SupportedLocale } from "@packages/translations/locale";
import { readerTranslator, withReaderLocale } from "@packages/translations/reader-locale";
import { hutchEmails } from "@packages/translations/hutch-emails";

const { t, tPlural } = readerTranslator(hutchEmails);

const TEMPLATE = readFileSync(join(__dirname, "gmail-newsletter-notice-email.template.html"), "utf-8");
const NAME_LINE_STYLE = `font-size:16px;font-weight:600;line-height:1.4;color:${EMAIL_COLORS.primaryText};text-decoration:underline;`;
const ADDRESS_LINE_STYLE = `font-size:14px;line-height:1.6;color:${EMAIL_COLORS.mutedForeground};text-decoration:none;`;

export interface GmailNewsletterNoticeItem {
	newsletterName: string | undefined;
	senderEmail: string;
	choiceUrl: string;
}

function singleCopy(newsletter: GmailNewsletterNoticeItem) {
	const label = newsletter.newsletterName ?? newsletter.senderEmail;
	return {
		subject: t("gmailNewsletterNoticeEmail.single.subject", { label }),
		opening: {
			before: newsletter.newsletterName === undefined ? t("gmailNewsletterNoticeEmail.single.opening.beforeUnnamed") : t("gmailNewsletterNoticeEmail.single.opening.beforeNamed", { name: newsletter.newsletterName }),
			address: newsletter.senderEmail,
			after: t("gmailNewsletterNoticeEmail.single.opening.after"),
		},
		paragraph: t("gmailNewsletterNoticeEmail.single.paragraph", { days: GMAIL_HISTORY_IMPORT_WINDOW_DAYS }),
		footer: t("gmailNewsletterNoticeEmail.single.footer", { label }),
	};
}

function groupCopy(count: number) {
	return {
		subject: t("gmailNewsletterNoticeEmail.group.subject", { count }),
		introLine: t("gmailNewsletterNoticeEmail.group.introLine", { count }),
		paragraph: t("gmailNewsletterNoticeEmail.group.paragraph", { days: GMAIL_HISTORY_IMPORT_WINDOW_DAYS }),
		footer: t("gmailNewsletterNoticeEmail.group.footer"),
	};
}

function waitingCopy(waiting: number): { text: string }[] {
	if (waiting === 0) return [];
	if (waiting > GMAIL_NEWSLETTER_NOTICE_MAX_NEWSLETTERS) return [{ text: t("gmailNewsletterNoticeEmail.waitingOverMax", { count: waiting, max: GMAIL_NEWSLETTER_NOTICE_MAX_NEWSLETTERS, days: GMAIL_NEWSLETTER_NOTICE_INTERVAL_DAYS }) }];
	return [{ text: tPlural("gmailNewsletterNoticeEmail.waiting", { count: waiting, days: GMAIL_NEWSLETTER_NOTICE_INTERVAL_DAYS }) }];
}

type GmailNewsletterNoticeInput = { founderAvatarUrl: string; newsletters: readonly GmailNewsletterNoticeItem[]; gmailUrl: string; waiting: number };

type GmailNewsletterNotice = { subject: string; to: (mediaType: "text/html" | "text/plain") => string };

export function GmailNewsletterNoticeEmail(input: GmailNewsletterNoticeInput & { locale: SupportedLocale }): GmailNewsletterNotice {
	const notice = withReaderLocale(input.locale, () => composeGmailNewsletterNoticeEmail(input));
	return {
		subject: notice.subject,
		to: (mediaType) => withReaderLocale(input.locale, () => notice.to(mediaType)),
	};
}

function composeGmailNewsletterNoticeEmail(input: GmailNewsletterNoticeInput): GmailNewsletterNotice {
	assert(input.newsletters.length > 0, "A Gmail newsletter notice lists at least one newsletter");
	assert(input.newsletters.length > 1 || input.waiting === 0, "A single-newsletter Gmail notice never leaves newsletters waiting");
	const [first] = input.newsletters;
	const shared = { founderAvatarUrl: input.founderAvatarUrl, ctaLabel: t("gmailNewsletterNoticeEmail.cta"), replyLine: emailReplyInvitation(), signoff: t("emailCopy.founderSignoff"), colors: EMAIL_COLORS };
	if (input.newsletters.length === 1) {
		const copy = singleCopy(first);
		return {
			subject: copy.subject,
			to(mediaType: "text/html" | "text/plain"): string {
				if (mediaType === "text/html") return renderEmailCard({ titleHtml: Handlebars.Utils.escapeExpression(copy.subject), body: render(TEMPLATE, { ...shared, subject: copy.subject, openings: [copy.opening], lists: [], paragraph: copy.paragraph, ctaUrl: first.choiceUrl, footer: copy.footer }) });
				return [`${copy.opening.before}${copy.opening.address}${copy.opening.after}`, copy.paragraph, t("gmailNewsletterNoticeEmail.ctaPlain", { ctaUrl: first.choiceUrl }), shared.replyLine, shared.signoff, copy.footer].join("\n\n");
			},
		};
	}
	const copy = groupCopy(input.newsletters.length);
	const notes = waitingCopy(input.waiting);
	const items = input.newsletters.map((newsletter) => ({
		url: newsletter.choiceUrl,
		lines: newsletter.newsletterName === undefined
			? [{ text: newsletter.senderEmail, style: NAME_LINE_STYLE }]
			: [{ text: newsletter.newsletterName, style: NAME_LINE_STYLE }, { text: newsletter.senderEmail, style: ADDRESS_LINE_STYLE }],
		plain: newsletter.newsletterName === undefined
			? `${newsletter.senderEmail}: ${newsletter.choiceUrl}`
			: `${newsletter.newsletterName} (${newsletter.senderEmail}): ${newsletter.choiceUrl}`,
	}));
	return {
		subject: copy.subject,
		to(mediaType: "text/html" | "text/plain"): string {
			if (mediaType === "text/html") return renderEmailCard({ titleHtml: Handlebars.Utils.escapeExpression(copy.subject), body: render(TEMPLATE, { ...shared, subject: copy.subject, openings: [], lists: [{ introLine: copy.introLine, items, notes }], paragraph: copy.paragraph, ctaUrl: input.gmailUrl, footer: copy.footer }) });
			return [
				copy.introLine,
				...items.map((item) => item.plain),
				...notes.map((note) => note.text),
				copy.paragraph,
				t("gmailNewsletterNoticeEmail.ctaPlain", { ctaUrl: input.gmailUrl }),
				shared.replyLine,
				shared.signoff,
				copy.footer,
			].join("\n\n");
		},
	};
}
