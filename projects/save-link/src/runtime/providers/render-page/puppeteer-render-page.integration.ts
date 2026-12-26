import assert from "node:assert/strict";
import { createServer, request as forwardRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import chromium from "@sparticuz/chromium";
import { activateCoverageRules, initArticleCoverageRules, initReadabilityParser, readabilityAdditions } from "@packages/article-parser";
import { defaultResolveAll, type IsBlockedAddress, type ResolveAll } from "@packages/crawl-article";
import { ALL_COVERAGE_RULES_OFF, isBlockedIpAddress } from "@packages/domain/article";
import { consoleLogger, Logger, noopLogger } from "@packages/logger";
import { isBotCheck } from "./bot-check";
import { classifyRenderedDocument } from "./classify-rendered-document";
import { initStartDirectRoute } from "./direct-route";
import { initPuppeteerRenderPage, type RenderBrowserLaunch } from "./puppeteer-render-page";
import type { RenderOutcome, RenderProxy } from "../../domain/render-crawl/render-page.types";
import { type CreateRenderRequestFilter, initRejectRenderRequest, initRenderRequestFilter, type RejectRenderRequest } from "./render-request-filter";
import { withholdRuntimeEnable } from "./withhold-runtime-enable";

const PROXY_USERNAME = "render-zone-user";
const PROXY_PASSWORD = "render-zone-secret";
const ARTICLE_MARKER = "The harbour authority voted on Tuesday to keep the night ferry running through the winter timetable.";
const HYDRATED_MARKER = "Councillors said the late crossing carries more shift workers than any other service on the route.";
const CROSS_SITE_MARKER = "A review of the timetable returns to the authority in March with passenger counts for each sailing.";
const FILLER = "Ferry passengers queued at the terminal while the harbour master read the revised sailing notice aloud. ".repeat(4);
const TEST_ONLY_SKIPPED_TYPES = new Set(["image", "media", "font"]);
const NAVIGATION_TIMEOUT_MILLISECONDS = 30_000;

const testOnlyLoopbackAllowed: RejectRenderRequest = async ({ resourceType, onBotCheck }) =>
	TEST_ONLY_SKIPPED_TYPES.has(resourceType) && !(await onBotCheck()) ? "type" : undefined;

function listen(server: Server, address = "127.0.0.1"): Promise<number> {
	return new Promise((resolve) => {
		server.listen(0, address, () => {
			const listening = server.address();
			assert(listening !== null && typeof listening === "object", "a listening server has an address");
			resolve((listening satisfies AddressInfo).port);
		});
	});
}

function close(server: Server): Promise<void> {
	return new Promise((resolve) => {
		server.closeAllConnections();
		server.close(() => resolve());
	});
}

function articleOrigin(crossSiteOrigin: () => string) {
	const pages: Record<string, { type: string; body: () => string }> = {
		"/story": {
			type: "text/html",
			body: () => `<!doctype html>
<html>
<head>
	<title>Night ferry kept</title>
	<link rel="stylesheet" href="/hide-until-hydrated.css">
	<script src="/hydrate.js"></script>
	<script src="${crossSiteOrigin()}/widget.js"></script>
</head>
<body>
	<article class="story">
		<h1>Night ferry kept</h1>
		<p>${ARTICLE_MARKER}</p>
		<p>${FILLER}</p>
	</article>
	<script>
		window.addEventListener("load", () => {
			document.documentElement.dataset.articleDisplay = getComputedStyle(document.querySelector(".story")).display;
		});
	</script>
</body>
</html>`,
		},
		"/hide-until-hydrated.css": { type: "text/css", body: () => ".story { display: none; }" },
		"/hydrate.js": {
			type: "application/javascript",
			body: () => `fetch("/api/story.json").then((response) => response.json()).then(({ paragraph }) => {
	const p = document.createElement("p");
	p.textContent = paragraph;
	document.querySelector(".story").appendChild(p);
});`,
		},
		"/badge.svg": { type: "image/svg+xml", body: () => '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>' },
		"/api/story.json": { type: "application/json", body: () => JSON.stringify({ paragraph: HYDRATED_MARKER }) },
		"/mail-link": { type: "text/html", body: () => '<!doctype html><head><script>location.href = "mailto:editor@example.com";</script></head>' },
		"/timetable": { type: "text/html", body: () => '<!doctype html><p>The timetable is downloading.</p><script>location.href = "/timetable.epub";</script>' },
		"/timetable.epub": { type: "application/epub+zip", body: () => FILLER },
	};
	return (request: IncomingMessage, response: ServerResponse) => {
		const path = new URL(request.url ?? "/", "http://origin.invalid").pathname;
		if (path === "/short") {
			response.writeHead(302, { location: "/story" }).end();
			return;
		}
		if (path === "/checked" && request.headers.cookie !== "passed=1") {
			response.writeHead(403, { "content-type": "text/html", "cf-mitigated": "challenge" }).end(`<!doctype html>
<title>Just a moment...</title>
<img src="/badge.svg" onload="document.cookie = 'passed=1'; location.reload();">`);
			return;
		}
		const page = pages[path === "/checked" ? "/story" : path];
		if (page === undefined) {
			response.writeHead(404).end();
			return;
		}
		response.writeHead(200, { "content-type": page.type }).end(page.body());
	};
}

function crossSiteOriginHandler(_request: IncomingMessage, response: ServerResponse) {
	response.writeHead(200, { "content-type": "application/javascript" }).end(`document.addEventListener("DOMContentLoaded", () => {
	const p = document.createElement("p");
	p.textContent = ${JSON.stringify(CROSS_SITE_MARKER)};
	document.querySelector(".story").appendChild(p);
});`);
}

function recordingProxy(proxied: string[]) {
	const expectedAuthorization = `Basic ${Buffer.from(`${PROXY_USERNAME}:${PROXY_PASSWORD}`).toString("base64")}`;
	return (request: IncomingMessage, response: ServerResponse) => {
		if (request.headers["proxy-authorization"] !== expectedAuthorization) {
			response.writeHead(407, { "proxy-authenticate": 'Basic realm="render-zone"' }).end();
			return;
		}
		const target = new URL(request.url ?? "");
		proxied.push(`${target.host}${target.pathname}`);
		const { "proxy-authorization": _credential, ...headers } = request.headers;
		const upstream = forwardRequest(target, { method: request.method, headers }, (answer) => {
			response.writeHead(answer.statusCode ?? 502, answer.headers);
			answer.pipe(response);
		});
		upstream.on("error", () => response.writeHead(502).end());
		request.pipe(upstream);
	};
}

const parser = initReadabilityParser({
	logWarn: () => undefined,
	siteRules: [],
	readabilityAdditions,
	logError: () => undefined,
	coverageRules: activateCoverageRules({ rules: initArticleCoverageRules(), modes: ALL_COVERAGE_RULES_OFF }),
});

function extractedText(outcome: RenderOutcome, url: string): string {
	assert.equal(outcome.kind, "rendered");
	assert(outcome.kind === "rendered");
	const parsed = parser.parseHtml({ url, documentUrl: outcome.finalUrl, html: outcome.html, thumbnailUrl: null });
	assert(parsed.ok, "the rendered page yields a readable article");
	return parsed.article.content;
}

function articleDisplay(outcome: RenderOutcome): string | undefined {
	assert(outcome.kind === "rendered");
	return /data-article-display="([^"]+)"/.exec(outcome.html)?.[1];
}

