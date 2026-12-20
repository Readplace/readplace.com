import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { parseHTML } from "linkedom";
import { checkDigitsPreserved } from "../pdf-page-llm-cleanup/guardrails";
import { type DeepseekCallFailedLogLine, describeAiProviderError, deepseekCallFailedLogLine, estimateOutputTokens } from "@packages/ai-message";
import type { Logger } from "@packages/logger";
import { escapeHtmlText } from "@packages/crawl-article";
import { sanitizeFragment } from "../article-parser/sanitize-fragment";
import type {
	ConvertPageToHtmlWithLlm,
	PdfPageHtmlConvertInput,
	PdfPageHtmlConvertOutput,
} from "./pdf-page-html-convert-handler.types";

const CONVERT_PROMPT = readFileSync(join(__dirname, "convert-to-html-prompt.md"), "utf-8");

const InputSchema = z.object({
	pageIndex: z.number().int().min(0),
	pageText: z.string(),
});

/* Stage 3 wraps the text in markup, so its output is always longer than its
 * input implies: tags, attributes and entities add 30-60% on prose and more on
 * table- or list-heavy pages. A 2x multiple measured short — a 1,034-character
 * Adobe sample page truncated at exactly its 517-token cap — so the multiple
 * has to cover the markup as well as the text. Final cap to the DeepSeek 8192
 * output ceiling happens at the adapter layer. */
const HTML_CONVERT_TOKEN_HEADROOM = 3;

/* Minimum fraction of the input's visible text that must survive in the
 * sanitised HTML's text content. Anything below this and we assume the
 * model summarised, paraphrased, or hallucinated — fall back to the
 * paragraph wrapper so the reader still gets the original text. */
const MIN_TEXT_RETENTION = 0.7;

