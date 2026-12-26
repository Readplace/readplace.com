import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReadlistSlug } from "@packages/domain/readlist";
import { type QueueDigestKind, emailTrackedUrl } from "@packages/web-analytics";
import { formatLocalInstant, render } from "@packages/web-shell";
import type { QueueDigestEmailItem } from "../domain/engagement/digest-email.types";
import { QUEUE_DIGEST_MIN_SAVE_AGE_DAYS } from "../domain/email/queue-digest-cadence";
import { EMAIL_COLORS } from "./email-colors";
import { EMAIL_POSTAL_ADDRESS, emailReplyInvitation } from "./email-copy";
import { KINDLE_GUIDE_PATH } from "./shared/epub/epub-download-guide";
import { ACCOUNT_PLANS_URL } from "./pages/account/account.url";
import { buildOwnerReaderPath } from "./pages/readlist/owner-reader-link";
import { READLIST_PATH } from "./pages/readlist/readlist.url";
import Handlebars from "handlebars";
import { hutchEmails } from "@packages/translations/hutch-emails";
import type { SupportedLocale } from "@packages/translations/locale";
import { readerTranslator, withReaderLocale } from "@packages/translations/reader-locale";
import { renderEmailCard } from "./email-card";
import { renewalPrices } from "./price-statement";

const { t: tEmails, tPlural: tEmailsPlural } = readerTranslator(hutchEmails);

const TEMPLATE = readFileSync(
	join(__dirname, "queue-digest-email.template.html"),
	"utf-8",
);

export function queueDigestEmailSubject(): string {
	return tEmails("queueDigestEmail.subject");
}

export function keepReadplaceLabel(): string {
	return tEmails("queueDigestEmail.keepReadplace");
}

export function unsubscribeLabel(): string {
	return tEmails("queueDigestEmail.unsubscribe");
}

function footerReason(kind: QueueDigestKind): string {
	const reasons: Record<QueueDigestKind, string> = {
		regular: tEmails("queueDigestEmail.footerReason.regular", { days: QUEUE_DIGEST_MIN_SAVE_AGE_DAYS }),
		pay: tEmails("queueDigestEmail.footerReason.saves"),
		starter: tEmails("queueDigestEmail.footerReason.saves"),
	};
	return reasons[kind];
}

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
	kind: QueueDigestKind | "welcome-connector" | "trial-day3" | "trial-day7" | "trial-feedback";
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
	locale: SupportedLocale;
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
			return [{ content: "continue-reading", url: readlistUrl, label: tEmails("queueDigestEmail.continueReading"), plainKey: "queueDigestEmail.continueReadingPlain", colors: AMBER_BUTTON }];
		case "pay":
			return [{ content: "continue-reading", url: readlistUrl, label: tEmails("queueDigestEmail.continueReading"), plainKey: "queueDigestEmail.continueReadingPlain", colors: NEUTRAL_BUTTON }];
		case "starter":
			return [{ content: "continue-reading", url: readlistUrl, label: tEmails("queueDigestEmail.starterContinue"), plainKey: "queueDigestEmail.starterContinuePlain", colors: AMBER_BUTTON }];
	}
}

function payParagraphs(input: { trialEndsAt: string; locale: SupportedLocale }): string[] {
	const trialEnd = formatLocalInstant({ iso: input.trialEndsAt, style: "date", timeZone: "UTC", locale: input.locale });
	return [`${tEmails("trialNudgeEmail.choice", { trialEnd, prices: renewalPrices() })} ${tEmails("trialNudgeEmail.withoutCard")}`];
}

export function QueueDigestEmail(params: QueueDigestEmailParams): QueueDigestEmailComponent {
	const component = withReaderLocale(params.locale, () => queueDigestEmailInScope(params));
	return {
		...component,
		to: (mediaType) => withReaderLocale(params.locale, () => component.to(mediaType)),
	};
}

function queueDigestEmailInScope(params: QueueDigestEmailParams): QueueDigestEmailComponent {
	const { links, kind } = params;
	const starter = params.kind === "starter" ? params.starter : undefined;
	const subject =
		starter === undefined ? queueDigestEmailSubject() : tEmails("queueDigestEmail.starterSubject");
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
	const footerText = footerReason(kind);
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
						paragraphs: payParagraphs({ trialEndsAt: params.pay.trialEndsAt, locale: params.locale }),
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
						keepLabel: keepReadplaceLabel(),
						attachment,
						kindleGuideUrl,
						kindleGuideLabel: tEmails("queueDigestEmail.kindleGuide"),
						replyLine: emailReplyInvitation(),
						footerReason: footerText,
						unsubscribeUrl: unsubscribeLinkUrl,
						unsubscribeLabel: unsubscribeLabel(),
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
						: [card.title, ...(card.preview === "" ? [] : [card.preview]), card.readerUrl].join("\n"),
				),
				...readlistButtons.map((button) => tEmails(button.plainKey, { url: button.href })),
				...payBlocks.flatMap((block) => [...block.paragraphs, tEmails("queueDigestEmail.keepReadplacePlain", { url: block.keepUrl })]),
				`${attachment} ${tEmails("queueDigestEmail.kindleGuidePlain", { url: kindleGuideUrl })}`,
				emailReplyInvitation(),
				`${footerText} ${tEmails("queueDigestEmail.unsubscribePlain", { url: unsubscribeLinkUrl })}`,
				EMAIL_POSTAL_ADDRESS,
			].join("\n\n");
		},
	};
}
