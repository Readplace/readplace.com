import type { Logger } from "@packages/logger";
import type { PublishRecrawlEmailIssueLinks } from "@packages/provider-contracts/events";

export type RecrawlEmailIssueLinksRecord = Parameters<PublishRecrawlEmailIssueLinks>[0];

export function initInMemoryRecrawlEmailIssueLinks(deps: {
	logger: Logger;
}): {
	publishRecrawlEmailIssueLinks: PublishRecrawlEmailIssueLinks;
	publishedRecrawlEmailIssueLinks: RecrawlEmailIssueLinksRecord[];
} {
	const { logger } = deps;
	const publishedRecrawlEmailIssueLinks: RecrawlEmailIssueLinksRecord[] = [];

	const publishRecrawlEmailIssueLinks: PublishRecrawlEmailIssueLinks = async (detail) => {
		publishedRecrawlEmailIssueLinks.push(detail);
		logger.info("[RecrawlEmailIssueLinks] command published (in-memory no-op)", {
			receivedAtMessageId: detail.receivedAtMessageId,
			sweepId: detail.sweepId,
			surface: detail.surface,
		});
	};

	return { publishRecrawlEmailIssueLinks, publishedRecrawlEmailIssueLinks };
}
