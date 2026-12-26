import { isNativeSurface } from "@packages/web-shell";
import type { Request } from "express";
import { isContentCaptureOAuthClientId } from "@packages/supported-clients";

export function requestCanCapture(req: Request): boolean {
	if (isNativeSurface(req)) return true;
	return req.oauthClientId !== undefined && isContentCaptureOAuthClientId(req.oauthClientId);
}
