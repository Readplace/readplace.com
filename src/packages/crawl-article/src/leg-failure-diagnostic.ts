import { CurlFetchFailure } from "./curl-fetch";
import { proxyTunnelRefusalStatus } from "./proxy-tunnel-refusal";

export type LegFailureClassification = "caller-gave-up" | "hard-stop" | "block-class" | "recoverable" | "unclassified";

type ErrorIdentity = { readonly name: string; readonly code?: string };

export type LegFailureDiagnostic = ErrorIdentity & {
	readonly causes: readonly ErrorIdentity[];
	readonly curlExitCode?: number;
	readonly proxyStatus?: number;
	readonly classification: LegFailureClassification;
};

const MAX_CAUSES = 4;
const IDENTIFIER = /^[A-Za-z0-9_-]{1,64}$/;

function identifier(value: unknown): string | undefined {
	return typeof value === "string" && IDENTIFIER.test(value) ? value : undefined;
}

function identityOf(error: unknown): ErrorIdentity {
	if (!(error instanceof Error)) return { name: `non-error:${typeof error}` };
	const name = identifier(error.name) ?? "unrecognized";
	const code = "code" in error ? identifier(error.code) : undefined;
	return code === undefined ? { name } : { name, code };
}

function causeChainOf(error: unknown): unknown[] {
	const chain: unknown[] = [];
	let link = error;
	while (link !== undefined && chain.length <= MAX_CAUSES) {
		chain.push(link);
		link = link instanceof Error ? link.cause : undefined;
	}
	return chain;
}

export function legFailureDiagnostic(error: unknown, classification: LegFailureClassification): LegFailureDiagnostic {
	const chain = causeChainOf(error);
	const curlExitCode = chain.find((link): link is CurlFetchFailure => link instanceof CurlFetchFailure)?.exitCode;
	const proxyStatus = chain.map(proxyTunnelRefusalStatus).find((status) => status !== undefined);
	return {
		...identityOf(error),
		causes: chain.slice(1).map(identityOf),
		...(curlExitCode === undefined ? {} : { curlExitCode }),
		...(proxyStatus === undefined ? {} : { proxyStatus }),
		classification,
	};
}
