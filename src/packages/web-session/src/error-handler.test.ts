import type { NextFunction, Request, Response } from "express";
import express from "express";
import request from "supertest";
import { useLoopbackServer } from "@packages/web-test-harness";
import type { Logger } from "@packages/logger";
import { logAndRespondOnError } from "./error-handler";

const serve = useLoopbackServer();

const NOW = new Date("2026-08-31T22:14:33.000Z");
const REQUEST_PATH = "/client-dist/htmx.client.js.map";

function capturingLogger(errorCalls: string[]): Logger {
	return {
		info: () => {},
		error: (...args) => {
			errorCalls.push(String(args[0]));
		},
		warn: () => {},
		debug: () => {},
	};
}

function handle(err: Error, path = REQUEST_PATH) {
	const errorCalls: string[] = [];
	const statusMock = jest.fn().mockReturnThis();
	const jsonMock = jest.fn();
	const res: Partial<Response> = { status: statusMock, json: jsonMock };
	const req: Partial<Request> = { path };
	const next: NextFunction = jest.fn();

	logAndRespondOnError({ logger: capturingLogger(errorCalls), now: () => NOW })(
		err,
		req as Request,
		res as Response,
		next,
	);

	return { errorCalls, statusMock, jsonMock };
}

function errorWithStatus(statusCode: number): Error {
	return Object.assign(new Error("boom"), { statusCode });
}

describe("logAndRespondOnError", () => {
	it("logs the error and responds with 500 JSON", () => {
		const { errorCalls, statusMock, jsonMock } = handle(new Error("boom"));

		expect(errorCalls).toHaveLength(1);
		const parsed = JSON.parse(errorCalls[0]);
		expect(parsed.level).toBe("ERROR");
		expect(parsed.timestamp).toBe("2026-08-31T22:14:33.000Z");
		expect(parsed.message).toBe("Unhandled error");
		expect(parsed.name).toBe("Error");
		expect(parsed.stack).toContain("Error: boom");
		expect(statusMock).toHaveBeenCalledWith(500);
		expect(jsonMock).toHaveBeenCalledWith({
			error: "Internal Server Error",
			statusCode: 500,
		});
	});

	it("answers with the status the error carries, so a missing static asset is a 404 rather than a server fault", () => {
		const { statusMock, jsonMock } = handle(errorWithStatus(404));

		expect(statusMock).toHaveBeenCalledWith(404);
		expect(jsonMock).toHaveBeenCalledWith({
			error: "Not Found",
			statusCode: 404,
		});
	});

	it("still logs a carried-status error, so a bundle that genuinely failed to deploy stays visible", () => {
		const { errorCalls } = handle(errorWithStatus(404));

		expect(errorCalls).toHaveLength(1);
		expect(JSON.parse(errorCalls[0]).level).toBe("ERROR");
	});

	it.each([
		[404, "ENOTDIR", REQUEST_PATH],
		[404, "ENOENT", "/client-dist/htmx.client.js/htmx.client.js.map"],
		[500, "ENOTDIR", "/client-dist/htmx.client.js/htmx.client.js.map"],
		[404, "ENOENT", "/client-dist/htmx.client.js"],
		[404, "ENOENT", REQUEST_PATH],
		[404, "ENOENT", "/fonts/cut-range"],
		[404, "EACCES", "/client-dist/cut-range"],
		[500, "ENOENT", "/client-dist/cut-range"],
	])("keeps HTTP %i %s on %s at ERROR", (statusCode, code, path) => {
		const { errorCalls } = handle(Object.assign(errorWithStatus(statusCode), { code }), path);

		expect(JSON.parse(errorCalls[0])).toMatchObject({ level: "ERROR", code, url: path });
	});

	it("names the request path, so an errors-table row says which asset failed without decoding the stack", () => {
		const { errorCalls } = handle(errorWithStatus(404));

		expect(JSON.parse(errorCalls[0]).url).toBe(REQUEST_PATH);
	});

	it("falls back to the generic label for a status with no standard reason phrase", () => {
		const { statusMock, jsonMock } = handle(errorWithStatus(499));

		expect(statusMock).toHaveBeenCalledWith(499);
		expect(jsonMock).toHaveBeenCalledWith({
			error: "Internal Server Error",
			statusCode: 499,
		});
	});

	it("ignores a status outside the HTTP error range so a stray numeric property cannot set the response code", () => {
		const { statusMock } = handle(errorWithStatus(200));

		expect(statusMock).toHaveBeenCalledWith(500);
	});
});

describe("logAndRespondOnError over a real request", () => {
	it("warns once and returns 404 when a source map is requested under its script", async () => {
		const errorCalls: string[] = [];
		const warn = jest.fn();
		const logger = { ...capturingLogger(errorCalls), warn };
		const app = express()
			.use("/client-dist", express.static(__dirname, { fallthrough: false }))
			.use(logAndRespondOnError({ logger, now: () => NOW }));
		const path = "/client-dist/error-handler.js/error-handler.js.map";

		const response = await request(serve(app)).get(`${path}?token=private`);

		expect(response.status).toBe(404);
		expect(response.body).toEqual({ error: "Not Found", statusCode: 404 });
		expect(errorCalls).toEqual([]);
		expect(warn).toHaveBeenCalledTimes(1);
		expect(JSON.parse(warn.mock.calls[0][0])).toMatchObject({ level: "WARN", code: "ENOTDIR", url: path });
	});

	it.each(["/client-dist/cut-range", "/client-dist/highlight-copy.client"])(
		"warns once and returns 404 when %s, a module name no build emits, is requested",
		async (path) => {
			const errorCalls: string[] = [];
			const warn = jest.fn();
			const app = express()
				.use("/client-dist", express.static(__dirname, { fallthrough: false }))
				.use(logAndRespondOnError({ logger: { ...capturingLogger(errorCalls), warn }, now: () => NOW }));

			const response = await request(serve(app)).get(path);

			expect(response.status).toBe(404);
			expect(response.body).toEqual({ error: "Not Found", statusCode: 404 });
			expect(errorCalls).toEqual([]);
			expect(warn).toHaveBeenCalledTimes(1);
			expect(JSON.parse(warn.mock.calls[0][0])).toMatchObject({ level: "WARN", code: "ENOENT", url: path });
		},
	);

	function probeApp(errorCalls: string[]) {
		return express()
			.get("/reset-password", (_req, _res, next) => {
				next(new Error("boom"));
			})
			.use(logAndRespondOnError({ logger: capturingLogger(errorCalls), now: () => NOW }));
	}

	it("logs the path alone, so a reset token in the query string never reaches the log", async () => {
		const errorCalls: string[] = [];

		const response = await request(serve(probeApp(errorCalls))).get("/reset-password?token=s3cret");

		expect(response.status).toBe(500);
		expect(JSON.parse(errorCalls[0]).url).toBe("/reset-password");
	});
});
