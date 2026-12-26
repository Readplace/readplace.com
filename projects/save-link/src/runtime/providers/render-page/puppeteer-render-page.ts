/* c8 ignore start -- thin headless-browser wrapper, exercised by the pipeline-health canary */
import assert from "node:assert";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import puppeteer, { type Browser, type CDPSession, type ConnectionTransport, type HTTPRequest, type HTTPResponse, type LaunchOptions, type Page, type Target, TargetType, TimeoutError } from "puppeteer-core";
import type { ClassifyRenderedDocument } from "./classify-rendered-document";
import type { IsBotCheck } from "./bot-check";
import { browserLaunchArgs, type LaunchEgress } from "./browser-launch-args";
import type { StartDirectRoute } from "./direct-route";
import type { BrowserEgress, RenderOutcome, RenderPage } from "../../domain/render-crawl/render-page.types";
import { type CreateRenderRequestFilter, isMainFrameNavigation } from "./render-request-filter";
import type { SettleRenderRequest } from "./render-resource-hosts";
import { centreInPage, findCheckbox, TURNSTILE_ORIGIN } from "./turnstile-checkbox";

const OPEN_DEADLINE_MILLISECONDS = 60_000;
const PROTOCOL_MARGIN_MILLISECONDS = 10_000;
const CONTENT_DEADLINE_MILLISECONDS = 10_000;
const CLOSE_DEADLINE_MILLISECONDS = 5_000;
const NETWORK_QUIET_MILLISECONDS = 1_000;
const DOCUMENT_POLL_MILLISECONDS = 250;

const DEADLINE_PASSED = Symbol("deadline-passed");

async function withinDeadline<T>(work: Promise<T>, milliseconds: number): Promise<T | typeof DEADLINE_PASSED> {
	let timer: NodeJS.Timeout | undefined;
	const deadline = new Promise<typeof DEADLINE_PASSED>((resolve) => {
		timer = setTimeout(() => resolve(DEADLINE_PASSED), milliseconds);
	});
	try {
		return await Promise.race([work, deadline]);
	} finally {
		clearTimeout(timer);
	}
}

type RenderDisplay = { name: string; stop: () => void };

export async function startVirtualDisplay(): Promise<RenderDisplay> {
	const display = spawn("/usr/bin/Xvfb", ["-displayfd", "3", "-screen", "0", "1440x900x24", "-nolisten", "tcp"], { env: {}, stdio: ["ignore", "ignore", "ignore", "pipe"] });
	const announcement = display.stdio[3];
	assert(announcement, "Xvfb was spawned with a pipe to announce its display number on");
	const [displayNumber] = await Promise.race([once(announcement, "data"), once(display, "exit")]);
	assert(Buffer.isBuffer(displayNumber), "Xvfb exited before it opened a display");
	return { name: `:${displayNumber.toString().trim()}`, stop: () => display.kill("SIGKILL") };
}

export type RenderBrowserLaunch = {
	options: Pick<LaunchOptions, "executablePath" | "headless" | "env" | "defaultViewport" | "ignoreDefaultArgs">;
	args: readonly string[];
	release: () => void;
};

async function openBrowserTransport(endpoint: string): Promise<ConnectionTransport> {
	const socket = new WebSocket(endpoint);
	const transport: ConnectionTransport = { send: (message) => socket.send(message), close: () => socket.close() };
	socket.addEventListener("message", ({ data }) => transport.onmessage?.(String(data)));
	socket.addEventListener("close", () => transport.onclose?.());
	await new Promise((resolve, reject) => {
		socket.addEventListener("open", resolve);
		socket.addEventListener("error", () => reject(new Error("the browser refused its DevTools connection")));
	});
	return transport;
}

type OpenBrowser = { browser: Browser; page: Page; session: CDPSession; exited: Promise<unknown> };

async function openBrowser(params: { launch: RenderBrowserLaunch; adaptTransport: AdaptTransport; egress: LaunchEgress; protocolTimeout: number; signal: AbortSignal }): Promise<OpenBrowser> {
	const { launch, protocolTimeout, signal } = params;
	const launched = await puppeteer.launch({ ...launch.options, signal, protocolTimeout, timeout: OPEN_DEADLINE_MILLISECONDS, args: browserLaunchArgs({ inheritedArgs: launch.args, egress: params.egress }) });
	const browserProcess = launched.process();
	assert(browserProcess, "a launched browser runs in a process of its own");
	const exited = once(browserProcess, "exit").catch(() => undefined);
	const endpoint = launched.wsEndpoint();
	await launched.disconnect();
	const transport = params.adaptTransport(await openBrowserTransport(endpoint));
	const browser = await puppeteer.connect({ transport, protocolTimeout, defaultViewport: launch.options.defaultViewport, downloadBehavior: { policy: "deny" } });
	const page = await browser.newPage();
	return { browser, page, session: await page.createCDPSession(), exited };
}

