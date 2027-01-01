import { READPLACE_SENDER, REPLY_TO } from "../email-senders";
import assert from "node:assert";
import type { Handler, SQSBatchResponse, SQSEvent } from "aws-lambda";
import type { Logger } from "@packages/logger";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import {
	ExportUserDataCommand,
	type ExportUserDataDetail,
	UserDataExportedEvent,
	UserDataExportSkippedEvent,
	type UserDataExportSkipReason,
} from "@packages/infra-components";
import {
	initSqsRecordHandler,
	type PublishEvent,
} from "@packages/infra-components/runtime";
import type {
	FindArticlesAcrossReadlists,
	FindHeldLinkIdentities,
	ForEachHeldLinkPage,
	HeldLinkIdentityGap,
} from "@packages/provider-contracts/article-store";
import type { ListReadlistDefinitions } from "@packages/provider-contracts/article-store";
import type { EngagementStarterState } from "@packages/provider-contracts/engagement-starter";
import type { ReadCanonicalSnapshot } from "@packages/provider-contracts/canonical-snapshot";
import type { ListAllUserHighlights } from "@packages/provider-contracts/highlights";
import type { LoadReadingPlaces } from "@packages/provider-contracts/reading-places";
import type { FindExportRecipient, MarkExportDelivered, MarkExportFailed } from "@packages/provider-contracts/auth";
import type { SendEmail } from "@packages/provider-contracts/email";
import type {
	DeleteUserExports,
	UploadUserDataExport,
} from "../providers/user-data-export/user-data-export.types";
import { decideExportDelivery } from "./decide-export-delivery";
import {
	type ExportArticle,
	type ExportEnvelope,
	toExportArticle,
	toExportRemovedArticle,
} from "../web/pages/export/build-export-record";
import { groupHighlightsByArticle, toExportHighlights } from "../web/pages/export/build-export-highlight";
import { buildUserDataExportEmailHtml } from "../web/pages/export/user-data-export-email";
import { USER_DATA_JOBS_MAX_RECEIVE_COUNT } from "../saved-links-job/max-receive-count";
import { emailLocaleOf } from "@packages/translations/locale";
import { readerTranslator, withReaderLocale } from "@packages/translations/reader-locale";
import { hutchEmails } from "@packages/translations/hutch-emails";

const { t: tEmails } = readerTranslator(hutchEmails);

const PAGE_SIZE = 500;

export interface ExportUserDataDependencies {
	exportBulkArticles?: ReturnType<typeof import("../bulk-articles/selection-store").initExportBulkArticles>;
	engagementState: Pick<EngagementStarterState, "findEngagement" | "findStarterPack">;
	listReadlistDefinitions: ListReadlistDefinitions;
	findArticlesAcrossReadlists: FindArticlesAcrossReadlists;
	listAllUserHighlights: ListAllUserHighlights;
	loadReadingPlaces: LoadReadingPlaces;
	readCanonicalSnapshot: ReadCanonicalSnapshot;
	forEachHeldLinkPage: ForEachHeldLinkPage;
	findHeldLinkIdentities: FindHeldLinkIdentities;
	uploadUserDataExport: UploadUserDataExport;
	deleteUserExports: DeleteUserExports;
	findExportRecipient: FindExportRecipient;
	markExportDelivered: MarkExportDelivered;
	markExportFailed: MarkExportFailed;
	sendEmail: SendEmail;
	publishEvent: PublishEvent;
	logger: Logger;
	now: () => Date;
}

export function initExportUserDataHandler(
	deps: ExportUserDataDependencies,
): Handler<SQSEvent, SQSBatchResponse> {
	return initSqsRecordHandler({
		definition: ExportUserDataCommand,
		logger: deps.logger,
		failure: {
			report: async ({ record, error, detail }) => {
				deps.logger.error("[ExportUserData] record failed", { messageId: record.messageId, error });
				if (detail !== undefined && record.receiveCount >= USER_DATA_JOBS_MAX_RECEIVE_COUNT) {
					try {
						await deps.markExportFailed(detail);
					} catch (markerError) {
						deps.logger.error("[ExportUserData] failure status write failed", { messageId: record.messageId, error: markerError });
					}
				}
			},
		},
		malformed: { policy: "retry" },
		handle: (detail) => processCommand(detail, deps),
	});
}

