import express from "express";
import request from "supertest";
import { keepAppSurface } from "./app-surface.middleware";

function buildApp() {
	const app = express();
	app.use(keepAppSurface);
	app.post("/redirect", (_req, res) => {
		res.redirect(303, "/newsletters?notice=gmail_disconnected#gmail");
	});
	app.post("/redirect-default", (_req, res) => {
		res.redirect("/newsletters");
	});
	app.post("/redirect-away", (_req, res) => {
		res.redirect(303, "https://accounts.google.com/o/oauth2/auth");
	});
	app.post("/htmx", (_req, res) => {
		res.set("HX-Redirect", "/account/not-included");
		res.set("HX-Push-Url", "/newsletters/gmail?sender=a");
		res.set("HX-Replace-Url", "/queue/queues/design/preferences");
		res.set("HX-Location", JSON.stringify({ path: "/queue/queues/design/preferences", target: "main" }));
		res.set("HX-Trigger", "/not-a-url-header");
		res.setHeader("X-Count", 1);
		res.setHeader("Set-Cookie", ["a=/newsletters"]);
		res.status(204).end();
	});
	app.post("/htmx-plain-location", (_req, res) => {
		res.set("HX-Location", "/newsletters");
		res.status(204).end();
	});
	return app;
}

describe("keepAppSurface", () => {
	it.each([
		{ path: "/redirect", location: "/newsletters?notice=gmail_disconnected&platform=ios&shell=app#gmail" },
		{ path: "/redirect-default", location: "/newsletters?platform=ios&shell=app" },
		{ path: "/redirect-away", location: "https://accounts.google.com/o/oauth2/auth" },
	])("marks a same-origin redirect from $path", async ({ path, location }) => {
		const response = await request(buildApp()).post(`${path}?platform=ios&shell=app`);

		expect(response.headers.location).toBe(location);
	});

	it("marks the URLs htmx follows from response headers, and only those", async () => {
		const response = await request(buildApp()).post("/htmx?platform=ios&shell=app");

		expect({
			redirect: response.headers["hx-redirect"],
			push: response.headers["hx-push-url"],
			replace: response.headers["hx-replace-url"],
			location: JSON.parse(response.headers["hx-location"] ?? "{}"),
			trigger: response.headers["hx-trigger"],
			count: response.headers["x-count"],
			cookies: response.headers["set-cookie"],
		}).toEqual({
			redirect: "/account/not-included?platform=ios&shell=app",
			push: "/newsletters/gmail?sender=a&platform=ios&shell=app",
			replace: "/queue/queues/design/preferences?platform=ios&shell=app",
			location: { path: "/queue/queues/design/preferences?platform=ios&shell=app", target: "main" },
			trigger: "/not-a-url-header",
			count: "1",
			cookies: ["a=/newsletters"],
		});
	});

	it("marks an HX-Location given as a bare path", async () => {
		const response = await request(buildApp()).post("/htmx-plain-location?shell=app");

		expect(response.headers["hx-location"]).toBe("/newsletters?shell=app");
	});

	it("changes nothing for a request without markers, even from a native client's header", async () => {
		const response = await request(buildApp()).post("/redirect").set("x-readplace-client", "ios");

		expect(response.headers.location).toBe("/newsletters?notice=gmail_disconnected#gmail");
	});
});