async function openRoute(egress: BrowserEgress, startDirectRoute: StartDirectRoute): Promise<{ launchEgress: LaunchEgress; stop: () => Promise<void> }> {
	if (egress.kind !== "direct") return { launchEgress: egress, stop: async () => undefined };
	const route = await startDirectRoute();
	return { launchEgress: { kind: "direct", server: route.server }, stop: route.stop };
}

async function closeBrowser({ browser, exited }: OpenBrowser): Promise<void> {
	browser.close().catch(() => undefined);
	await withinDeadline(exited, CLOSE_DEADLINE_MILLISECONDS);
}

async function readDocument(session: CDPSession): Promise<string> {
	const { root } = await session.send("DOM.getDocument", { depth: 0 });
	return (await session.send("DOM.getOuterHTML", { nodeId: root.nodeId })).outerHTML;
}

function initPressTurnstile({ browser, page, session }: { browser: Browser; page: Page; session: CDPSession }) {
	const widgets = new Map<Target, CDPSession>();
	const pressed = new Set<Target>();
	return async (): Promise<boolean> => {
		const target = browser.targets().find((candidate) => candidate.url().startsWith(TURNSTILE_ORIGIN) && !pressed.has(candidate));
		if (target === undefined) return false;
		const widget = widgets.get(target) ?? (await target.createCDPSession());
		widgets.set(target, widget);
		const checkbox = findCheckbox((await widget.send("DOM.getDocument", { depth: -1, pierce: true })).root);
		if (checkbox === undefined) return false;
		const { frameTree } = await widget.send("Page.getFrameTree");
		const owner = await session.send("DOM.getFrameOwner", { frameId: frameTree.frame.id });
		const [frameBox, checkboxBox] = await Promise.all([
			session.send("DOM.getBoxModel", { backendNodeId: owner.backendNodeId }),
			widget.send("DOM.getBoxModel", { backendNodeId: checkbox.backendNodeId }),
		]);
		const { x, y } = centreInPage({ frame: frameBox.model.content, checkbox: checkboxBox.model.border });
		await page.mouse.click(x, y);
		pressed.add(target);
		return true;
	};
}

type MainDocument = { response: HTTPResponse; judge: () => void; onBotCheck: Promise<boolean>; loaded: boolean };

function judgedLater(showsBotCheck: () => Promise<boolean>): Pick<MainDocument, "judge" | "onBotCheck"> {
	let judge: MainDocument["judge"] = () => undefined;
	const readable = new Promise<void>((resolve) => {
		judge = resolve;
	});
	return { judge, onBotCheck: readable.then(showsBotCheck).catch(() => false) };
}

const STRAY_PAGE_TYPES = new Set<TargetType>([TargetType.PAGE, TargetType.BACKGROUND_PAGE]);
const STRAY_WORKER_TYPES = new Set<TargetType>([TargetType.SERVICE_WORKER, TargetType.SHARED_WORKER]);

async function closeTarget(target: Target): Promise<void> {
	if (STRAY_PAGE_TYPES.has(target.type())) await (await target.page())?.close();
	if (STRAY_WORKER_TYPES.has(target.type())) await (await target.worker())?.close();
}

function closeStrayTargets(renderPage: Page) {
	return (target: Target) => {
		if (target === renderPage.target()) return;
		closeTarget(target).catch(() => undefined);
	};
}

export type AdaptTransport = (transport: ConnectionTransport) => ConnectionTransport;

