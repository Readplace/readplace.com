import { randomUUID } from "node:crypto";
import express from "express";
import { hashPassword, verifyPassword } from "@packages/domain/user";
import { Logger, consoleLogger } from "@packages/logger";
import { initBase, GlobalNav, HtmxOmitted } from "@packages/web-shell";
import { initResolveLogin } from "@packages/web-session";
import { initInMemoryAuth } from "@packages/test-fixtures/providers/auth";
import type { AnalyticsEvent } from "@packages/web-analytics";
import { createEmbedApp } from "./app";
import { requireEnv } from "@packages/require-env";
import { READY_NONCE_ENV, readyProbePath } from "@packages/e2e-harness/ready-probe";

const PORT = Number(requireEnv("E2E_PORT"));
const appOrigin = `http://127.0.0.1:${PORT}`;
const logger = Logger.from(consoleLogger);

/** Local/e2e composition root needs no AWS: the shell renders against an empty
 * static-asset origin (favicons/fonts are irrelevant to the snippet rendering
 * the visual tests assert) and an in-memory auth resolver (no sessions, so every
 * request resolves to guest). */
const base = initBase({
	staticBaseUrl: "",
	liveReload: false,
	renderNav: GlobalNav,
	htmx: HtmxOmitted,
});
const auth = initInMemoryAuth({ hashPassword, verifyPassword, now: () => new Date() });
const resolveLogin = initResolveLogin({ getSessionUserId: auth.getSessionUserId, logger });

const app = express();
app.disable("x-powered-by");

app.get(readyProbePath(requireEnv(READY_NONCE_ENV)), (_req, res) => {
	res.status(200).end();
});

app.use(
	createEmbedApp({
		appOrigin,
		base,
		resolveLogin,
		setUserLocale: auth.setUserLocale,
		analyticsLogger: Logger.fromJSON<AnalyticsEvent>(),
		salt: requireEnv("ANALYTICS_SALT"),
		now: () => new Date(),
		generateVisitorId: randomUUID,
		secureCookies: false,
		ownHost: new URL(appOrigin).hostname,
		edgeSecret: requireEnv("SSR_EDGE_SECRET"),
	}),
);

process.on("SIGTERM", () => process.exit(0));
process.on("SIGINT", () => process.exit(0));

app.listen(PORT, "127.0.0.1");
