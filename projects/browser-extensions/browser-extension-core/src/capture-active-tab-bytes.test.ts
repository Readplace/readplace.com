import { Logger, noopLogger } from "@packages/logger";
import { captureActiveTabBytes } from "./capture-active-tab-bytes";
import type { Timers } from "./reader-rescue/hidden-tab";

function fakeFetch(body: ArrayBuffer, headers: Record<string, string> = {}, status = 200): typeof fetch {
	return async (_url, _init) =>
		({
			ok: status >= 200 && status < 300,
			status,
			headers: new Headers(headers),
			arrayBuffer: async () => body,
		}) as Response;
}

function recordingLogger(): { logger: Logger; warnings: string[]; debugs: string[] } {
	const warnings: string[] = [];
	const debugs: string[] = [];
	const logger = Logger.from({
		...noopLogger,
		warn: (message: unknown) => warnings.push(String(message)),
		debug: (message: unknown) => debugs.push(String(message)),
	});
	return { logger, warnings, debugs };
}

const idleTimers: Timers = { after: () => new Promise(() => {}) };

function controlledTimers(): { timers: Timers; fire: (ms: number) => void } {
	const pending: { ms: number; resolve: (value: "timeout") => void }[] = [];
	return {
		timers: { after: (ms) => new Promise((resolve) => pending.push({ ms, resolve })) },
		fire: (ms) => {
			for (const timer of pending.filter((held) => held.ms === ms)) timer.resolve("timeout");
		},
	};
}

function abortedBy(signal: AbortSignal | null | undefined): Promise<never> {
	return new Promise((_resolve, reject) => {
		signal?.addEventListener("abort", () => reject(signal.reason));
	});
}

