import assert from "node:assert/strict";
import http from "node:http";
import { ProxyAgent, fetch as undiciFetch } from "undici";
import { CurlFetchFailure } from "./curl-fetch";
import { legFailureDiagnostic } from "./leg-failure-diagnostic";

const outerRealmDomExceptionPrototype = Object.getPrototypeOf(DOMException.prototype);
beforeAll(() => Object.setPrototypeOf(DOMException.prototype, Error.prototype));
afterAll(() => Object.setPrototypeOf(DOMException.prototype, outerRealmDomExceptionPrototype));

async function proxyTunnelRefusal(statusLine: string): Promise<unknown> {
	const proxy = http.createServer();
	proxy.on("connect", (_request, socket) => socket.end(`HTTP/1.1 ${statusLine}\r\n\r\n`));
	await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
	const address = proxy.address();
	assert(address !== null && typeof address === "object");
	const dispatcher = new ProxyAgent({ uri: `http://127.0.0.1:${address.port}` });
	try {
		return await undiciFetch("https://www.nytimes.com/2026/12/06/opinion/article.html", { dispatcher }).catch((error: unknown) => error);
	} finally {
		await dispatcher.close();
		await new Promise<void>((resolve) => proxy.close(() => resolve()));
	}
}

describe("legFailureDiagnostic", () => {
	it("names the primary's nested socket cause behind undici's bare 'fetch failed'", () => {
		const socketClosed = Object.assign(new Error("other side closed"), { name: "SocketError", code: "UND_ERR_SOCKET" });
		const fetchFailed = new TypeError("fetch failed", { cause: socketClosed });

		expect(legFailureDiagnostic(fetchFailed, "unclassified")).toEqual({
			name: "TypeError",
			causes: [{ name: "SocketError", code: "UND_ERR_SOCKET" }],
			classification: "unclassified",
		});
	});

	it("records curl's exit code without the URL or stderr curl's message carries", () => {
		const curlExit = Object.assign(
			new Error("Command failed: curl_chrome131 https://publisher.example/article\ncurl: (92) HTTP/2 stream 1 was not closed cleanly: PROTOCOL_ERROR (err 1)"),
			{ code: 92 },
		);
		const curlFailure = new CurlFetchFailure({ url: "https://publisher.example/article", error: curlExit });

		expect(legFailureDiagnostic(curlFailure, "block-class")).toEqual({
			name: "Error",
			causes: [{ name: "Error" }],
			curlExitCode: 92,
			classification: "block-class",
		});
	});

	it("keeps only identifier-shaped names and codes", () => {
		const oddError = Object.assign(new Error("odd"), { name: "Error at https://publisher.example/", code: "see https://publisher.example/" });

		expect(legFailureDiagnostic(oddError, "unclassified")).toEqual({
			name: "unrecognized",
			causes: [],
			classification: "unclassified",
		});
	});

	it("names a non-Error rejection and a non-Error cause by their type", () => {
		expect(legFailureDiagnostic("string-error", "unclassified")).toEqual({
			name: "non-error:string",
			causes: [],
			classification: "unclassified",
		});
		expect(legFailureDiagnostic(new Error("wrapped", { cause: 7 }), "unclassified")).toEqual({
			name: "Error",
			causes: [{ name: "non-error:number" }],
			classification: "unclassified",
		});
	});

	it("bounds the recorded cause chain to four links", () => {
		let error = Object.assign(new Error("root"), { code: "ECONNRESET" });
		for (let depth = 0; depth < 6; depth += 1) error = Object.assign(new Error(`wrap ${depth}`, { cause: error }), { code: `WRAP_${depth}` });

		expect(legFailureDiagnostic(error, "unclassified").causes).toEqual([
			{ name: "Error", code: "WRAP_4" },
			{ name: "Error", code: "WRAP_3" },
			{ name: "Error", code: "WRAP_2" },
			{ name: "Error", code: "WRAP_1" },
		]);
	});

	it.each([
		["403 Forbidden", 403],
		["407 Proxy Authentication Required", 407],
	])("records the status of the crawl proxy's %s tunnel refusal", async (statusLine, proxyStatus) => {
		const refusal = await proxyTunnelRefusal(statusLine);

		expect(legFailureDiagnostic(refusal, "unclassified")).toEqual({
			name: "TypeError",
			causes: [{ name: "Error" }, { name: "AbortError", code: "UND_ERR_ABORTED" }],
			proxyStatus,
			classification: "unclassified",
		});
	});

	it("records no proxy status for an abort that is not a tunnel refusal", () => {
		const aborted = Object.assign(new Error("Request aborted"), { name: "AbortError", code: "UND_ERR_ABORTED" });

		expect(legFailureDiagnostic(new TypeError("fetch failed", { cause: aborted }), "unclassified")).not.toHaveProperty("proxyStatus");
	});
});
