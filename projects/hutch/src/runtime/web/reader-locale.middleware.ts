import type { Logger } from "@packages/logger";
import type { RecordSystemLocale } from "@packages/provider-contracts/auth";
import { SUPPORTED_LOCALES, type SupportedLocale, supportedLocaleOrDefault } from "@packages/translations/locale";
import {
	type ReaderLocaleSource,
	readerLocaleCookie,
	readerLocaleMiddleware,
} from "@packages/web-shell/reader-locale-negotiation";
import type { Request, RequestHandler } from "express";

export async function hutchReaderOf(req: Request): Promise<ReaderLocaleSource> {
	if (req.headers.authorization?.startsWith("Bearer ")) {
		return { kind: "api" };
	}
	if (req.userId) {
		return { kind: "signed-in", userId: req.userId, chosen: req.chosenLocale };
	}
	return { kind: "signed-out", cookie: readerLocaleCookie.read(req) };
}

export function initHutchReaderLocale(deps: {
	secureCookies: boolean;
}): RequestHandler {
	return readerLocaleMiddleware({
		readerOf: hutchReaderOf,
		secureCookies: deps.secureCookies,
	});
}

function systemLocaleAskedFor(req: Request): SupportedLocale | undefined {
	if (!req.get("accept-language")) return undefined;
	const accepted = req.acceptsLanguages(...SUPPORTED_LOCALES);
	return accepted === false ? undefined : supportedLocaleOrDefault(accepted);
}

export function initRecordSystemLocale(deps: {
	recordSystemLocale: RecordSystemLocale;
	logger: Logger;
}): RequestHandler {
	return async (req, _res, next) => {
		const reader = await hutchReaderOf(req);
		const asked = systemLocaleAskedFor(req);
		if (reader.kind === "signed-in" && asked !== undefined && asked !== req.systemLocale) {
			try {
				await deps.recordSystemLocale({ userId: reader.userId, locale: asked });
			} catch (error) {
				deps.logger.error("[web-session] recording the language the browser asked for failed; serving the page", { error });
			}
		}
		next();
	};
}
