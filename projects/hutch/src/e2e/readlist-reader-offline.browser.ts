export function workerControlsPage(): boolean {
	return navigator.serviceWorker.controller !== null;
}

export async function offlineCacheHolds(input: { cacheName: string; keys: string[] }): Promise<boolean[]> {
	const cache = await caches.open(input.cacheName);
	const hits = await Promise.all(input.keys.map((key) => cache.match(key)));
	return hits.map((hit) => hit !== undefined);
}

export function pinBrowserOnline(): void {
	Object.defineProperty(Navigator.prototype, "onLine", { configurable: true, get: () => true });
}

export function browserReportsOnline(): boolean {
	return navigator.onLine;
}

export function offlineCacheNames(): Promise<string[]> {
	return caches.keys();
}

export async function offlineWorkerCount(): Promise<number> {
	return (await navigator.serviceWorker.getRegistrations()).length;
}

export async function offlineCachesNamed(prefix: string): Promise<string[]> {
	return (await caches.keys()).filter((name) => name.startsWith(prefix));
}

export function recordHistoryTraversals(): void {
	let traversals = 0;
	window.addEventListener("popstate", () => {
		traversals += 1;
		document.documentElement.setAttribute("data-test-history-traversals", String(traversals));
	});
}

export function recordBannerTexts(): void {
	const root = document.documentElement;
	for (const banner of document.querySelectorAll(".offline-banner")) {
		const shown = new Set([banner.textContent]);
		root.setAttribute("data-test-banner-texts", [...shown].join(" | "));
		new MutationObserver(() => {
			shown.add(banner.textContent);
			root.setAttribute("data-test-banner-texts", [...shown].join(" | "));
		}).observe(banner, { childList: true, characterData: true, subtree: true });
	}
}

export function nextFailedRequestIsBackground(): Promise<boolean> {
	return new Promise((resolve) => {
		document.addEventListener(
			"htmx:sendError",
			(event) => resolve(event.target instanceof Element && event.target.hasAttribute("data-background-request")),
			{ once: true },
		);
	});
}

export async function offlineCopySavedAt(input: { cacheName: string; key: string; header: string }): Promise<string | null> {
	const copy = await (await caches.open(input.cacheName)).match(input.key);
	return copy === undefined ? null : copy.headers.get(input.header);
}

export function articleHistoryRows(): string[] {
	return Array.from(document.querySelectorAll("[data-test-article-history-version]"), (row) =>
		String(row.getAttribute("data-test-article-history-version")),
	);
}

export async function removeFromOfflineCopy(input: { cacheName: string; key: string; text: string }): Promise<boolean> {
	const cache = await caches.open(input.cacheName);
	const copy = await cache.match(input.key);
	if (copy === undefined) return false;
	const html = await copy.text();
	await cache.put(input.key, new Response(html.replaceAll(input.text, ""), { status: copy.status, headers: copy.headers }));
	return html.includes(input.text);
}

export async function offlineCopyIncludes(input: { cacheName: string; key: string; text: string }): Promise<boolean> {
	const copy = await (await caches.open(input.cacheName)).match(input.key);
	return copy !== undefined && (await copy.text()).includes(input.text);
}

export function renderedSize(selector: string): { width: number; height: number } {
	const element = document.querySelector(selector);
	if (element === null) throw new Error(`${selector} must render`);
	const rect = element.getBoundingClientRect();
	return { width: rect.width, height: rect.height };
}
