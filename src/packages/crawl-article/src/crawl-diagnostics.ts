import { CurlFetchFailure } from "./curl-fetch";
import { TransportLadderFailure } from "./transport-ladder-failure";
import { TERMINAL_NETWORK_CODES } from "./transport-ladder";
import { proxyTunnelRefusalStatus } from "./proxy-tunnel-refusal";

const ORIGIN_ERROR_CODES = new Set([
	...TERMINAL_NETWORK_CODES,
	"EAI_AGAIN", "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "ERR_HTTP2_ERROR", "ERR_HTTP2_STREAM_ERROR",
	"ERR_TLS_CERT_ALTNAME_INVALID", "CERT_HAS_EXPIRED", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
]);

export function originTransportDiagnostic(error: unknown): { name: string; reason: string; code?: string | number; proxyStatus?: number } | undefined {
	let link = error;
	while (link instanceof Error) {
		if (link instanceof TransportLadderFailure) {
			if (link.previousErrors.some(attempt => originTransportDiagnostic(attempt) === undefined)) return undefined;
			link = link.cause;
			continue;
		}
		if (link instanceof CurlFetchFailure) {
			const code = link.exitCode;
			if (code !== undefined && [6, 7, 28, 35, 60, 92].includes(code)) {
				return { name: link.name, reason: `curl exited with code ${code}`, code };
			}
			return undefined;
		}
		const code = "code" in link && typeof link.code === "string" ? link.code : undefined;
		if (proxyTunnelRefusalStatus(link) === 403) return { name: link.name, reason: link.message, code, proxyStatus: 403 };
		if (link.name === "TimeoutError" || (code && ORIGIN_ERROR_CODES.has(code)) ||
			/\b(?:getaddrinfo EBUSY|SSL routines:|Hostname\/IP does not match certificate's altnames|RST_STREAM|ERR_HTTP2_PROTOCOL_ERROR|stream closed with error code NGHTTP2_INTERNAL_ERROR)\b/i.test(link.message)) {
			return { name: link.name, reason: link.message, code };
		}
		link = link.cause;
	}
	return undefined;
}

export function publisherDeniesFetch(url: string, status: number): boolean {
	if (status !== 418 && status !== 999) return false;
	const host = new URL(url).hostname;
	return (status === 418 && host === "archiveofourown.org") || (status === 999 && host === "www.linkedin.com");
}

function unsupportedCrawlLogLevel(reason: string): "INFO" | "WARN" | "ERROR" {
	const prefix = "unsupported content type: ";
	if (reason.startsWith(prefix)) {
		const mime = reason.slice(prefix.length).split(";")[0].trim().toLowerCase();
		return mime === "application/octet-stream" || !/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(mime) ? "WARN" : "INFO";
	}
	if (/^pdf extraction failed: \d+ pages exceeds the \d+-page cap$/.test(reason)) return "INFO";
	if (/^pdf extraction failed: OCR succeeded for \d+ of \d+ chunks — below \d+% threshold \(Tesseract image too large\)$/.test(reason)) return "WARN";
	return "ERROR";
}

export function logUnsupportedCrawl(
	deps: { logInfo: (line: string) => void; logWarn: (line: string) => void; logError: (line: string) => void },
	params: { url: string; saveAttemptId?: string; reason: string; message: string },
): void {
	const level = unsupportedCrawlLogLevel(params.reason);
	if (level === "ERROR") {
		deps.logError(params.message);
		return;
	}
	const write = level === "INFO" ? deps.logInfo : deps.logWarn;
	write(JSON.stringify({ level, event: "unsupported-crawl", ...params }));
}
