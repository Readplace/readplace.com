import assert from "node:assert/strict";
import net from "node:net";
import type { WebDriver } from "selenium-webdriver";
import { logInToPopup, type PerfTestUser } from "./perf-suite-actions";
import {
	closeOtherTabs,
	openPerfTabs,
	perfTabUrls,
	seedPendingBulkSave,
	waitForPerfTabsReady,
} from "./save-all-perf-actions";
import { waitForSaveAllUi } from "./wait-budget";

const FINISHED_VIEW_DEADLINE_MS = 15_000;

const ORDINARY_TAB_COUNT = 4;

type NeverAnsweringServer = { port: number; close: () => Promise<void> };

export async function startNeverAnsweringServer(input: { sendsHeadFirst: boolean }): Promise<NeverAnsweringServer> {
	const sockets = new Set<net.Socket>();
	const server = net.createServer((socket) => {
		sockets.add(socket);
		socket.on("close", () => sockets.delete(socket));
		if (!input.sendsHeadFirst) return;
		socket.once("data", () => {
			socket.write("HTTP/1.1 200 OK\r\ncontent-type: text/html\r\ntransfer-encoding: chunked\r\n\r\n");
			const head = "<!doctype html><html><head><title>Never finishes</title></head><body>";
			socket.write(`${Buffer.byteLength(head).toString(16)}\r\n${head}\r\n`);
		});
	});
	await new Promise<void>((resolve) => {
		server.listen(0, "127.0.0.1", resolve);
	});
	const address = server.address();
	assert.ok(address !== null && typeof address === "object", "the never-answering server must report its port");
	return {
		port: address.port,
		close: () =>
			new Promise<void>((resolve) => {
				for (const socket of sockets) socket.destroy();
				server.close(() => resolve());
			}),
	};
}

type ManifestEntry = { url: string; title?: string; mediaType?: string; keepPosition?: boolean };

async function receivedManifests(serverOrigin: string, runId: string): Promise<ManifestEntry[][]> {
	const response = await fetch(`${serverOrigin}/e2e/received-save-articles`);
	assert.equal(response.status, 200, `GET /e2e/received-save-articles returned ${response.status}`);
	const received: { manifest: ManifestEntry[] | null }[] = await response.json();
	return received.flatMap((request) => {
		const manifest = request.manifest ?? [];
		return manifest.some((entry) => entry.url.includes(runId)) ? [manifest] : [];
	});
}

async function savedUrls(serverOrigin: string, email: string): Promise<string[]> {
	const response = await fetch(`${serverOrigin}/e2e/saved-urls?email=${encodeURIComponent(email)}`);
	assert.equal(response.status, 200, `GET /e2e/saved-urls returned ${response.status}`);
	return response.json();
}

async function readSummary(driver: WebDriver): Promise<string | null> {
	const raw = await driver.executeScript(
		'const el = document.querySelector("[data-test-save-all-summary]");' +
			"return el === null || el.textContent === '' ? null : el.textContent;",
	);
	return typeof raw === "string" ? raw : null;
}

export async function runSaveAllWindowOrderScenario(input: {
	driver: WebDriver;
	popupUrl: string;
	serverOrigin: string;
	user: PerfTestUser;
	tabOrigin: string;
	neverAnsweringOrigin: string;
	runId: string;
}): Promise<void> {
	const { driver } = input;
	await logInToPopup({ driver, popupUrl: input.popupUrl, user: input.user });
	await closeOtherTabs(driver);

	const ordinary = perfTabUrls({ origin: input.tabOrigin, runId: input.runId, label: "window", sample: 0, count: ORDINARY_TAB_COUNT });
	const silent = `${input.neverAnsweringOrigin}/never-answers/${input.runId}`;
	const windowOrder = [ordinary[0], ordinary[1], silent, ordinary[2], ordinary[3]];
	for (const url of windowOrder) await openPerfTabs(driver, [url]);
	await waitForPerfTabsReady(driver, { urls: ordinary });

	await seedPendingBulkSave(driver);
	const startedAt = Date.now();
	await driver.get(input.popupUrl);
	const summary = await waitForSaveAllUi(driver, readSummary, "the popup never painted the Save all tabs outcome");
	const elapsedMs = Date.now() - startedAt;

	assert.equal(summary, `Saved ${windowOrder.length} · Skipped 0`, "every tab of the window must be saved");
	assert.ok(
		elapsedMs <= FINISHED_VIEW_DEADLINE_MS,
		`the finished view took ${elapsedMs}ms, over the ${FINISHED_VIEW_DEADLINE_MS}ms a never-answering tab may cost`,
	);

	const [linkRound, ...contentRounds] = await receivedManifests(input.serverOrigin, input.runId);
	assert.ok(linkRound, "the run sent no bulk request");
	assert.deepEqual(
		linkRound.map((entry) => [entry.url, entry.mediaType, entry.keepPosition]),
		windowOrder.map((url) => [url, undefined, undefined]),
		"the first bulk request must carry every tab's link, link-only, in tab order",
	);
	const pages = contentRounds.flat();
	for (const url of ordinary) {
		assert.ok(
			pages.some((entry) => entry.url === url && entry.mediaType === "text/html" && entry.keepPosition === true),
			`the page of ${url} never followed its link`,
		);
	}
	assert.ok(!pages.some((entry) => entry.url === silent), "the never-answering tab must stay a link");

	const wanted = new Set(windowOrder);
	const allReadlist = (await savedUrls(input.serverOrigin, input.user.email)).filter((url) => wanted.has(url));
	assert.deepEqual([...allReadlist].reverse(), windowOrder, "the \"All\" readlist, read upward, must list the tabs in window order");
}
