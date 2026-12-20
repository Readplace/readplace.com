import { rejectDocumentLandingPage } from "./document-landing-page";
import { createCrawlBudget } from "./crawl-budget";
import { CurlFetchFailure } from "./curl-fetch";
import { isBlockClassError, withPersonaFallback } from "./persona-fallback";
import { withProxiedLadderFallback } from "./proxied-ladder-fallback";
import { type LegFetch, runTransportLadder } from "./transport-ladder";
import { TransportLadderFailure } from "./transport-ladder-failure";

function protocolError(): Error {
	return Object.assign(new Error("Protocol error"), { code: "ERR_HTTP2_ERROR" });
}

function streamProtocolError(): Error {
	return Object.assign(new Error("Stream closed with error code NGHTTP2_PROTOCOL_ERROR"), { code: "ERR_HTTP2_STREAM_ERROR" });
}

function composedFetch(deps: { primary: LegFetch; h2: LegFetch; curl: LegFetch }) {
	const attempts: string[] = [];
	const now = () => 0;
	const ladder = runTransportLadder({
		rejectDocumentLandingPage,
		legs: [
			{ name: "primary", maxRunMs: 10_000, fetch: deps.primary },
			{ name: "h2", maxRunMs: 10_000, fetch: deps.h2 },
			{ name: "curl", maxRunMs: 10_000, fetch: deps.curl },
		],
		logAttempt: ({ leg }) => { attempts.push(leg); },
		logLadderFailure: () => {},
		now,
	});
	const fetch = withProxiedLadderFallback({
		directFetch: withPersonaFallback(ladder, [
			{ name: "first", headers: {} },
			{ name: "second", headers: { "user-agent": "alternate" } },
		]),
		proxyFetch: async (url) => {
			attempts.push(url);
			return new Response("<article><h1>Example</h1><p>Complete article from the origin.</p></article>");
		},
		proxyReserveMilliseconds: 45_000,
		now,
	});
	return {
		attempts,
		fetch: () => fetch("https://example.com/article", {
			headers: {},
			budget: createCrawlBudget({ signal: new AbortController().signal, totalMs: 90_000, now }),
		}),
	};
}

it.each([
	{ primary: "402", wrapped: false },
	{ primary: "403", wrapped: false },
	{ primary: "timeout", wrapped: false },
	{ primary: "402", wrapped: true },
])("recovers article content through personas and proxy after $primary and HTTP/2 failure (wrapped: $wrapped)", async ({ primary, wrapped }) => {
	const harness = composedFetch({
		primary: async () => {
			if (primary === "timeout") throw Object.assign(new Error("leg deadline"), { name: "TimeoutError" });
			return new Response("denied", { status: Number(primary) });
		},
		h2: async () => { throw wrapped ? new Error("request failed", { cause: protocolError() }) : protocolError(); },
		curl: async () => new Response("denied", { status: primary === "402" ? 402 : 403 }),
	});

	const response = await harness.fetch();

	expect(response.status).toBe(200);
	expect(await response.text()).toBe("<article><h1>Example</h1><p>Complete article from the origin.</p></article>");
	expect(harness.attempts).toEqual(["primary", "h2", "curl", "primary", "h2", "curl", "https://example.com/article"]);
});

it.each([
	{ name: "uncoded protocol error", error: new Error("Protocol error") },
	{ name: "different HTTP/2 code", error: Object.assign(new Error("Protocol error"), { code: "ERR_HTTP2_INVALID_SESSION" }) },
	{ name: "programming error", error: new TypeError("invalid response") },
	{ name: "non-Error rejection", error: { code: "ERR_HTTP2_ERROR", message: "Protocol error" } },
	{ name: "TLS certificate error", error: Object.assign(new Error("certificate has expired"), { code: "CERT_HAS_EXPIRED" }) },
])("preserves an unclassified $name before a recognized HTTP/2 error without invoking proxy", async ({ error }) => {
	const harness = composedFetch({
		primary: async () => { throw error; },
		h2: async () => { throw protocolError(); },
		curl: async () => new Response("denied", { status: 403 }),
	});

	await expect(harness.fetch()).rejects.toMatchObject({
		retryDisposition: "unclassified",
		previousErrors: [error],
		cause: protocolError(),
	});
	expect(harness.attempts).toEqual(["primary", "h2", "curl"]);
});

