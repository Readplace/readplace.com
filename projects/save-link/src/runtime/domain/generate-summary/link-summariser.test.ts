import { noopLogger } from "@packages/logger";
import { MAX_EXCERPT_LENGTH } from "@packages/provider-contracts/article-summary";
import { initLinkSummariser, MAX_SUMMARY_INPUT_CHARS } from "./link-summariser";
import type { CreateAiMessage } from "@packages/ai-message";
import type { MarkSummaryStage } from "./summary-stage.types";
import { PaidLegPermitSchema } from "@packages/provider-contracts/metered-leg-ledger";

function createStubCreateMessage(payload: { summary: string; excerpt?: string }): CreateAiMessage {
	return async () => ({
		content: [{ type: "text", text: JSON.stringify(payload) }],
		usage: { input_tokens: 50, output_tokens: 10, cache_hit_input_tokens: 32, cache_miss_input_tokens: 18 },
	});
}

const permit = PaidLegPermitSchema.parse({ leg: "summary", claimId: "claim-1", inputHash: "hash-1" });
const noopMarkStage: MarkSummaryStage = async () => {};
const identity = (text: string) => text;

describe("initLinkSummariser", () => {
	it("returns kind 'ready' with summary/excerpt/inputTokens/outputTokens on the happy path", async () => {
		const createMessage = createStubCreateMessage({
			summary: "A good summary.",
			excerpt: "Quick blurb.",
		});

		const { summarizeArticle } = initLinkSummariser({
			createMessage,
			markSummaryStage: noopMarkStage,
			logger: noopLogger,
			cleanContent: identity,
			fitSummaryInput: ({ html }) => html,
			isTooShortToSummarize: () => false,
		});

		const result = await summarizeArticle({ permit,
			url: "https://example.com/long",
			textContent: "A long article with lots of content.",
		});

		expect(result).toEqual({
			kind: "ready",
			summary: "A good summary.",
			excerpt: "Quick blurb.",
			inputTokens: 50,
			outputTokens: 10,
			cacheHitInputTokens: 32,
			cacheMissInputTokens: 18,
		});
	});

	it("returns kind 'skipped' with reason='content-too-short' when content is below the threshold", async () => {
		const createMessage = jest.fn();

		const { summarizeArticle } = initLinkSummariser({
			createMessage,
			markSummaryStage: noopMarkStage,
			logger: noopLogger,
			cleanContent: identity,
			fitSummaryInput: ({ html }) => html,
			isTooShortToSummarize: () => true,
		});

		const result = await summarizeArticle({ permit,
			url: "https://example.com/short",
			textContent: "Short article text.",
		});

		expect(result).toEqual({ kind: "skipped", reason: "content-too-short" });
		expect(createMessage).not.toHaveBeenCalled();
	});

	it("returns kind 'skipped' with reason='content-too-long' when DeepSeek refuses the article as longer than its context, logging the size it was sent", async () => {
		const info = jest.fn();
		const { summarizeArticle } = initLinkSummariser({
			createMessage: async () => {
				throw Object.assign(new Error("DeepSeek returned HTTP 400"), { status: 400, code: "context-too-long" });
			},
			markSummaryStage: noopMarkStage,
			logger: { ...noopLogger, info },
			cleanContent: identity,
			fitSummaryInput: () => "fitted input",
			isTooShortToSummarize: () => false,
		});

		const result = await summarizeArticle({ permit,
			url: "https://example.com/too-long",
			textContent: "A very long article.",
		});

		expect(result).toEqual({ kind: "skipped", reason: "content-too-long" });
		expect(info).toHaveBeenCalledWith("[summarize] content too long, skipping", {
			url: "https://example.com/too-long",
			inputChars: "fitted input".length,
		});
	});

	it("lets every other provider error reach the worker, which retries it", async () => {
		const lowBalance = Object.assign(new Error("DeepSeek returned HTTP 402"), { status: 402 });
		const { summarizeArticle } = initLinkSummariser({
			createMessage: async () => {
				throw lowBalance;
			},
			markSummaryStage: noopMarkStage,
			logger: noopLogger,
			cleanContent: identity,
			fitSummaryInput: ({ html }) => html,
			isTooShortToSummarize: () => false,
		});

		await expect(summarizeArticle({ permit,
			url: "https://example.com/low-balance",
			textContent: "A readable article.",
		})).rejects.toBe(lowBalance);
	});

	it("returns kind 'declined' when DeepSeek answers with the 'Summary not available.' sentinel, so the worker retries instead of recording a final skip", async () => {
		const createMessage = createStubCreateMessage({
			summary: "Summary not available.",
			excerpt: "Summary not available.",
		});

		const { summarizeArticle } = initLinkSummariser({
			createMessage,
			markSummaryStage: noopMarkStage,
			logger: noopLogger,
			cleanContent: identity,
			fitSummaryInput: ({ html }) => html,
			isTooShortToSummarize: () => false,
		});

		const result = await summarizeArticle({ permit,
			url: "https://example.com/unavailable",
			textContent: "Content that cannot be summarised.",
		});

		expect(result).toEqual({ kind: "declined" });
	});

	it.each([
		{ answer: "an empty summary", payload: { summary: "" } },
		{ answer: "a whitespace summary", payload: { summary: " \n\t " } },
		{ answer: "a blank summary beside a valid excerpt", payload: { summary: "   ", excerpt: "A readable teaser." } },
	])("returns kind 'unusable-answer' for $answer, so nothing blank is ever marked ready", async ({ payload }) => {
		const { summarizeArticle } = initLinkSummariser({
			createMessage: createStubCreateMessage(payload),
			markSummaryStage: noopMarkStage,
			logger: noopLogger,
			cleanContent: identity,
			fitSummaryInput: ({ html }) => html,
			isTooShortToSummarize: () => false,
		});

		const result = await summarizeArticle({ permit,
			url: "https://example.com/blank",
			textContent: "A readable article.",
		});

		expect(result).toEqual({ kind: "unusable-answer" });
	});

	it("warns about a blank summary with the outcome and token usage, without the reply", async () => {
		const usage = { input_tokens: 607914, output_tokens: 10, cache_hit_input_tokens: 0, cache_miss_input_tokens: 607914 };
		const createMessage: CreateAiMessage = async () => ({
			content: [{ type: "text", text: '{"summary": "  ", "excerpt": "A readable teaser."}' }],
			usage,
		});
		const warn = jest.fn();

		const { summarizeArticle } = initLinkSummariser({
			createMessage,
			markSummaryStage: noopMarkStage,
			logger: { ...noopLogger, warn },
			cleanContent: identity,
			fitSummaryInput: ({ html }) => html,
			isTooShortToSummarize: () => false,
		});

		await summarizeArticle({ permit,
			url: "https://example.com/blank",
			textContent: "A readable article.",
		});

		expect(warn).toHaveBeenCalledWith("[summarize] model answered a blank summary", {
			url: "https://example.com/blank",
			outcome: "unusable-answer",
			usage,
		});
	});

	it("logs token usage with the refusal sentinel without the reply", async () => {
		const raw = '{"summary": "Summary not available.", "excerpt": "Summary not available.", "note": "kept"}';
		const usage = { input_tokens: 44000, output_tokens: 20, cache_hit_input_tokens: 43000, cache_miss_input_tokens: 1000 };
		const createMessage: CreateAiMessage = async () => ({
			content: [{ type: "text", text: raw }],
			usage,
		});
		const info = jest.fn();

		const { summarizeArticle } = initLinkSummariser({
			createMessage,
			markSummaryStage: noopMarkStage,
			logger: { ...noopLogger, info },
			cleanContent: identity,
			fitSummaryInput: ({ html }) => html,
			isTooShortToSummarize: () => false,
		});

		await summarizeArticle({ permit,
			url: "https://example.com/registry",
			textContent: "A registry table with little prose.",
		});

		expect(info).toHaveBeenCalledWith("[summarize] model returned the refusal sentinel", {
			url: "https://example.com/registry",
			usage,
		});
	});

	it("identifies invalid JSON in the warning without logging the reply", async () => {
		const raw = '{"summary": "He said "hi" and left.", "excerpt": "A teaser."}';
		const usage = { input_tokens: 50, output_tokens: 10, cache_hit_input_tokens: 32, cache_miss_input_tokens: 18 };
		const createMessage: CreateAiMessage = async () => ({
			content: [{ type: "text", text: raw }],
			usage,
		});
		const warn = jest.fn();
		const url = "https://example.com/malformed";

		const { summarizeArticle } = initLinkSummariser({
			createMessage,
			markSummaryStage: noopMarkStage,
			logger: { ...noopLogger, warn },
			cleanContent: identity,
			fitSummaryInput: ({ html }) => html,
			isTooShortToSummarize: () => false,
		});

		const result = await summarizeArticle({ permit, url, textContent: "Some article content." });

		expect(result).toEqual({ kind: "unusable-answer" });
		expect(warn).toHaveBeenCalledWith("[summarize] model answer is not the JSON shape asked for", {
			url,
			usage,
			reason: "Model response contains invalid JSON",
		});
	});

	it("returns kind 'unusable-answer' when the answer parses as JSON but is missing the summary field, instead of throwing out of the summariser", async () => {
		const raw = '{"excerpt": "Only a teaser."}';
		const usage = { input_tokens: 50, output_tokens: 10, cache_hit_input_tokens: 32, cache_miss_input_tokens: 18 };
		const createMessage: CreateAiMessage = async () => ({
			content: [{ type: "text", text: raw }],
			usage,
		});
		const warn = jest.fn();
		const url = "https://example.com/missing-summary";

		const { summarizeArticle } = initLinkSummariser({
			createMessage,
			markSummaryStage: noopMarkStage,
			logger: { ...noopLogger, warn },
			cleanContent: identity,
			fitSummaryInput: ({ html }) => html,
			isTooShortToSummarize: () => false,
		});

		const result = await summarizeArticle({ permit, url, textContent: "Some article content." });

		expect(result).toEqual({ kind: "unusable-answer" });
		expect(warn).toHaveBeenCalledWith("[summarize] model answer is not the JSON shape asked for", {
			url,
			usage,
			reason: "Model response does not match the requested schema",
		});
	});

	it("returns kind 'no-text-block' when the response has no text block", async () => {
		const createMessage: CreateAiMessage = async () => ({
			content: [{ type: "tool_use" }],
			usage: { input_tokens: 50, output_tokens: 10, cache_hit_input_tokens: 32, cache_miss_input_tokens: 18 },
		});

		const { summarizeArticle } = initLinkSummariser({
			createMessage,
			markSummaryStage: noopMarkStage,
			logger: noopLogger,
			cleanContent: identity,
			fitSummaryInput: ({ html }) => html,
			isTooShortToSummarize: () => false,
		});

		const result = await summarizeArticle({ permit,
			url: "https://example.com/no-text-block",
			textContent: "Some article content.",
		});

		expect(result).toEqual({ kind: "no-text-block" });
	});

	it("calls markSummaryStage('summary-started') before any AI call", async () => {
		const createMessage = createStubCreateMessage({
			summary: "A summary.",
			excerpt: "A blurb.",
		});
		const order: string[] = [];
		const markSummaryStage: MarkSummaryStage = async ({ stage }) => {
			order.push(`stage:${stage}`);
		};
		const wrappedCreateMessage: CreateAiMessage = async (params) => {
			order.push("createMessage");
			return createMessage(params);
		};

		const { summarizeArticle } = initLinkSummariser({
			createMessage: wrappedCreateMessage,
			markSummaryStage,
			logger: noopLogger,
			cleanContent: identity,
			fitSummaryInput: ({ html }) => html,
			isTooShortToSummarize: () => false,
		});

		await summarizeArticle({ permit,
			url: "https://example.com/x",
			textContent: "Long content.",
		});

		expect(order[0]).toBe("stage:summary-started");
	});

	it("calls markSummaryStage('summary-generating') after the length check but before the AI call", async () => {
		const createMessage = createStubCreateMessage({
			summary: "A summary.",
			excerpt: "A blurb.",
		});
		const order: string[] = [];
		const markSummaryStage: MarkSummaryStage = async ({ stage }) => {
			order.push(`stage:${stage}`);
		};
		const wrappedCreateMessage: CreateAiMessage = async (params) => {
			order.push("createMessage");
			return createMessage(params);
		};

		const { summarizeArticle } = initLinkSummariser({
			createMessage: wrappedCreateMessage,
			markSummaryStage,
			logger: noopLogger,
			cleanContent: identity,
			fitSummaryInput: ({ html }) => html,
			isTooShortToSummarize: () => false,
		});

		await summarizeArticle({ permit,
			url: "https://example.com/x",
			textContent: "Long content.",
		});

		expect(order).toEqual([
			"stage:summary-started",
			"stage:summary-generating",
			"createMessage",
		]);
	});

	it("keeps a model-written excerpt whole past MAX_EXCERPT_LENGTH, so the reader's teaser is never cut mid-sentence", async () => {
		const overLong = `${"word ".repeat(60)}tail`;
		const createMessage = createStubCreateMessage({
			summary: "Body.",
			excerpt: overLong,
		});

		const { summarizeArticle } = initLinkSummariser({
			createMessage,
			markSummaryStage: noopMarkStage,
			logger: noopLogger,
			cleanContent: identity,
			fitSummaryInput: ({ html }) => html,
			isTooShortToSummarize: () => false,
		});

		const result = await summarizeArticle({ permit,
			url: "https://example.com/long",
			textContent: "x",
		});

		expect(result.kind).toBe("ready");
		if (result.kind !== "ready") throw new Error("unreachable");
		expect(overLong.length).toBeGreaterThan(MAX_EXCERPT_LENGTH);
		expect(result.excerpt).toBe(overLong);
	});

	it("derives the excerpt from the summary when the model omits it, instead of discarding the whole result", async () => {
		const createMessage = createStubCreateMessage({ summary: "A good summary." });
		const info = jest.fn();

		const { summarizeArticle } = initLinkSummariser({
			createMessage,
			markSummaryStage: noopMarkStage,
			logger: { ...noopLogger, info },
			cleanContent: identity,
			fitSummaryInput: ({ html }) => html,
			isTooShortToSummarize: () => false,
		});

		const result = await summarizeArticle({ permit,
			url: "https://example.com/no-excerpt",
			textContent: "A long article with lots of content.",
		});

		expect(result).toEqual({
			kind: "ready",
			summary: "A good summary.",
			excerpt: "A good summary.",
			inputTokens: 50,
			outputTokens: 10,
			cacheHitInputTokens: 32,
			cacheMissInputTokens: 18,
		});
		expect(info).toHaveBeenCalledWith(
			"[summarize] no excerpt in response, deriving one from the summary",
			{ url: "https://example.com/no-excerpt" },
		);
	});

	it("derives the excerpt when the model returns a blank one, which would otherwise persist as an empty excerpt", async () => {
		const createMessage = createStubCreateMessage({ summary: "A good summary.", excerpt: "   " });

		const { summarizeArticle } = initLinkSummariser({
			createMessage,
			markSummaryStage: noopMarkStage,
			logger: noopLogger,
			cleanContent: identity,
			fitSummaryInput: ({ html }) => html,
			isTooShortToSummarize: () => false,
		});

		const result = await summarizeArticle({ permit,
			url: "https://example.com/blank-excerpt",
			textContent: "A long article with lots of content.",
		});

		expect(result.kind).toBe("ready");
		if (result.kind !== "ready") throw new Error("unreachable");
		expect(result.excerpt).toBe("A good summary.");
	});

	it("substitutes every prompt placeholder, including the second MAX_EXCERPT_LENGTH the excerpt rule repeats", async () => {
		const createMessage = jest.fn(createStubCreateMessage({ summary: "S.", excerpt: "E." }));

		const { summarizeArticle } = initLinkSummariser({
			createMessage,
			markSummaryStage: noopMarkStage,
			logger: noopLogger,
			cleanContent: identity,
			fitSummaryInput: ({ html }) => html,
			isTooShortToSummarize: () => false,
		});

		await summarizeArticle({ permit, url: "https://example.com/x", textContent: "Long content." });

		const { system } = createMessage.mock.calls[0][0];
		expect(system).not.toMatch(/\{\{[A-Z_]+\}\}/u);
		expect(system).toContain(`Do not exceed ${MAX_EXCERPT_LENGTH} characters under any circumstances.`);
	});

	it("asks for the summary and the excerpt in the article's own language, with English as the fallback", async () => {
		const createMessage = jest.fn(createStubCreateMessage({ summary: "S.", excerpt: "E." }));

		const { summarizeArticle } = initLinkSummariser({
			createMessage,
			markSummaryStage: noopMarkStage,
			logger: noopLogger,
			cleanContent: identity,
			fitSummaryInput: ({ html }) => html,
			isTooShortToSummarize: () => false,
		});

		await summarizeArticle({ permit, url: "https://example.com/x", textContent: "Long content." });

		const { system } = createMessage.mock.calls[0][0];
		expect(system).toContain(
			"Write the summary and the excerpt in the same language: the language of the article's main content.",
		);
		expect(system).toContain(
			"If the main content has no clear primary language, or you cannot write well in it, write both in English.",
		);
	});

	it("names the summary feature on the DeepSeek request", async () => {
		const createMessage = jest.fn(createStubCreateMessage({ summary: "S.", excerpt: "E." }));

		const { summarizeArticle } = initLinkSummariser({
			createMessage,
			markSummaryStage: noopMarkStage,
			logger: noopLogger,
			cleanContent: identity,
			fitSummaryInput: ({ html }) => html,
			isTooShortToSummarize: () => false,
		});

		await summarizeArticle({ permit, url: "https://example.com/x", textContent: "Long content." });

		expect(createMessage.mock.calls[0][0].feature).toBe("summary");
	});

	it("flattens paragraph breaks out of a derived excerpt, which must be a single blurb", async () => {
		const createMessage = createStubCreateMessage({ summary: "First point.\n\nSecond point." });

		const { summarizeArticle } = initLinkSummariser({
			createMessage,
			markSummaryStage: noopMarkStage,
			logger: noopLogger,
			cleanContent: identity,
			fitSummaryInput: ({ html }) => html,
			isTooShortToSummarize: () => false,
		});

		const result = await summarizeArticle({ permit,
			url: "https://example.com/paragraphs",
			textContent: "x",
		});

		expect(result.kind).toBe("ready");
		if (result.kind !== "ready") throw new Error("unreachable");
		expect(result.summary).toBe("First point.\n\nSecond point.");
		expect(result.excerpt).toBe("First point. Second point.");
	});

	it("clips a derived excerpt to MAX_EXCERPT_LENGTH so an over-long summary cannot violate the contract", async () => {
		const createMessage = createStubCreateMessage({ summary: `${"word ".repeat(60)}tail` });


		const { summarizeArticle } = initLinkSummariser({
			createMessage,
			markSummaryStage: noopMarkStage,
			logger: noopLogger,
			cleanContent: identity,
			fitSummaryInput: ({ html }) => html,
			isTooShortToSummarize: () => false,
		});

		const result = await summarizeArticle({ permit,
			url: "https://example.com/no-excerpt-long",
			textContent: "x",
		});

		expect(result.kind).toBe("ready");
		if (result.kind !== "ready") throw new Error("unreachable");
		expect(result.excerpt.length).toBeLessThanOrEqual(MAX_EXCERPT_LENGTH);
		expect(result.excerpt.endsWith("…")).toBe(true);
	});

	it("hard-cuts a derived excerpt whose summary has no whitespace to cut on", async () => {
		const noSpaces = "x".repeat(200);
		const createMessage = createStubCreateMessage({ summary: noSpaces });

		const { summarizeArticle } = initLinkSummariser({
			createMessage,
			markSummaryStage: noopMarkStage,
			logger: noopLogger,
			cleanContent: identity,
			fitSummaryInput: ({ html }) => html,
			isTooShortToSummarize: () => false,
		});

		const result = await summarizeArticle({ permit,
			url: "https://example.com/no-spaces",
			textContent: "x",
		});

		expect(result.kind).toBe("ready");
		if (result.kind !== "ready") throw new Error("unreachable");
		expect(result.excerpt).toBe(`${"x".repeat(MAX_EXCERPT_LENGTH - 1)}…`);
	});

	it("sends the fitted summary input as the message content", async () => {
		const createMessage = jest.fn<ReturnType<CreateAiMessage>, Parameters<CreateAiMessage>>(async () => ({
			content: [{ type: "text", text: JSON.stringify({ summary: "A summary.", excerpt: "Blurb." }) }],
			usage: { input_tokens: 50, output_tokens: 10 },
		}));
		const fitSummaryInput = jest.fn((input: { html: string; maxChars: number }) => `fitted ${input.html} within ${input.maxChars}`);

		const { summarizeArticle } = initLinkSummariser({
			createMessage,
			markSummaryStage: noopMarkStage,
			logger: noopLogger,
			cleanContent: () => "cleaned text",
			fitSummaryInput,
			isTooShortToSummarize: () => false,
		});

		await summarizeArticle({ permit,
			url: "https://example.com/book",
			textContent: "<h2>Chapter</h2>",
		});

		const [request] = createMessage.mock.calls[0];
		const [message] = request.messages;
		expect(message.content).toBe(`fitted <h2>Chapter</h2> within ${MAX_SUMMARY_INPUT_CHARS}`);
	});

	it("passes article content as the user message to createMessage", async () => {
		const createMessage = jest.fn().mockResolvedValue({
			content: [{ type: "text", text: JSON.stringify({ summary: "A summary.", excerpt: "Blurb." }) }],
			usage: { input_tokens: 50, output_tokens: 10, cache_hit_input_tokens: 32, cache_miss_input_tokens: 18 },
		});

		const { summarizeArticle } = initLinkSummariser({
			createMessage,
			markSummaryStage: noopMarkStage,
			logger: noopLogger,
			cleanContent: identity,
			fitSummaryInput: ({ html }) => html,
			isTooShortToSummarize: () => false,
		});

		await summarizeArticle({ permit,
			url: "https://example.com/article",
			textContent: "Some article content about prompt injection.",
		});

		expect(createMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				messages: [{
					role: "user",
					content: "Some article content about prompt injection.",
				}],
			}),
		);
	});
});
