import { randomUUID } from "node:crypto";
import { hashPassword, verifyPassword } from "@packages/domain/user";
import { MAX_PORT_ATTEMPTS, findAvailablePort } from "@packages/find-available-port";
import { Logger, consoleLogger } from "@packages/logger";
import { GlobalNav, HtmxOmitted } from "@packages/web-shell";
import { initResolveLogin } from "@packages/web-session";
import { type AnalyticsEvent, isHttpsOrigin } from "@packages/web-analytics";
import { initInMemoryAuth } from "@packages/test-fixtures/providers/auth";
import { createBlogApp, PORT } from "./app";
import { getEnv, requireEnv } from "@packages/require-env";

const logger = Logger.from(consoleLogger);

/** Local dev needs no AWS: an in-memory auth resolver (no sessions, so every
 * request resolves to guest); the production lambda wires the DynamoDB session
 * reader instead. */
const auth = initInMemoryAuth({ hashPassword, verifyPassword, now: () => new Date() });
const resolveLogin = initResolveLogin({ getSessionUserId: auth.getSessionUserId, logger });

const app = createBlogApp(
	{
		staticBaseUrl: requireEnv("STATIC_BASE_URL"),
		liveReload: Boolean(getEnv("LIVERELOAD")),
		renderNav: GlobalNav,
		htmx: HtmxOmitted,
	},
	{
		resolveLogin,
		setUserLocale: auth.setUserLocale,
		analyticsLogger: Logger.fromJSON<AnalyticsEvent>(),
		salt: requireEnv("ANALYTICS_SALT"),
		now: () => new Date(),
		generateVisitorId: randomUUID,
		secureCookies: isHttpsOrigin(requireEnv("APP_ORIGIN")),
		ownHost: new URL(requireEnv("APP_ORIGIN")).hostname,
		edgeSecret: requireEnv("SSR_EDGE_SECRET"),
		appOrigin: requireEnv("APP_ORIGIN"),
	},
);

async function main(): Promise<void> {
	// Never fight another process for the port: a second checkout running its own
	// dev server would otherwise keep answering on it, and the browser would show
	// a running app serving that checkout's code. Nothing blog-site emits embeds
	// its own port (APP_ORIGIN is read for the cookie scheme only), so moving is
	// safe.
	const port = await findAvailablePort({ preferredPort: PORT, maxAttempts: MAX_PORT_ATTEMPTS });
	app.listen(port).on("listening", () => {
		logger.info(`blog-site is running on http://localhost:${port}`);
	});
}

void main();
