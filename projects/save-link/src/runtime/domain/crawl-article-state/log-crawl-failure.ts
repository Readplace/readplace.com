import { MISSING_HTML_ROOT_REASON } from "@packages/article-parser";
import { logUnsupportedCrawl } from "@packages/crawl-article";
import type { SaveAttemptId } from "@packages/domain/article";
import type { LogParseError } from "@packages/infra-components";
import type { Logger } from "@packages/logger";

type Diagnostics = { logger: Logger; logParseError: LogParseError };
type CrawlFailure = { url: string; reason: string; saveAttemptId: SaveAttemptId };

export function initCrawlFailureLogs(deps: Diagnostics) {
	function logArticleParseFailure(failure: CrawlFailure): void {
		if (failure.reason === MISSING_HTML_ROOT_REASON) {
			deps.logger.warn(JSON.stringify({ level: "WARN", event: "article-parse-failed", ...failure }));
			return;
		}
		deps.logParseError({ url: failure.url, reason: failure.reason });
	}

	function logTerminalUnsupported(failure: CrawlFailure, source: "crawl-unsupported" | "pdf-unsupported"): void {
		logUnsupportedCrawl({
			logInfo: deps.logger.info,
			logWarn: deps.logger.warn,
			logError: (reason) => deps.logParseError({ url: failure.url, reason }),
		}, { ...failure, message: `${source}: ${failure.reason}` });
	}

	return { logArticleParseFailure, logTerminalUnsupported };
}
