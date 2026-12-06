import { initCrawlArticle } from "./crawl-article";
import { initCrawlFetch } from "./crawl-fetch";
import { CurlFetchFailure } from "./curl-fetch";
import { rejectDocumentLandingPage } from "./document-landing-page";
import { http2StreamResetOf } from "./http2-stream-reset-handoff";
import { TransportLadderFailure } from "./transport-ladder-failure";

const ARTICLE = "https://publisher.example/what-you-say-vs-what-he-hears/";

function curlExit(code: number): CurlFetchFailure {
	return new CurlFetchFailure({ url: ARTICLE, error: Object.assign(new Error(`curl: (${code}) failed`), { code }) });
}

function genericFetchFailed(cause?: Error): TypeError {
	return new TypeError("fetch failed", cause === undefined ? undefined : { cause });
}

function ladderFailure(params: { previousErrors: readonly unknown[]; error: unknown; escalatedStatuses?: readonly number[] }) {
	return new TransportLadderFailure({
		error: params.error,
		previousErrors: params.previousErrors,
		escalatedStatuses: params.escalatedStatuses ?? [],
		retryDisposition: "unclassified",
		legs: [{ leg: "curl", elapsedMs: 412, curlExitCode: 92 }],
	});
}

const http2ProtocolError = () => Object.assign(new Error("Protocol error"), { code: "ERR_HTTP2_ERROR" });

describe("http2StreamResetOf", () => {
	it.each([
		{ name: "an unexplained primary failure and an HTTP/2 protocol error", previousErrors: [genericFetchFailed(), http2ProtocolError()] },
		{ name: "a primary socket close and an HTTP/2 stream error", previousErrors: [genericFetchFailed(Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" })), Object.assign(new Error("stream reset"), { code: "ERR_HTTP2_STREAM_ERROR" })] },
		{ name: "a primary leg timeout", previousErrors: [Object.assign(new Error("leg deadline"), { name: "TimeoutError" })] },
		{ name: "no earlier leg", previousErrors: [] },
	])("qualifies curl exit 92 after $name and carries the ladder's leg records", ({ previousErrors }) => {
		expect(http2StreamResetOf(ladderFailure({ previousErrors, error: curlExit(92) }))).toEqual({
			legs: [{ leg: "curl", elapsedMs: 412, curlExitCode: 92 }],
		});
	});

	it.each([
		{ name: "an error that is not a ladder failure", error: curlExit(92) },
		{ name: "a caller cancellation", error: Object.assign(new Error("caller gave up"), { name: "AbortError" }) },
		{ name: "an exhausted overall deadline", error: Object.assign(new Error("no response headers within 30000ms"), { name: "TimeoutError" }) },
		{ name: "a final leg that is not curl", error: ladderFailure({ previousErrors: [genericFetchFailed()], error: http2ProtocolError() }) },
		{ name: "a curl exit other than 92", error: ladderFailure({ previousErrors: [genericFetchFailed()], error: curlExit(56) }) },
		{ name: "an explicit HTTP denial on an earlier leg", error: ladderFailure({ previousErrors: [genericFetchFailed()], error: curlExit(92), escalatedStatuses: [403] }) },
		{ name: "a private destination", error: ladderFailure({ previousErrors: [genericFetchFailed(Object.assign(new Error("blocked address"), { code: "EBLOCKEDADDRESS" }))], error: curlExit(92) }) },
		{ name: "a forbidden redirect", error: ladderFailure({ previousErrors: [new Error(`fetchPrimary failed for ${ARTICLE}: refusing to follow redirect to non-HTTP(S) scheme "file:"`)], error: curlExit(92) }) },
		{ name: "a certificate failure behind the generic primary failure", error: ladderFailure({ previousErrors: [genericFetchFailed(Object.assign(new Error("certificate has expired"), { code: "CERT_HAS_EXPIRED" }))], error: curlExit(92) }) },
		{ name: "a certificate failure named only in a message", error: ladderFailure({ previousErrors: [genericFetchFailed(), new Error("unable to verify the first certificate")], error: curlExit(92) }) },
		{ name: "an unrelated application error", error: ladderFailure({ previousErrors: [new RangeError("Invalid array length")], error: curlExit(92) }) },
	])("refuses $name", ({ error }) => {
		expect(http2StreamResetOf(error)).toBeUndefined();
	});
});

describe("the crawl's log line for curl exit 92", () => {
	function crawlWith(primary: typeof fetch) {
		const lines: Array<{ level: string; message: string }> = [];
		const crawlArticle = initCrawlArticle({
			now: () => 0,
			rejectDocumentLandingPage,
			crawlFetch: initCrawlFetch({
				fetch: primary,
				fetchH2: async () => { throw http2ProtocolError(); },
				fetchCurl: async (url) => { throw new CurlFetchFailure({ url, error: Object.assign(new Error("curl: (92) HTTP/2 stream 1 was not closed cleanly: PROTOCOL_ERROR (err 1)"), { code: 92 }) }); },
				personas: [{ name: "reader", headers: { "user-agent": "reader" } }],
				isBlocked: () => false,
				logInfo: () => {},
				egress: { kind: "direct" },
			}),
			siteRules: [],
			logError: (message) => lines.push({ level: "error", message }),
			logWarn: (message) => lines.push({ level: "warn", message }),
			logInfo: () => {},
			logThumbnailNotDelivered: () => {},
		});
		return { lines, crawl: () => crawlArticle({ chargeOcrPages: undefined, url: ARTICLE }) };
	}

	it("is a WARN naming each leg when the failure qualifies for the browser", async () => {
		const { lines, crawl } = crawlWith(async () => { throw genericFetchFailed(Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" })); });

		await crawl();

		expect(lines.map(({ level }) => level)).toEqual(["warn"]);
		expect(JSON.parse(lines[0].message)).toEqual(expect.objectContaining({
			event: "crawl-fetch-failed",
			reason: "http2-stream-reset",
			legs: [
				{ leg: "primary", elapsedMs: expect.any(Number), causeCode: "UND_ERR_SOCKET" },
				{ leg: "h2", elapsedMs: expect.any(Number), code: "ERR_HTTP2_ERROR" },
				{ leg: "curl", elapsedMs: expect.any(Number), curlExitCode: 92 },
			],
		}));
	});

	it("stays an ERROR when an unrelated application error came first", async () => {
		const { lines, crawl } = crawlWith(async () => { throw new RangeError("Invalid array length"); });

		await crawl();

		expect(lines).toEqual([{ level: "error", message: `[CrawlArticle] Network error for ${ARTICLE}` }]);
	});
});
