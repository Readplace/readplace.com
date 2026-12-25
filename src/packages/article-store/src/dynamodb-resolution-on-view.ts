import assert from "node:assert";
import {
	type DynamoDBDocumentClient,
	defineDynamoTable,
	writeIfCondition,
} from "@packages/storage-client";
import { resolutionOnViewCoolDownCutoff, shownSummary } from "@packages/domain/article";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import type {
	ClaimResolutionOnView,
	ResolutionAxes,
} from "@packages/provider-contracts/article-resolution-on-view";
import { ArticleCrawlRow, rowToArticleCrawl } from "./dynamodb-article-crawl";
import { ArticleSummaryRow, rowToGeneratedSummary } from "./dynamodb-generated-summary";

const ResolutionOnViewRow = ArticleCrawlRow.extend(ArticleSummaryRow.shape);

const CLAIM_BY_AXES: Record<ResolutionAxes, { set: string; remove: string; ConditionExpression: string; values: Record<string, string> }> = {
	"crawl-and-summary": {
		set: "crawlStatus = :pending, crawlPendingSince = :now, summaryStatus = :pending, summaryPendingSince = :now, resolutionOnViewClaimedAt = :now, fullCrawlRequestedAt = :now",
		remove: "crawlFailureReason, crawlUnsupportedReason, crawlStartedAt, summaryFailureReason, summarySkippedReason, meteredLegsDeferredSince",
		ConditionExpression:
			"crawlStatus IN (:failed, :unsupported) AND (attribute_not_exists(resolutionOnViewClaimedAt) OR resolutionOnViewClaimedAt < :coolDownCutoff)",
		values: { ":failed": "failed", ":unsupported": "unsupported" },
	},
	summary: {
		set: "summaryStatus = :pending, summaryPendingSince = :now, resolutionOnViewClaimedAt = :now, fullCrawlRequestedAt = :now",
		remove: "summaryFailureReason, summarySkippedReason, meteredLegsDeferredSince",
		ConditionExpression:
			"crawlStatus = :ready AND (summaryStatus = :failed OR (summaryStatus = :skipped AND summarySkippedReason IN (:awaitingReader, :aiUnavailable))) AND (attribute_not_exists(resolutionOnViewClaimedAt) OR resolutionOnViewClaimedAt < :coolDownCutoff)",
		values: {
			":ready": "ready",
			":failed": "failed",
			":skipped": "skipped",
			":awaitingReader": "awaiting-reader",
			":aiUnavailable": "ai-unavailable",
		},
	},
};

export function initDynamoDbClaimResolutionOnView(deps: {
	client: DynamoDBDocumentClient;
	tableName: string;
	now: () => Date;
}): ClaimResolutionOnView {
	const table = defineDynamoTable({
		client: deps.client,
		tableName: deps.tableName,
		schema: ResolutionOnViewRow,
	});

	return async ({ url, axes, viewer, generatedContent, readerOpenedAttemptId }) => {
		const articleResourceUniqueId = ArticleResourceUniqueId.parse(url);
		const claim = CLAIM_BY_AXES[axes];
		const now = deps.now();
		const outcome = await writeIfCondition(() =>
			table.update({
				Key: { url: articleResourceUniqueId.value },
				UpdateExpression: `SET ${claim.set}${readerOpenedAttemptId === undefined ? "" : ", readerOpenedAttemptId = :readerOpenedAttemptId"} REMOVE ${claim.remove}`,
				ConditionExpression: claim.ConditionExpression,
				ExpressionAttributeValues: {
					":pending": "pending",
					":now": now.toISOString(),
					":coolDownCutoff": resolutionOnViewCoolDownCutoff(now),
					...claim.values,
					...(readerOpenedAttemptId === undefined ? {} : { ":readerOpenedAttemptId": readerOpenedAttemptId }),
				},
				ReturnValues: "ALL_NEW",
			}),
		);
		if (outcome.kind === "condition-failed") return { kind: "not-eligible" };
		const row = outcome.result.Attributes;
		assert(row, "a claimed resolution-on-view row must come back with ReturnValues ALL_NEW");
		const crawl = rowToArticleCrawl(row);
		assert(crawl, "a claimed resolution-on-view row must carry a crawlStatus");
		return {
			kind: "claimed",
			crawl,
			summary: shownSummary({ url, summary: rowToGeneratedSummary(row), viewer, ownerUserId: row.ownerUserId, generatedContent }),
		};
	};
}
