export type LegName = "primary" | "h2" | "curl";

export type TransportLegFailure = {
	readonly leg: LegName;
	readonly elapsedMs: number;
	readonly code?: string;
	readonly causeCode?: string;
	readonly curlExitCode?: number;
};

export class TransportLadderFailure extends Error {
	readonly retryDisposition: "recoverable" | "unclassified";
	readonly previousErrors: readonly unknown[];
	readonly escalatedStatuses: readonly number[];
	readonly legs: readonly TransportLegFailure[];
	readonly escalatedResponse?: Response;

	constructor(params: {
		error: unknown;
		previousErrors: readonly unknown[];
		escalatedStatuses: readonly number[];
		retryDisposition: "recoverable" | "unclassified";
		legs: readonly TransportLegFailure[];
		escalatedResponse?: Response;
	}) {
		super(params.error instanceof Error ? params.error.message : String(params.error), { cause: params.error });
		this.retryDisposition = params.retryDisposition;
		this.previousErrors = params.previousErrors;
		this.escalatedStatuses = params.escalatedStatuses;
		this.legs = params.legs;
		this.escalatedResponse = params.escalatedResponse;
	}
}

export function isHardCrawlFailure(error: unknown): boolean {
	let current = error;
	while (typeof current === "object" && current !== null) {
		if (("name" in current && current.name === "AbortError") || ("code" in current && current.code === "EBLOCKEDADDRESS")) return true;
		current = "cause" in current ? current.cause : undefined;
	}
	return false;
}
