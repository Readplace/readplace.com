import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReadlistSlug } from "@packages/domain/readlist";
import { type QueueDigestKind, emailTrackedUrl } from "@packages/web-analytics";
import { formatLocalInstant, render } from "@packages/web-shell";
import type { QueueDigestEmailItem } from "../domain/engagement/digest-email.types";
import { QUEUE_DIGEST_MIN_SAVE_AGE_DAYS } from "../domain/email/queue-digest-cadence";
import { EMAIL_COLORS } from "./email-colors";
import { EMAIL_POSTAL_ADDRESS, EMAIL_REPLY_INVITATION } from "./email-copy";
import { KINDLE_GUIDE_PATH } from "./shared/epub/epub-download-guide";
import { ACCOUNT_PLANS_URL } from "./pages/account/account.url";
import { buildOwnerReaderPath } from "./pages/readlist/owner-reader-link";
import { READLIST_PATH } from "./pages/readlist/readlist.url";
import Handlebars from "handlebars";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchEmails } from "@packages/translations/hutch-emails";
import { renderEmailCard } from "./email-card";
import { RENEWAL_PRICES } from "./price-statement";

const { t: tEmails, tPlural: tEmailsPlural } = translator(hutchEmails, DEFAULT_LOCALE);

const TEMPLATE = readFileSync(
	join(__dirname, "queue-digest-email.template.html"),
	"utf-8",
);

export const QUEUE_DIGEST_EMAIL_SUBJECT = tEmails("queueDigestEmail.subject");
const CONTINUE_READING_LABEL = tEmails("queueDigestEmail.continueReading");
const STARTER_CONTINUE_LABEL = tEmails("queueDigestEmail.starterContinue");
export const KEEP_READPLACE_LABEL = tEmails("queueDigestEmail.keepReadplace");
export const UNSUBSCRIBE_LABEL = tEmails("queueDigestEmail.unsubscribe");
const KINDLE_GUIDE_LABEL = tEmails("queueDigestEmail.kindleGuide");
const FOOTER_REASON: Record<QueueDigestKind, string> = {
	regular: tEmails("queueDigestEmail.footerReason.regular", { days: QUEUE_DIGEST_MIN_SAVE_AGE_DAYS }),
	pay: tEmails("queueDigestEmail.footerReason.saves"),
	starter: tEmails("queueDigestEmail.footerReason.saves"),
};

const UTM_SOURCE: Record<QueueDigestKind, string> = {
	regular: "queue-digest",
	pay: "queue-digest",
	starter: "starter-email",
};
export const QUEUE_DIGEST_UNSUBSCRIBE_PATH = "/email/queue-digest/unsubscribe";
const TOKEN_QUERY = "t";
const KIND_QUERY = "kind";
const ONE_CLICK_UNSUBSCRIBE = "List-Unsubscribe=One-Click";

export function unsubscribeUrlFor(input: {
	token: string;
	appOrigin: string;
	kind: QueueDigestKind | "welcome-connector" | "trial-day3" | "trial-day7";
}): URL {
	const url = tokenUrl({ path: QUEUE_DIGEST_UNSUBSCRIBE_PATH, token: input.token, appOrigin: input.appOrigin });
	url.searchParams.set(KIND_QUERY, input.kind);
	return url;
}

export function listUnsubscribeHeaders(oneClickUnsubscribeUrl: URL): Record<string, string> {
	return {
		"List-Unsubscribe": `<${oneClickUnsubscribeUrl.toString()}>`,
		"List-Unsubscribe-Post": ONE_CLICK_UNSUBSCRIBE,
	};
}

export type { QueueDigestEmailItem } from "../domain/engagement/digest-email.types";

export interface QueueDigestLinks {
	appOrigin: string;
	sendId: string;
	unsubscribeToken: string;
}

