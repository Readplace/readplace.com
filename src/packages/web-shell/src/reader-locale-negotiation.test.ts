import { currentReaderLocale } from "@packages/translations/reader-locale";
import { SessionRow } from "@packages/web-session";
import express from "express";
import request from "supertest";
import {
	negotiateReaderLocale,
	type ReaderLocaleSource,
	readerLocaleMiddleware,
	requestedReaderLocale,
	serveInReaderLocale,
} from "./reader-locale-negotiation";
import { currentUrlLocale } from "./url-locale";

const USER_ID = SessionRow.shape.userId.parse("user-1");

const acceptsNothing = () => false as const;
const acceptsAustralian = () => "en-AU";

function middlewareApp(input: {
	reader: ReaderLocaleSource;
	secureCookies: boolean;
}) {
	const app = express();
	app.disable("x-powered-by");
	app.use(
		readerLocaleMiddleware({
			readerOf: async () => input.reader,
			secureCookies: input.secureCookies,
		}),
	);
	app.all(/.*/, (_req, res) => {
		res.status(200).send(`${currentReaderLocale()} ${currentUrlLocale()}`);
	});
	return app;
}

describe("requestedReaderLocale", () => {
	it.each(["GET", "HEAD"])("returns a supported tag on a %s", (method) => {
		expect(requestedReaderLocale({ method, query: { locale: "en-AU" } })).toBe(
			"en-AU",
		);
	});

	it.each([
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

describe("serveInReaderLocale", () => {
	function servingApp() {
		const app = express();
		app.disable("x-powered-by");
		app.use((_req, res, next) => {
			res.set("Vary", "Cookie");
			serveInReaderLocale({ locale: "en-AU", urlLocale: "en-AU", res, next });
		});
		app.get("/", (_req, res) => {
			res.send(`${currentReaderLocale()} ${currentUrlLocale()}`);
		});
		return app;
	}

	it("sets Content-Language and appends Accept-Language to Vary", async () => {
		const response = await request(servingApp()).get("/");
		expect(response.headers["content-language"]).toBe("en-AU");
		expect(response.headers.vary).toBe("Cookie, Accept-Language");
	});

	it("runs the next handler inside the reader's locale and the URL's locale", async () => {
		const response = await request(servingApp()).get("/");
		expect(response.text).toBe("en-AU en-AU");
	});
});

describe("readerLocaleMiddleware", () => {
	it("serves a signed-out GET in the URL's locale and stores it in the locale cookie", async () => {
		const app = middlewareApp({
			reader: { kind: "signed-out", cookie: undefined },
			secureCookies: false,
		});
		const response = await request(app).get("/page?locale=en-AU");
		expect(response.status).toBe(200);
		expect(response.headers.location).toBeUndefined();
		expect(response.text).toBe("en-AU en-AU");
		expect(response.headers["content-language"]).toBe("en-AU");
		const cookie = String(response.headers["set-cookie"]);
		expect(cookie).toContain("readplace_locale=en-AU");
		expect(cookie).toContain("Max-Age=31536000");
		expect(cookie).toContain("HttpOnly");
		expect(cookie).toContain("SameSite=Lax");
		expect(cookie).not.toContain("Secure");
	});

	it("serves the URL's locale over a signed-out reader's cookie", async () => {
		const app = middlewareApp({
			reader: { kind: "signed-out", cookie: "en-AU" },
			secureCookies: false,
		});
		const response = await request(app).get("/page?locale=en-US");
		expect(response.text).toBe("en-US en-US");
		expect(String(response.headers["set-cookie"])).toContain(
			"readplace_locale=en-US",
		);
	});

	it("marks the locale cookie Secure when the deployable sets secure cookies", async () => {
		const app = middlewareApp({
			reader: { kind: "signed-out", cookie: undefined },
			secureCookies: true,
		});
		const response = await request(app).get("/page?locale=en-AU");
		expect(String(response.headers["set-cookie"])).toContain("Secure");
	});

	it("serves a signed-out HEAD in the URL's locale without storing", async () => {
		const app = middlewareApp({
			reader: { kind: "signed-out", cookie: undefined },
			secureCookies: false,
		});
		const response = await request(app).head("/page?locale=en-AU");
		expect(response.status).toBe(200);
		expect(response.headers["content-language"]).toBe("en-AU");
		expect(response.headers["set-cookie"]).toBeUndefined();
	});

	it("serves a signed-in reader's saved choice and ignores the URL's locale", async () => {
		const app = middlewareApp({
			reader: { kind: "signed-in", userId: USER_ID, chosen: "en-US" },
			secureCookies: false,
		});
		const response = await request(app).get("/page?locale=en-AU");
		expect(response.status).toBe(200);
		expect(response.text).toBe("en-US en-US");
		expect(response.headers["set-cookie"]).toBeUndefined();
	});

	it("negotiates for a signed-in reader without a choice and ignores the URL's locale", async () => {
		const app = middlewareApp({
			reader: { kind: "signed-in", userId: USER_ID, chosen: undefined },
			secureCookies: false,
		});
		const response = await request(app)
			.get("/page?locale=en-US")
			.set("Accept-Language", "en-AU");
		expect(response.text).toBe("en-AU en-US");
		expect(response.headers["set-cookie"]).toBeUndefined();
	});

	it("ignores the parameter on an api request and serves the page", async () => {
		const app = middlewareApp({
			reader: { kind: "api" },
			secureCookies: false,
		});
		const response = await request(app)
			.get("/page?locale=en-AU")
			.set("Accept-Language", "en-AU");
		expect(response.status).toBe(200);
		expect(response.text).toBe("en-AU en-US");
		expect(response.headers["content-language"]).toBe("en-AU");
		expect(response.headers["set-cookie"]).toBeUndefined();
	});

	it("serves an unsupported tag without storing", async () => {
		const app = middlewareApp({
			reader: { kind: "signed-out", cookie: undefined },
			secureCookies: false,
		});
		const response = await request(app).get("/page?locale=fr");
		expect(response.status).toBe(200);
		expect(response.text).toBe("en-US en-US");
		expect(response.headers["set-cookie"]).toBeUndefined();
	});
});
