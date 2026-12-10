import { SummarySkipReasonSchema } from "@packages/article-state-types";
import { SUMMARY_WITHHELD_REASON } from "@packages/domain/article";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchReader } from "@packages/translations/hutch-reader";
import type { z } from "zod";

const { t } = translator(hutchReader, DEFAULT_LOCALE);

const CRAWL_VERDICT_REASONS = ["crawl-unsupported", "crawl-failed"] as const;
const CrawlVerdictSkipReasonSchema = SummarySkipReasonSchema.extract(CRAWL_VERDICT_REASONS);
const RenderedSkipReasonSchema = SummarySkipReasonSchema.exclude(CRAWL_VERDICT_REASONS);

const SUMMARY_SKIP_MESSAGES: Record<z.infer<typeof RenderedSkipReasonSchema>, string> = {
	"content-too-short": t("articleBody.summarySkipped.contentTooShort"),
	"ai-unavailable": t("articleBody.summarySkipped.notUseful"),
	"declined": t("articleBody.summarySkipped.notUseful"),
	"awaiting-reader": t("articleBody.summarySkipped.awaitingReader"),
};

const SUMMARY_SKIP_FALLBACK = t("articleBody.summarySkipped.fallback");

export function messageForSkip(reason: string | undefined): string {
	if (!reason) return SUMMARY_SKIP_FALLBACK;
	const known = RenderedSkipReasonSchema.safeParse(reason);
	return known.success ? SUMMARY_SKIP_MESSAGES[known.data] : SUMMARY_SKIP_FALLBACK;
}

export function isCrawlVerdictSkip(reason: string | undefined): boolean {
	return CrawlVerdictSkipReasonSchema.safeParse(reason).success;
}

export function isWithheldSkip(reason: string | undefined): boolean {
	return reason === SUMMARY_WITHHELD_REASON;
}
