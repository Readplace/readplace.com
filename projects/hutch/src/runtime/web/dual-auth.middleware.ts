import type { Request, Response, NextFunction } from "express";
import { AccessTokenSchema } from "@packages/domain/oauth";
import type { ValidateAccessToken } from "@packages/provider-contracts/oauth";
import { wantsSiren } from "./content-negotiation";
import { SIREN_MEDIA_TYPE, sirenError } from "./api/siren";
import { PROTECTED_RESOURCE_METADATA_PATH } from "./agent-auth";
import type { RememberMainlandChinaUse } from "./mainland-china-seen";

interface DualAuthDeps {
	validateAccessToken: ValidateAccessToken;
	baseUrl: string;
	rememberMainlandChinaUse: RememberMainlandChinaUse;
}

function initAuthenticateSirenBearer(deps: DualAuthDeps) {
	const resourceMetadata = `resource_metadata="${deps.baseUrl}${PROTECTED_RESOURCE_METADATA_PATH}"`;
	return {
		resourceMetadata,
		authenticate: async (req: Request, res: Response, next: NextFunction, header: string) => {
			const token = AccessTokenSchema.parse(header.slice(7));
			const validated = await deps.validateAccessToken(token);
			if (!validated) {
				res
					.status(401)
					.set("WWW-Authenticate", `Bearer error="invalid_token", ${resourceMetadata}`)
					.type(SIREN_MEDIA_TYPE)
					.json(sirenError({ code: "invalid-token", message: "Token expired or invalid" }));
				return;
			}

			req.userId = validated.userId;
			// A token minted for an already-verified account carries that standing,
			// letting resolveVerificationStatus short-circuit the userId-index read for
			// the verified majority. Unverified/legacy tokens leave it `false`, so the
			// record lookup (and self-heal) still runs — see resolve-verification-status.
			req.emailVerified = validated.emailVerified;
			req.oauthClientId = validated.oauthClientId;
			await deps.rememberMainlandChinaUse({ req, userId: validated.userId });
			next();
		},
	};
}

export function initDualAuth(deps: DualAuthDeps) {
	const bearer = initAuthenticateSirenBearer(deps);
	return async (req: Request, res: Response, next: NextFunction) => {
		if (wantsSiren(req)) {
			const header = req.headers.authorization;
			if (!header?.startsWith("Bearer ")) {
				res
					.status(401)
					.set("WWW-Authenticate", `Bearer ${bearer.resourceMetadata}`)
					.type(SIREN_MEDIA_TYPE)
					.json(sirenError({ code: "missing-token", message: "Bearer token required" }));
				return;
			}
			await bearer.authenticate(req, res, next, header);
			return;
		}

		if (!req.userId) {
			res.redirect(303, "/login");
			return;
		}
		next();
	};
}

export function initPresentedSirenBearerAuth(deps: DualAuthDeps) {
	const bearer = initAuthenticateSirenBearer(deps);
	return async (req: Request, res: Response, next: NextFunction) => {
		const header = req.headers.authorization;
		if (!wantsSiren(req) || !header?.startsWith("Bearer ")) {
			next();
			return;
		}
		await bearer.authenticate(req, res, next, header);
	};
}
