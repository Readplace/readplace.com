import assert from "node:assert";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { type GeneratedContentAccess, offersEpubDownload, viewerFor } from "@packages/domain/article";
import { parseEmailIssueArticleUrl } from "@packages/domain/inbox";
import type { UserId } from "@packages/domain/user";
import type { FindArticleByUrl, ReadArticleContent } from "@packages/provider-contracts/article-store";
import type { FindGeneratedSummary } from "@packages/provider-contracts/article-summary";
import type { FindUserById } from "@packages/provider-contracts/auth";
import type { ReadCanonicalSnapshot } from "@packages/provider-contracts/canonical-snapshot";
import { EmailKeyReusedError, EmailRejectedError, type SendEmail } from "@packages/provider-contracts/email";
import type { ListArticleHighlights } from "@packages/provider-contracts/highlights";
import type { LogError } from "@packages/logger";
import { type BuildArticleEpub, epubFilename } from "./article-epub";
import { KINDLE_GUIDE_PATH } from "./epub-download-guide";
import { SendEpubEmail, type SendEpubDestination } from "./send-epub-email";
import { currentReaderLocale } from "@packages/translations/reader-locale";

export const SEND_EPUB_FROM_ADDRESS = "readplace@readplace.com";

const SEND_EPUB_FROM = `Readplace <${SEND_EPUB_FROM_ADDRESS}>`;

export type SendArticleEpubOutcome =
	| { kind: "sent" }
	| { kind: "rejected" }
	| { kind: "provider-failed" }
	| { kind: "verify-email" }
	| { kind: "no-kindle-address" }
	| { kind: "not-an-article" };

export type SendArticleEpub = (input: {
	userId: UserId;
	articleUrl: string;
	destination: SendEpubDestination;
	generatedContent: GeneratedContentAccess;
}) => Promise<SendArticleEpubOutcome>;

interface SendArticleEpubDeps {
	appOrigin: string;
	findUserById: FindUserById;
	findArticleByUrl: FindArticleByUrl;
	readArticleContent: ReadArticleContent;
	findGeneratedSummary: FindGeneratedSummary;
	listArticleHighlights: ListArticleHighlights;
	readCanonicalSnapshot: ReadCanonicalSnapshot;
	buildArticleEpub: BuildArticleEpub;
	sendEmail: SendEmail;
	logError: LogError;
	now: () => Date;
}

type Recipient = { kind: "found"; to: string } | Extract<SendArticleEpubOutcome, { kind: "verify-email" | "no-kindle-address" }>;

export function initSendArticleEpub(deps: SendArticleEpubDeps): SendArticleEpub {
	const recipientFor = async (input: { userId: UserId; destination: SendEpubDestination }): Promise<Recipient> => {
		const user = await deps.findUserById(input.userId);
		assert(user, "a signed-in reader has a users row");
		if (!user.emailVerified) return { kind: "verify-email" };
		if (input.destination === "self") return { kind: "found", to: user.email };
		if (user.kindleAddress === undefined) return { kind: "no-kindle-address" };
		return { kind: "found", to: user.kindleAddress };
	};

	return async ({ userId, articleUrl, destination, generatedContent }) => {
		const recipient = await recipientFor({ userId, destination });
		if (recipient.kind !== "found") return recipient;

		const viewer = viewerFor(userId);
		const article = await deps.findArticleByUrl(articleUrl, viewer);
		if (
			article === null ||
			article.purgedAt !== undefined ||
			parseEmailIssueArticleUrl(article.url) !== undefined ||
			!offersEpubDownload(article)
		) {
			return { kind: "not-an-article" };
		}
		const stored = await deps.readArticleContent({ url: article.url, viewer });
		if (stored.kind !== "article") return { kind: "not-an-article" };

		const [summary, rows, snapshot] = await Promise.all([
			deps.findGeneratedSummary({ url: article.url, viewer, generatedContent }),
			deps.listArticleHighlights({ userId, url: ArticleResourceUniqueId.parse(article.url).value }),
			deps.readCanonicalSnapshot(article.url),
		]);
		const { title, siteName, excerpt } = article.metadata;
		const build = await deps.buildArticleEpub({
			articleUrl: article.url,
			title,
			siteName,
			sourceUrl: article.destinationUrl,
			excerpt,
			summary,
			contentHtml: stored.body,
			highlighted: {
				highlights: { rows, canonicalContentHash: snapshot?.canonicalContentHash },
				appOrigin: deps.appOrigin,
			},
		});

		const email = SendEpubEmail({
			locale: currentReaderLocale(),
			destination,
			title,
			guideUrl: new URL(KINDLE_GUIDE_PATH, deps.appOrigin).toString(),
		});
		const minute = deps.now().toISOString().slice(0, 16);
		try {
			await deps.sendEmail({
				from: SEND_EPUB_FROM,
				to: recipient.to,
				subject: email.subject,
				html: email.to("text/html"),
				text: email.to("text/plain"),
				idempotencyKey: `send-epub/${userId}/${ArticleResourceUniqueId.parse(article.url).value}/${destination}/${minute}`,
				attachments: [
					{
						filename: epubFilename({ title, destinationUrl: article.destinationUrl }),
						contentType: "application/epub+zip",
						content: build.bytes,
					},
				],
			});
			return { kind: "sent" };
		} catch (error) {
			if (error instanceof EmailKeyReusedError) return { kind: "sent" };
			if (error instanceof EmailRejectedError) return { kind: "rejected" };
			assert(error instanceof Error, "the email provider throws Error values");
			deps.logError("[SendArticleEpub] email provider failed", error);
			return { kind: "provider-failed" };
		}
	};
}
