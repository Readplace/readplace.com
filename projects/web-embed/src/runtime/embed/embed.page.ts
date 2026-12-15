import express, { type Request, type Router } from "express";
import helmet from "helmet";
import {
	bannerStateFromRequest,
	createCspNonceMiddleware,
	generateCspNonce,
	type RenderBase,
	sendComponent,
	sendContentSecurityPolicy,
} from "@packages/web-shell";
import type { ResolveLogin } from "@packages/web-session";
import { type StoreSignedInLocale, readerLocaleCookie, readerLocaleMiddleware } from "@packages/web-shell/reader-locale-negotiation";
import { z } from "zod";
import { contentSignalMiddleware } from "./content-signal.middleware";
import { EmbedPage, type EmbedPageUrl } from "./embed.component";
import { PreviewPage } from "./preview.component";
import { EMBED_ICON_SMALL_SVG, EMBED_ICON_SVG } from "./icon";
import { embedClientJs } from "./embed-client-script";

const EmbedQuerySchema = z.object({ url: z.string().trim().optional() });
const PageUrlSchema = z.url();

function parseEmbedQuery(query: unknown): EmbedPageUrl {
	const parsed = EmbedQuerySchema.safeParse(query);
	if (!parsed.success) return { kind: "invalid", raw: "" };
	const raw = parsed.data.url;
	if (!raw) return { kind: "empty" };
	const url = PageUrlSchema.safeParse(raw);
	return url.success ? { kind: "valid", url: url.data } : { kind: "invalid", raw };
}

export function initEmbedRoutes(deps: {
	appOrigin: string;
	base: RenderBase;
	resolveLogin: ResolveLogin;
	setUserLocale: StoreSignedInLocale;
	secureCookies: boolean;
}): Router {
	const embedOrigin = `${deps.appOrigin}/embed`;
	const router = express.Router();

	router.use(createCspNonceMiddleware({ generateCspNonce }));
	router.use(sendContentSecurityPolicy);
	router.use(
		helmet({
			contentSecurityPolicy: false,
			crossOriginEmbedderPolicy: false,
			crossOriginResourcePolicy: { policy: "cross-origin" },
		}),
	);
	router.use(contentSignalMiddleware);

	/** Reads the host-only session cookie the browser already sends to /embed
	 * (hutch owns it; same-origin) and turns it into the banner state that flips
	 * the shared header between guest and authenticated nav. No cookie or an
	 * invalid/expired session resolves to guest. */
	async function bannerStateFor(req: Request) {
		const login = await deps.resolveLogin(req.headers.cookie);
		return bannerStateFromRequest({
			userId: login.isAuthenticated ? login.userId : undefined,
			emailVerified: login.isAuthenticated ? login.emailVerified : undefined,
			originalUrl: req.originalUrl,
			cspNonce: req.cspNonce,
		});
	}

	router.get("/icon.svg", (_req, res) => {
		res
			.type("image/svg+xml")
			.set("Cache-Control", "public, max-age=31536000, immutable")
			.send(EMBED_ICON_SVG);
	});

	router.get("/icon-small.svg", (_req, res) => {
		res
			.type("image/svg+xml")
			.set("Cache-Control", "public, max-age=31536000, immutable")
			.send(EMBED_ICON_SMALL_SVG);
	});

	router.use(
		readerLocaleMiddleware({
			readerOf: async (req) => {
				const login = await deps.resolveLogin(req.headers.cookie);
				return login.isAuthenticated
					? { kind: "signed-in", userId: login.userId, chosen: login.locale }
					: { kind: "signed-out", cookie: readerLocaleCookie.read(req) };
			},
			storeSignedInChoice: deps.setUserLocale,
			secureCookies: deps.secureCookies,
		}),
	);

	router.get("/", async (req, res) => {
		const state = await bannerStateFor(req);
		const pageUrl = parseEmbedQuery(req.query);
		sendComponent(req, res, deps.base(EmbedPage({ embedOrigin, pageUrl }), state));
	});

	router.get("/preview", async (req, res) => {
		const state = await bannerStateFor(req);
		sendComponent(req, res, deps.base(PreviewPage({ embedOrigin }), state));
	});

	router.get("/embed.client.js", (_req, res) => {
		/** Revalidate, don't cache immutably: the page HTML is rendered fresh per
		 * request, so a stale-but-valid copy would desync from the markup. The
		 * weak ETag res.send() emits keeps returning visitors on cheap 304s.
		 * icon.svg stays immutable because it is a canonical, content-stable URL
		 * embedded across the web. */
		res
			.type("text/javascript")
			.set("Cache-Control", "private, max-age=0, must-revalidate")
			.send(embedClientJs());
	});

	return router;
}
