import { initCrawlFailureLogs } from "../crawl-article-state/log-crawl-failure";
import type { PutTierSource } from "@packages/tier-source";
import { initCommitTierCandidate } from "../crawl-leg/commit-tier-candidate";
import { initResolveSubmittedSource } from "../select-content/resolve-submitted-source";
import type { VerifyWrapperSource } from "@packages/save-article";
import assert from "node:assert";
import { createHash } from "node:crypto";
import type { Handler, SQSBatchResponse, SQSEvent } from "aws-lambda";
import type { Logger } from "@packages/logger";
import type { ChargeOcrPages, ExtractPdf } from "@packages/crawl-article";
import type { MarkOcrPagesHeld } from "@packages/provider-contracts";
import type { UserId } from "@packages/domain/user";
import { MAX_PDF_BYTES, parsePdfFromBuffer } from "@packages/crawl-article";
import { initSqsRecordHandler, type PublishEvent } from "@packages/infra-components/runtime";
import {
	markCrawlAwaitingReader,
	markCrawlFailed,
	markCrawlUnsupported,
	type TransitionAndPersist,
} from "@packages/domain/article-aggregate";
import {
	SaveLinkRawPdfCommand,
	type LogCrawlOutcome,
	type LogParseError,
} from "@packages/infra-components";
import type { ParseHtml } from "@packages/article-parser";
import { ArticleResourceUniqueId } from "../save-link/article-resource-unique-id";
import { estimatedReadTimeFromWordCount, type DownloadMedia, type ProcessContent } from "@packages/finalize-article";
import type { ReadTierSnapshot } from "../crawl-article-state/read-tier-snapshot";
import type { ReadPendingPdf } from "./read-pending-pdf.types";
import type { SavePdfImageFor } from "../save-link/save-pdf-image";

const TIER = "tier-0";

