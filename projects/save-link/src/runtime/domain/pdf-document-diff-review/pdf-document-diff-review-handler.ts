import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { type DeepseekCallFailedLogLine, describeAiProviderError, deepseekCallFailedLogLine } from "@packages/ai-message";
import type { Logger } from "@packages/logger";
import { applyDecisions, type ReviewDecision } from "./apply-decisions";
import { buildDiffEntries } from "./build-diff-entries";
import {
	evaluateGuardrails,
	type GuardrailRejection,
} from "../pdf-page-llm-cleanup/guardrails";
import type {
	DiffDecision,
	DiffEntry,
	PdfDocumentDiffReviewInput,
	PdfDocumentDiffReviewOutput,
	ReviewDocumentWithLlm,
} from "./pdf-document-diff-review-handler.types";

const DIFF_REVIEW_PROMPT = readFileSync(join(__dirname, "diff-review-prompt.md"), "utf-8");

const MAX_TOKENS_PER_CALL = 100_000;
const CHARS_PER_TOKEN = 4;
const TOKEN_BUDGET_CHARS = MAX_TOKENS_PER_CALL * CHARS_PER_TOKEN;
const MAX_DIFFS_PER_CALL = 256;

/* Adjacent-page context window. Stage 2 sees the last/first N paragraphs of
 * neighbouring pages so a mid-sentence page break isn't flagged as an error.
 * Three paragraphs is a balance: enough to disambiguate a sentence
 * continuation, not so much that a 75-page document blows the token budget. */
const ADJACENT_PARAGRAPHS = 3;

const InputSchema = z.object({
	pages: z.array(z.object({
		pageIndex: z.number().int().min(0),
		originalText: z.string(),
		cleanedText: z.string(),
	})),
});

const DecisionSchema = z.object({
	diff_id: z.number(),
	decision: z.enum(["APPROVE", "REJECT", "MODIFY", "NEW"]),
	pageIndex: z.number().int().min(0).optional(),
	original: z.string().optional(),
	replacement: z.string().optional(),
	reason: z.string().optional(),
});

const ResponseSchema = z.object({
	decisions: z.array(DecisionSchema),
});

