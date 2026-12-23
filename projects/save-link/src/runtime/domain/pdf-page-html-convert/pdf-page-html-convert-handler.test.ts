import { noopLogger, Logger } from "@packages/logger";
import { initPdfPageHtmlConvertHandler } from "./pdf-page-html-convert-handler";
import type { ConvertPageToHtmlWithLlm } from "./pdf-page-html-convert-handler.types";

function stubLlm(
	text: string,
	tokens: Awaited<ReturnType<ConvertPageToHtmlWithLlm>>["tokens"] = { input: 100, output: 50, cacheHitInput: 64, cacheMissInput: 36 },
): ConvertPageToHtmlWithLlm {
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

describe("initPdfPageHtmlConvertHandler", () => {
	it("returns the sanitised semantic HTML with applied=true when guardrails pass", async () => {
		const handler = initPdfPageHtmlConvertHandler({
			deepseekCallFailedLog: noopLogger,
			convertPageToHtmlWithLlm: stubLlm("<h2>Section</h2><p>Body prose here that is long enough to retain content.</p>"),
			logger: noopLogger,
		});

		const result = await handler({
			pageIndex: 3,
			pageText: "Section\n\nBody prose here that is long enough to retain content.",
		});

		expect(result.applied).toBe(true);
		expect(result.providerFailed).toBe(false);
		expect(result.semanticHtml).toBe("<h2>Section</h2><p>Body prose here that is long enough to retain content.</p>");
		expect(result.tokens).toEqual({ input: 100, output: 50 });
	});

	it("prevents model HTML from requesting a PDF page image or embedding its own", async () => {
		const handler = initPdfPageHtmlConvertHandler({
			deepseekCallFailedLog: noopLogger,
			convertPageToHtmlWithLlm: stubLlm(
				'<section><p class="pdf-source pdf-layout">7</p><p>Chapter seven</p><img src="https://e.com/page.jpg"></section>',
			),
			logger: noopLogger,
		});

		const result = await handler({ pageIndex: 0, pageText: "7\nChapter seven" });

		expect(result.applied).toBe(true);
		expect(result.semanticHtml).toBe("<section><p>7</p><p>Chapter seven</p></section>");
	});

	it("logs the cache hit/miss split of the input tokens it spent", async () => {
		const { logger, messages } = capturingLogger();
		const handler = initPdfPageHtmlConvertHandler({
			deepseekCallFailedLog: noopLogger,
			convertPageToHtmlWithLlm: stubLlm("<h2>Section</h2><p>Body prose here that is long enough to retain content.</p>"),
			logger,
		});

		await handler({
			pageIndex: 3,
			pageText: "Section\n\nBody prose here that is long enough to retain content.",
		});

		const applied = messages.find((m) => m.includes("] applied"));
		expect(applied).toContain("inputTokens=100");
		expect(applied).toContain("cacheHitInputTokens=64");
		expect(applied).toContain("cacheMissInputTokens=36");
	});

	it("logs the cache split as unknown when the provider reports no split", async () => {
		const { logger, messages } = capturingLogger();
		const handler = initPdfPageHtmlConvertHandler({
			deepseekCallFailedLog: noopLogger,
			convertPageToHtmlWithLlm: stubLlm(
				"<h2>Section</h2><p>Body prose here that is long enough to retain content.</p>",
				{ input: 100, output: 50 },
			),
			logger,
		});

		await handler({
			pageIndex: 3,
			pageText: "Section\n\nBody prose here that is long enough to retain content.",
		});

		const applied = messages.find((m) => m.includes("] applied"));
		expect(applied).toContain("inputTokens=100");
		expect(applied).toContain("cacheHitInputTokens=unknown");
		expect(applied).toContain("cacheMissInputTokens=unknown");
	});

	it("strips ```html fences the model occasionally emits despite the prompt rule", async () => {
		const handler = initPdfPageHtmlConvertHandler({
			deepseekCallFailedLog: noopLogger,
			convertPageToHtmlWithLlm: stubLlm("```html\n<h2>Section</h2><p>Body prose here that is long enough to retain content.</p>\n```"),
			logger: noopLogger,
		});

		const result = await handler({
			pageIndex: 0,
			pageText: "Section\n\nBody prose here that is long enough to retain content.",
		});

		expect(result.applied).toBe(true);
		expect(result.semanticHtml).not.toContain("```");
		expect(result.semanticHtml).toContain("<h2>Section</h2>");
	});

	it("strips bare ``` fences (no language tag)", async () => {
		const handler = initPdfPageHtmlConvertHandler({
			deepseekCallFailedLog: noopLogger,
			convertPageToHtmlWithLlm: stubLlm("```\n<p>Body prose here that is long enough to retain content.</p>\n```"),
			logger: noopLogger,
		});

		const result = await handler({
			pageIndex: 0,
			pageText: "Body prose here that is long enough to retain content.",
		});

		expect(result.applied).toBe(true);
		expect(result.semanticHtml).toBe("<p>Body prose here that is long enough to retain content.</p>");
	});

	it("falls back to <p class=\"ocr-tesseract\"> wrap and reports providerFailed when the LLM call throws an error classified unknown", async () => {
		const { logger, messages } = capturingLogger();
		const deepseekCallFailed = jest.fn();
		const handler = initPdfPageHtmlConvertHandler({
			deepseekCallFailedLog: { ...noopLogger, error: deepseekCallFailed },
			convertPageToHtmlWithLlm: async () => { throw new Error("DeepSeek 5xx"); },
			logger,
		});

		const result = await handler({
			pageIndex: 7,
			pageText: "first paragraph here\n\nsecond paragraph here",
		});

		expect(result.applied).toBe(false);
		expect(result.providerFailed).toBe(true);
		expect(result.semanticHtml).toBe(
			'<p class="ocr-tesseract">first paragraph here</p>'
			+ '<p class="ocr-tesseract">second paragraph here</p>',
		);
		expect(messages.some((m) => m.includes("LLM call failed") && m.includes("DeepSeek 5xx"))).toBe(true);
		expect(deepseekCallFailed).not.toHaveBeenCalled();
	});

	it("writes one deepseek-call-failed line for a provider error and still falls back to <p> wrap", async () => {
		const deepseekCallFailed = jest.fn();
		const handler = initPdfPageHtmlConvertHandler({
			deepseekCallFailedLog: { ...noopLogger, error: deepseekCallFailed },
			convertPageToHtmlWithLlm: async () => { throw Object.assign(new Error("503 Service Unavailable"), { status: 503 }); },
			logger: noopLogger,
		});

		const result = await handler({ pageIndex: 7, pageText: "some text" });

		expect(result.applied).toBe(false);
		expect(result.providerFailed).toBe(true);
		expect(deepseekCallFailed).toHaveBeenCalledTimes(1);
		const line = deepseekCallFailed.mock.calls[0][0];
		expect(line).toMatchObject({ event: "deepseek-call-failed", feature: "pdf-page-html-convert", status: 503, kind: "http", pageIndex: 7 });
		expect(line.receiveCount).toBeUndefined();
		expect(line.messageId).toBeUndefined();
		expect(line).not.toHaveProperty("url");
	});

	it("falls back when the LLM throws an OpenAI-shape 429 (status surfaced in the log)", async () => {
		const deepseekCallFailed = jest.fn();
		const handler = initPdfPageHtmlConvertHandler({
			deepseekCallFailedLog: { ...noopLogger, error: deepseekCallFailed },
			convertPageToHtmlWithLlm: async () => {
				throw Object.assign(new Error("Too Many Requests"), { status: 429 });
			},
			logger: noopLogger,
		});

		const result = await handler({ pageIndex: 2, pageText: "some text" });

		expect(result.applied).toBe(false);
		expect(result.providerFailed).toBe(true);
		expect(deepseekCallFailed).toHaveBeenCalledTimes(1);
		expect(deepseekCallFailed.mock.calls[0][0]).toMatchObject({ feature: "pdf-page-html-convert", status: 429, pageIndex: 2 });
	});

	it("stringifies non-Error throws in the log fallback", async () => {
		const { logger, messages } = capturingLogger();
		const handler = initPdfPageHtmlConvertHandler({
			deepseekCallFailedLog: noopLogger,
			convertPageToHtmlWithLlm: async () => { throw "raw string"; },
			logger,
		});

		await handler({ pageIndex: 0, pageText: "x" });

		expect(messages.some((m) => m.includes("LLM call failed") && m.includes("raw string"))).toBe(true);
	});

	it("rejects when the model output is empty and falls back to paragraph wrap", async () => {
		const { logger, messages } = capturingLogger();
		const handler = initPdfPageHtmlConvertHandler({
			deepseekCallFailedLog: noopLogger,
			convertPageToHtmlWithLlm: stubLlm(""),
			logger,
		});

		const result = await handler({ pageIndex: 1, pageText: "the original prose for the page" });

		expect(result.applied).toBe(false);
		expect(result.semanticHtml).toContain("the original prose for the page");
		expect(messages.some((m) => m.includes("reason=empty-output"))).toBe(true);
	});

	it("rejects when the model dropped more than 30% of the page's visible text", async () => {
		const { logger, messages } = capturingLogger();
		const handler = initPdfPageHtmlConvertHandler({
			deepseekCallFailedLog: noopLogger,
			convertPageToHtmlWithLlm: stubLlm("<h2>tl;dr</h2>"),
			logger,
		});

		const longInput = Array.from({ length: 200 }, (_, i) => `word${i}`).join(" ");
		const result = await handler({ pageIndex: 1, pageText: longInput });

		expect(result.applied).toBe(false);
		expect(messages.some((m) => m.includes("reason=text-loss-exceeded"))).toBe(true);
	});

	it("surfaces tokens even when guardrails reject the model output", async () => {
		const handler = initPdfPageHtmlConvertHandler({
			deepseekCallFailedLog: noopLogger,
			convertPageToHtmlWithLlm: stubLlm("<h2>tl;dr</h2>", { input: 80, output: 5, cacheHitInput: 48, cacheMissInput: 32 }),
			logger: noopLogger,
		});

		const longInput = Array.from({ length: 200 }, (_, i) => `word${i}`).join(" ");
		const result = await handler({ pageIndex: 1, pageText: longInput });

		expect(result.applied).toBe(false);
		expect(result.providerFailed).toBe(false);
		expect(result.tokens).toEqual({ input: 80, output: 5 });
	});

	it("short-circuits empty input without invoking the LLM", async () => {
		let calls = 0;
		const handler = initPdfPageHtmlConvertHandler({
			deepseekCallFailedLog: noopLogger,
			convertPageToHtmlWithLlm: async () => { calls += 1; return { text: "x", tokens: { input: 1, output: 1, cacheHitInput: 0, cacheMissInput: 1 } }; },
			logger: noopLogger,
		});

		const result = await handler({ pageIndex: 0, pageText: "" });

		expect(result).toEqual({ pageIndex: 0, semanticHtml: "", applied: false, providerFailed: false });
		expect(calls).toBe(0);
	});

	it("short-circuits whitespace-only input", async () => {
		let calls = 0;
		const handler = initPdfPageHtmlConvertHandler({
			deepseekCallFailedLog: noopLogger,
			convertPageToHtmlWithLlm: async () => { calls += 1; return { text: "x", tokens: { input: 1, output: 1, cacheHitInput: 0, cacheMissInput: 1 } }; },
			logger: noopLogger,
		});

		const result = await handler({ pageIndex: 0, pageText: "  \n  \n  " });

		expect(result.applied).toBe(false);
		expect(calls).toBe(0);
	});

	it("rejects malformed payloads (missing pageIndex) via Zod", async () => {
		const handler = initPdfPageHtmlConvertHandler({
			deepseekCallFailedLog: noopLogger,
			convertPageToHtmlWithLlm: stubLlm("<p>x</p>"),
			logger: noopLogger,
		});
		await expect(handler({ pageText: "x" })).rejects.toThrow();
	});

	it("rejects malformed payloads (negative pageIndex) via Zod", async () => {
		const handler = initPdfPageHtmlConvertHandler({
			deepseekCallFailedLog: noopLogger,
			convertPageToHtmlWithLlm: stubLlm("<p>x</p>"),
			logger: noopLogger,
		});
		await expect(handler({ pageIndex: -1, pageText: "x" })).rejects.toThrow();
	});

	it("rejects malformed payloads (missing pageText) via Zod", async () => {
		const handler = initPdfPageHtmlConvertHandler({
			deepseekCallFailedLog: noopLogger,
			convertPageToHtmlWithLlm: stubLlm("<p>x</p>"),
			logger: noopLogger,
		});
		await expect(handler({ pageIndex: 0 })).rejects.toThrow();
	});

	it("passes the loaded prompt to the LLM call as the system prompt", async () => {
		let captured: string | undefined;
		const handler = initPdfPageHtmlConvertHandler({
			deepseekCallFailedLog: noopLogger,
			convertPageToHtmlWithLlm: async ({ systemPrompt, userText }) => {
				captured = systemPrompt;
				return { text: `<p>${userText}</p>`, tokens: { input: 1, output: 1, cacheHitInput: 0, cacheMissInput: 1 } };
			},
			logger: noopLogger,
		});

		await handler({ pageIndex: 0, pageText: "hello world" });

		expect(captured).toBeDefined();
		expect(captured).toContain("semantically valid HTML5");
		expect(captured).toContain("Output ONLY the HTML5 fragment");
	});

	it("computes maxTokens from the weighted character estimate, with extra headroom for markup", async () => {
		const captured: number[] = [];
		const handler = initPdfPageHtmlConvertHandler({
			deepseekCallFailedLog: noopLogger,
			convertPageToHtmlWithLlm: async ({ userText, maxTokens }) => {
				captured.push(maxTokens);
				return { text: `<p>${userText}</p>`, tokens: { input: 1, output: 1, cacheHitInput: 0, cacheMissInput: 1 } };
			},
			logger: noopLogger,
		});

		await handler({ pageIndex: 0, pageText: "x".repeat(40) });
		await handler({ pageIndex: 0, pageText: "x".repeat(1200) });
		await handler({ pageIndex: 0, pageText: "x".repeat(6000) });

		expect(captured).toEqual([256, 1080, 5400]);
	});

	it("budgets 931 tokens for the 1,034-character page that truncated at a 517-token cap", async () => {
		const captured: number[] = [];
		const handler = initPdfPageHtmlConvertHandler({
			deepseekCallFailedLog: noopLogger,
			convertPageToHtmlWithLlm: async ({ userText, maxTokens }) => {
				captured.push(maxTokens);
				return { text: `<p>${userText}</p>`, tokens: { input: 1, output: 1, cacheHitInput: 0, cacheMissInput: 1 } };
			},
			logger: noopLogger,
		});

		await handler({ pageIndex: 0, pageText: "x".repeat(1034) });

		expect(captured[0]).toBe(931);
	});

	it("strips dangerous tags via the shared sanitiser before the guardrail runs", async () => {
		const handler = initPdfPageHtmlConvertHandler({
			deepseekCallFailedLog: noopLogger,
			convertPageToHtmlWithLlm: stubLlm('<h2>Title</h2><script>alert(1)</script><p>Body prose that is long enough to retain content.</p>'),
			logger: noopLogger,
		});

		const result = await handler({
			pageIndex: 0,
			pageText: "Title\n\nBody prose that is long enough to retain content.",
		});

		expect(result.applied).toBe(true);
		expect(result.semanticHtml).not.toContain("<script");
		expect(result.semanticHtml).toContain("<h2>Title</h2>");
	});
});

describe("preserving OCR text through formatting", () => {
	const prose = "Examples illustrating the singular and plural forms of the following nouns. ".repeat(4).trim();

	it.each([
		["contents references", "Nouns .... 54\nVerbs .... 72", "Nouns Verbs"],
		["a repeated number", "54 and 54", "54"],
		["a changed date", "October 1968", "October 1986"],
		["a list before the examples", "алда-тла щепки от алда-дай тесать\nчики-тлэ обрубки", ""],
	])("keeps the original page when HTML loses %s above the length threshold", async (_, original, formatted) => {
		const handler = initPdfPageHtmlConvertHandler({
			convertPageToHtmlWithLlm: stubLlm(`<p>${formatted}</p><p>${prose}</p>`),
			logger: noopLogger,
			deepseekCallFailedLog: noopLogger,
		});
		const result = await handler({ pageIndex: 58, pageText: `${original}\n\n${prose}` });
		expect(result).toMatchObject({ applied: false, providerFailed: false, tokens: { input: 100, output: 50 } });
		expect(result.semanticHtml).toContain(original);
	});

	it("preserves list structure, escaped text and inline numbers when a footer is removed", async () => {
		const html = "<ol><li>Fish &amp; chips</li><li>Section <b>54</b></li></ol>";
		const handler = initPdfPageHtmlConvertHandler({
			convertPageToHtmlWithLlm: stubLlm(html),
			logger: noopLogger,
			deepseekCallFailedLog: noopLogger,
		});
		const result = await handler({ pageIndex: 58, pageText: "1. Fish & chips\n2. Section 54\n\n61" });
		expect(result).toMatchObject({ applied: true, semanticHtml: html });
	});
});

it("keeps adjacent numeric table cells distinct when checking OCR content", async () => {
	const html = "<table><tbody><tr><td>54</td><td>72</td></tr></tbody></table>";
	const handler = initPdfPageHtmlConvertHandler({
		convertPageToHtmlWithLlm: stubLlm(html),
		logger: noopLogger,
		deepseekCallFailedLog: noopLogger,
	});
	expect(await handler({ pageIndex: 8, pageText: "54  72" })).toMatchObject({ applied: true, semanticHtml: html });
});