/* c8 ignore next -- V8 block coverage phantom on typed-parameter destructuring, see bcoe/c8#319 */
export function initSaveLinkRawPdfCommandHandler(deps: {
	resolveOriginalUrl: (url: string) => Promise<string>;
	verifyWrapperSource: VerifyWrapperSource;
	readPendingPdf: ReadPendingPdf;
	extractPdf: ExtractPdf;
	savePdfImageFor: SavePdfImageFor;
	chargeOcrPagesFor: (params: { userId: UserId; claimId: string }) => ChargeOcrPages;
	markOcrPagesHeld: MarkOcrPagesHeld;
	parseHtml: ParseHtml;
	downloadMedia: DownloadMedia;
	processContent: ProcessContent;
	putTierSource: PutTierSource;
	publishEvent: PublishEvent;
	transitionAndPersist: TransitionAndPersist;
	now: () => Date;
	logger: Logger;
	logParseError: LogParseError;
	logCrawlOutcome: LogCrawlOutcome;
	readTierSnapshot: ReadTierSnapshot;
}): Handler<SQSEvent, SQSBatchResponse> {
	const {
		readPendingPdf,
		extractPdf,
		chargeOcrPagesFor,
		markOcrPagesHeld,
		parseHtml,
		downloadMedia,
		processContent,
		transitionAndPersist,
		now,
		logger,
		logCrawlOutcome,
		readTierSnapshot,
	} = deps;
	const { logArticleParseFailure, logTerminalUnsupported } = initCrawlFailureLogs(deps);

	const logPrefix = "[SaveLinkRawPdfCommand]";

	const resolveSubmittedSource = initResolveSubmittedSource(deps);
	const commitTierCandidate = initCommitTierCandidate(deps);
	return initSqsRecordHandler({
		definition: SaveLinkRawPdfCommand,
		logger,
		failure: { message: `${logPrefix} record failed` },
		malformed: { policy: "retry" },
		handle: async (detail) => {
			const { saveAttemptId } = detail;
			const originalUrl = await resolveSubmittedSource(detail);

			const { bytes, capturedAt } = await readPendingPdf(detail.pendingUrl ?? detail.url, { saveAttemptId });
			const bodyHash = createHash("sha256").update(bytes).digest("hex");
			const writeContext = { url: detail.url, attemptId: saveAttemptId, authorUserId: detail.userId };
			const crawlResult = await parsePdfFromBuffer({
				buffer: bytes,
				bodyHash,
				/* The buffer came from the user's browser, not from a server fetch —
				 * there is no Response object and therefore no ETag/Last-Modified
				 * headers to forward. */
				response: undefined,
				url: detail.url,
				maxPdfBytes: MAX_PDF_BYTES.bytes,
				extractPdf,
				scope: { kind: "account", userId: detail.userId, fileHash: bodyHash },
				savePdfImage: deps.savePdfImageFor(writeContext),
				chargeOcrPages: chargeOcrPagesFor({ userId: detail.userId, claimId: saveAttemptId }),
				logWarn: logger.warn,
				logInfo: logger.info,
				logError: (message, error) => logger.error(message, { url: detail.url, error }),
			});

			if (crawlResult.status === "over-ocr-quota") {
				const hold = { pages: crawlResult.pages, pagesLeft: crawlResult.pagesLeft, retryAt: crawlResult.retryAt };
				await markOcrPagesHeld({ userId: detail.userId, url: detail.url, hold });
				logger.info(`${logPrefix} ocr_page_quota_held`, {
					url: detail.url,
					saveAttemptId,
					pages: hold.pages,
					pagesLeft: hold.pagesLeft,
					retryAt: hold.retryAt.toISOString(),
				});
				const snapshot = await readTierSnapshot({ url: detail.url });
				if (snapshot.pickedTier === "none") {
					await transitionAndPersist(markCrawlAwaitingReader, {
						url: detail.url,
						input: { deferredLeg: "comprehensive", saveAttemptId, withdrawal: "unless-published" },
					});
				}
				return;
			}

			if (crawlResult.status === "unsupported") {
				logTerminalUnsupported({ url: detail.url, reason: crawlResult.reason, saveAttemptId }, "pdf-unsupported");
				await transitionAndPersist(markCrawlUnsupported, {
					url: detail.url,
					input: {
						reason: { kind: "non-html-content", contentType: crawlResult.reason },
						saveAttemptId,
					},
				});
				const snapshot = await readTierSnapshot({ url: detail.url });
				logCrawlOutcome({
					url: detail.url,
					thisTier: TIER,
					thisTierStatus: "failed",
					otherTierStatus: snapshot.tier1Status,
					pickedTier: snapshot.pickedTier,
				});
				logger.info(`${logPrefix} unsupported — terminal`, { url: detail.url });
				return;
			}

			/* The PDF buffer path only yields "fetched" or "unsupported"; the
			 * "failed"/"not-modified" statuses the result type also admits are
			 * unreachable here. Assert the invariant to drop an untestable branch
			 * before reading the parsed content. */
			assert(
				crawlResult.status === "fetched",
				`${logPrefix} unexpected crawl status ${crawlResult.status}`,
			);

			const parseResult = parseHtml({
				url: originalUrl,
				documentUrl: detail.sourceUrl,
				html: crawlResult.html,
				thumbnailUrl: null,
			});
			if (!parseResult.ok) {
				logArticleParseFailure({ url: detail.url, reason: parseResult.reason, saveAttemptId });
				const snapshot = await readTierSnapshot({ url: detail.url });
				logCrawlOutcome({
					url: detail.url,
					thisTier: TIER,
					thisTierStatus: "failed",
					otherTierStatus: snapshot.tier1Status,
					pickedTier: snapshot.pickedTier,
				});
				await transitionAndPersist(markCrawlFailed, {
					url: detail.url,
					input: {
						reason: { kind: "parse-error", detail: parseResult.reason },
						saveAttemptId,
					},
				});
				throw new Error(
					`${logPrefix} parse failed for ${detail.url}: ${parseResult.reason}`,
				);
			}

			const articleResourceUniqueId = ArticleResourceUniqueId.parse(detail.url);
			const media = await downloadMedia({
				writeContext,
				html: parseResult.article.content,
				referer: detail.url,
				articleResourceUniqueId,
			});
			const processedHtml = await processContent({
				html: parseResult.article.content,
				media,
			});

			await commitTierCandidate({
				url: detail.url,
				attemptId: saveAttemptId,
				originalUrl,
				sourceUrl: detail.sourceUrl,
				fetchedAt: capturedAt,
				leg: { tier: TIER, kind: "extension", captureTrigger: undefined },
				metadata: {
					title: parseResult.article.title,
					siteName: parseResult.article.siteName,
					excerpt: parseResult.article.excerpt,
					wordCount: parseResult.article.wordCount,
					estimatedReadTime: estimatedReadTimeFromWordCount(parseResult.article.wordCount),
					imageUrl: parseResult.article.imageUrl,
					authorUserId: detail.userId,
				},
				html: processedHtml,
				evaluation: { hashed: processedHtml, stored: undefined },
				crawlOutcome: { report: "success", readSnapshot: () => readTierSnapshot({ url: detail.url }), logCrawlOutcome },
				announce: { event: "tier-content-extracted", userId: detail.userId, extractedAt: () => now().toISOString() },
			});

			logger.info(`${logPrefix} tier-0 source written`, {
				url: detail.url,
				capturedTitle: detail.title,
			});
		},
	});
}