export function initPdfDocumentDiffReviewHandler(deps: {
	reviewDocumentWithLlm: ReviewDocumentWithLlm;
	logger: Logger;
	deepseekCallFailedLog: Logger.Typed<DeepseekCallFailedLogLine>;
}): (rawInput: unknown) => Promise<PdfDocumentDiffReviewOutput> {
	const { reviewDocumentWithLlm, logger, deepseekCallFailedLog } = deps;

	return async (rawInput) => {
		const input: PdfDocumentDiffReviewInput = InputSchema.parse(rawInput);
		const t0 = Date.now();
		logger.info(`[pdf-document-diff-review] start pages=${input.pages.length}`);

		const entries = buildDiffEntries(input.pages);
		if (entries.length === 0) {
			logger.info(`[pdf-document-diff-review] no diffs to review — passing cleanedText through dt=${Date.now() - t0}ms`);
			return {
				pages: input.pages.map((p) => ({ pageIndex: p.pageIndex, finalText: p.cleanedText })),
				applied: false,
				providerFailed: false,
			};
		}

		const chunks = chunkPagesByPayloadSize(input.pages, entries)
			.flatMap((chunk) => splitByDiffCount(chunk, MAX_DIFFS_PER_CALL));
		logger.info(`[pdf-document-diff-review] entries=${entries.length} chunks=${chunks.length}`);

		const allDecisions: ReviewDecision[] = [];
		const tokens = { input: 0, output: 0 };
		let reviewed = false;
		let totalCacheHitInputTokens: number | undefined = 0;
		let totalCacheMissInputTokens: number | undefined = 0;

		async function review(chunk: PageChunk, canSplit: boolean): Promise<void> {
			const result = await reviewDocumentWithLlm({
				systemPrompt: DIFF_REVIEW_PROMPT,
				userMessage: buildUserMessage({ allPages: input.pages, chunk }),
				maxTokens: 8192,
			});
			tokens.input += result.tokens.input;
			tokens.output += result.tokens.output;
			totalCacheHitInputTokens = sumTokens(totalCacheHitInputTokens, result.tokens.cacheHitInput);
			totalCacheMissInputTokens = sumTokens(totalCacheMissInputTokens, result.tokens.cacheMissInput);

			const parsed = parseDecisions(result.text);
			if (parsed !== null) {
				reviewed = true;
				allDecisions.push(...decisionsForChunk({ chunk, entries, decisions: parsed }));
			} else if (canSplit && chunk.entries.length > 1) {
				logger.warn(`[pdf-document-diff-review] malformed model response diffs=${chunk.entries.length} — retrying in halves`);
				for (const half of splitByDiffCount(chunk, Math.ceil(chunk.entries.length / 2))) {
					await review(half, false);
				}
			} else {
				logger.warn(`[pdf-document-diff-review] malformed model response diffs=${chunk.entries.length} — keeping cleanedText for this batch`);
				for (const entry of chunk.entries) {
					allDecisions.push({ diff_id: entry.diff_id, decision: "KEEP_CLEANED" });
				}
			}
		}

		try {
			for (const chunk of chunks) await review(chunk, true);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			logger.warn(`[pdf-document-diff-review] LLM call failed reason=${message} — falling back to cleanedText`);
			const failure = describeAiProviderError(error);
			if (failure.kind !== "unknown") {
				deepseekCallFailedLog.error(deepseekCallFailedLogLine({
					feature: "pdf-document-diff-review",
					failure,
					ids: {},
				}));
			}
			return fallbackToCleanedText({ input, providerFailed: true, tokens });
		}

		if (!reviewed) return fallbackToCleanedText({ input, providerFailed: false, tokens });

		const { pages: finalPages, log } = applyDecisions({
			pages: input.pages,
			entries,
			decisions: allDecisions,
		});

		// Whole-document guardrail: concatenate originals vs finals (with a
		// blank-line separator) and apply the same length / digit / whitespace
		// checks that Stage 1 uses per page. If the model's decisions taken
		// together would mutate the document beyond the conservative envelope,
		// drop the whole pass back to Stage 1 cleanedText rather than ship a
		// suspect document.
		const documentBefore = input.pages.map((p) => p.originalText).join("\n\n");
		const documentAfter = finalPages.map((p) => p.finalText).join("\n\n");
		const rejection: GuardrailRejection | null = evaluateGuardrails({
			before: documentBefore,
			after: documentAfter,
		});
		if (rejection !== null) {
			logger.warn(`[pdf-document-diff-review] document-level guardrail rejected reason=${rejection} — falling back to cleanedText`);
			return fallbackToCleanedText({ input, providerFailed: false, tokens });
		}

		logger.info(`[pdf-document-diff-review] applied=${log.applied} modified=${log.modified} rejected=${log.rejected} newApplied=${log.newApplied} skipped=${log.skippedReasons.length} inputTokens=${tokens.input} outputTokens=${tokens.output} cacheHitInputTokens=${totalCacheHitInputTokens ?? "unknown"} cacheMissInputTokens=${totalCacheMissInputTokens ?? "unknown"} dt=${Date.now() - t0}ms`);
		return {
			pages: finalPages,
			applied: true,
			providerFailed: false,
			tokens,
		};
	};
}

function sumTokens(total: number | undefined, value: number | undefined): number | undefined {
	if (total === undefined) return undefined;
	if (value === undefined) return undefined;
	return total + value;
}

function fallbackToCleanedText(params: {
	input: PdfDocumentDiffReviewInput;
	providerFailed: boolean;
	tokens: { input: number; output: number };
}): PdfDocumentDiffReviewOutput {
	return {
		pages: params.input.pages.map((p) => ({ pageIndex: p.pageIndex, finalText: p.cleanedText })),
		applied: false,
		providerFailed: params.providerFailed,
		...(params.tokens.input + params.tokens.output > 0 ? { tokens: params.tokens } : {}),
	};
}

function parseDecisions(text: string): DiffDecision[] | null {
	try {
		const parsed = ResponseSchema.parse(JSON.parse(text));
		return parsed.decisions.map((d) => ({ ...d }));
	} catch {
		return null;
	}
}

interface PageChunk {
	readonly pages: ReadonlyArray<PdfDocumentDiffReviewInput["pages"][number]>;
	readonly entries: ReadonlyArray<DiffEntry>;
}

