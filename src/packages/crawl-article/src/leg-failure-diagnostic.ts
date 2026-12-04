import { CurlFetchFailure } from "./curl-fetch";

export type LegFailureClassification = "hard-stop" | "block-signal" | "recoverable" | "unknown";

export type LegFailureDiagnostic = {
	readonly classification: LegFailureClassification;
	readonly errorName: string;
	readonly errorCode?: string;
	readonly transportName?: string;
	readonly transportCode?: string;
	readonly curlExitCode?: number;
};

const MAX_TOKEN_LENGTH = 64;

function boundedToken(value: string): string {
	return value.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, MAX_TOKEN_LENGTH);
}

function stringCodeOf(link: object): string | undefined {
	return "code" in link && typeof link.code === "string" ? boundedToken(link.code) : undefined;
}

export function describeLegFailure(params: { error: unknown; classification: LegFailureClassification }): LegFailureDiagnostic {
	const { error, classification } = params;
	if (!(error instanceof Error)) return { classification, errorName: "non-error" };
	let transportName: string | undefined;
	let transportCode: string | undefined;
	let curlExitCode: number | undefined;
	let link: unknown = error;
	while (link instanceof Error) {
		if (link instanceof CurlFetchFailure) curlExitCode ??= link.exitCode;
		if (link !== error) {
			transportName = boundedToken(link.name);
			transportCode = stringCodeOf(link) ?? transportCode;
		}
		link = link.cause;
	}
	return {
		classification,
		errorName: boundedToken(error.name),
		errorCode: stringCodeOf(error),
		transportName,
		transportCode,
		curlExitCode,
	};
}