export function initPdfPageHtmlConvertHandler(deps: {
	convertPageToHtmlWithLlm: ConvertPageToHtmlWithLlm;
	logger: Logger;
	deepseekCallFailedLog: Logger.Typed<DeepseekCallFailedLogLine>;
}): (rawInput: unknown) => Promise<PdfPageHtmlConvertOutput> {
	const { convertPageToHtmlWithLlm, logger, deepseekCallFailedLog } = deps;

	return async (rawInput) => {
		const input: PdfPageHtmlConvertInput = InputSchema.parse(rawInput);
		const t0 = Date.now();
		logger.info(`[pdf-page-html-convert] start page=${input.pageIndex} chars=${input.pageText.length}`);

		if (input.pageText.trim().length === 0) {
			logger.info(`[pdf-page-html-convert] empty input page=${input.pageIndex} — emitting empty fragment`);
			return { pageIndex: input.pageIndex, semanticHtml: "", applied: false, providerFailed: false };
		}

		let result: Awaited<ReturnType<ConvertPageToHtmlWithLlm>>;
		try {
			result = await convertPageToHtmlWithLlm({
				systemPrompt: CONVERT_PROMPT,
				userText: input.pageText,
				maxTokens: estimateOutputTokens({ text: input.pageText, headroom: HTML_CONVERT_TOKEN_HEADROOM }),
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			logger.warn(`[pdf-page-html-convert] LLM call failed page=${input.pageIndex} reason=${message} dt=${Date.now() - t0}ms — falling back to <p> wrap`);
			const failure = describeAiProviderError(error);
			if (failure.kind !== "unknown") {
				deepseekCallFailedLog.error(deepseekCallFailedLogLine({
					feature: "pdf-page-html-convert",
					failure,
					ids: { pageIndex: input.pageIndex },
				}));
			}
			return { ...paragraphFallback(input), providerFailed: true };
		}

		const stripped = stripModelFences(result.text);
		const sanitised = sanitizeFragment(stripped, "model");
		const rejection = guardrailReason({ pageText: input.pageText, semanticHtml: sanitised });
		if (rejection !== null) {
			logger.warn(`[pdf-page-html-convert] guardrail rejected page=${input.pageIndex} reason=${rejection} inputLen=${input.pageText.length} outputLen=${sanitised.length} dt=${Date.now() - t0}ms — falling back to <p> wrap`);
			return {
				...paragraphFallback(input),
				providerFailed: false,
				tokens: { input: result.tokens.input, output: result.tokens.output },
			};
		}

		logger.info(`[pdf-page-html-convert] applied page=${input.pageIndex} inputLen=${input.pageText.length} outputLen=${sanitised.length} inputTokens=${result.tokens.input} outputTokens=${result.tokens.output} cacheHitInputTokens=${result.tokens.cacheHitInput ?? "unknown"} cacheMissInputTokens=${result.tokens.cacheMissInput ?? "unknown"} dt=${Date.now() - t0}ms`);
		return {
			pageIndex: input.pageIndex,
			semanticHtml: sanitised,
			applied: true,
			providerFailed: false,
			tokens: { input: result.tokens.input, output: result.tokens.output },
		};
	};
}

/* The model occasionally wraps its output in ```html … ``` fences despite
 * the prompt forbidding Markdown. Trim those off before sanitising so the
 * sanitiser sees the real HTML. */
function stripModelFences(text: string): string {
	const trimmed = text.trim();
	const fencePattern = /^```(?:html|xml)?\s*\n?([\s\S]*?)\n?```\s*$/i;
	const match = trimmed.match(fencePattern);
	if (match !== null) return match[1].trim();
	return trimmed;
}

/* Fallback when the LLM call fails or the model's output fails guardrails:
 * wrap each non-empty paragraph of the original text in a marker `<p>` so
 * the reader still sees the cleaned OCR text, just without semantic
 * structure. The class matches what `rewrapAsTesseractHtml` would have
 * produced before Stage 3 existed, so downstream CSS keeps working. */
function paragraphFallback(input: PdfPageHtmlConvertInput): Omit<PdfPageHtmlConvertOutput, "providerFailed"> {
	const html = input.pageText
		.split(/\n\s*\n/)
		.map((paragraph) => paragraph.trim())
		.filter((paragraph) => paragraph.length > 0)
		.map((paragraph) => `<p class="ocr-tesseract">${escapeHtmlText(paragraph)}</p>`)
		.join("");
	return { pageIndex: input.pageIndex, semanticHtml: html, applied: false };
}

function guardrailReason(params: { pageText: string; semanticHtml: string }): string | null {
	if (params.semanticHtml.length === 0) return "empty-output";
	const { document } = parseHTML(`<html><body>${params.semanticHtml}</body></html>`);
	for (const list of document.querySelectorAll("ol")) {
		for (const [i, item] of Array.from(list.children).entries()) item.prepend(`${i + 1}. `);
	}
	for (const cell of document.querySelectorAll("td, th, br")) cell.after(" ");

	const before = params.pageText.trim();
	const after = document.body.innerText;
	const retention = visibleTextLength(after) / visibleTextLength(before);
	if (retention < MIN_TEXT_RETENTION) return "text-loss-exceeded";
	const withoutFolio = before.replace(/^\d+\s*\n|\n\s*\d+$/u, "");
	if (!checkDigitsPreserved({ before, after }) && !checkDigitsPreserved({ before: withoutFolio, after })) {
		return "digits-mutated";
	}
	if (missingPassage({ before, after })) return "missing-passage";
	return null;
}

function missingPassage({ before, after }: { before: string; after: string }): boolean {
	const words = (text: string) => text.normalize("NFC").toLowerCase().matchAll(/\p{L}[\p{L}\p{M}]*/gu);
	const remaining = new Map<string, number>();
	for (const [word] of words(after)) remaining.set(word, (remaining.get(word) ?? 0) + 1);
	let missing = 0;
	for (const [word] of words(before)) {
		const count = remaining.get(word);
		if (count) {
			remaining.set(word, count - 1);
			missing = 0;
		} else if (++missing >= 6) {
			return true;
		}
	}
	return false;
}

function visibleTextLength(text: string): number {
	return text.replace(/\s+/g, "").length;
}