const packagedChromeAvailable = process.platform === "linux";

const preparePackagedLaunch = async (): Promise<RenderBrowserLaunch> => ({
	options: { executablePath: await chromium.executablePath(), headless: "shell" },
	args: chromium.args.filter((arg) => arg !== "--disable-web-security"),
	release: () => undefined,
});

describe("puppeteer render page through a Web Unlocker proxy", { skip: packagedChromeAvailable ? false : "the packaged @sparticuz/chromium binary runs on Linux only" }, () => {
	const proxied: string[] = [];
	const articleServer = createServer();
	const crossSiteServer = createServer(crossSiteOriginHandler);
	const proxyServer = createServer(recordingProxy(proxied));
	let articlePort = 0;
	let crossSitePort = 0;
	let proxy: RenderProxy;

	before(async () => {
		articleServer.on("request", articleOrigin(() => `http://localhost:${crossSitePort}`));
		articlePort = await listen(articleServer);
		crossSitePort = await listen(crossSiteServer);
		proxy = { server: `http://127.0.0.1:${await listen(proxyServer)}`, username: PROXY_USERNAME, password: PROXY_PASSWORD };
	});

	after(async () => {
		await Promise.all([close(articleServer), close(crossSiteServer), close(proxyServer)]);
	});

	const renderThrough = async (createRenderRequestFilter: CreateRenderRequestFilter, path: string) => {
		proxied.length = 0;
		const renderPage = initPuppeteerRenderPage({
			prepareLaunch: preparePackagedLaunch,
			startDirectRoute: initStartDirectRoute({ resolve: defaultResolveAll, isBlocked: isBlockedIpAddress, logger: consoleLogger }),
			adaptTransport: withholdRuntimeEnable,
			isBotCheck,
			createRenderRequestFilter,
			classifyRenderedDocument,
		});
		const url = `http://127.0.0.1:${articlePort}${path}`;
		const outcome = await renderPage({ url, egress: { kind: "web-unlocker", proxy }, navigationTimeoutMilliseconds: NAVIGATION_TIMEOUT_MILLISECONDS });
		return { outcome, url, proxiedRequests: [...proxied] };
	};

	const requestFilter = initRenderRequestFilter({ rejectRenderRequest: testOnlyLoopbackAllowed, maxResourceHostBuckets: 100 });
	it("loads the stylesheet that hides the article and the cross-site widget", async () => {
		const { outcome, url, proxiedRequests } = await renderThrough(requestFilter, "/short");

		assert.equal(articleDisplay(outcome), "none");
		assert.deepEqual([...proxiedRequests].sort(), [
			`127.0.0.1:${articlePort}/api/story.json`,
			`127.0.0.1:${articlePort}/hide-until-hydrated.css`,
			`127.0.0.1:${articlePort}/hydrate.js`,
			`127.0.0.1:${articlePort}/short`,
			`127.0.0.1:${articlePort}/story`,
			`localhost:${crossSitePort}/widget.js`,
		]);
		const text = extractedText(outcome, url);
		assert(text.includes(ARTICLE_MARKER) && text.includes(HYDRATED_MARKER) && text.includes(CROSS_SITE_MARKER), "every marker survives the render");
		assert.equal(outcome.resourceHosts.initialSite, "127.0.0.1");
		assert.equal(outcome.resourceHosts.finalSite, "127.0.0.1");
		assert(
			outcome.resourceHosts.buckets.some(({ documentSite, requestHost, resourceType }) => documentSite === "127.0.0.1" && requestHost === "localhost" && resourceType === "script"),
			"the cross-site widget is bucketed under the article's site",
		);
		assert(
			outcome.resourceHosts.buckets
				.filter(({ route }) => route === "proxy")
				.every(({ requests, response2xx, responseOther }) => requests === response2xx + responseOther),
			"every proxied request settles with a response",
		);
		assert.deepEqual(outcome.botChecks, { met: 0, pressed: 0 });
	});

	it("waits for a bot check to pass and returns the article behind it", async () => {
		const { outcome, url, proxiedRequests } = await renderThrough(requestFilter, "/checked");

		assert(extractedText(outcome, url).includes(ARTICLE_MARKER), "the article behind the check is what was rendered");
		assert.deepEqual(outcome.botChecks, { met: 1, pressed: 0 });
		assert(proxiedRequests.includes(`127.0.0.1:${articlePort}/badge.svg`), "the check could load the image it waits for");
	});

	for (const { path, leavesFor } of [
		{ path: "/mail-link", leavesFor: "a mail link" },
		{ path: "/timetable", leavesFor: "a file to download" },
	]) {
		it(`does not wait out its limit on a page that leaves for ${leavesFor}`, async () => {
			const started = Date.now();

			const { outcome } = await renderThrough(requestFilter, path);

			assert.equal(outcome.kind, "rendered");
			assert(Date.now() - started < NAVIGATION_TIMEOUT_MILLISECONDS, "the render ended when the page stopped loading");
		});
	}
});

