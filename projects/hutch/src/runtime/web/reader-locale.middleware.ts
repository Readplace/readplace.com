import type { SetUserLocale } from "@packages/provider-contracts/auth";
import {
	type ReaderLocaleSource,
	readerLocaleCookie,
	readerLocaleMiddleware,
} from "@packages/web-shell/reader-locale-negotiation";
import type { Request, RequestHandler } from "express";

async function hutchReaderOf(req: Request): Promise<ReaderLocaleSource> {
	if (req.headers.authorization?.startsWith("Bearer ")) {
		return { kind: "api" };
	}
	if (req.userId) {
		return { kind: "signed-in", userId: req.userId, chosen: req.chosenLocale };
	}
	return { kind: "signed-out", cookie: readerLocaleCookie.read(req) };
}

export function initHutchReaderLocale(deps: {
	setUserLocale: SetUserLocale;
	secureCookies: boolean;
}): RequestHandler {
	return readerLocaleMiddleware({
		readerOf: hutchReaderOf,
		storeSignedInChoice: deps.setUserLocale,
		secureCookies: deps.secureCookies,
	});
}
