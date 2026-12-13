import { currentReaderLocale } from "@packages/translations/reader-locale";
import { SessionRow } from "@packages/web-session";
import express, {
	type NextFunction,
	type Request,
	type Response,
} from "express";
import request from "supertest";
import {
	locationWithoutLocale,
	negotiateReaderLocale,
	type ReaderLocaleSource,
	readerLocaleMiddleware,
	redirectWithoutLocale,
	requestedReaderLocale,
	serveInReaderLocale,
	type StoreSignedInLocale,
} from "./reader-locale-negotiation";

const USER_ID = SessionRow.shape.userId.parse("user-1");

const acceptsNothing = () => false as const;
const acceptsAustralian = () => "en-AU";

function middlewareApp(input: {
	reader: ReaderLocaleSource;
	storeSignedInChoice: StoreSignedInLocale | undefined;
	secureCookies: boolean;
}) {
	const app = express();
	app.disable("x-powered-by");
	app.use(
		readerLocaleMiddleware({
			readerOf: async () => input.reader,
			storeSignedInChoice: input.storeSignedInChoice,
			secureCookies: input.secureCookies,
		}),
	);
	app.all(/.*/, (_req, res) => {
		res.status(200).send(currentReaderLocale());
	});
	app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
		res.status(500).send(`handled: ${error.message}`);
	});
	return app;
}

function recordingStore() {
	const calls: Parameters<StoreSignedInLocale>[0][] = [];
	const store: StoreSignedInLocale = async (input) => {
		calls.push(input);
		return true;
	};
	return { calls, store };
}

describe("requestedReaderLocale", () => {
	it("returns a supported tag on a GET", () => {
		expect(
			requestedReaderLocale({ method: "GET", query: { locale: "en-AU" } }),
		).toBe("en-AU");
	});

	it.each([
		["HEAD", { locale: "en-AU" }],
		["POST", { locale: "en-AU" }],
		["GET", {}],
		["GET", { locale: "" }],
		["GET", { locale: "fr" }],
		["GET", { locale: ["en-AU", "en-US"] }],
	])("ignores a %s with query %j", (method, query) => {
		expect(requestedReaderLocale({ method, query })).toBeUndefined();
	});
});

describe("negotiateReaderLocale", () => {
	it("uses a signed-in reader's choice over Accept-Language", () => {
		const reader: ReaderLocaleSource = {
			kind: "signed-in",
			userId: USER_ID,
			chosen: "en-US",
		};
		expect(
			negotiateReaderLocale({ reader, acceptsLanguages: acceptsAustralian }),
		).toBe("en-US");
	});

	it("falls back to Accept-Language and then the default for a signed-in reader without a choice", () => {
		const reader: ReaderLocaleSource = {
			kind: "signed-in",
			userId: USER_ID,
			chosen: undefined,
		};
		expect(
			negotiateReaderLocale({ reader, acceptsLanguages: acceptsAustralian }),
		).toBe("en-AU");
		expect(
			negotiateReaderLocale({ reader, acceptsLanguages: acceptsNothing }),
		).toBe("en-US");
	});

	it("uses a signed-out reader's cookie over Accept-Language", () => {
		const reader: ReaderLocaleSource = { kind: "signed-out", cookie: "en-US" };
		expect(
			negotiateReaderLocale({ reader, acceptsLanguages: acceptsAustralian }),
		).toBe("en-US");
	});

	it("falls back to Accept-Language and then the default for a signed-out reader without a cookie", () => {
		const reader: ReaderLocaleSource = {
			kind: "signed-out",
			cookie: undefined,
		};
		expect(
			negotiateReaderLocale({ reader, acceptsLanguages: acceptsAustralian }),
		).toBe("en-AU");
		expect(
			negotiateReaderLocale({ reader, acceptsLanguages: acceptsNothing }),
		).toBe("en-US");
	});

	it("uses only Accept-Language for an api request", () => {
		expect(
			negotiateReaderLocale({
				reader: { kind: "api" },
				acceptsLanguages: acceptsAustralian,
			}),
		).toBe("en-AU");
		expect(
			negotiateReaderLocale({
				reader: { kind: "api" },
				acceptsLanguages: acceptsNothing,
			}),
		).toBe("en-US");
	});

	it("passes the supported tags to Accept-Language matching", () => {
		const seen: string[][] = [];
		negotiateReaderLocale({
			reader: { kind: "api" },
			acceptsLanguages: (...tags) => {
				seen.push(tags);
				return false;
			},
		});
		expect(seen).toEqual([["en-US", "en-AU"]]);
	});

	describe("against a real Accept-Language header", () => {
		function negotiatingApp() {
			const app = express();
			app.disable("x-powered-by");
			app.get("/", (req, res) => {
				res.send(
					negotiateReaderLocale({
						reader: { kind: "api" },
						acceptsLanguages: (...tags) => req.acceptsLanguages(...tags),
					}),
				);
			});
			return app;
		}

		it.each([
			["en-AU", "en-AU"],
			["en", "en-US"],
			["en-US", "en-US"],
			["*", "en-US"],
			["en;q=0.9,en-AU;q=0.8", "en-US"],
			["en-GB", "en-US"],
			["en-NZ", "en-US"],
			["fr", "en-US"],
			["", "en-US"],
		])("answers %j with %s", async (header, expected) => {
			const response = await request(negotiatingApp())
				.get("/")
				.set("Accept-Language", header);
			expect(response.text).toBe(expected);
		});

		it("answers the default when Accept-Language is absent", async () => {
			const response = await request(negotiatingApp()).get("/");
			expect(response.text).toBe("en-US");
		});
	});
});

