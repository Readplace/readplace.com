import type { DestroyUserSessions } from "@packages/provider-contracts/auth";
import {
	DEFAULT_LOCALE,
	isSupportedLocale,
	SUPPORTED_LOCALES,
	type SupportedLocale,
	supportedLocaleOrDefault,
} from "@packages/translations/locale";
import { withReaderLocale } from "@packages/translations/reader-locale";
import { defineCookie } from "@packages/web-analytics";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { z } from "zod";

type UserId = Parameters<DestroyUserSessions>[0];

export const readerLocaleCookie = defineCookie({
	name: "readplace_locale",
	maxAgeMs: 365 * 24 * 60 * 60 * 1000,
	sameSite: "lax",
	httpOnly: true,
	schema: z.enum(SUPPORTED_LOCALES),
});

export type ReaderLocaleSource =
	| { kind: "signed-in"; userId: UserId; chosen: SupportedLocale | undefined }
	| { kind: "signed-out"; cookie: SupportedLocale | undefined }
	| { kind: "api" };

export type StoreSignedInLocale = (input: {
	userId: UserId;
	locale: SupportedLocale;
}) => Promise<unknown>;

export function requestedReaderLocale(
	req: Pick<Request, "method" | "query">,
): SupportedLocale | undefined {
	const value = req.query.locale;
	return req.method === "GET" &&
		typeof value === "string" &&
		isSupportedLocale(value)
		? value
		: undefined;
}

function acceptedLocale(
	acceptsLanguages: (...tags: string[]) => string | false,
): SupportedLocale {
	const accepted = acceptsLanguages(...SUPPORTED_LOCALES);
	return accepted === false
		? DEFAULT_LOCALE
		: supportedLocaleOrDefault(accepted);
}

export function negotiateReaderLocale(input: {
	reader: ReaderLocaleSource;
	acceptsLanguages: (...tags: string[]) => string | false;
}): SupportedLocale {
	const { reader } = input;
	if (reader.kind === "signed-in" && reader.chosen !== undefined) {
		return reader.chosen;
	}
	if (reader.kind === "signed-out" && reader.cookie !== undefined) {
		return reader.cookie;
	}
	return acceptedLocale(input.acceptsLanguages);
}

function isLocaleKey(segment: string): boolean {
	const key = segment.split("=", 1)[0].replaceAll("+", " ");
	try {
		return decodeURIComponent(key) === "locale";
	} catch {
		return false;
	}
}

export function locationWithoutLocale(originalUrl: string): string {
	const queryStart = originalUrl.indexOf("?");
	const path =
		queryStart === -1 ? originalUrl : originalUrl.slice(0, queryStart);
	const query = queryStart === -1 ? "" : originalUrl.slice(queryStart + 1);
	const safePath = path.replace(/^[/\\]+/, "/");
	const kept = query
		.split("&")
		.filter((segment) => segment !== "" && !isLocaleKey(segment));
	return kept.length === 0 ? safePath : `${safePath}?${kept.join("&")}`;
}

export function serveInReaderLocale(input: {
	locale: SupportedLocale;
	res: Response;
	next: NextFunction;
}): void {
	input.res.set("Content-Language", input.locale);
	input.res.vary("Accept-Language");
	withReaderLocale(input.locale, input.next);
}

export function redirectWithoutLocale(input: {
	res: Response;
	originalUrl: string;
}): void {
	input.res.set("Cache-Control", "no-store");
	input.res.redirect(302, locationWithoutLocale(input.originalUrl));
}

export function readerLocaleMiddleware(input: {
	readerOf: (req: Request) => Promise<ReaderLocaleSource>;
	storeSignedInChoice: StoreSignedInLocale | undefined;
	secureCookies: boolean;
}): RequestHandler {
	return async (req, res, next) => {
		const reader = await input.readerOf(req);
		const requested =
			reader.kind === "api" ? undefined : requestedReaderLocale(req);
		if (requested === undefined) {
			serveInReaderLocale({
				locale: negotiateReaderLocale({
					reader,
					acceptsLanguages: (...tags) => req.acceptsLanguages(...tags),
				}),
				res,
				next,
			});
			return;
		}
		if (reader.kind === "signed-out") {
			readerLocaleCookie.set({
				res,
				value: requested,
				secure: input.secureCookies,
			});
		}
		if (
			reader.kind === "signed-in" &&
			input.storeSignedInChoice !== undefined &&
			requested !== reader.chosen
		) {
			await input.storeSignedInChoice({
				userId: reader.userId,
				locale: requested,
			});
		}
		redirectWithoutLocale({ res, originalUrl: req.originalUrl });
	};
}
