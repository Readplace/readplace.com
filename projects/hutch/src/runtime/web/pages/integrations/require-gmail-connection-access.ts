import assert from "node:assert";
import type { RequestHandler } from "express";
import type { GetEffectiveAccess } from "@packages/subscription-access";
import { redirectFullPage } from "../../hx-redirect-page";
import { isNativeSurface, surfaceOf, withSurface } from "@packages/web-shell";
import { INTEGRATIONS_PATH, buildIntegrationsUrl } from "./gmail-connect.url";
import { canConnectGmail } from "./gmail-connection-access";

export function initRequireGmailConnectionAccess(deps: {
	getEffectiveAccess: GetEffectiveAccess;
}): RequestHandler {
	return async (req, res, next) => {
		assert(req.userId, "Gmail connection access must run after authentication");
		if (canConnectGmail(await deps.getEffectiveAccess(req.userId))) {
			next();
			return;
		}
		if (isNativeSurface(req)) {
			redirectFullPage(req, res, withSurface(buildIntegrationsUrl({ error: "oauth_not_included" }), surfaceOf(req)));
			return;
		}
		redirectFullPage(req, res, INTEGRATIONS_PATH);
	};
}