describe("locationWithoutLocale", () => {
	it.each([
		["/a?locale=en-AU", "/a"],
		["/a?x=1&locale=en-AU&y=2", "/a?x=1&y=2"],
		["/a?a=b%20c&locale=en-AU", "/a?a=b%20c"],
		["/a?lo+cale=x&locale=en-AU&x=1", "/a?lo+cale=x&x=1"],
		["/a?%6Cocale=en-AU&x=1", "/a?x=1"],
		["/a?locale+=en-AU&x=1", "/a?locale+=en-AU&x=1"],
		["/a?%E0%A4%A=1&locale=en-AU", "/a?%E0%A4%A=1"],
		["/a?locale", "/a"],
		["/a?&x=1", "/a?x=1"],
		["/a", "/a"],
	])("turns %s into %s", (originalUrl, expected) => {
		expect(locationWithoutLocale(originalUrl)).toBe(expected);
	});

	it.each([
		"//evil.example/?locale=en-AU",
		"/.//evil.example?locale=en-AU",
		"/\\evil.example?locale=en-AU",
	])("keeps %s on this host", (originalUrl) => {
		const location = locationWithoutLocale(originalUrl);
		expect(location.startsWith("/")).toBe(true);
		expect(["/", "\\"]).not.toContain(location.charAt(1));
	});
});

describe("serveInReaderLocale", () => {
	function servingApp() {
		const app = express();
		app.disable("x-powered-by");
		app.use((_req, res, next) => {
			res.set("Vary", "Cookie");
			serveInReaderLocale({ locale: "en-AU", res, next });
		});
		app.get("/", (_req, res) => {
			res.send(currentReaderLocale());
		});
		return app;
	}

	it("sets Content-Language and appends Accept-Language to Vary", async () => {
		const response = await request(servingApp()).get("/");
		expect(response.headers["content-language"]).toBe("en-AU");
		expect(response.headers.vary).toBe("Cookie, Accept-Language");
	});

	it("runs the next handler inside the reader's locale", async () => {
		const response = await request(servingApp()).get("/");
		expect(response.text).toBe("en-AU");
	});
});

describe("redirectWithoutLocale", () => {
	it("answers 302 to the URL without locale and is never stored", async () => {
		const app = express();
		app.disable("x-powered-by");
		app.get("/", (req, res) => {
			redirectWithoutLocale({ res, originalUrl: req.originalUrl });
		});
		const response = await request(app).get("/?x=1&locale=en-AU");
		expect(response.status).toBe(302);
		expect(response.headers["cache-control"]).toBe("no-store");
		expect(response.headers.location).toBe("/?x=1");
	});
});