async function processCommand(
	detail: ExportUserDataDetail,
	deps: ExportUserDataDependencies,
): Promise<void> {
	const { userId, requestedAt } = detail;
	deps.logger.info("[ExportUserData] starting export", { userId: detail.userId });

	const recipient = await deps.findExportRecipient(userId);
	const beforeExport = decideExportDelivery({ recipient, requestedAt });
	if (beforeExport.outcome === "refused") {
		await finishAsRefused({ detail, reason: beforeExport.reason, deps });
		return;
	}
	assert(recipient, "an export that may be delivered has a recipient");

	const highlightsByArticle = groupHighlightsByArticle(await deps.listAllUserHighlights(userId));
	const placeOf = await deps.loadReadingPlaces(userId);
	const articles: ExportEnvelope["articles"] = [];
	let page = 1;
	while (true) {
		const result = await deps.findArticlesAcrossReadlists({
			userId,
			page,
			pageSize: PAGE_SIZE,
			order: "asc",
			excludeContent: true,
		});
		for (const article of result.articles) {
			const place = placeOf(article.url);
			const exported: ExportArticle = {
				...toExportArticle(article),
				...(place === undefined ? {} : { readingPlace: { words: place.words } }),
			};
			const rows = highlightsByArticle.get(ArticleResourceUniqueId.parse(article.url).value);
			if (rows === undefined) {
				articles.push(exported);
				continue;
			}
			const snapshot = await deps.readCanonicalSnapshot(article.url);
			const highlights = toExportHighlights({ highlights: rows, contentHash: snapshot?.canonicalContentHash });
			articles.push({ ...exported, highlights });
		}
		deps.logger.info("[ExportUserData] fetched articles page", {
			userId: detail.userId,
			page,
			pageSize: PAGE_SIZE,
			pageRows: result.articles.length,
			fetched: articles.length,
		});
		if (result.articles.length === 0) break;
		page++;
	}

	const removedArticles: ExportEnvelope["removedArticles"] = [];
	const unresolved: Array<{ gap: HeldLinkIdentityGap; jobId: string; removedAt: string }> = [];
	await deps.forEachHeldLinkPage({
		userId,
		now: deps.now(),
		onPage: async (links) => {
			const identities = await deps.findHeldLinkIdentities({
				userId,
				storedKeys: links.map((link) => link.storedKey),
			});
			for (const link of links) {
				const identity = identities.get(link.storedKey);
				assert(identity, "the identity lookup answers every held key it was given");
				if (identity.kind === "unresolved") {
					unresolved.push({ gap: identity.gap, jobId: link.jobId, removedAt: link.removedAt.toISOString() });
					continue;
				}
				removedArticles.push(toExportRemovedArticle({ link, identity }));
			}
		},
	});
	if (unresolved.length > 0) {
		deps.logger.error("[ExportUserData] held link identity unresolved", {
			userId: detail.userId,
			unresolvedCount: unresolved.length,
			heldLinks: unresolved,
		});
		throw new Error(`${unresolved.length} held link(s) have no exportable identity`);
	}

	const exportedAt = deps.now().toISOString();
	const envelope: ExportEnvelope = {
		account: {
			kindleAddress: recipient.kindleAddress ?? null,
			weeklyBook: { on: recipient.weeklyBook === "on", lastSentAt: recipient.weeklyBookSentAt ?? null },
		},
		engagement: await deps.engagementState.findEngagement(userId),
		starterPack: await deps.engagementState.findStarterPack(userId),
		readlists: await deps.listReadlistDefinitions(userId),
		exportedAt,
		articleCount: articles.length,
		articles,
		removedArticles,
		...(deps.exportBulkArticles ? { bulkArticles: await deps.exportBulkArticles(userId, deps.now()) } : {}),
	};
	const body = JSON.stringify(envelope, null, 2);

	const { s3Key, downloadUrl } = await deps.uploadUserDataExport({
		userId,
		body,
	});
	deps.logger.info("[ExportUserData] uploaded export to S3", {
		userId: detail.userId,
		s3Key,
		bodyBytes: body.length,
	});

	const beforeSend = decideExportDelivery({
		recipient: await deps.findExportRecipient(userId),
		requestedAt,
	});
	if (beforeSend.outcome === "refused") {
		await finishAsRefused({ detail, reason: beforeSend.reason, deps });
		return;
	}

	const locale = emailLocaleOf(recipient);
	await deps.sendEmail({
		from: READPLACE_SENDER,
		replyTo: REPLY_TO,
		to: beforeSend.email,
		subject: withReaderLocale(locale, () => tEmails("userDataExportEmail.title")),
		html: buildUserDataExportEmailHtml({
			locale,
			downloadUrl,
			articleCount: articles.length,
		}),
	});
	deps.logger.info("[ExportUserData] sent email", {
		userId: detail.userId,
	});

	await deps.markExportDelivered({ userId, email: beforeSend.email, requestedAt });

	await deps.publishEvent(UserDataExportedEvent, {
		userId: detail.userId,
		articleCount: articles.length,
		s3Key,
		exportedAt,
	});

	deps.logger.info("[ExportUserData] export completed", {
		userId: detail.userId,
		articleCount: articles.length,
		s3Key,
	});
}

async function finishAsRefused(input: {
	detail: ExportUserDataDetail;
	reason: UserDataExportSkipReason;
	deps: ExportUserDataDependencies;
}): Promise<void> {
	const { detail, reason, deps } = input;
	if (reason !== "already-delivered") await deps.deleteUserExports(detail.userId);
	await deps.publishEvent(UserDataExportSkippedEvent, {
		userId: detail.userId,
		requestedAt: detail.requestedAt,
		reason,
	});
	deps.logger.info("[ExportUserData] export skipped", {
		userId: detail.userId,
		reason,
	});
}
