import { originTransportDiagnostic } from "./crawl-diagnostics";
import { CurlFetchFailure } from "./curl-fetch";
import { TransportLadderFailure } from "./transport-ladder-failure";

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
});