describe("puppeteer render page on a direct render", { skip: packagedChromeAvailable ? false : "the packaged @sparticuz/chromium binary runs on Linux only" }, () => {
	const renderDirect = (deps: { resolve: ResolveAll; isBlocked: IsBlockedAddress; logger: Logger }) =>
		initPuppeteerRenderPage({
			prepareLaunch: preparePackagedLaunch,
			startDirectRoute: initStartDirectRoute(deps),
			adaptTransport: (transport) => transport,
			isBotCheck: () => false,
			createRenderRequestFilter: initRenderRequestFilter({
				rejectRenderRequest: initRejectRenderRequest({ ...deps, unreadContent: TEST_ONLY_SKIPPED_TYPES }),
				maxResourceHostBuckets: 100,
			}),
			classifyRenderedDocument,
		});

	it("connects only to an address that was checked", async () => {
		const requests: string[] = [];
		const internalServer = createServer((request, response) => {
			requests.push(String(request.url));
			response.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><article><p>${ARTICLE_MARKER}</p><p>${FILLER}</p></article>`);
		});
		const port = await listen(internalServer);
		const answers = ["93.184.216.34"];
		const connectionsNotOpened: unknown[] = [];
		const renderPage = renderDirect({
			resolve: (_hostname, _options, callback) => callback(null, [{ address: answers.shift() ?? "127.0.0.1", family: 4 }]),
			isBlocked: isBlockedIpAddress,
			logger: Logger.from({ ...noopLogger, info: (_message, details) => connectionsNotOpened.push(details) }),
		});

		const outcome = await renderPage({ url: `http://moved.localhost:${port}/story`, egress: { kind: "direct" }, navigationTimeoutMilliseconds: NAVIGATION_TIMEOUT_MILLISECONDS });
		await close(internalServer);

		assert.deepEqual({ kind: outcome.kind, requests }, { kind: "failed", requests: [] });
		assert.partialDeepStrictEqual(connectionsNotOpened, [{ host: "moved.localhost", port, code: "EBLOCKEDADDRESS" }]);
	});

	it("renders a page and holds its WebSocket", async () => {
		const upgrades: string[] = [];
		const internalServer = createServer();
		internalServer.on("upgrade", (request, socket) => {
			upgrades.push(String(request.url));
			socket.destroy();
		});
		const internalPort = await listen(internalServer, "127.0.0.2");
		const pageServer = createServer((_request, response) => {
			response.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html>
<html>
<head><title>Night ferry kept</title><script>new WebSocket("ws://127.0.0.2:${internalPort}/");</script></head>
<body><article><h1>Night ferry kept</h1><p>${ARTICLE_MARKER}</p><p>${FILLER}</p></article></body>
</html>`);
		});
		const url = `http://page.localhost:${await listen(pageServer)}/`;
		const namesAsked: string[] = [];
		const connectionsNotOpened: unknown[] = [];
		const renderPage = renderDirect({
			resolve: (hostname, _options, callback) => {
				namesAsked.push(hostname);
				callback(null, [{ address: "127.0.0.1", family: 4 }]);
			},
			isBlocked: (address) => address === "127.0.0.2",
			logger: Logger.from({ ...noopLogger, info: (_message, details) => connectionsNotOpened.push(details) }),
		});

		const outcome = await renderPage({ url, egress: { kind: "direct" }, navigationTimeoutMilliseconds: NAVIGATION_TIMEOUT_MILLISECONDS });
		await Promise.all([close(pageServer), close(internalServer)]);

		assert(extractedText(outcome, url).includes(ARTICLE_MARKER), "the page itself is rendered");
		assert(namesAsked.includes("page.localhost"), "the page's own host was looked up");
		assert.deepEqual(upgrades, []);
		assert.partialDeepStrictEqual(connectionsNotOpened, [{ host: "127.0.0.2", port: internalPort, code: "EBLOCKEDADDRESS" }]);
	});
});
