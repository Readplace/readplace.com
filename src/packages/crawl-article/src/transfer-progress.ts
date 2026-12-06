export type TransferPhase = "awaiting-headers" | "reading-body";

export type BodyTransfer = {
	readonly startedAt: number;
	readonly httpStatus: number;
	readonly expectedBytes: number | undefined;
	bytesReceived: number;
};

export type TransferDiagnostic =
	| { phase: "awaiting-headers" }
	| { phase: "reading-body"; httpStatus: number; bytesReceived: number; expectedBytes: number | undefined; elapsedMs: number };

function declaredIdentityLength(headers: Headers): number | undefined {
	const encoding = headers.get("content-encoding");
	if (encoding !== null && encoding.trim().toLowerCase() !== "identity") return undefined;
	const length = headers.get("content-length");
	if (length === null || !/^\d+$/.test(length.trim())) return undefined;
	return Number(length);
}

export function startBodyTransfer(params: { response: Response; now: () => number }): BodyTransfer {
	const { response, now } = params;
	return { startedAt: now(), httpStatus: response.status, expectedBytes: declaredIdentityLength(response.headers), bytesReceived: 0 };
}

export function describeTransfer(params: { body: BodyTransfer | undefined; now: () => number }): TransferDiagnostic {
	const { body, now } = params;
	if (body === undefined) return { phase: "awaiting-headers" };
	return {
		phase: "reading-body",
		httpStatus: body.httpStatus,
		bytesReceived: body.bytesReceived,
		expectedBytes: body.expectedBytes,
		elapsedMs: now() - body.startedAt,
	};
}

export function transferSummary(transfer: TransferDiagnostic): string {
	if (transfer.phase === "awaiting-headers") return "";
	const of = transfer.expectedBytes === undefined ? "" : ` of ${transfer.expectedBytes}`;
	return ` (HTTP ${transfer.httpStatus} body: ${transfer.bytesReceived}${of} bytes after ${transfer.elapsedMs}ms)`;
}
