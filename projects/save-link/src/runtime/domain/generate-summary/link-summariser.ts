import { readFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert";
import { z } from "zod";
import type { Logger } from "@packages/logger";
import { type CreateAiMessage, DEEPSEEK_FEATURES, isContextTooLongError, parseModelJson } from "@packages/ai-message";
import type { MarkSummaryStage } from "./summary-stage.types";
import { MAX_EXCERPT_LENGTH, MAX_SUMMARY_LENGTH } from "@packages/provider-contracts/article-summary";
import type { PaidLegPermit } from "@packages/provider-contracts/metered-leg-ledger";
import { DEEPSEEK_CONTEXT_TOKENS } from "../select-content/deepseek-limits";

const SUMMARY_MAX_OUTPUT_TOKENS = 10240;
export const MAX_SUMMARY_INPUT_CHARS = Math.floor(
	(DEEPSEEK_CONTEXT_TOKENS - SUMMARY_MAX_OUTPUT_TOKENS) * 3 * 0.85,
);

const SUMMARIZE_PROMPT = readFileSync(
	join(__dirname, "summarize-prompt.md"),
	"utf-8",
)
	.replaceAll("{{MAX_SUMMARY_LENGTH}}", String(MAX_SUMMARY_LENGTH))
	.replaceAll("{{MAX_EXCERPT_LENGTH}}", String(MAX_EXCERPT_LENGTH));

assert(
	!/\{\{[A-Z_]+\}\}/u.test(SUMMARIZE_PROMPT),
	"summarize-prompt.md has an unsubstituted placeholder",
);

const SummaryPayload = z.object({
	summary: z.string(),
	excerpt: z.string().optional(),
});

export type SummarizeResult =
	| {
			kind: "ready";
			summary: string;
			excerpt: string;
			inputTokens: number;
			outputTokens: number;
			cacheHitInputTokens?: number;
			cacheMissInputTokens?: number;
		}
	| { kind: "skipped"; reason: "content-too-short" | "content-too-long" }
	| { kind: "declined" }
	| { kind: "no-text-block" }
	| { kind: "unusable-answer" };

export type SummarizeArticle = (params: {
	url: string;
	textContent: string;
	permit: PaidLegPermit;
}) => Promise<SummarizeResult>;

function clipExcerpt(text: string): string {
	if (text.length <= MAX_EXCERPT_LENGTH) return text;
	const slice = text.slice(0, MAX_EXCERPT_LENGTH - 1);
	const lastSpace = slice.lastIndexOf(" ");
	const cut = lastSpace > 0 ? slice.slice(0, lastSpace) : slice;
	return `${cut.trimEnd()}…`;
}

export function initLinkSummariser(deps: {
	createMessage: CreateAiMessage;
	markSummaryStage: MarkSummaryStage;
	logger: Logger;
	cleanContent: (html: string) => string;
	isTooShortToSummarize: (cleanedText: string) => boolean;
	fitSummaryInput: (input: { html: string; maxChars: number }) => string;
}): { summarizeArticle: SummarizeArticle } {
	const summarizeArticle: SummarizeArticle = async (params) => {
		await deps.markSummaryStage({ url: params.url, stage: "summary-started" });

		const cleanedContent = deps.cleanContent(params.textContent);
		const visibleLength = cleanedContent.replace(/\s/g, "").length;

		if (deps.isTooShortToSummarize(cleanedContent)) {
			deps.logger.info("[summarize] content too short, skipping", { url: params.url, visibleLength });
			return { kind: "skipped", reason: "content-too-short" };
		}

		await deps.markSummaryStage({ url: params.url, stage: "summary-generating" });
		const input = deps.fitSummaryInput({ html: params.textContent, maxChars: MAX_SUMMARY_INPUT_CHARS });
		let response: Awaited<ReturnType<CreateAiMessage>>;
		try {
			response = await deps.createMessage({
				feature: DEEPSEEK_FEATURES.summary,
				max_tokens: 10240,
				system: SUMMARIZE_PROMPT,
				messages: [{ role: "user", content: input }],
			});
		} catch (error) {
			if (!isContextTooLongError(error)) throw error;
			deps.logger.info("[summarize] content too long, skipping", { url: params.url, inputChars: input.length });
			return { kind: "skipped", reason: "content-too-long" };
		}

		const answer = parseModelJson(SummaryPayload, response);
		if (answer.kind === "no-text") {
			deps.logger.info("[summarize] no text block in response", { url: params.url });
			return { kind: "no-text-block" };
		}
		if (answer.kind === "malformed") {
			deps.logger.warn("[summarize] model answer is not the JSON shape asked for", {
				url: params.url,
				usage: response.usage,
				reason: answer.error.message,
			});
			return { kind: "unusable-answer" };
		}
		const parsed = answer.value;
		const summary = parsed.summary.trim();
		if (summary === "Summary not available.") {
			deps.logger.info("[summarize] model returned the refusal sentinel", {
				url: params.url,
				usage: response.usage,
			});
			return { kind: "declined" };
		}
		if (summary === "") {
			deps.logger.warn("[summarize] model answered a blank summary", {
				url: params.url,
				outcome: "unusable-answer",
				usage: response.usage,
			});
			return { kind: "unusable-answer" };
		}

		const written = parsed.excerpt?.trim();
		if (!written) {
			deps.logger.info("[summarize] no excerpt in response, deriving one from the summary", {
				url: params.url,
			});
		}
		const excerpt = written ? written : clipExcerpt(summary.replace(/\s+/gu, " "));

		return {
			kind: "ready",
			summary,
			excerpt,
			inputTokens: response.usage.input_tokens,
			outputTokens: response.usage.output_tokens,
			cacheHitInputTokens: response.usage.cache_hit_input_tokens,
			cacheMissInputTokens: response.usage.cache_miss_input_tokens,
		};
	};

	return { summarizeArticle };
}
