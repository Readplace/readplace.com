import express, { type Express } from "express";
import cookieParser from "cookie-parser";
import {
	type BaseConfig,
	createCspNonceMiddleware,
	generateCspNonce,
	initBase,
	sendContentSecurityPolicy,
} from "@packages/web-shell";
import { readerLocaleCookie, readerLocaleMiddleware } from "@packages/web-shell/reader-locale-negotiation";
import type { ResolveLogin } from "@packages/web-session";
import type { Logger } from "@packages/logger";
import {
	type AnalyticsEvent,
	createAnalyticsMiddleware,
	createClickAttributionMiddleware,
	createMetaEpubCandidateMiddleware,
	createMetaEpubViewMiddleware,
	createVisitorIdMiddleware,
	utmValidationMiddleware,
} from "@packages/web-analytics";
import { createViewerIdentityMiddleware, viewerOf } from "@packages/viewer-identity";
import { contentSignalMiddleware } from "./web/content-signal.middleware";
import { drawFigure } from "./web/pages/blog/blog-figure";
import { labelTableCells } from "./web/pages/blog/blog-table-labels";
import { initBlogPosts } from "./web/pages/blog/blog.posts";
import { initBlogRoutes } from "./web/pages/blog/blog.page";

export const PORT = 3200;

/** Composition root for the blog site. The shell renderer is bound to this
 * deployable's static-asset origin (read from env at the entry point and passed
 * in, so the app factory stays env-free and testable). `resolveLogin` is
 * required and wired at the entry point — the production lambda reads hutch's
 * session table, local dev uses an in-memory resolver — so a logged-in reader
 * sees the authenticated nav on /blog while guests and crawlers see the guest
 * nav. The analytics instrumentation (visitor id, first-touch click attribution,
 * pageview/click events) is the same middleware hutch mounts; cookies are
 * host-only so a `hutch_vid`/`hutch_click` minted here rides to the app. */
export function createBlogApp(
	config: BaseConfig,
	deps: {
		resolveLogin: ResolveLogin;
		analyticsLogger: Logger.Typed<AnalyticsEvent>;
		salt: string;
		now: () => Date;
		generateVisitorId: () => string;
		secureCookies: boolean;
		ownHost: string;
		edgeSecret: string;
		appOrigin: string;
		metaEpubConversionsEnabled?: boolean;
	},
): Express {
	const app = express();
	app.disable("x-powered-by");

	// The blog has no /view scheme-variant route, so every landing path is
	// already canonical.
	const isStaticAssetPath = () => false;
	const canonicalizeLandingPath = (path: string) => path;

	app.use(createViewerIdentityMiddleware({ edgeSecret: deps.edgeSecret }));
	app.use((req, res, next) => {
		if (viewerOf(req).host === "hutch-app.com") {
			res.redirect(301, `${deps.appOrigin}${req.originalUrl}`);
			return;
		}
		next();
	});
	app.use(createCspNonceMiddleware({ generateCspNonce }));
	app.use(sendContentSecurityPolicy);
	app.use(utmValidationMiddleware);
	app.use(cookieParser());
	if (deps.metaEpubConversionsEnabled) {
		// Match the full landing path and incoming cookies before mounting /blog.
		app.use(createMetaEpubCandidateMiddleware({ ownHost: deps.ownHost }));
	}
	app.use(
		createVisitorIdMiddleware({
			generateVisitorId: deps.generateVisitorId,
			secure: deps.secureCookies,
			isStaticAssetPath,
		}),
	);

	if (deps.metaEpubConversionsEnabled) {
		app.use(createMetaEpubViewMiddleware({ salt: deps.salt, now: deps.now, ownHost: deps.ownHost }));
	}

	app.use(
		createClickAttributionMiddleware({
			now: deps.now,
			secure: deps.secureCookies,
			isStaticAssetPath,
			canonicalizeLandingPath,
			ownHost: deps.ownHost,
		}),
	);
	app.use(
		createAnalyticsMiddleware({
			logger: deps.analyticsLogger,
			salt: deps.salt,
			now: deps.now,
			isStaticAssetPath,
			ownHost: deps.ownHost,
		}),
	);

	app.use(
		readerLocaleMiddleware({
			readerOf: async (req) => {
				const login = await deps.resolveLogin(req.headers.cookie);
				return login.isAuthenticated
					? { kind: "signed-in", userId: login.userId, chosen: login.locale }
					: { kind: "signed-out", cookie: readerLocaleCookie.read(req) };
			},
			secureCookies: deps.secureCookies,
		}),
	);

	const { salt, now, ownHost, secureCookies } = deps;
	const base = initBase(config);
	const blogPosts = initBlogPosts({ drawFigure, labelTableCells, ownHost: deps.ownHost });

	app.use(contentSignalMiddleware);
	app.use(
		"/blog",
		initBlogRoutes({
			blogPosts,
			metaEpubGuide: deps.metaEpubConversionsEnabled ? { salt, now, ownHost, secureCookies } : undefined,
			base,
			resolveLogin: deps.resolveLogin,
			staticBaseUrl: config.staticBaseUrl,
		}),
	);

	return app;
}