describe("readerLocaleMiddleware", () => {
	it("stores a signed-out choice in the locale cookie and redirects", async () => {
		const app = middlewareApp({
			reader: { kind: "signed-out", cookie: undefined },
			storeSignedInChoice: undefined,
			secureCookies: false,
		});
		const response = await request(app).get("/page?locale=en-AU");
		expect(response.status).toBe(302);
		expect(response.headers.location).toBe("/page");
		expect(response.headers["cache-control"]).toBe("no-store");
		const cookie = String(response.headers["set-cookie"]);
		expect(cookie).toContain("readplace_locale=en-AU");
		expect(cookie).toContain("Max-Age=31536000");
		expect(cookie).toContain("HttpOnly");
		expect(cookie).toContain("SameSite=Lax");
		expect(cookie).not.toContain("Secure");
	});

	it("marks the locale cookie Secure when the deployable sets secure cookies", async () => {
		const app = middlewareApp({
			reader: { kind: "signed-out", cookie: undefined },
			storeSignedInChoice: undefined,
			secureCookies: true,
		});
		const response = await request(app).get("/page?locale=en-AU");
		expect(String(response.headers["set-cookie"])).toContain("Secure");
	});

	it("stores a signed-in choice that differs from the reader's, without a cookie", async () => {
		const { calls, store } = recordingStore();
		const app = middlewareApp({
			reader: { kind: "signed-in", userId: USER_ID, chosen: undefined },
			storeSignedInChoice: store,
			secureCookies: false,
		});
		const response = await request(app).get("/page?locale=en-AU");
		expect(response.status).toBe(302);
		expect(response.headers.location).toBe("/page");
		expect(response.headers["set-cookie"]).toBeUndefined();
		expect(calls).toEqual([{ userId: USER_ID, locale: "en-AU" }]);
	});

	it("does not store a signed-in choice equal to the reader's", async () => {
		const { calls, store } = recordingStore();
		const app = middlewareApp({
			reader: { kind: "signed-in", userId: USER_ID, chosen: "en-AU" },
			storeSignedInChoice: store,
			secureCookies: false,
		});
		const response = await request(app).get("/page?locale=en-AU");
		expect(response.status).toBe(302);
		expect(response.headers["set-cookie"]).toBeUndefined();
		expect(calls).toEqual([]);
	});

	it("redirects a signed-in reader without storing when the deployable cannot store", async () => {
		const app = middlewareApp({
			reader: { kind: "signed-in", userId: USER_ID, chosen: undefined },
			storeSignedInChoice: undefined,
			secureCookies: false,
		});
		const response = await request(app).get("/page?locale=en-AU");
		expect(response.status).toBe(302);
		expect(response.headers.location).toBe("/page");
		expect(response.headers["set-cookie"]).toBeUndefined();
	});

	it("ignores the parameter on an api request and serves the page", async () => {
		const app = middlewareApp({
			reader: { kind: "api" },
			storeSignedInChoice: undefined,
			secureCookies: false,
		});
		const response = await request(app)
			.get("/page?locale=en-AU")
			.set("Accept-Language", "en-AU");
		expect(response.status).toBe(200);
		expect(response.text).toBe("en-AU");
		expect(response.headers["content-language"]).toBe("en-AU");
		expect(response.headers["set-cookie"]).toBeUndefined();
	});

	it("serves a HEAD in the negotiated locale without storing", async () => {
		const app = middlewareApp({
			reader: { kind: "signed-out", cookie: "en-AU" },
			storeSignedInChoice: undefined,
			secureCookies: false,
		});
		const response = await request(app).head("/page?locale=en-US");
		expect(response.status).toBe(200);
		expect(response.headers["content-language"]).toBe("en-AU");
		expect(response.headers["set-cookie"]).toBeUndefined();
	});

	it("serves an unsupported tag without storing", async () => {
		const app = middlewareApp({
			reader: { kind: "signed-out", cookie: undefined },
			storeSignedInChoice: undefined,
			secureCookies: false,
		});
		const response = await request(app).get("/page?locale=fr");
		expect(response.status).toBe(200);
		expect(response.text).toBe("en-US");
		expect(response.headers["set-cookie"]).toBeUndefined();
	});

	it("hands a rejected store to the error handler", async () => {
		const app = middlewareApp({
			reader: { kind: "signed-in", userId: USER_ID, chosen: undefined },
			storeSignedInChoice: async () => {
				throw new Error("store down");
			},
			secureCookies: false,
		});
		const response = await request(app).get("/page?locale=en-AU");
		expect(response.status).toBe(500);
		expect(response.text).toBe("handled: store down");
	});
});
