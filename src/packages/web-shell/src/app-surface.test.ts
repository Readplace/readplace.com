import type { Request } from "express";
import type { AppSurface } from "./app-surface";
import {
	NATIVE_CLIENT_HEADER,
	WEB_SURFACE,
	isAppShell,
	isNativeClient,
	isNativeSurface,
	isNativeSurfaceMarked,
	surfaceFields,
	surfaceOf,
	surfaceQuery,
	withSurface,
} from "./app-surface";

function requestWith(input: { query?: Record<string, string>; client?: string }): Pick<Request, "query" | "get"> {
	const headers: Record<string, string | undefined> = { [NATIVE_CLIENT_HEADER]: input.client };
	return {
		query: input.query ?? {},
		get: ((name: string) => headers[name]) as Request["get"],
	};
}

describe("isNativeSurfaceMarked", () => {
	it.each([
		{ platform: "ios", shell: null, marked: true },
		{ platform: "android", shell: null, marked: true },
		{ platform: "windows", shell: null, marked: false },
		{ platform: null, shell: "app", marked: true },
		{ platform: null, shell: null, marked: false },
	])("answers $marked for platform $platform and shell $shell", ({ platform, shell, marked }) => {
		expect(isNativeSurfaceMarked({ platform, shell })).toBe(marked);
	});
});

describe("isAppShell and isNativeSurface", () => {
	it("treats ?platform=ios as a native surface without treating it as the app shell", () => {
		const req = requestWith({ query: { platform: "ios" } });

		expect(isAppShell(req)).toBe(false);
		expect(isNativeSurface(req)).toBe(true);
	});

	it("treats the client header as a native surface", () => {
		expect(isNativeSurface(requestWith({ client: "android" }))).toBe(true);
	});

	it("tells a native client from a request whose header names no app", () => {
		expect(isNativeClient(requestWith({ client: "ios" }))).toBe(true);
		expect(isNativeClient(requestWith({ client: "windows" }))).toBe(false);
	});

	it("treats a plain browser request as the web", () => {
		expect(isNativeSurface(requestWith({}))).toBe(false);
	});
});

describe("surfaceOf", () => {
	it.each<{ name: string; query: Record<string, string>; expected: AppSurface }>([
		{ name: "no markers", query: {}, expected: { platform: undefined, appShell: false } },
		{ name: "the platform alone", query: { platform: "android" }, expected: { platform: "android", appShell: false } },
		{ name: "the shell alone", query: { shell: "app" }, expected: { platform: undefined, appShell: true } },
		{ name: "both markers", query: { platform: "ios", shell: "app" }, expected: { platform: "ios", appShell: true } },
		{ name: "an unknown platform", query: { platform: "windows", shell: "web" }, expected: { platform: undefined, appShell: false } },
	])("reads $name", ({ query, expected }) => {
		expect(surfaceOf(requestWith({ query }))).toEqual(expected);
	});

	it("reads the platform off the native client header when no query names one", () => {
		expect(surfaceOf(requestWith({ client: "ios" }))).toEqual({ platform: "ios", appShell: false });
	});
});

describe("surfaceFields and surfaceQuery", () => {
	it("carries nothing on the web", () => {
		expect(surfaceFields(WEB_SURFACE)).toEqual([]);
		expect(surfaceQuery(WEB_SURFACE)).toBe("");
	});

	it("puts the platform before the shell", () => {
		const surface = { platform: "ios" as const, appShell: true };

		expect(surfaceFields(surface)).toEqual([
			{ name: "platform", value: "ios" },
			{ name: "shell", value: "app" },
		]);
		expect(surfaceQuery(surface)).toBe("platform=ios&shell=app");
	});

	it("carries the shell marker a build that names no platform still sends", () => {
		expect(surfaceQuery({ platform: undefined, appShell: true })).toBe("shell=app");
	});
});

describe("withSurface", () => {
	const app = { platform: "android" as const, appShell: true };

	it.each([
		{ name: "a web surface leaves the path unchanged", path: "/newsletters?x=1#a", surface: WEB_SURFACE, expected: "/newsletters?x=1#a" },
		{ name: "a bare path", path: "/newsletters", surface: app, expected: "/newsletters?platform=android&shell=app" },
		{ name: "one marker", path: "/newsletters", surface: { platform: "ios" as const, appShell: false }, expected: "/newsletters?platform=ios" },
		{ name: "a path with a query", path: "/newsletters?error=oauth_state", surface: app, expected: "/newsletters?error=oauth_state&platform=android&shell=app" },
		{ name: "a path with a fragment", path: "/account#account-section-kindle", surface: app, expected: "/account?platform=android&shell=app#account-section-kindle" },
		{ name: "a query and a fragment", path: "/n?a=1#create", surface: app, expected: "/n?a=1&platform=android&shell=app#create" },
		{ name: "a marker already present", path: "/n?shell=app", surface: app, expected: "/n?shell=app&platform=android" },
		{ name: "both markers already present", path: "/n?platform=android&shell=app", surface: app, expected: "/n?platform=android&shell=app" },
		{ name: "a trailing question mark", path: "/n?", surface: app, expected: "/n?platform=android&shell=app" },
	])("$name", ({ path, surface, expected }) => {
		expect(withSurface(path, surface)).toBe(expected);
	});
});