it("preserves an unknown failure after a recognized HTTP/2 failure without invoking proxy", async () => {
	const error = new TypeError("invalid curl response");
	const harness = composedFetch({
		primary: async () => new Response("denied", { status: 402 }),
		h2: async () => { throw protocolError(); },
		curl: async () => { throw error; },
	});

	await expect(harness.fetch()).rejects.toBeInstanceOf(TransportLadderFailure);
	expect(harness.attempts).toEqual(["primary", "h2", "curl"]);
});

it.each([
	{ name: "abort", error: Object.assign(new Error("cancelled", { cause: protocolError() }), { name: "AbortError" }) },
	{ name: "blocked address", error: Object.assign(new Error("private destination", { cause: protocolError() }), { code: "EBLOCKEDADDRESS" }) },
	{ name: "nested abort", error: Object.assign(new Error("Protocol error", { cause: Object.assign(new Error("cancelled"), { name: "AbortError" }) }), { code: "ERR_HTTP2_ERROR" }) },
	{ name: "nested blocked address", error: Object.assign(new Error("Protocol error", { cause: Object.assign(new Error("private destination"), { code: "EBLOCKEDADDRESS" }) }), { code: "ERR_HTTP2_ERROR" }) },
])("propagates $name despite recognized-looking causes without continuing the ladder or proxy", async ({ error }) => {
	const harness = composedFetch({
		primary: async () => new Response("denied", { status: 403 }),
		h2: async () => { throw error; },
		curl: async () => new Response("denied", { status: 403 }),
	});

	await expect(harness.fetch()).rejects.toBe(error);
	expect(harness.attempts).toEqual(["primary", "h2"]);
});

function legTimeout(): Error {
	return Object.assign(new Error("leg deadline"), { name: "TimeoutError" });
}

function isSecondPersona(headers: Record<string, string>): boolean {
	return headers["user-agent"] === "alternate";
}

it.each(["HTTP 403", "exit 92"])("tries the next persona after a socket close, HTTP/2 protocol reset and curl %s", async (curlOutcome) => {
	const harness = composedFetch({
		primary: async (_url, init) => {
			if (isSecondPersona(init.headers)) return new Response("article from alternate persona", { status: 200 });
			throw new TypeError("fetch failed", {
				cause: Object.assign(new Error("other side closed"), { name: "SocketError", code: "UND_ERR_SOCKET" }),
			});
		},
		h2: async () => { throw streamProtocolError(); },
		curl: async (url) => {
			if (curlOutcome === "HTTP 403") return new Response("denied", { status: 403 });
			throw new CurlFetchFailure({
				url,
				error: Object.assign(new Error("curl: (92) HTTP/2 stream 1 was not closed cleanly: PROTOCOL_ERROR (err 1)"), { code: 92 }),
			});
		},
	});

	const response = await harness.fetch();

	expect(await response.text()).toBe("article from alternate persona");
	expect(harness.attempts).toEqual(["primary", "h2", "curl", "primary"]);
});

it("keeps a primary certificate failure terminal despite an HTTP/2 protocol reset and curl 403", async () => {
	const error = new TypeError("fetch failed", {
		cause: Object.assign(new Error("certificate has expired"), { code: "CERT_HAS_EXPIRED" }),
	});
	const harness = composedFetch({
		primary: async () => { throw error; },
		h2: async () => { throw streamProtocolError(); },
		curl: async () => new Response("denied", { status: 403 }),
	});

	await expect(harness.fetch()).rejects.toMatchObject({
		retryDisposition: "unclassified",
		previousErrors: [error],
		cause: streamProtocolError(),
	});
	expect(harness.attempts).toEqual(["primary", "h2", "curl"]);
});

