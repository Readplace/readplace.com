import { type AppSurface, markedSurfaceOf, withSurface } from "./app-surface";
import type { RequestHandler } from "express";
import { z } from "zod";

function isOwnPath(url: string): boolean {
	return url.startsWith("/") && !url.startsWith("//");
}

function markedUrl(url: string, surface: AppSurface): string {
	return isOwnPath(url) ? withSurface(url, surface) : url;
}

function isWebSurface(surface: AppSurface): boolean {
	return surface.platform === undefined && !surface.appShell;
}

const HX_URL_HEADERS: ReadonlySet<string> = new Set(["hx-redirect", "hx-push-url", "hx-replace-url"]);

const HxLocationSchema = z.looseObject({ path: z.string() });

function markHeaderValue(input: { name: string; value: string; surface: AppSurface }): string {
	const name = input.name.toLowerCase();
	if (HX_URL_HEADERS.has(name)) return markedUrl(input.value, input.surface);
	if (name !== "hx-location") return input.value;
	if (!input.value.startsWith("{")) return markedUrl(input.value, input.surface);
	const location = HxLocationSchema.parse(JSON.parse(input.value));
	return JSON.stringify({ ...location, path: markedUrl(location.path, input.surface) });
}

export const keepAppSurface: RequestHandler = (req, res, next) => {
	const surface = markedSurfaceOf(req);
	if (isWebSurface(surface)) {
		next();
		return;
	}
	const redirect = res.redirect.bind(res);
	res.redirect = (statusOrUrl: number | string, url?: string | number): void => {
		if (typeof statusOrUrl === "number") {
			redirect(statusOrUrl, markedUrl(String(url), surface));
			return;
		}
		redirect(markedUrl(statusOrUrl, surface));
	};
	const setHeader = res.setHeader.bind(res);
	res.setHeader = (name: string, value: number | string | readonly string[]) =>
		setHeader(name, typeof value === "string" ? markHeaderValue({ name, value, surface }) : value);
	next();
};
