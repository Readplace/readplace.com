import { isAppShell, surfaceOf, withSurface } from "@packages/web-shell";
import type { Request } from "express";
import { READLIST_ERROR_UNKNOWN_READLIST } from "./readlist.error";
import { READLIST_CREATE_PATH, buildReadlistUrl } from "./readlist.url";

const UNKNOWN_READLIST_URL = buildReadlistUrl({}, [["queue_error", READLIST_ERROR_UNKNOWN_READLIST]]);

export function unknownReadlistLanding(req: Request): string {
	return isAppShell(req)
		? withSurface(`${READLIST_CREATE_PATH}/${encodeURIComponent(String(req.params.slug))}/preferences`, surfaceOf(req))
		: UNKNOWN_READLIST_URL;
}
