import { STATUS_CODES } from "node:http";
import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { formatErrorLogLine, type Logger } from "@packages/logger";

export interface ErrorResponse {
	error: string;
	statusCode: number;
}

const CarriedHttpStatus = z.object({
	statusCode: z.number().int().min(400).max(599),
});

const sourceMapUnderScript = /^\/client-dist\/([^/]+\.js)\/\1\.map$/;

export const logAndRespondOnError = (deps: { logger: Logger; now: () => Date }) => {
	return (err: Error, req: Request, res: Response, _next: NextFunction) => {
		const carried = CarriedHttpStatus.safeParse(err);
		const statusCode = carried.success ? carried.data.statusCode : 500;
		if (statusCode === 404 && "code" in err && err.code === "ENOTDIR" && sourceMapUnderScript.test(req.path)) {
			deps.logger.warn(JSON.stringify({
				level: "WARN",
				timestamp: deps.now().toISOString(),
				message: "Source map requested under its script",
				url: req.path,
				code: err.code,
				statusCode,
			}));
		} else {
			deps.logger.error(
				formatErrorLogLine({
					message: "Unhandled error",
					url: req.path,
					error: err,
					now: deps.now,
				}),
			);
		}
		const reason = STATUS_CODES[statusCode];
		const response: ErrorResponse = {
			error: reason ? reason : "Internal Server Error",
			statusCode,
		};
		res.status(response.statusCode).json(response);
	};
};
