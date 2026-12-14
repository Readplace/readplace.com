import express, { type Request, type RequestHandler } from "express";
import { JSDOM } from "jsdom";
import request from "supertest";
import type { VerificationStatus } from "@packages/domain/user";
import { createCspNonceMiddleware, generateCspNonce } from "@packages/web-shell";
import { useLoopbackServer } from "@packages/web-test-harness";
import { SIREN_MEDIA_TYPE } from "../api/siren";
import { requireNotLocked } from "./require-not-locked.middleware";

const serve = useLoopbackServer();

function buildApp(status: VerificationStatus | undefined) {
	const attachStatus: RequestHandler = (req: Request, _res, next) => {
		req.verificationStatus = status;
		next();
	};
	const app = express();
	app.use(createCspNonceMiddleware({ generateCspNonce }));
	app.post("/save", attachStatus, requireNotLocked, (_req, res) => {
		res.status(200).type("text/plain").send("saved");
	});
	return app;
}

const LOCKED: VerificationStatus = { state: "locked" };

describe("requireNotLocked middleware", () => {
	it("lets an account that is not locked through", async () => {
		const response = await request(serve(buildApp({ state: "counting-down", daysLeft: 3 })))
			.post("/save?platform=ios&shell=app")
			.set("Accept", "text/html");

		expect(response.status).toBe(200);
		expect(response.text).toBe("saved");
	});

	it("sends a locked account's form post from the app sheet to the not-included page", async () => {
		const response = await request(serve(buildApp(LOCKED)))
			.post("/save?platform=android&shell=app")
			.set("Accept", "text/html");

		expect(response.status).toBe(303);
		expect(response.headers.location).toBe("/account/not-included?reason=locked&platform=android&shell=app");
	});

	it("sends a locked account's htmx request from the app sheet there with HX-Redirect", async () => {
		const response = await request(serve(buildApp(LOCKED)))
			.post("/save?platform=ios&shell=app")
			.set("Accept", "text/html")
			.set("HX-Request", "true");

		expect(response.status).toBe(200);
		expect(response.headers["hx-redirect"]).toBe("/account/not-included?reason=locked&platform=ios&shell=app");
	});

	it("answers a locked account's Siren client with a 403", async () => {
		const response = await request(serve(buildApp(LOCKED))).post("/save").set("Accept", SIREN_MEDIA_TYPE);

		expect(response.status).toBe(403);
		expect(response.headers["content-type"]).toContain(SIREN_MEDIA_TYPE);
		expect(response.body.class).toEqual(["error"]);
	});

	it("shows a locked account on the web the locked page with its sign-out form", async () => {
		const response = await request(serve(buildApp(LOCKED))).post("/save").set("Accept", "text/html");

		expect(response.status).toBe(403);
		const doc = new JSDOM(response.text).window.document;
		expect(doc.querySelector("h1")?.textContent).toBe("Your account is locked");
		expect(doc.querySelector("main form")?.getAttribute("action")).toBe(
			"/logout?utm_source=account-locked&utm_medium=internal&utm_content=logout",
		);
	});
});