type QueueDigestEmailParams = {
	items: QueueDigestEmailItem[];
	links: QueueDigestLinks;
} & (
	| { kind: "regular" }
	| { kind: "pay"; pay: { trialEndsAt: string } }
	| { kind: "starter"; starter: { readlist: ReadlistSlug; campaignId: string } }
);

type QueueDigestLinkContent =
	| "article"
	| "continue-reading"
	| "keep-readplace"
	| "kindle-guide"
	| "unsubscribe";

type ReadlistButtonContent = Extract<QueueDigestLinkContent, "continue-reading">;

interface QueueDigestEmailComponent {
	subject: string;
	headers: Record<string, string>;
	to: (mediaType: "text/html" | "text/plain") => string;
}

interface EmailButtonColors {
	fill: string;
	ink: string;
	edge: string;
}

const AMBER_BUTTON: EmailButtonColors = {
	fill: EMAIL_COLORS.primary,
	ink: EMAIL_COLORS.primaryForeground,
	edge: EMAIL_COLORS.primary,
};

const NEUTRAL_BUTTON: EmailButtonColors = {
	fill: EMAIL_COLORS.card,
	ink: EMAIL_COLORS.foreground,
	edge: EMAIL_COLORS.border,
};

interface ReadlistButton {
	content: ReadlistButtonContent;
	url: URL;
	label: string;
	plainKey: "queueDigestEmail.continueReadingPlain" | "queueDigestEmail.starterContinuePlain";
	colors: EmailButtonColors;
}

const NO_BUTTON_GAP = "0";

interface PayBlock {
	paragraphs: string[];
	keepUrl: string;
}

function trackedLink(input: {
	url: URL;
	kind: QueueDigestKind;
	content: QueueDigestLinkContent;
	sendId: string;
	campaignId: string;
}): string {
	return emailTrackedUrl({
		url: input.url,
		source: UTM_SOURCE[input.kind],
		campaign: input.campaignId,
		content: input.content,
		term: input.sendId,
	});
}

function tokenUrl(input: { path: string; token: string; appOrigin: string }): URL {
	const url = new URL(input.path, input.appOrigin);
	url.searchParams.set(TOKEN_QUERY, input.token);
	return url;
}

const INTRO_PARAGRAPH: Record<QueueDigestKind, (count: number) => string> = {
	regular: (count) => tEmailsPlural("queueDigestEmail.intro.regular", { count }),
	pay: (count) => tEmailsPlural("queueDigestEmail.intro.pay", { count }),
	starter: (count) => tEmailsPlural("queueDigestEmail.intro.starter", { count }),
};

function attachmentLine(count: number): string {
	return tEmailsPlural("queueDigestEmail.attachment", { count });
}

function readlistButtonsFor(input: { params: QueueDigestEmailParams; readlistUrl: URL }): ReadlistButton[] {
	const { params, readlistUrl } = input;
	switch (params.kind) {
		case "regular":
			return [{ content: "continue-reading", url: readlistUrl, label: CONTINUE_READING_LABEL, plainKey: "queueDigestEmail.continueReadingPlain", colors: AMBER_BUTTON }];
		case "pay":
			return [{ content: "continue-reading", url: readlistUrl, label: CONTINUE_READING_LABEL, plainKey: "queueDigestEmail.continueReadingPlain", colors: NEUTRAL_BUTTON }];
		case "starter":
			return [{ content: "continue-reading", url: readlistUrl, label: STARTER_CONTINUE_LABEL, plainKey: "queueDigestEmail.starterContinuePlain", colors: AMBER_BUTTON }];
	}
}

function payParagraphs(trialEndsAt: string): string[] {
	const trialEnd = formatLocalInstant({ iso: trialEndsAt, style: "date", timeZone: "UTC" });
	return [`${tEmails("trialNudgeEmail.choice", { trialEnd, prices: RENEWAL_PRICES })} ${tEmails("trialNudgeEmail.withoutCard")}`];
}

