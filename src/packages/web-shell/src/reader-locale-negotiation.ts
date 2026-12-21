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
import { LOCALE_QUERY_PARAMETER } from "./locale-alternates";
import { withUrlLocale } from "./url-locale";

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

export function requestedReaderLocale(
	req: Pick<Request, "method" | "query">,
): SupportedLocale | undefined {
	const value = req.query[LOCALE_QUERY_PARAMETER];
	return (req.method === "GET" || req.method === "HEAD") &&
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

export function serveInReaderLocale(input: {
	locale: SupportedLocale;
	urlLocale: SupportedLocale | undefined;
	res: Response;
	next: NextFunction;
}): void {
	input.res.set("Content-Language", input.locale);
	input.res.vary("Accept-Language");
	withUrlLocale(input.urlLocale, () =>
		withReaderLocale(input.locale, input.next),
	);
}

export function readerLocaleMiddleware(input: {
	readerOf: (req: Request) => Promise<ReaderLocaleSource>;
	secureCookies: boolean;
}): RequestHandler {
	return async (req, res, next) => {
		const reader = await input.readerOf(req);
		const requested =
			reader.kind === "signed-out" ? requestedReaderLocale(req) : undefined;
		if (requested !== undefined && req.method === "GET") {
			readerLocaleCookie.set({
				res,
				value: requested,
				secure: input.secureCookies,
			});
		}
		serveInReaderLocale({
			locale:
				requested ??
				negotiateReaderLocale({
					reader,
					acceptsLanguages: (...tags) => req.acceptsLanguages(...tags),
				}),
			urlLocale: requested,
			res,
			next,
		});
	};
}
