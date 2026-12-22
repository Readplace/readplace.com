import { withMetaDelivery } from "./meta-delivery";
import type { Handler } from "aws-lambda";
import type { Request, Response } from "express";
import express from "express";
import helmet from "helmet";
import compression from "compression";
import serverless from "serverless-http";
import { Logger, consoleLogger } from "@packages/logger";
import { createAnalyticsMiddleware, hashIp } from "@packages/web-analytics";
import { createViewerIdentityMiddleware } from "@packages/viewer-identity";
import { isStaticAssetRequestPath } from "./web/static-asset-paths";
import { createBanMiddleware } from "./web/middleware/ban";
import { logAndRespondOnError } from "@packages/web-session";
import { createReadplaceApp } from "./app";
import { assertCurlImpersonateAvailable, defaultCurlImpersonateProbe } from "@packages/crawl-article";
import { readEnv } from "@packages/require-env";
import { HUTCH_HANDLER_ROOT_ENV } from "./lambda.env";

const env = readEnv(HUTCH_HANDLER_ROOT_ENV);

// createReadplaceApp builds initCrawlFetch (article/thumbnail crawls, stale-check
// refresh), whose last-resort leg spawns curl_chrome131. Fail cold start loudly
// if its layer is missing rather than leak per-URL ENOENTs.
assertCurlImpersonateAvailable({ probe: defaultCurlImpersonateProbe });

const { app, analyticsLogger } = createReadplaceApp();

const logger = Logger.from(consoleLogger);
const salt = env.ANALYTICS_SALT;
const viewerIdentity = createViewerIdentityMiddleware({ edgeSecret: env.SSR_EDGE_SECRET });
const ban = createBanMiddleware({ salt, hashIp });
const analytics = createAnalyticsMiddleware({
	logger: analyticsLogger,
	salt,
	now: () => new Date(),
	isStaticAssetPath: isStaticAssetRequestPath,
	ownHost: new URL(env.APP_ORIGIN).hostname,
});

const application = express()
	.disable("x-powered-by")
	.use(helmet({ contentSecurityPolicy: false }))
	.use(
		compression({
			filter: (req: Request, res: Response) => compression.filter(req, res),
		}),
	)
	.use(viewerIdentity)
	.use(ban)
	.use(analytics)
	.use(app)
	.use(logAndRespondOnError({ logger, now: () => new Date() }));

const serve = serverless(application, { binary: ["application/epub\\+zip"] });
export const handler: Handler = (event, context) => withMetaDelivery(() => serve(event, context));
