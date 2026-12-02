import type { CrawlFailureReason } from "@packages/article-state-types";

export function crawlFailureReasonText(reason: CrawlFailureReason): string {
	switch (reason.kind) {
		case "parse-error":
			return `parse-error: ${reason.detail}`;
		case "capture-unreadable":
			return `capture-unreadable: ${reason.detail}`;
		case "fetch-failed":
			return reason.httpStatus !== undefined
				? `fetch-failed: HTTP ${reason.httpStatus}`
				: "fetch-failed";
		case "origin-unreachable":
			if (reason.httpStatus !== undefined)
				return `origin-unreachable: HTTP ${reason.httpStatus}`;
			if (reason.code !== undefined)
				return `origin-unreachable: ${reason.code}`;
			return "origin-unreachable";
		case "exhausted-retries":
			return "exhausted-retries";
		case "blocked":
			return `blocked: ${reason.cause}`;
		case "not-found":
			return `not-found: HTTP ${reason.httpStatus}`;
		case "processing-failed":
			return `processing-failed: ${reason.notice}`;
	}
}