it("returns curl's 403 from the ladder when the primary times out and the HTTP/2 leg fails with a protocol error", async () => {
	const now = () => 0;
	const ladder = runTransportLadder({
		rejectDocumentLandingPage,
		legs: [
			{ name: "primary", maxRunMs: 10_000, fetch: async () => { throw legTimeout(); } },
			{ name: "h2", maxRunMs: 10_000, fetch: async () => { throw protocolError(); } },
			{ name: "curl", maxRunMs: 10_000, fetch: async () => new Response("denied", { status: 403 }) },
		],
		logAttempt: () => {},
		logLadderFailure: () => {},
		now,
	});

	const response = await ladder("https://example.com/article", {
		headers: {},
		budget: createCrawlBudget({ signal: new AbortController().signal, totalMs: 90_000, now }),
	});

	expect(response.status).toBe(403);
});

it("reaches the proxy when the second persona ends in a recoverable failure that holds the HTTP/2 error and whose last error is not a timeout", async () => {
	const harness = composedFetch({
		primary: async () => { throw legTimeout(); },
		h2: async () => { throw protocolError(); },
		curl: async (_url, init) => {
			if (isSecondPersona(init.headers)) throw new CurlFetchFailure({ url: "https://example.com/article", error: Object.assign(new Error("couldn't connect"), { code: 7 }) });
			return new Response("denied", { status: 403 });
		},
	});

	const response = await harness.fetch();

	expect(response.status).toBe(200);
	expect(harness.attempts).toEqual(["primary", "h2", "curl", "primary", "h2", "curl", "https://example.com/article"]);
});

it("reaches the proxy when every leg errors and the primary's cause is recoverable", async () => {
	const harness = composedFetch({
		primary: async () => { throw new TypeError("fetch failed", { cause: Object.assign(new Error("connect timeout"), { code: "UND_ERR_CONNECT_TIMEOUT" }) }); },
		h2: async () => { throw protocolError(); },
		curl: async () => { throw legTimeout(); },
	});

	const response = await harness.fetch();

	expect(response.status).toBe(200);
	expect(harness.attempts).toEqual(["primary", "h2", "curl", "primary", "h2", "curl", "https://example.com/article"]);
});

it("keeps the failure unclassified without a second persona or proxy when every leg errors and the primary's cause is not recoverable", async () => {
	const primaryError = new TypeError("fetch failed", { cause: new Error("socket closed") });
	const curlError = legTimeout();
	const harness = composedFetch({
		primary: async () => { throw primaryError; },
		h2: async () => { throw protocolError(); },
		curl: async () => { throw curlError; },
	});

	await expect(harness.fetch()).rejects.toMatchObject({
		retryDisposition: "unclassified",
		previousErrors: [primaryError, protocolError()],
		cause: curlError,
	});
	expect(harness.attempts).toEqual(["primary", "h2", "curl"]);
});

it.each([400, 200])("returns curl's %d answer from the first persona without the second persona or proxy", async (status) => {
	const harness = composedFetch({
		primary: async () => { throw legTimeout(); },
		h2: async () => { throw protocolError(); },
		curl: async () => new Response("origin answer", { status }),
	});

	const response = await harness.fetch();

	expect(response.status).toBe(status);
	expect(await response.text()).toBe("origin answer");
	expect(harness.attempts).toEqual(["primary", "h2", "curl"]);
});

it("treats any nghttp2 error carrying the HTTP/2 error code as block-class, whatever its message", () => {
	expect(isBlockClassError(Object.assign(new Error("Session closed with error"), { code: "ERR_HTTP2_ERROR" }))).toBe(true);
});

it("leaves other HTTP/2 stream closures unclassified", () => {
	const cancelled = Object.assign(new Error("Stream closed with error code NGHTTP2_CANCEL"), { code: "ERR_HTTP2_STREAM_ERROR" });
	expect(isBlockClassError(cancelled)).toBe(false);
});
