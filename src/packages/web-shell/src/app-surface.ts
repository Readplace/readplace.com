import type { Request } from "express";

export const NATIVE_CLIENT_HEADER = "x-readplace-client";

/**
 * The wire value each shipped native app sends, deliberately NOT derived from
 * its client slug — the iPhone client is `iphone` in the roster but ships `ios`
 * here. These strings are baked into released app binaries, so they are data.
 */
export const NATIVE_CLIENT_VALUES = ["ios", "android"] as const;

export type NativeClientPlatform = (typeof NATIVE_CLIENT_VALUES)[number];

const NATIVE_CLIENT_VALUE_SET: ReadonlySet<string> = new Set(NATIVE_CLIENT_VALUES);

function isNativeClientPlatform(value: unknown): value is NativeClientPlatform {
	return typeof value === "string" && NATIVE_CLIENT_VALUE_SET.has(value);
}

/** Which native app sent this request, or undefined for anything else. An absent
 * or unrecognised header reads as non-native, so older shipped app builds and the
 * browser extensions — which never send it — are tolerated as non-native. */
export function nativeClientOf(req: Pick<Request, "get">): NativeClientPlatform | undefined {
	const value = req.get(NATIVE_CLIENT_HEADER);
	return isNativeClientPlatform(value) ? value : undefined;
}

export function isNativeClient(req: Pick<Request, "get">): boolean {
	return nativeClientOf(req) !== undefined;
}

/** Query param an app carries on an href it opens in its web sheet, since the
 * embedded web view cannot attach {@link NATIVE_CLIENT_HEADER} to a page load or
 * a form post. */
export const PLATFORM_QUERY = "platform";

export const APP_SHELL_QUERY = "shell";
export const APP_SHELL_VALUE = "app";

/** True when the page is hosted by an app's in-app web sheet — a web view whose
 * navigation delegate intercepts `readplace://` deep links. The app appends this
 * itself; the server never advertises it. A store build that predates the marker —
 * which cannot deploy in lockstep with the server — keeps the full web shell and its
 * ordinary redirects rather than being handed a control it cannot execute. The
 * marker names no platform: every app's sheet intercepts the same deep links. */
export function isAppShell(req: Pick<Request, "query">): boolean {
	return req.query[APP_SHELL_QUERY] === APP_SHELL_VALUE;
}

/** Which native app's surface should render, or undefined for the web. The app's
 * web view follows server-advertised hrefs but — unlike the native Siren
 * requests — cannot attach the client header to those page loads or their form
 * posts, so the `?platform=` marker carried on the href is the only signal an
 * in-app web page sees. The header is honoured alongside it for native Siren
 * requests (e.g. the queue collection that publishes the account href). */
export function nativeSurfaceOf(req: Pick<Request, "query" | "get">): NativeClientPlatform | undefined {
	const queried = req.query[PLATFORM_QUERY];
	if (isNativeClientPlatform(queried)) return queried;
	return nativeClientOf(req);
}

/** True when a request should render a native app surface at all. The app shell
 * implies one without the app having to carry both markers, which is what keeps a
 * shipped build that sends only `?shell=app` on the app surface. */
export function isNativeSurface(req: Pick<Request, "query" | "get">): boolean {
	return (
		isNativeSurfaceMarked({ platform: req.query[PLATFORM_QUERY], shell: req.query[APP_SHELL_QUERY] }) ||
		nativeClientOf(req) !== undefined
	);
}

export function isNativeSurfaceMarked(markers: { platform: unknown; shell: unknown }): boolean {
	return isNativeClientPlatform(markers.platform) || markers.shell === APP_SHELL_VALUE;
}

export type AppSurface = { platform: NativeClientPlatform | undefined; appShell: boolean };

export const WEB_SURFACE: AppSurface = { platform: undefined, appShell: false };

export function surfaceOf(req: Pick<Request, "query" | "get">): AppSurface {
	return { platform: nativeSurfaceOf(req), appShell: isAppShell(req) };
}

export function markedSurfaceOf(req: Pick<Request, "query">): AppSurface {
	const queried = req.query[PLATFORM_QUERY];
	return { platform: isNativeClientPlatform(queried) ? queried : undefined, appShell: isAppShell(req) };
}

export function surfaceFields(surface: AppSurface): readonly { name: string; value: string }[] {
	return [
		...(surface.platform === undefined ? [] : [{ name: PLATFORM_QUERY, value: surface.platform }]),
		...(surface.appShell ? [{ name: APP_SHELL_QUERY, value: APP_SHELL_VALUE }] : []),
	];
}

export function surfaceQuery(surface: AppSurface): string {
	return surfaceFields(surface)
		.map(({ name, value }) => `${name}=${value}`)
		.join("&");
}

export function withSurface(path: string, surface: AppSurface): string {
	const hashAt = path.indexOf("#");
	const beforeHash = hashAt === -1 ? path : path.slice(0, hashAt);
	const hash = hashAt === -1 ? "" : path.slice(hashAt);
	const queryAt = beforeHash.indexOf("?");
	const existing = new URLSearchParams(queryAt === -1 ? "" : beforeHash.slice(queryAt + 1));
	const added = surfaceFields(surface)
		.filter(({ name }) => !existing.has(name))
		.map(({ name, value }) => `${name}=${value}`);
	if (added.length === 0) return path;
	const separator = queryAt === -1 ? "?" : beforeHash.endsWith("?") || beforeHash.endsWith("&") ? "" : "&";
	return `${beforeHash}${separator}${added.join("&")}${hash}`;
}
