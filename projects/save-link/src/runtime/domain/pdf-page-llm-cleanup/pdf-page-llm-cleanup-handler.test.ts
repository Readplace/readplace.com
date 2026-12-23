import { noopLogger, Logger } from "@packages/logger";
import { initPdfPageLlmCleanupHandler } from "./pdf-page-llm-cleanup-handler";
import type { CleanupPageWithLlm } from "./pdf-page-llm-cleanup-handler.types";

function stubLlm(
	text: string,
	tokens: Awaited<ReturnType<CleanupPageWithLlm>>["tokens"] = { input: 100, output: 50, cacheHitInput: 64, cacheMissInput: 36 },
): CleanupPageWithLlm {
	return async () => ({ text, tokens });
}

function capturingLogger(): { logger: Logger; messages: string[] } {
	const messages: string[] = [];
	const record = (msg: unknown) => { messages.push(String(msg)); };
	return {
		logger: Logger.from({ info: record, warn: record, error: record, debug: record }),
		messages,
	};
}

describe("initPdfPageLlmCleanupHandler", () => {
	it("returns the cleaned text with applied=true when guardrails pass", async () => {
		const handler = initPdfPageLlmCleanupHandler({
			deepseekCallFailedLog: noopLogger,
			cleanupPageWithLlm: stubLlm("Repository of the Reading Room."),
			logger: noopLogger,
		});

		const result = await handler({ pageIndex: 3, ocrText: "Vepository of the Reading Room." });

		expect(result).toEqual({
			pageIndex: 3,
			cleanedText: "Repository of the Reading Room.",
			applied: true,
			providerFailed: false,
			tokens: { input: 100, output: 50 },
		});
	});

	it("logs the cache hit/miss split of the input tokens it spent", async () => {
		const { logger, messages } = capturingLogger();
		const handler = initPdfPageLlmCleanupHandler({
			deepseekCallFailedLog: noopLogger,
			cleanupPageWithLlm: stubLlm("Repository of the Reading Room."),
			logger,
		});

		await handler({ pageIndex: 3, ocrText: "Vepository of the Reading Room." });

		const applied = messages.find((m) => m.includes("] applied"));
		expect(applied).toContain("inputTokens=100");
		expect(applied).toContain("cacheHitInputTokens=64");
		expect(applied).toContain("cacheMissInputTokens=36");
	});

	it("logs the cache split as unknown when the provider reports no split", async () => {
		const { logger, messages } = capturingLogger();
		const handler = initPdfPageLlmCleanupHandler({
			deepseekCallFailedLog: noopLogger,
			cleanupPageWithLlm: stubLlm("Repository of the Reading Room.", { input: 100, output: 50 }),
			logger,
		});

		await handler({ pageIndex: 3, ocrText: "Vepository of the Reading Room." });

		const applied = messages.find((m) => m.includes("] applied"));
		expect(applied).toContain("inputTokens=100");
		expect(applied).toContain("cacheHitInputTokens=unknown");
		expect(applied).toContain("cacheMissInputTokens=unknown");
	});

	it("returns the original text with applied=false when the model rewrites too much (length-delta)", async () => {
		const original = "x".repeat(200);
		const tooShort = "x".repeat(50);
		const handler = initPdfPageLlmCleanupHandler({
			deepseekCallFailedLog: noopLogger,
			cleanupPageWithLlm: stubLlm(tooShort),
			logger: noopLogger,
		});

		const result = await handler({ pageIndex: 1, ocrText: original });

		expect(result.applied).toBe(false);
		expect(result.providerFailed).toBe(false);
		expect(result.cleanedText).toBe(original);
		// Token usage is still surfaced when guardrails reject (the call did happen).
		expect(result.tokens).toEqual({ input: 100, output: 50 });
	});

	it("returns the original text with applied=false when the model mutated a digit", async () => {
		const handler = initPdfPageLlmCleanupHandler({
			deepseekCallFailedLog: noopLogger,
			cleanupPageWithLlm: stubLlm("year 1986 was important"),
			logger: noopLogger,
		});

		const result = await handler({ pageIndex: 0, ocrText: "year 1968 was important" });

		expect(result.applied).toBe(false);
		expect(result.cleanedText).toBe("year 1968 was important");
	});

	it("returns the original text with applied=false when the model collapsed a paragraph break", async () => {
		const handler = initPdfPageLlmCleanupHandler({
			deepseekCallFailedLog: noopLogger,
			cleanupPageWithLlm: stubLlm("alpha beta"),
			logger: noopLogger,
		});

		const result = await handler({ pageIndex: 0, ocrText: "alpha\n\nbeta" });

		expect(result.applied).toBe(false);
		expect(result.cleanedText).toBe("alpha\n\nbeta");
	});

	it("logs the rejection reason when guardrails reject", async () => {
		const { logger, messages } = capturingLogger();
		const handler = initPdfPageLlmCleanupHandler({
			deepseekCallFailedLog: noopLogger,
			cleanupPageWithLlm: stubLlm("year 1986"),
			logger,
		});

		await handler({ pageIndex: 7, ocrText: "year 1968" });

		const rejection = messages.find((m) => m.includes("guardrail rejected"));
		expect(rejection).toBeDefined();
		expect(rejection).toContain("reason=digits-mutated");
		expect(rejection).toContain("page=7");
	});

	it("reports providerFailed when the LLM call throws an error classified unknown (no rethrow)", async () => {
		const deepseekCallFailed = jest.fn();
		const handler = initPdfPageLlmCleanupHandler({
			deepseekCallFailedLog: { ...noopLogger, error: deepseekCallFailed },
			cleanupPageWithLlm: async () => { throw new Error("DeepSeek 5xx"); },
			logger: noopLogger,
		});

		const result = await handler({ pageIndex: 4, ocrText: "the original page text" });

		expect(result).toEqual({ pageIndex: 4, cleanedText: "the original page text", applied: false, providerFailed: true });
		expect(deepseekCallFailed).not.toHaveBeenCalled();
	});

	it("writes one deepseek-call-failed line for a provider error and still passes the text through", async () => {
		const { logger, messages } = capturingLogger();
		const deepseekCallFailed = jest.fn();
		const handler = initPdfPageLlmCleanupHandler({
			deepseekCallFailedLog: { ...noopLogger, error: deepseekCallFailed },
			cleanupPageWithLlm: async () => { throw Object.assign(new Error("503 Service Unavailable"), { status: 503 }); },
			logger,
		});

		const result = await handler({ pageIndex: 4, ocrText: "the original page text" });

		expect(result).toEqual({ pageIndex: 4, cleanedText: "the original page text", applied: false, providerFailed: true });
		expect(messages.some((m) => m.includes("LLM call failed") && m.includes("503 Service Unavailable"))).toBe(true);
		expect(deepseekCallFailed).toHaveBeenCalledTimes(1);
		const line = deepseekCallFailed.mock.calls[0][0];
		expect(line).toMatchObject({ event: "deepseek-call-failed", feature: "pdf-page-llm-cleanup", status: 503, kind: "http", pageIndex: 4 });
		expect(line.receiveCount).toBeUndefined();
		expect(line.messageId).toBeUndefined();
		expect(line).not.toHaveProperty("url");
		expect(line).not.toHaveProperty("requestId");
	});

	it("stringifies a non-Error throw from the LLM call", async () => {
		const { logger, messages } = capturingLogger();
		const handler = initPdfPageLlmCleanupHandler({
			deepseekCallFailedLog: noopLogger,
			cleanupPageWithLlm: async () => { throw "raw string"; },
			logger,
		});

		const result = await handler({ pageIndex: 2, ocrText: "hi" });

		expect(result.applied).toBe(false);
		expect(result.providerFailed).toBe(true);
		expect(messages.some((m) => m.includes("LLM call failed") && m.includes("raw string"))).toBe(true);
	});

	it("short-circuits empty input without calling the LLM", async () => {
		let calls = 0;
		const handler = initPdfPageLlmCleanupHandler({
			deepseekCallFailedLog: noopLogger,
			cleanupPageWithLlm: async () => { calls += 1; return { text: "anything", tokens: { input: 1, output: 1, cacheHitInput: 0, cacheMissInput: 1 } }; },
			logger: noopLogger,
		});

		const result = await handler({ pageIndex: 0, ocrText: "" });

		expect(result).toEqual({ pageIndex: 0, cleanedText: "", applied: false, providerFailed: false });
		expect(calls).toBe(0);
	});

	it("short-circuits whitespace-only input without calling the LLM", async () => {
		let calls = 0;
		const handler = initPdfPageLlmCleanupHandler({
			deepseekCallFailedLog: noopLogger,
			cleanupPageWithLlm: async () => { calls += 1; return { text: "anything", tokens: { input: 1, output: 1, cacheHitInput: 0, cacheMissInput: 1 } }; },
			logger: noopLogger,
		});

		const result = await handler({ pageIndex: 0, ocrText: "   \n  \n  " });

		expect(result.applied).toBe(false);
		expect(calls).toBe(0);
	});

	it("rejects malformed payloads (missing pageIndex) via Zod", async () => {
		const handler = initPdfPageLlmCleanupHandler({
			deepseekCallFailedLog: noopLogger,
			cleanupPageWithLlm: stubLlm("ok"),
			logger: noopLogger,
		});

		await expect(handler({ ocrText: "x" })).rejects.toThrow();
	});

	it("rejects malformed payloads (negative pageIndex) via Zod", async () => {
		const handler = initPdfPageLlmCleanupHandler({
			deepseekCallFailedLog: noopLogger,
			cleanupPageWithLlm: stubLlm("ok"),
			logger: noopLogger,
		});

		await expect(handler({ pageIndex: -1, ocrText: "x" })).rejects.toThrow();
	});

	it("rejects malformed payloads (missing ocrText) via Zod", async () => {
		const handler = initPdfPageLlmCleanupHandler({
			deepseekCallFailedLog: noopLogger,
			cleanupPageWithLlm: stubLlm("ok"),
			logger: noopLogger,
		});

		await expect(handler({ pageIndex: 0 })).rejects.toThrow();
	});

	it("computes maxTokens from the weighted character estimate, with a 256-token floor", async () => {
		const captured: number[] = [];
		const handler = initPdfPageLlmCleanupHandler({
			deepseekCallFailedLog: noopLogger,
			cleanupPageWithLlm: async ({ userText, maxTokens }) => {
				captured.push(maxTokens);
				return { text: userText, tokens: { input: 1, output: 1, cacheHitInput: 0, cacheMissInput: 1 } };
			},
			logger: noopLogger,
		});

		await handler({ pageIndex: 0, ocrText: "x".repeat(40) });
		await handler({ pageIndex: 0, ocrText: "x".repeat(1200) });
		await handler({ pageIndex: 0, ocrText: "x".repeat(6000) });

		expect(captured).toEqual([256, 720, 3600]);
	});

	it("budgets a CJK page above an ASCII page of the same length, which the old flat estimate did not", async () => {
		const captured: number[] = [];
		const handler = initPdfPageLlmCleanupHandler({
			deepseekCallFailedLog: noopLogger,
			cleanupPageWithLlm: async ({ userText, maxTokens }) => {
				captured.push(maxTokens);
				return { text: userText, tokens: { input: 1, output: 1, cacheHitInput: 0, cacheMissInput: 1 } };
			},
			logger: noopLogger,
		});

		await handler({ pageIndex: 0, ocrText: "x".repeat(1200) });
		await handler({ pageIndex: 0, ocrText: "\u8ba1".repeat(1200) });

		expect(captured).toEqual([720, 1440]);
	});

	it("passes the loaded prompt to the LLM call as the system prompt", async () => {
		let captured: string | undefined;
		const handler = initPdfPageLlmCleanupHandler({
			deepseekCallFailedLog: noopLogger,
			cleanupPageWithLlm: async ({ systemPrompt, userText }) => {
				captured = systemPrompt;
				return { text: userText, tokens: { input: 1, output: 1, cacheHitInput: 0, cacheMissInput: 1 } };
			},
			logger: noopLogger,
		});

		await handler({ pageIndex: 0, ocrText: "x" });

		expect(captured).toBeDefined();
		expect(captured).toContain("OCR errors");
		expect(captured).toContain("RULES");
	});
});
