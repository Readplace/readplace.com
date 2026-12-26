import type { UserId } from "@packages/domain/user";
import type { LogError } from "@packages/logger";
import type { RecordMainlandChinaSeen } from "@packages/provider-contracts/auth";
import type { Request, RequestHandler } from "express";
import { generatedContentOf } from "./generated-content-of";
import { hutchReaderOf } from "./reader-locale.middleware";

export type RememberMainlandChinaUse = (input: { req: Request; userId: UserId }) => Promise<void>;

export function initRememberMainlandChinaUse(deps: {
	recordMainlandChinaSeen: RecordMainlandChinaSeen;
	now: () => Date;
	logError: LogError;
}): RememberMainlandChinaUse {
	return async ({ req, userId }) => {
		if (generatedContentOf(req) !== "withheld") return;
		try {
			await deps.recordMainlandChinaSeen({ userId, at: deps.now() });
		} catch (error) {
			deps.logError(
				`[mainland-china-seen] recording the reader failed; serving the request (user ${userId})`,
				error instanceof Error ? error : undefined,
			);
		}
	};
}

export function initRememberCookieReaderInMainlandChina(deps: {
	rememberMainlandChinaUse: RememberMainlandChinaUse;
}): RequestHandler {
	return async (req, _res, next) => {
		const reader = await hutchReaderOf(req);
		if (reader.kind === "signed-in") {
			await deps.rememberMainlandChinaUse({ req, userId: reader.userId });
		}
		next();
	};
}
