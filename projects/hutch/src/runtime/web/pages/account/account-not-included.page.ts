import assert from "node:assert";
import { type Request, type Response, Router } from "express";
import { z } from "zod";
import type { FindUserById } from "@packages/provider-contracts/auth";
import { isAppShell, requireCspNonce, sendComponent } from "@packages/web-shell";
import { ChromelessPage } from "../../base.component";
import { APP_BACK_LINK } from "../../shared/native-app-links";
import { AccountNotIncludedPage } from "./account-not-included.component";
import { NOT_INCLUDED_REASONS } from "./account.url";

const NotIncludedQuerySchema = z.looseObject({
	reason: z.enum(NOT_INCLUDED_REASONS).catch("plan").default("plan"),
});

export function initAccountNotIncludedRoutes(deps: { findUserById: FindUserById }): Router {
	const router = Router();
	router.get("/not-included", async (req: Request, res: Response) => {
		const { reason } = NotIncludedQuerySchema.parse(req.query);
		assert(req.userId, "the not-included page must run after authentication");
		const user = await deps.findUserById(req.userId);
		assert(user, "an authenticated page must resolve a user");
		sendComponent(
			req,
			res,
			ChromelessPage(
				AccountNotIncludedPage({
					reason,
					backLink: isAppShell(req) ? { href: APP_BACK_LINK.topHref, label: APP_BACK_LINK.label } : undefined,
				}),
				{ cspNonce: requireCspNonce(req), appearance: user.appearance ?? "system" },
			),
		);
	});
	return router;
}
