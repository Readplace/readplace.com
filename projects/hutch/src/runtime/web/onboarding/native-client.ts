import type { BuiltInOAuthClientId } from "@packages/supported-clients";
import { iosBuildNumberOf } from "@packages/web-analytics";
import type { Request } from "express";
import type { NativeClientPlatform } from "@packages/web-shell";
import type { ReadlistQueryKey } from "../api/collection-query";

/** Header a native app sets on every authenticated Siren request. A browser on
 * the same phone can't read the app's cookies, so the server tells an app
 * request apart from that browser by this header and tracks onboarding
 * completion per-user server-side instead of via cookies. */
export const HOME_READLIST_HEADER = "x-readplace-home-readlist";

export const NATIVE_APP_OAUTH_CLIENT_ID = {
	ios: "ios-app",
	android: "android-app",
} as const satisfies Record<NativeClientPlatform, BuiltInOAuthClientId>;

/** Header an app build sets once it finishes the content upload on a transport
 * that outlives the share sheet. The server never advertises it, so a shipped
 * build that predates the marker still gets the "don't close this" notice — for
 * that build it is still true. */
export const SAVE_CONTINUITY_HEADER = "x-readplace-save-continuity";
export const SAVE_CONTINUITY_BACKGROUND = "background";

export function hasBackgroundSaveContinuity(req: Request): boolean {
	return req.get(SAVE_CONTINUITY_HEADER) === SAVE_CONTINUITY_BACKGROUND;
}

const IOS_BUILD_WITH_REKEYED_SHARE_TARGETS = 134; // iOS builds before 134 match share targets by exact href, so a flipped key unticks every readlist a reader chose

export function isIosBuildBeforeRekeyedShareTargets(req: Request): boolean {
	const build = iosBuildNumberOf(req.get("user-agent") ?? "");
	return build !== undefined && build < IOS_BUILD_WITH_REKEYED_SHARE_TARGETS;
}

export function readlistQueryKeyOf(req: Request): ReadlistQueryKey {
	return isIosBuildBeforeRekeyedShareTargets(req) ? "queue" : "readlist";
}