function splitByDiffCount(chunk: PageChunk, limit: number): PageChunk[] {
	if (chunk.entries.length <= limit) return [chunk];
	const batches: PageChunk[] = [];
	for (let i = 0; i < chunk.entries.length; i += limit) {
		const entries = chunk.entries.slice(i, i + limit);
		const pageIndices = new Set(entries.map((entry) => entry.pageIndex));
		batches.push({ entries, pages: chunk.pages.filter((page) => pageIndices.has(page.pageIndex)) });
	}
	return batches;
}

function decisionsForChunk(params: {
	chunk: PageChunk;
	entries: readonly DiffEntry[];
	decisions: readonly DiffDecision[];
}): DiffDecision[] {
	const ids = new Set(params.chunk.entries.map((entry) => entry.diff_id));
	const wholePages = new Set(params.chunk.pages.map((page) => page.pageIndex));
	for (const entry of params.entries) {
		if (!ids.has(entry.diff_id)) wholePages.delete(entry.pageIndex);
	}
	return params.decisions.filter((decision) => decision.decision === "NEW"
		? decision.pageIndex !== undefined && wholePages.has(decision.pageIndex)
		: ids.has(decision.diff_id));
}

function chunkPagesByPayloadSize(
	pages: PdfDocumentDiffReviewInput["pages"],
	entries: ReadonlyArray<DiffEntry>,
): PageChunk[] {
	const chunks: PageChunk[] = [];
	let currentPages: typeof pages[number][] = [];
	let currentEntries: DiffEntry[] = [];
	let currentChars = 0;
	for (const page of pages) {
		const pageEntries = entries.filter((e) => e.pageIndex === page.pageIndex);
		const pageChars = estimatePagePayloadChars(page, pageEntries);
		if (pageChars > TOKEN_BUDGET_CHARS && currentPages.length === 0) {
			// A single page already overflows the budget. We still send it on
			// its own — DeepSeek will truncate or error, and the fallback path
			// at the handler level catches that. Bailing here would silently
			// drop a too-large page from review entirely.
			chunks.push({ pages: [page], entries: pageEntries });
			continue;
		}
		if (currentChars + pageChars > TOKEN_BUDGET_CHARS && currentPages.length > 0) {
			chunks.push({ pages: currentPages, entries: currentEntries });
			currentPages = [];
			currentEntries = [];
			currentChars = 0;
		}
		currentPages.push(page);
		currentEntries.push(...pageEntries);
		currentChars += pageChars;
	}
	if (currentPages.length > 0) {
		chunks.push({ pages: currentPages, entries: currentEntries });
	}
	return chunks;
}

function estimatePagePayloadChars(
	page: PdfDocumentDiffReviewInput["pages"][number],
	entries: ReadonlyArray<DiffEntry>,
): number {
	const entryChars = entries.reduce((acc, e) => acc + e.contextBefore.length + e.original.length + e.replacement.length + e.contextAfter.length + 100, 0);
	return page.cleanedText.length + entryChars;
}

function buildUserMessage(params: {
	readonly allPages: PdfDocumentDiffReviewInput["pages"];
	readonly chunk: PageChunk;
}): string {
	const pagesByIndex = new Map(params.allPages.map((p) => [p.pageIndex, p]));
	const pagesPayload = params.chunk.pages.map((page) => {
		const preceding = pagesByIndex.get(page.pageIndex - 1);
		const following = pagesByIndex.get(page.pageIndex + 1);
		return {
			pageIndex: page.pageIndex,
			cleanedText: page.cleanedText,
			...(preceding ? { precedingTail: tailParagraphs(preceding.cleanedText, ADJACENT_PARAGRAPHS) } : {}),
			...(following ? { followingHead: headParagraphs(following.cleanedText, ADJACENT_PARAGRAPHS) } : {}),
		};
	});
	return JSON.stringify({
		pages: pagesPayload,
		diffs: params.chunk.entries,
	});
}

function tailParagraphs(text: string, n: number): string {
	const paragraphs = text.split(/\n\s*\n/);
	return paragraphs.slice(-n).join("\n\n");
}

function headParagraphs(text: string, n: number): string {
	const paragraphs = text.split(/\n\s*\n/);
	return paragraphs.slice(0, n).join("\n\n");
}
