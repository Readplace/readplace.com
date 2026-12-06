import { CurlFetchFailure } from "./curl-fetch";
import { isBlockClassError } from "./persona-fallback";
import { isHardCrawlFailure, TransportLadderFailure, type TransportLegFailure } from "./transport-ladder-failure";

const CURL_HTTP2_STREAM_NOT_CLOSED_CLEANLY = 92;

const CERTIFICATE_CODE = /CERT|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|ERR_TLS|ERR_SSL/;
const CERTIFICATE_MESSAGE = /SSL routines|unable to verify the first certificate|certificate has expired|self[- ]signed certificate|does not match certificate's altnames/i;

function causeChainOf(error: unknown): Error[] {
	const chain: Error[] = [];
	let link = error;
	while (link instanceof Error) {
		chain.push(link);
		link = link.cause;
	}
	return chain;
}

function codeOf(link: Error): string | undefined {
	return "code" in link && typeof link.code === "string" ? link.code : undefined;
}

function isCertificateFailure(error: unknown): boolean {
	return causeChainOf(error).some((link) => CERTIFICATE_CODE.test(codeOf(link) ?? "") || CERTIFICATE_MESSAGE.test(link.message));
}

function isGenericFetchFailed(error: unknown): boolean {
	return error instanceof TypeError && error.message === "fetch failed";
}

function isTransportSignal(error: unknown): boolean {
	if (isBlockClassError(error)) return true;
	return causeChainOf(error).some((link) => link.name === "TimeoutError" || (codeOf(link) ?? "").startsWith("ERR_HTTP2_"));
}

export type Http2StreamReset = { readonly legs: readonly TransportLegFailure[] };

export function http2StreamResetOf(error: unknown): Http2StreamReset | undefined {
	if (!(error instanceof TransportLadderFailure)) return undefined;
	const finalLeg = error.cause;
	if (!(finalLeg instanceof CurlFetchFailure) || finalLeg.exitCode !== CURL_HTTP2_STREAM_NOT_CLOSED_CLEANLY) return undefined;
	if (error.escalatedStatuses.length > 0) return undefined;
	const legs = [...error.previousErrors, finalLeg];
	if (legs.some((leg) => isHardCrawlFailure(leg) || isCertificateFailure(leg))) return undefined;
	if (!error.previousErrors.every((leg) => isGenericFetchFailed(leg) || isTransportSignal(leg))) return undefined;
	return { legs: error.legs };
}
