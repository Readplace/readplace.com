import { SummarySkipReasonSchema } from "@packages/article-state-types";
import { SUMMARY_WITHHELD_REASON } from "@packages/domain/article";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchReader } from "@packages/translations/hutch-reader";
import type { z } from "zod";

const { t } = readerTranslator(hutchReader);

const CRAWL_VERDICT_REASONS = ["crawl-unsupported", "crawl-failed"] as const;
const CrawlVerdictSkipReasonSchema = SummarySkipReasonSchema.extract(CRAWL_VERDICT_REASONS);
const RenderedSkipReasonSchema = SummarySkipReasonSchema.exclude(CRAWL_VERDICT_REASONS);

function summarySkipMessages(): Record<z.infer<typeof RenderedSkipReasonSchema>, string> {
	return {
		"content-too-short": t("articleBody.summarySkipped.contentTooShort"),
		"content-too-long": t("articleBody.summarySkipped.contentTooLong"),
		"ai-unavailable": t("articleBody.summarySkipped.notUseful"),
		"declined": t("articleBody.summarySkipped.notUseful"),
		"awaiting-reader": t("articleBody.summarySkipped.awaitingReader"),
	};
}

function summarySkipFallback(): string {
	return t("articleBody.summarySkipped.fallback");
}

export function messageForSkip(reason: string | undefined): string {
	if (!reason) return summarySkipFallback();
	const known = RenderedSkipReasonSchema.safeParse(reason);
	return known.success ? summarySkipMessages()[known.data] : summarySkipFallback();
}

export function isCrawlVerdictSkip(reason: string | undefined): boolean {
	return CrawlVerdictSkipReasonSchema.safeParse(reason).success;
}

export function isWithheldSkip(reason: string | undefined): boolean {
	return reason === SUMMARY_WITHHELD_REASON;
}