export function initPuppeteerRenderPage(deps: {
	prepareLaunch: () => Promise<RenderBrowserLaunch>;
	startDirectRoute: StartDirectRoute;
	adaptTransport: AdaptTransport;
	isBotCheck: IsBotCheck;
	createRenderRequestFilter: CreateRenderRequestFilter;
	classifyRenderedDocument: ClassifyRenderedDocument;
}): RenderPage {
	return async ({ url, egress, navigationTimeoutMilliseconds }) => {
		const finished = new AbortController();
		let route: Awaited<ReturnType<typeof openRoute>> | undefined;
		let launch: RenderBrowserLaunch | undefined;
		let opened: OpenBrowser | typeof DEADLINE_PASSED = DEADLINE_PASSED;
		let mainDocument: MainDocument | undefined;
		const botChecks = { met: 0, pressed: 0 };
		const requestFilter = deps.createRenderRequestFilter({ proxied: egress.kind !== "direct", url });
		const settlements = new WeakMap<HTTPRequest, SettleRenderRequest>();
		const evidence = () => ({ requests: requestFilter.tally(), resourceHosts: requestFilter.resourceHosts(), botChecks });
		const failed = (detail: string): RenderOutcome =>
			mainDocument === undefined
				? { kind: "failed", detail, ...evidence() }
				: { kind: "failed", detail, httpStatus: mainDocument.response.status(), ...evidence() };
		try {
			route = await openRoute(egress, deps.startDirectRoute);
			launch = await deps.prepareLaunch();
			opened = await withinDeadline(
				openBrowser({ launch, adaptTransport: deps.adaptTransport, egress: route.launchEgress, protocolTimeout: navigationTimeoutMilliseconds + PROTOCOL_MARGIN_MILLISECONDS, signal: finished.signal }),
				OPEN_DEADLINE_MILLISECONDS,
			);
			if (opened === DEADLINE_PASSED) return failed(`browser did not open within ${OPEN_DEADLINE_MILLISECONDS} ms`);
			const { browser, page, session } = opened;
			const pressTurnstile = initPressTurnstile({ browser, page, session });
			const showsBotCheck = async (response: HTTPResponse): Promise<boolean> => {
				const onBotCheck = deps.isBotCheck({ httpStatus: response.status(), headers: response.headers(), html: await readDocument(session) });
				if (onBotCheck) botChecks.met += 1;
				return onBotCheck;
			};
			browser.on("targetcreated", closeStrayTargets(page));
			page.on("dialog", (dialog) => {
				dialog.dismiss().catch(() => undefined);
			});
			await page.setBypassServiceWorker(true);
			if (egress.kind !== "direct") await page.authenticate({ username: egress.proxy.username, password: egress.proxy.password });
			await page.setRequestInterception(true);
			page.on("request", (request) => {
				if (request.isInterceptResolutionHandled()) return;
				requestFilter
					.decide({
						url: request.url(),
						resourceType: request.resourceType(),
						isNavigation: isMainFrameNavigation(request, page.mainFrame()),
						onBotCheck: async () => mainDocument?.onBotCheck ?? false,
					})
					.then((verdict) => {
						if (verdict.abort) return request.abort("blockedbyclient");
						settlements.set(request, verdict.settle);
						return request.continue();
					})
					.catch(() => undefined);
			});
			page.on("response", (response) => {
				settlements.get(response.request())?.({ kind: "response", status: response.status() });
				if (response.request().isNavigationRequest() && response.frame() === page.mainFrame()) {
					mainDocument = { response, ...judgedLater(() => showsBotCheck(response)), loaded: false };
				}
			});
			page.on("requestfailed", (request) => {
				settlements.get(request)?.({ kind: "failed" });
			});
			page.on("domcontentloaded", () => mainDocument?.judge());
			await session.send("Page.enable");
			const { frameTree } = await session.send("Page.getFrameTree");
			session.on("Page.frameStoppedLoading", ({ frameId }) => {
				if (mainDocument === undefined || frameId !== frameTree.frame.id) return;
				mainDocument.judge();
				mainDocument.loaded = true;
			});
			const navigationDeadline = Date.now() + navigationTimeoutMilliseconds;
			const passBotChecks = async (): Promise<boolean> => {
				let pressedOn: MainDocument | undefined;
				for (; Date.now() < navigationDeadline && !finished.signal.aborted; await sleep(DOCUMENT_POLL_MILLISECONDS)) {
					const current = mainDocument;
					if (current === undefined) continue;
					const onBotCheck = await withinDeadline(current.onBotCheck, DOCUMENT_POLL_MILLISECONDS);
					if (onBotCheck === false && current.loaded) return true;
					if (onBotCheck !== true) continue;
					const presentedAgain = pressedOn !== undefined && pressedOn !== current;
					if (presentedAgain) return false;
					if (await pressTurnstile().catch(() => false)) {
						botChecks.pressed += 1;
						pressedOn = current;
					}
				}
				return false;
			};
			const settle = async (): Promise<void> => {
				const [passed] = await Promise.all([passBotChecks(), page.goto(url, { waitUntil: "load", timeout: navigationTimeoutMilliseconds })]);
				if (passed) await page.waitForNetworkIdle({ idleTime: NETWORK_QUIET_MILLISECONDS, timeout: navigationTimeoutMilliseconds });
			};
			try {
				await withinDeadline(settle(), navigationTimeoutMilliseconds);
			} catch (error) {
				if (!(error instanceof TimeoutError)) throw error;
			}
			const html = await withinDeadline(readDocument(session), CONTENT_DEADLINE_MILLISECONDS);
			if (html === DEADLINE_PASSED)
				return failed(
					mainDocument === undefined
						? `no main document within ${navigationTimeoutMilliseconds} ms`
						: `page did not serialise within ${CONTENT_DEADLINE_MILLISECONDS} ms`,
				);
			if (mainDocument === undefined) return failed("no main document response");
			const { response } = mainDocument;
			return {
				...deps.classifyRenderedDocument({ httpStatus: response.status(), headers: response.headers(), html, finalUrl: page.url() }),
				...evidence(),
			};
		} catch (error) {
			return failed(error instanceof Error ? error.message : String(error));
		} finally {
			if (opened !== DEADLINE_PASSED) await closeBrowser(opened);
			finished.abort();
			launch?.release();
			await route?.stop();
		}
	};
}
/* c8 ignore stop */
