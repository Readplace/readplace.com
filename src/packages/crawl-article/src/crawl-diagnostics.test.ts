import assert from "node:assert/strict";
import http from "node:http";
import { ProxyAgent, fetch as undiciFetch } from "undici";
import { originTransportDiagnostic } from "./crawl-diagnostics";
import { CurlFetchFailure } from "./curl-fetch";
import { TransportLadderFailure } from "./transport-ladder-failure";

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

describe("origin transport failure diagnostics", () => {
	it.each([
		"getaddrinfo EBUSY example.org",
		"The pending stream has been canceled (caused by: Hostname/IP does not match certificate's altnames: Host: example.org)",
		"error:0A000460:SSL routines:ssl3_read_bytes:tlsv1 alert no application protocol",
		"stream closed with error code NGHTTP2_INTERNAL_ERROR",
	])("recognizes an origin failure under a generic transport error", (message) => {
		expect(originTransportDiagnostic(new Error("fetch failed", { cause: new Error(message) }))).toEqual({ name: "Error", reason: message });
	});

	it.each([6, 7, 28, 35, 60, 92])("retains curl's origin failure %i without logging its command arguments", (code) => {
		const failure = new CurlFetchFailure({ url: "https://example.org", error: Object.assign(new Error("command failed"), { code }) });
		const error = new TransportLadderFailure({ legs: [], error: failure, escalatedStatuses: [], previousErrors: [], retryDisposition: "recoverable" });
		expect(originTransportDiagnostic(error)).toEqual({ name: "Error", reason: `curl exited with code ${code}`, code });
	});

	it.each([new Error("failed to spawn curl"), Object.assign(new Error("curl initialization failed"), { code: 2 })])("keeps unexpected curl failures at error", error => {
		expect(originTransportDiagnostic(new CurlFetchFailure({ url: "https://example.org", error }))).toBeUndefined();
	});

	it("keeps an unexpected transport initialization failure visible when the last leg times out", () => {
		const error = new TransportLadderFailure({ legs: [],
			previousErrors: [new Error("unexpected transport initialization failure")],
			error: Object.assign(new Error("leg produced no response within 3000ms"), { name: "TimeoutError" }),
			escalatedStatuses: [], retryDisposition: "unclassified",
		});
		expect(originTransportDiagnostic(error)).toBeUndefined();
	});

	it("reports the final deadline when every transport failed with a known origin symptom", () => {
		const timeout = Object.assign(new Error("leg produced no response within 3000ms"), { name: "TimeoutError" });
		const error = new TransportLadderFailure({ legs: [],
			previousErrors: [new Error("fetch failed", { cause: Object.assign(new Error("connection timeout"), { code: "UND_ERR_CONNECT_TIMEOUT" }) }), timeout],
			error: timeout,
			escalatedStatuses: [], retryDisposition: "recoverable",
		});
		expect(originTransportDiagnostic(error)).toEqual({ name: "TimeoutError", reason: "leg produced no response within 3000ms" });
	});

	it("keeps an unclassified internal failure at error despite an earlier recoverable transport", () => {
		const error = new TransportLadderFailure({ legs: [], error: new Error("internal initialization failed"), escalatedStatuses: [], previousErrors: [Object.assign(new Error("origin refused"), { code: "ECONNREFUSED" })], retryDisposition: "unclassified" });
		expect(originTransportDiagnostic(error)).toBeUndefined();
	});

	it("reports the crawl proxy's 403 tunnel refusal with its status", async () => {
		const refusal = await proxyTunnelRefusal("403 Forbidden");

		expect(originTransportDiagnostic(refusal)).toEqual({
			name: "AbortError",
			reason: "Proxy response (403) !== 200 when HTTP Tunneling",
			code: "UND_ERR_ABORTED",
			proxyStatus: 403,
		});
	});

	it("keeps the crawl proxy's 407 tunnel refusal at error", async () => {
		const refusal = await proxyTunnelRefusal("407 Proxy Authentication Required");

		expect(originTransportDiagnostic(refusal)).toBeUndefined();
	});
});