async function settle(): Promise<void> {
	for (let round = 0; round < 5; round += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

const PDF_HEADER = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);
const logger = Logger.from(noopLogger);

describe("captureActiveTabBytes", () => {
	it("returns bytes and mediaType for application/pdf", async () => {
		const body = PDF_HEADER.buffer;
		const result = await captureActiveTabBytes({
			tabUrl: "https://example.com/doc.pdf",
			fetchFn: fakeFetch(body, { "content-type": "application/pdf" }),
			responseStart: "within-10s",
			timers: idleTimers,
			logger,
		});
		expect(result).toEqual({ bytes: body, mediaType: "application/pdf" });
	});

	it("returns bytes and mediaType for text/plain", async () => {
		const body = new TextEncoder().encode("hello").buffer;
		const result = await captureActiveTabBytes({
			tabUrl: "https://example.com/file.txt",
			fetchFn: fakeFetch(body, { "content-type": "text/plain" }),
			responseStart: "within-10s",
			timers: idleTimers,
			logger,
		});
		expect(result).toEqual({ bytes: body, mediaType: "text/plain" });
	});

	it("strips charset params from content-type", async () => {
		const body = new TextEncoder().encode("<html></html>").buffer;
		const result = await captureActiveTabBytes({
			tabUrl: "https://example.com/page",
			fetchFn: fakeFetch(body, { "content-type": "text/html; charset=utf-8" }),
			responseStart: "within-10s",
			timers: idleTimers,
			logger,
		});
		expect(result?.mediaType).toBe("text/html");
	});

	it("reports the status when the origin refuses the credentialed fetch", async () => {
		const { logger: recording, warnings } = recordingLogger();
		const result = await captureActiveTabBytes({
			tabUrl: "https://example.com/doc.pdf",
			fetchFn: fakeFetch(PDF_HEADER.buffer, { "content-type": "application/pdf" }, 403),
			responseStart: "within-10s",
			timers: idleTimers,
			logger: recording,
		});
		expect(result).toBeUndefined();
		expect(warnings).toEqual(["Capture failed: origin answered 403"]);
	});

	it("reports an empty body", async () => {
		const { logger: recording, warnings } = recordingLogger();
		const result = await captureActiveTabBytes({
			tabUrl: "https://example.com/doc.pdf",
			fetchFn: fakeFetch(new ArrayBuffer(0), { "content-type": "application/pdf" }),
			responseStart: "within-10s",
			timers: idleTimers,
			logger: recording,
		});
		expect(result).toBeUndefined();
		expect(warnings[0]).toContain("empty application/pdf body");
	});

	it("reports a body too large to buffer", async () => {
		const { logger: recording, warnings } = recordingLogger();
		const oversizeBuffer = { byteLength: 512 * 1024 * 1024 + 1 } as ArrayBuffer;
		const result = await captureActiveTabBytes({
			tabUrl: "https://example.com/doc.pdf",
			fetchFn: async () =>
				({
					ok: true,
					headers: new Headers({ "content-type": "application/pdf" }),
					arrayBuffer: async () => oversizeBuffer,
				}) as Response,
			responseStart: "within-10s",
			timers: idleTimers,
			logger: recording,
		});
		expect(result).toBeUndefined();
		expect(warnings[0]).toContain("too large to buffer");
	});

	it("reports a missing content-type header", async () => {
		const { logger: recording, warnings } = recordingLogger();
		const result = await captureActiveTabBytes({
			tabUrl: "https://example.com/doc",
			fetchFn: fakeFetch(PDF_HEADER.buffer),
			responseStart: "within-10s",
			timers: idleTimers,
			logger: recording,
		});
		expect(result).toBeUndefined();
		expect(warnings).toEqual(["Capture failed: response carries no Content-Type"]);
	});

	it("reports a network error", async () => {
		const { logger: recording, warnings } = recordingLogger();
		const result = await captureActiveTabBytes({
			tabUrl: "https://example.com/doc.pdf",
			fetchFn: async () => { throw new Error("network error"); },
			responseStart: "within-10s",
			timers: idleTimers,
			logger: recording,
		});
		expect(result).toBeUndefined();
		expect(warnings).toEqual(["Capture failed: network error"]);
	});

	it("reports a non-Error throw", async () => {
		const { logger: recording, warnings } = recordingLogger();
		const result = await captureActiveTabBytes({
			tabUrl: "https://example.com/doc.pdf",
			fetchFn: async () => { throw "boom"; },
			responseStart: "within-10s",
			timers: idleTimers,
			logger: recording,
		});
		expect(result).toBeUndefined();
		expect(warnings).toEqual(["Capture failed: boom"]);
	});

	it("skips a non-HTTP tab without warning", async () => {
		const { logger: recording, warnings, debugs } = recordingLogger();
		const body = new TextEncoder().encode("<html></html>").buffer;
		const result = await captureActiveTabBytes({
			tabUrl: "chrome-extension://abc/popup.html",
			fetchFn: fakeFetch(body, { "content-type": "text/html" }),
			responseStart: "within-10s",
			timers: idleTimers,
			logger: recording,
		});
		expect(result).toBeUndefined();
		expect(warnings).toEqual([]);
		expect(debugs).toEqual(["Capture skipped: not an http(s) tab"]);
	});

	it("passes credentials include to fetch", async () => {
		const calls: RequestInit[] = [];
		const body = PDF_HEADER.buffer;
		await captureActiveTabBytes({
			tabUrl: "https://example.com/doc.pdf",
			fetchFn: async (_url, init) => {
				calls.push(init ?? {});
				return {
					ok: true,
					headers: new Headers({ "content-type": "application/pdf" }),
					arrayBuffer: async () => body,
				} as Response;
			},
			responseStart: "within-10s",
			timers: idleTimers,
			logger,
		});
		expect(calls[0]?.credentials).toBe("include");
	});

	it("passes abort signal to fetch", async () => {
		const calls: RequestInit[] = [];
		const body = PDF_HEADER.buffer;
		await captureActiveTabBytes({
			tabUrl: "https://example.com/doc.pdf",
			fetchFn: async (_url, init) => {
				calls.push(init ?? {});
				return {
					ok: true,
					headers: new Headers({ "content-type": "application/pdf" }),
					arrayBuffer: async () => body,
				} as Response;
			},
			responseStart: "within-10s",
			timers: idleTimers,
			logger,
		});
		expect(calls[0]?.signal).toBeDefined();
	});

	it("gives up when no response has started 10 s in", async () => {
		const { logger: recording, warnings } = recordingLogger();
		const { timers, fire } = controlledTimers();
		const capturing = captureActiveTabBytes({
			tabUrl: "https://example.com/never-answers.pdf",
			fetchFn: (_url, init) => abortedBy(init?.signal),
			responseStart: "within-10s",
			timers,
			logger: recording,
		});

		fire(10_000);

		expect(await capturing).toBeUndefined();
		expect(warnings).toEqual([expect.stringMatching(/^Capture failed: /)]);
	});

	it("keeps the bytes of a response that started before 10 s and finished after it", async () => {
		const { timers, fire } = controlledTimers();
		const body = PDF_HEADER.buffer;
		let finishBody: (bytes: ArrayBuffer) => void = () => {};
		const capturing = captureActiveTabBytes({
			tabUrl: "https://example.com/slow.pdf",
			fetchFn: async () =>
				({
					ok: true,
					status: 200,
					headers: new Headers({ "content-type": "application/pdf" }),
					arrayBuffer: () => new Promise<ArrayBuffer>((resolve) => {
						finishBody = resolve;
					}),
				}) as Response,
			responseStart: "within-10s",
			timers,
			logger,
		});
		await settle();

		fire(10_000);
		await settle();
		finishBody(body);

		expect(await capturing).toEqual({ bytes: body, mediaType: "application/pdf" });
	});

	it("keeps waiting past 10 s for a response when the caller allows the full fetch timeout", async () => {
		const { timers, fire } = controlledTimers();
		const body = PDF_HEADER.buffer;
		let signal: AbortSignal | null | undefined;
		let respond: (response: Response) => void = () => {};
		const capturing = captureActiveTabBytes({
			tabUrl: "https://example.com/slow-origin.pdf",
			fetchFn: (_url, init) => {
				signal = init?.signal;
				return new Promise<Response>((resolve) => {
					respond = resolve;
				});
			},
			responseStart: "within-fetch-timeout",
			timers,
			logger,
		});
		await settle();

		fire(10_000);
		await settle();
		expect(signal?.aborted).toBe(false);
		respond({
			ok: true,
			status: 200,
			headers: new Headers({ "content-type": "application/pdf" }),
			arrayBuffer: async () => body,
		} as Response);

		expect(await capturing).toEqual({ bytes: body, mediaType: "application/pdf" });
	});

	it("gives up a response that has not started 300 s in when the caller allows the full fetch timeout", async () => {
		const { logger: recording, warnings } = recordingLogger();
		const { timers, fire } = controlledTimers();
		const capturing = captureActiveTabBytes({
			tabUrl: "https://example.com/never-answers.pdf",
			fetchFn: (_url, init) => abortedBy(init?.signal),
			responseStart: "within-fetch-timeout",
			timers,
			logger: recording,
		});

		fire(300_000);

		expect(await capturing).toBeUndefined();
		expect(warnings).toEqual([expect.stringMatching(/^Capture failed: /)]);
	});

	it("gives up a body still arriving 300 s in", async () => {
		const { logger: recording, warnings } = recordingLogger();
		const { timers, fire } = controlledTimers();
		let signal: AbortSignal | null | undefined;
		const capturing = captureActiveTabBytes({
			tabUrl: "https://example.com/huge.pdf",
			fetchFn: async (_url, init) => {
				signal = init?.signal;
				return {
					ok: true,
					status: 200,
					headers: new Headers({ "content-type": "application/pdf" }),
					arrayBuffer: (): Promise<ArrayBuffer> => abortedBy(signal),
				} as Response;
			},
			responseStart: "within-10s",
			timers,
			logger: recording,
		});
		await settle();

		fire(10_000);
		await settle();
		expect(signal?.aborted).toBe(false);
		fire(300_000);

		expect(await capturing).toBeUndefined();
		expect(warnings).toEqual([expect.stringMatching(/^Capture failed: /)]);
	});
});
