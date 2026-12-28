import assert from "node:assert";
import type { Handler, SQSBatchResponse, SQSEvent } from "aws-lambda";
import { type ArticleBody, viewerFor } from "@packages/domain/article";
import type { UserId } from "@packages/domain/user";
import { SendWeeklyBookCommand, WeeklyBookSentEvent } from "@packages/infra-components";
import { initSqsRecordHandler, type PublishEvent } from "@packages/infra-components/runtime";
import type { Logger } from "@packages/logger";
import type {
	FindArticleByUrl,
	MarkSavesInWeeklyBook,
	ReadArticleContent,
} from "@packages/provider-contracts/article-store";
import type {
	ClaimWeeklyBook,
	FindWeeklyBookReader,
	FinishWeeklyBook,
	PostponeWeeklyBook,
	WeeklyBookReader,
} from "@packages/provider-contracts/auth";
import {
	type EmailAttachment,
	EmailKeyReusedError,
	EmailRejectedError,
	type SendEmail,
} from "@packages/provider-contracts/email";
import type { FindSubscriptionByUserId } from "@packages/provider-contracts/subscription-providers";
import { hasPaidFeatures, resolveEffectiveAccess } from "@packages/subscription-access";
import { hutchEmails } from "@packages/translations/hutch-emails";
import { emailLocaleOf, type SupportedLocale } from "@packages/translations/locale";
import { readerTranslator, withReaderLocale } from "@packages/translations/reader-locale";
import { QUEUE_DIGEST_MIN_GAP_MS } from "../domain/email/queue-digest-cadence";
import { STARTER_RETRY_WINDOW_MS } from "../domain/engagement/starter-policy";
import { bookChapterOf } from "../domain/readlist/book-chapter";
import type { BuildQueueDigestBook } from "../web/queue-digest-book";
import { isEpubArticle } from "../web/shared/epub/epub-article";
import { KINDLE_GUIDE_PATH } from "../web/shared/epub/epub-download-guide";
import { SEND_EPUB_FROM } from "../web/shared/epub/send-article-epub";
import { SendEpubEmail } from "../web/shared/epub/send-epub-email";
import type { PickWeeklyBookArticles } from "./pick-weekly-book-articles";

const { t } = readerTranslator(hutchEmails);

export interface SendWeeklyBookDeps {
	findWeeklyBookReader: FindWeeklyBookReader;
	findSubscriptionByUserId: FindSubscriptionByUserId;
	postponeWeeklyBook: PostponeWeeklyBook;
	claimWeeklyBook: ClaimWeeklyBook;
	finishWeeklyBook: FinishWeeklyBook;
	pickWeeklyBookArticles: PickWeeklyBookArticles;
	findArticleByUrl: FindArticleByUrl;
	readArticleContent: ReadArticleContent;
	buildQueueDigestBook: BuildQueueDigestBook;
	sendEmail: SendEmail;
	markSavesInWeeklyBook: MarkSavesInWeeklyBook;
	publishEvent: PublishEvent;
	appOrigin: string;
	now: () => Date;
	logger: Logger;
}

interface BookArticle {
	article: Parameters<typeof bookChapterOf>[0]["article"];
	contentHtml: ArticleBody;
}

type KindleAddress = NonNullable<WeeklyBookReader["kindleAddress"]>;

interface ClaimedBook {
	articles: BookArticle[];
	attachment: EmailAttachment;
	claimedAt: Date;
}

