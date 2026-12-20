import assert from "node:assert/strict";
import { UserIdSchema, authenticatedUserIdFrom } from "@packages/domain/user";
import { Logger } from "@packages/logger";
import type { RecordSystemLocale } from "@packages/provider-contracts/auth";
import type { SupportedLocale } from "@packages/translations/locale";
import express, { type NextFunction, type Request, type Response } from "express";
import request from "supertest";
import { initRecordSystemLocale } from "./reader-locale.middleware";

const USER = authenticatedUserIdFrom(UserIdSchema.parse("reader-1"));

function appWith(opts: {
	signedIn: boolean;
	systemLocale?: SupportedLocale;
	chosenLocale?: SupportedLocale;
	recordSystemLocale?: RecordSystemLocale;
}) {
	const recorded: Parameters<RecordSystemLocale>[0][] = [];
	const errors: unknown[][] = [];
	const nextArgs: unknown[][] = [];
	const logger = Logger.from({
		info: () => {},
		warn: () => {},
		debug: () => {},
		error: (...args) => {
			errors.push(args);
		},
	});
	const app = express();
	app.use((req: Request, _res: Response, next: NextFunction) => {
		if (opts.signedIn) {
			req.userId = USER;
			req.systemLocale = opts.systemLocale;
			req.chosenLocale = opts.chosenLocale;
		}
		next();
	});
	const middleware = initRecordSystemLocale({
		recordSystemLocale:
			opts.recordSystemLocale ??
			(async (input) => {
				recorded.push(input);
			}),
		logger,
	});
	app.use((req, res, next) =>
		middleware(req, res, (...args: unknown[]) => {
			nextArgs.push(args);
			next();
		}),
	);
	app.get("/", (_req, res) => {
		res.status(204).end();
	});
	return { app, recorded, errors, nextArgs };
}

describe("initRecordSystemLocale", () => {
	it("records the language a signed-in browser asks for when the session holds another", async () => {
		const subject = appWith({ signedIn: true, systemLocale: "en-US" });

		await request(subject.app).get("/").set("Accept-Language", "en-AU,en;q=0.9").expect(204);

		assert.deepEqual(subject.recorded, [{ userId: USER, locale: "en-AU" }]);
	});

	it("records the language a signed-in browser asks for when nothing was recorded yet", async () => {
		const subject = appWith({ signedIn: true });

		await request(subject.app).get("/").set("Accept-Language", "en-AU,en;q=0.9").expect(204);

		assert.deepEqual(subject.recorded, [{ userId: USER, locale: "en-AU" }]);
	});

	it("records the language while the account has a chosen language", async () => {
		const subject = appWith({ signedIn: true, chosenLocale: "en-US", systemLocale: "en-US" });

		await request(subject.app).get("/").set("Accept-Language", "en-AU").expect(204);

		assert.deepEqual(subject.recorded, [{ userId: USER, locale: "en-AU" }]);
	});

	it("writes nothing when the browser asks for the language already recorded", async () => {
		const subject = appWith({ signedIn: true, systemLocale: "en-AU" });

		await request(subject.app).get("/").set("Accept-Language", "en-AU,en;q=0.9").expect(204);

		assert.deepEqual(subject.recorded, []);
	});

	it("writes nothing when the browser sends no language", async () => {
		const subject = appWith({ signedIn: true });

		await request(subject.app).get("/").unset("Accept-Language").expect(204);

		assert.deepEqual(subject.recorded, []);
	});

	it("writes nothing when the browser sends an empty language list", async () => {
		const subject = appWith({ signedIn: true });

		await request(subject.app).get("/").set("Accept-Language", "").expect(204);

		assert.deepEqual(subject.recorded, []);
	});

	it("writes nothing when the browser asks only for an unsupported language", async () => {
		const subject = appWith({ signedIn: true });

		await request(subject.app).get("/").set("Accept-Language", "fr-FR").expect(204);

		assert.deepEqual(subject.recorded, []);
	});

	it("records the supported language a browser falls back to", async () => {
		const subject = appWith({ signedIn: true, systemLocale: "en-AU" });

		await request(subject.app).get("/").set("Accept-Language", "fr-FR, en;q=0.5").expect(204);

		assert.deepEqual(subject.recorded, [{ userId: USER, locale: "en-US" }]);
	});

	it("writes nothing for a signed-out request", async () => {
		const subject = appWith({ signedIn: false });

		await request(subject.app).get("/").set("Accept-Language", "en-AU").expect(204);

		assert.deepEqual(subject.recorded, []);
	});

	it("writes nothing for a Bearer request, whose language belongs to the calling platform", async () => {
		const subject = appWith({ signedIn: true });

		await request(subject.app).get("/").set("Authorization", "Bearer token").set("Accept-Language", "en-AU").expect(204);

		assert.deepEqual(subject.recorded, []);
	});

	it("logs a failed write once and still serves the page", async () => {
		const subject = appWith({
			signedIn: true,
			recordSystemLocale: async () => {
				throw new Error("dynamo down");
			},
		});

		await request(subject.app).get("/").set("Accept-Language", "en-AU").expect(204);

		assert.equal(subject.errors.length, 1);
		assert.deepEqual(subject.nextArgs, [[]]);
	});
});
