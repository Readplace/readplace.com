import { NATIVE_CLIENT_HEADER, isNativeClient } from "@packages/web-shell";
import type { Request, Response } from "express";
import { HOME_READLIST_HEADER, SAVE_CONTINUITY_HEADER } from "./onboarding/native-client";

export const SIREN_DISCOVERY_MAX_AGE_SECONDS = 3600;

const MAX_AGE_DIRECTIVE = `private, max-age=${SIREN_DISCOVERY_MAX_AGE_SECONDS}`;
const REVALIDATE_DIRECTIVE = "private, no-cache";

const COLLECTION_VARY = [
	"Accept",
	"Authorization",
	"User-Agent",
	NATIVE_CLIENT_HEADER,
	SAVE_CONTINUITY_HEADER,
	HOME_READLIST_HEADER,
].join(", ");

export function setSirenCollectionCaching(req: Request, res: Response, options: { revalidate: boolean }): void {
	res.set("Cache-Control", isNativeClient(req) && !options.revalidate ? MAX_AGE_DIRECTIVE : REVALIDATE_DIRECTIVE);
	res.vary(COLLECTION_VARY);
}

export function setSirenCanonicalRedirectCaching(res: Response): void {
	res.set("Cache-Control", REVALIDATE_DIRECTIVE);
	res.vary(COLLECTION_VARY);
}
