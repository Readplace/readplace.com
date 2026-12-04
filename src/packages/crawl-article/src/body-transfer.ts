import type { BodyProgress } from "./read-capped-body";

export type BodyTransfer = { progress: BodyProgress; expectedBytes: number | undefined };

function expectedBodyBytes(headers: Headers): number | undefined {
	const encoding = headers.get("content-encoding");
	if (encoding !== null && encoding.toLowerCase() !== "identity") return undefined;
	const length = headers.get("content-length");
	if (length === null || !/^\d+$/.test(length)) return undefined;
	return Number(length);
}

export function transferPhase(body: BodyTransfer | undefined) {
	if (body === undefined) return { phase: "headers" };
	return { phase: "body", bytesReceived: body.progress.bytesReceived, expectedBytes: body.expectedBytes };
}

export function describeBodyTransfer(body: BodyTransfer | undefined): string {
	if (body === undefined) return "";
	return ` after ${body.progress.bytesReceived} of ${body.expectedBytes ?? "an undeclared number of"} body bytes`;
}

export function startBodyTransfer(headers: Headers): BodyTransfer {
	return { progress: { bytesReceived: 0 }, expectedBytes: expectedBodyBytes(headers) };
}
