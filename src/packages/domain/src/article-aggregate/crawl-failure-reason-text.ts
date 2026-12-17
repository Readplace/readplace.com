import type { CrawlFailureReason } from "@packages/article-state-types";

const PHASE_TEXT = {
	"awaiting-headers": " before response headers",
	"reading-body": " while reading the body",
} as const;

function phaseText(reason: { phase?: keyof typeof PHASE_TEXT }): string {
	return reason.phase === undefined ? "" : PHASE_TEXT[reason.phase];
}

export function crawlFailureReasonText(reason: CrawlFailureReason): string {
	switch (reason.kind) {
		case "parse-error":
			return `parse-error: ${reason.detail}`;
		case "capture-unreadable":
			return `capture-unreadable: ${reason.detail}`;
		case "fetch-failed":
			return reason.httpStatus !== undefined
				? `fetch-failed: HTTP ${reason.httpStatus}${phaseText(reason)}`
				: `fetch-failed${phaseText(reason)}`;
		case "origin-unreachable":
			if (reason.httpStatus !== undefined)
				return `origin-unreachable: HTTP ${reason.httpStatus}${phaseText(reason)}`;
			if (reason.code !== undefined)
				return `origin-unreachable: ${reason.code}${phaseText(reason)}`;
			return `origin-unreachable${phaseText(reason)}`;
		case "exhausted-retries":
			return "exhausted-retries";
		case "blocked":
			return `blocked: ${reason.cause}`;
		case "not-found":
			return `not-found: HTTP ${reason.httpStatus}`;
		case "processing-failed":
			return `processing-failed: ${reason.notice}`;
		case "identity-unresolved":
			return `identity-unresolved: ${reason.cause}`;
	}
}