export function initSendWeeklyBookHandler(deps: SendWeeklyBookDeps): Handler<SQSEvent, SQSBatchResponse> {
	const buildBook = (input: { articles: BookArticle[]; claimedAt: Date; locale: SupportedLocale }) =>
		deps.buildQueueDigestBook({
			subject: weeklyBookName(input.locale),
			sendId: input.claimedAt.toISOString(),
			sentAt: input.claimedAt,
			chapters: input.articles.map(({ article, contentHtml }) => bookChapterOf({ article, summary: undefined, contentHtml })),
			locale: input.locale,
		});

	const reloadArticles = async (input: { userId: UserId; urls: readonly string[] }): Promise<BookArticle[]> => {
		const viewer = viewerFor(input.userId);
		const articles: BookArticle[] = [];
		for (const url of input.urls) {
			const article = await deps.findArticleByUrl(url, viewer);
			if (article === null || !isEpubArticle(article)) continue;
			const stored = await deps.readArticleContent({ url: article.url, viewer });
			if (stored.kind === "article") articles.push({ article, contentHtml: stored.body });
		}
		return articles;
	};

	const claimNewBook = async (input: {
		userId: UserId;
		reader: WeeklyBookReader;
		kindleAddress: KindleAddress;
		dueAt: string;
		now: Date;
		next: Date;
	}): Promise<ClaimedBook | undefined> => {
		const { userId, reader, kindleAddress, dueAt, now, next } = input;
		const articles = await deps.pickWeeklyBookArticles({ userId, now });
		if (articles.length === 0) {
			await deps.postponeWeeklyBook({ userId, email: reader.email, dueAt, nextDueAt: next });
			return undefined;
		}
		const attachment = await buildBook({ articles, claimedAt: now, locale: emailLocaleOf(reader) });
		const claim = await deps.claimWeeklyBook({
			userId,
			email: reader.email,
			kindleAddress,
			dueAt,
			nextDueAt: next,
			claimedAt: now,
			urls: articles.map(({ article }) => article.url),
		});
		return claim === "claimed" ? { articles, attachment, claimedAt: now } : undefined;
	};

	const rebuildClaimedBook = async (input: {
		userId: UserId;
		reader: WeeklyBookReader;
		dueAt: string;
		now: Date;
	}): Promise<ClaimedBook | undefined> => {
		const { userId, reader, dueAt, now } = input;
		if (reader.issue?.dueAt !== dueAt) return undefined;
		const claimedAt = new Date(reader.issue.claimedAt);
		if (now.getTime() - claimedAt.getTime() >= STARTER_RETRY_WINDOW_MS) return undefined;
		const articles = await reloadArticles({ userId, urls: reader.issue.urls });
		if (articles.length === 0) return undefined;
		return { articles, attachment: await buildBook({ articles, claimedAt, locale: emailLocaleOf(reader) }), claimedAt };
	};

	const sendBook = async (input: {
		userId: UserId;
		kindleAddress: KindleAddress;
		dueAt: string;
		locale: SupportedLocale;
		attachment: EmailAttachment;
	}): Promise<void> => {
		const { userId, kindleAddress, dueAt, locale, attachment } = input;
		const email = SendEpubEmail({
			locale,
			destination: "weekly-book",
			title: weeklyBookName(locale),
			guideUrl: new URL(KINDLE_GUIDE_PATH, deps.appOrigin).toString(),
		});
		try {
			await deps.sendEmail({
				from: SEND_EPUB_FROM,
				to: kindleAddress,
				subject: email.subject,
				html: email.to("text/html"),
				text: email.to("text/plain"),
				idempotencyKey: `weekly-book/${userId}/${dueAt}`,
				attachments: [attachment],
			});
		} catch (error) {
			if (error instanceof EmailKeyReusedError) return;
			assert(error instanceof Error, "the email provider throws Error values");
			deps.logger.error("[SendWeeklyBook] email provider failed", {
				userId,
				errorName: error.name,
				statusCode: error instanceof EmailRejectedError ? error.statusCode : undefined,
			});
			throw new Error("the weekly book was not sent");
		}
	};

	const processWeeklyBook = async ({ userId, dueAt }: { userId: UserId; dueAt: string }): Promise<void> => {
		const now = deps.now();
		const next = new Date(now.getTime() + QUEUE_DIGEST_MIN_GAP_MS);
		const reader = await deps.findWeeklyBookReader(userId);
		if (reader === null || !reader.on) return;

		const { kindleAddress } = reader;
		const subscription = await deps.findSubscriptionByUserId(userId);
		if (
			kindleAddress === undefined ||
			!reader.emailVerified ||
			reader.deletedAt !== undefined ||
			reader.ageLockedAt !== undefined ||
			!hasPaidFeatures(resolveEffectiveAccess(subscription, now))
		) {
			await deps.postponeWeeklyBook({ userId, email: reader.email, dueAt, nextDueAt: next });
			return;
		}

		const book =
			reader.dueAt === dueAt
				? await claimNewBook({ userId, reader, kindleAddress, dueAt, now, next })
				: await rebuildClaimedBook({ userId, reader, dueAt, now });
		if (book === undefined) return;

		await sendBook({ userId, kindleAddress, dueAt, locale: emailLocaleOf(reader), attachment: book.attachment });
		const articleCount = book.articles.length;
		await deps.markSavesInWeeklyBook({
			userId,
			urls: book.articles.map(({ article }) => article.url),
			at: book.claimedAt,
		});
		await deps.publishEvent(WeeklyBookSentEvent, { userId, articleCount, sentAt: book.claimedAt.toISOString() });
		await deps.finishWeeklyBook({ userId, email: reader.email, sentAt: book.claimedAt });
		deps.logger.info("[SendWeeklyBook] sent", { userId, articleCount });
	};

	return initSqsRecordHandler({
		definition: SendWeeklyBookCommand,
		logger: deps.logger,
		failure: { message: "[SendWeeklyBook] record failed" },
		malformed: { policy: "retry" },
		handle: processWeeklyBook,
	});
}

function weeklyBookName(locale: SupportedLocale): string {
	return withReaderLocale(locale, () => t("sendEpubEmail.weeklyBookName"));
}
