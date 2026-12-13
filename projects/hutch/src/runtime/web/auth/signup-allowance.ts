import type { Request } from "express";
import type { RateLimitDecision, RateLimitRule } from "@packages/domain/rate-limit";
import type { ConsumeRateLimit } from "@packages/provider-contracts/rate-limit";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchAuth } from "@packages/translations/hutch-auth";
import { rateLimitKeyFromRequest } from "../middleware/rate-limit";

const { tPlural } = readerTranslator(hutchAuth);

export type ClaimSignupAllowance = (req: Request) => Promise<RateLimitDecision>;

export function initClaimSignupAllowance(deps: {
	consumeRateLimit: ConsumeRateLimit;
	rule: RateLimitRule;
}): ClaimSignupAllowance {
	return (req) =>
		deps.consumeRateLimit({
			bucket: "signup-created",
			key: rateLimitKeyFromRequest(req),
			rule: deps.rule,
		});
}

export function signupAllowanceSpentMessage(params: { limit: number }): string {
	return tPlural("signup.allowanceSpent", { count: params.limit });
}