export function QueueDigestEmail(params: QueueDigestEmailParams): QueueDigestEmailComponent {
	const { links, kind } = params;
	const starter = params.kind === "starter" ? params.starter : undefined;
	const subject =
		starter === undefined ? QUEUE_DIGEST_EMAIL_SUBJECT : tEmails("queueDigestEmail.starterSubject");
	const link = (url: URL, content: QueueDigestLinkContent) =>
		trackedLink({
			url,
			kind,
			content,
			sendId: links.sendId,
			campaignId: starter?.campaignId ?? kind,
		});

	const cards = params.items.map((item) => ({
		title: item.title,
		siteName: item.siteName,
		preview: item.preview,
		readerUrl: link(
			new URL(buildOwnerReaderPath(item.articleId, starter), links.appOrigin),
			"article",
		),
	}));
	const intro = INTRO_PARAGRAPH[kind](cards.length);
	const attachment = attachmentLine(cards.length);
	const kindleGuideUrl = link(new URL(KINDLE_GUIDE_PATH, links.appOrigin), "kindle-guide");
	const footerReason = FOOTER_REASON[kind];
	const readlistUrl = new URL(READLIST_PATH, links.appOrigin);
	if (starter !== undefined) readlistUrl.searchParams.set("queue", starter.readlist);
	const readlistButtons = readlistButtonsFor({ params, readlistUrl }).map((button) => ({
		href: link(button.url, button.content),
		label: button.label,
		plainKey: button.plainKey,
		gap: NO_BUTTON_GAP,
		...button.colors,
	}));
	const payBlocks: PayBlock[] =
		params.kind === "pay"
			? [
					{
						paragraphs: payParagraphs(params.pay.trialEndsAt),
						keepUrl: link(new URL(ACCOUNT_PLANS_URL, links.appOrigin), "keep-readplace"),
					},
				]
			: [];
	const oneClickUnsubscribeUrl = unsubscribeUrlFor({
		token: links.unsubscribeToken,
		appOrigin: links.appOrigin,
		kind,
	});
	const unsubscribeLinkUrl = link(oneClickUnsubscribeUrl, "unsubscribe");

	return {
		subject,
		headers: listUnsubscribeHeaders(oneClickUnsubscribeUrl),
		to(mediaType) {
			if (mediaType === "text/html") {
				return renderEmailCard({
					titleHtml: Handlebars.Utils.escapeExpression(subject),
					body: render(TEMPLATE, {
						subject,
						intro,
						items: cards,
						readlistButtons,
						payBlocks,
						keepLabel: KEEP_READPLACE_LABEL,
						attachment,
						kindleGuideUrl,
						kindleGuideLabel: KINDLE_GUIDE_LABEL,
						replyLine: EMAIL_REPLY_INVITATION,
						footerReason,
						unsubscribeUrl: unsubscribeLinkUrl,
						unsubscribeLabel: UNSUBSCRIBE_LABEL,
						postalAddress: EMAIL_POSTAL_ADDRESS,
						colors: EMAIL_COLORS,
					}),
				});
			}

			return [
				subject,
				intro,
				...cards.map((card) =>
					starter === undefined
						? `${card.title}\n${card.readerUrl}`
						: `${card.title}\n${card.preview}\n${card.readerUrl}`,
				),
				...readlistButtons.map((button) => tEmails(button.plainKey, { url: button.href })),
				...payBlocks.flatMap((block) => [...block.paragraphs, tEmails("queueDigestEmail.keepReadplacePlain", { url: block.keepUrl })]),
				`${attachment} ${tEmails("queueDigestEmail.kindleGuidePlain", { url: kindleGuideUrl })}`,
				EMAIL_REPLY_INVITATION,
				`${footerReason} ${tEmails("queueDigestEmail.unsubscribePlain", { url: unsubscribeLinkUrl })}`,
				EMAIL_POSTAL_ADDRESS,
			].join("\n\n");
		},
	};
}
