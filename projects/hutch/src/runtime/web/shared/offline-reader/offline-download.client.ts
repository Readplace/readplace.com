import { iconSvg } from "@packages/ui-icons";
import {
	OFFLINE_CACHE_NAME,
	OFFLINE_REQUEST_HEADER,
	OFFLINE_SOURCE_HEADER,
	READER_SECTION_HEADER,
	isFreshOfflineCopy,
	offlineCacheKey,
	withoutCampaignParams,
} from "./offline-cache";
import { initOfflineOwnership } from "./offline-owner";
import { type SupportedLocale, supportedLocaleOrDefault } from "@packages/translations/locale";

export { offlineOwnerMarker, stampOfflineCopy } from "./offline-cache";

export interface DownloadResponse {
	status: number;
	ok: boolean;
	redirected: boolean;
	url: string;
	headers: { get(name: string): string | null };
	text(): Promise<string>;
	clone(): DownloadResponse;
}

interface DownloadCache {
	match(key: string, options: { ignoreVary: true }): Promise<DownloadResponse | undefined>;
	put(key: string, response: DownloadResponse): Promise<void>;
	delete(key: string): Promise<boolean>;
	keys(): Promise<ReadonlyArray<{ url: string }>>;
}

const LISTING_REQUEST = { credentials: "same-origin", headers: { Accept: "text/html", [OFFLINE_REQUEST_HEADER]: "1" } } as const;
const PREFETCH_LISTING_REQUEST = {
	credentials: "same-origin",
	cache: "no-store",
	headers: { Purpose: "prefetch", Accept: "text/html" },
} as const;
const ARTICLE_REQUEST = {
	credentials: "same-origin",
	headers: { Purpose: "prefetch", Accept: "text/html", [OFFLINE_REQUEST_HEADER]: "1" },
} as const;
const IMAGE_REQUEST = { mode: "cors", credentials: "omit" } as const;

export type DownloadRequest =
	| typeof LISTING_REQUEST
	| typeof PREFETCH_LISTING_REQUEST
	| typeof ARTICLE_REQUEST
	| typeof IMAGE_REQUEST;

export interface DownloadRunRecord {
	read(): string | null;
	write(record: string): void;
	clear(): void;
}

export interface OfflineDownloadCopy {
	listingUnavailable: string;
	preparing: string;
	downloading: string;
	resume: string;
	available: string;
	availableSomeNotReady: string;
	signedOut: string;
	signedOutFrom: string;
	saved: string;
}

export interface OfflineDownloadDeps {
	document: Document;
	fetchFn: (url: string, init: DownloadRequest) => Promise<DownloadResponse>;
	caches: { open(name: string): Promise<DownloadCache> } | undefined;
	parseHtml: (html: string) => Document;
	addSettleListener: (listener: () => void) => void;
	addPageHideListener: (listener: () => void) => void;
	now: () => number;
	delay: (ms: number) => Promise<void>;
	stampCopy: (response: DownloadResponse, savedAt: number) => DownloadResponse;
	markOwner: (answer: DownloadResponse, savedAt: number) => DownloadResponse;
	runRecord: DownloadRunRecord;
}

const READY_ATTR = "data-offline-download-ready";
const CONTROL_ATTR = "data-offline-download";
const COPY_ATTR = "data-copy";
const START = "[data-offline-download-start]";
const PROGRESS = "[data-offline-download-progress]";
const STATUS = "[data-offline-download-status]";
const READER_LINKS = "main .readlist-article__title[href]";
const CARD_TITLES = ".readlist-article__title[href]";
const CARD_META = ".readlist-article__meta";
const OFFLINE_TAG_ATTR = "data-offline-tag";
const KNOWN_TAB_TOTAL = "#readlist-count .readlist__count-value--known";
const NEXT_PAGE = "main nav.pagination a[rel='next'][href]";
const OFFLINE_PREFETCH_ATTR = "data-offline-prefetch";
const ARTICLE_IMAGES = "[data-article-body] img, [data-article-body] picture source";
const STILL_GENERATING = "#article-body-reader-slot[hx-get], #article-body-summary-slot[hx-get]";
const ARTICLES_IN_FLIGHT = 6;
const SETTLE_WAIT_CAP_MS = 15 * 60 * 1000;
const CARD = ".readlist-article";
const CARD_POLL_INTERVAL = /\bevery\s+(\d+(?:\.\d+)?)s\b/;

interface NextListingPage {
	page: URL;
	offlinePrefetch: boolean;
}

interface ListedArticle {
	article: URL;
	contentState: string | null;
}

interface ListedCard extends ListedArticle {
	key: string;
	processing: boolean;
	pollIntervalMs: number;
}

interface HeldCard extends ListedCard {
	page: string;
}

type Refetch =
	| { kind: "answered"; cards: ListedCard[] }
	| { kind: "gone" }
	| { kind: "failed" };

interface DownloadState {
	running: boolean;
	started: boolean;
	done: number;
	total: number | undefined;
	status: string;
}

interface RunProgress {
	listing: string;
	kept: number;
	total: number;
}

class SignedOut extends Error {}

function assert(condition: unknown, message: string): asserts condition {
	if (!condition) throw new Error(message);
}

function isElement(node: EventTarget | null): node is Element {
	return typeof Reflect.get(Object(node), "closest") === "function";
}

function pick<T extends Element = Element>(within: ParentNode, selector: string): T {
	const element = within.querySelector<T>(selector);
	assert(element, `the offline download control must hold ${selector}`);
	return element;
}

function attribute(element: Element, name: string): string {
	const value = element.getAttribute(name);
	assert(value !== null, `an element picked by ${name} always carries it`);
	return value;
}

function count(value: number, locale: SupportedLocale): string {
	return value.toLocaleString(locale);
}

interface Wording {
	copy: OfflineDownloadCopy;
	locale: SupportedLocale;
}

function filled(message: string, values: Record<string, string>): string {
	return Object.entries(values).reduce((text, [name, value]) => text.split(`{${name}}`).join(value), message);
}

function finishedStatus(input: { total: number; notReady: number } & Wording): string {
	const { copy, locale } = input;
	const available = count(input.total - input.notReady, locale);
	return input.notReady === 0
		? filled(copy.available, { available })
		: filled(copy.availableSomeNotReady, { available, notReady: count(input.notReady, locale) });
}

function downloadingStatus(input: { done: number; total: number } & Wording): string {
	const { copy, locale } = input;
	return filled(copy.downloading, { done: count(input.done, locale), total: count(input.total, locale) });
}

function isWholePage(response: DownloadResponse): boolean {
	return response.status === 200 && !response.redirected && response.headers.get(READER_SECTION_HEADER) === null;
}

function srcsetUrls(srcset: string): string[] {
	const urls: string[] = [];
	let rest = srcset.replace(/^[\s,]+/, "");
	while (rest !== "") {
		const candidate = rest.split(/\s/, 1)[0];
		rest = rest.slice(candidate.length);
		if (candidate.endsWith(",")) {
			urls.push(candidate.replace(/,+$/, ""));
		} else {
			urls.push(candidate);
			const descriptorsEnd = rest.indexOf(",");
			rest = descriptorsEnd === -1 ? "" : rest.slice(descriptorsEnd + 1);
		}
		rest = rest.replace(/^[\s,]+/, "");
	}
	return urls;
}

function imageSources(readerPage: Document): Set<string> {
	const sources = new Set<string>();
	for (const image of readerPage.querySelectorAll(ARTICLE_IMAGES)) {
		const src = image.getAttribute("src");
		if (src) sources.add(src);
		const srcset = image.getAttribute("srcset");
		if (srcset) for (const candidate of srcsetUrls(srcset)) sources.add(candidate);
	}
	return sources;
}

function knownTabTotal(document: Document): number | undefined {
	const total = Number.parseInt(document.querySelector(KNOWN_TAB_TOTAL)?.textContent ?? "", 10);
	return Number.isNaN(total) ? undefined : total;
}

function parseRunProgress(record: string | null): RunProgress | undefined {
	try {
		const parsed: unknown = JSON.parse(String(record));
		const listing = Reflect.get(Object(parsed), "listing");
		const kept = Reflect.get(Object(parsed), "kept");
		const total = Reflect.get(Object(parsed), "total");
		if (typeof listing !== "string" || typeof kept !== "number" || typeof total !== "number") return undefined;
		return { listing, kept, total };
	} catch {
		return undefined;
	}
}

function resumeStatus(input: { progress: RunProgress } & Wording): string {
	const { copy, locale, progress } = input;
	return filled(copy.resume, { done: count(progress.kept, locale), total: count(progress.total, locale) });
}

function signedOutStatus(input: { kept: number } & Wording): string {
	const { copy, locale, kept } = input;
	return kept === 0 ? copy.signedOut : filled(copy.signedOutFrom, { done: count(kept, locale) });
}

export function initOfflineDownload(deps: OfflineDownloadDeps): void {
	if (deps.caches === undefined) return;
	const storage = deps.caches;
	const root = deps.document.documentElement;
	if (deps.document.querySelector(`[${CONTROL_ATTR}]:not([${COPY_ATTR}])`) !== null) return;
	if (root.hasAttribute(READY_ATTR)) return;
	root.setAttribute(READY_ATTR, "");
	const read: { copy?: OfflineDownloadCopy } = {};
	function copyOfPage(): OfflineDownloadCopy {
		const copy: OfflineDownloadCopy = JSON.parse(attribute(pick(deps.document, `[${CONTROL_ATTR}]`), COPY_ATTR));
		return copy;
	}
	function wording(): Wording {
		read.copy ??= copyOfPage();
		return { copy: read.copy, locale: supportedLocaleOrDefault(root.lang) };
	}

	const state: DownloadState = { running: false, started: false, done: 0, total: 1, status: "" };
	const page = { leaving: false };
	const ownership = initOfflineOwnership<DownloadResponse>({
		origin: new URL(deps.document.baseURI).origin,
		now: deps.now,
		markOwner: deps.markOwner,
	});

	function listingKeyOf(href: string): string {
		return offlineCacheKey(new URL(href, deps.document.baseURI));
	}

	function paint(): void {
		for (const control of deps.document.querySelectorAll<HTMLElement>(`[${CONTROL_ATTR}]`)) {
			pick<HTMLButtonElement>(control, START).disabled = state.running;
			const progress = pick<HTMLProgressElement>(control, PROGRESS);
			progress.hidden = !state.started;
			if (state.total === undefined) {
				progress.removeAttribute("value");
			} else {
				progress.max = Math.max(state.total, 1);
				progress.value = state.done;
			}
			pick(control, STATUS).textContent = state.status;
		}
	}

	function showUnfinishedRun(): void {
		const progress = parseRunProgress(deps.runRecord.read());
		if (progress === undefined) return;
		const controls = Array.from(deps.document.querySelectorAll(`[${CONTROL_ATTR}]`));
		if (!controls.some((control) => listingKeyOf(attribute(control, CONTROL_ATTR)) === progress.listing)) return;
		Object.assign(state, { started: true, done: progress.kept, total: progress.total, status: resumeStatus({ progress, ...wording() }) });
	}

	function keep(cache: DownloadCache, key: string, copy: DownloadResponse): Promise<void> {
		return cache.put(key, deps.stampCopy(copy, deps.now()));
	}

	function isCurrentCopy(stored: DownloadResponse, article: URL): boolean {
		const source = new URL(String(stored.headers.get(OFFLINE_SOURCE_HEADER)), article);
		return withoutCampaignParams(source).href === article.href;
	}

	function cardArticle(link: Element): URL {
		return withoutCampaignParams(new URL(attribute(link, "href"), deps.document.baseURI));
	}

	function listedCards(listingPage: Document, page: URL): ListedCard[] {
		return Array.from(listingPage.querySelectorAll(READER_LINKS), (link) => {
			const card = link.closest(CARD);
			assert(card, "a card title always sits inside its card");
			const article = withoutCampaignParams(new URL(attribute(link, "href"), page));
			const processing = card.hasAttribute("hx-get");
			const interval = CARD_POLL_INTERVAL.exec(card.getAttribute("hx-trigger") ?? "");
			assert(!processing || interval !== null, "a polling card always states its interval");
			return {
				article,
				key: offlineCacheKey(article),
				contentState: card.getAttribute("data-content-state"),
				processing,
				pollIntervalMs: interval === null ? 0 : Number(interval[1]) * 1000,
			};
		});
	}

	function tagCard(link: Element, available: boolean): void {
		const card = link.closest(".readlist-article");
		assert(card, "a card title always sits inside its card");
		const meta = card.querySelector(CARD_META);
		assert(meta, "every card carries its meta row");
		const tag = meta.querySelector(`[${OFFLINE_TAG_ATTR}]`);
		if (!available) {
			tag?.remove();
			return;
		}
		if (tag !== null) return;
		const created = deps.document.createElement("span");
		created.className = "chip chip--badge chip--success";
		created.setAttribute(OFFLINE_TAG_ATTR, "");
		created.textContent = wording().copy.saved;
		created.insertAdjacentHTML("beforeend", iconSvg("check"));
		meta.append(created);
	}

	async function tagCards(): Promise<void> {
		const cache = await storage.open(OFFLINE_CACHE_NAME);
		for (const link of deps.document.querySelectorAll(CARD_TITLES)) {
			const article = cardArticle(link);
			const stored = await cache.match(offlineCacheKey(article), { ignoreVary: true });
			tagCard(link, stored !== undefined && isFreshOfflineCopy(stored, deps.now()) && isCurrentCopy(stored, article));
		}
	}

	function tagKeptArticle(article: URL): void {
		for (const link of deps.document.querySelectorAll(CARD_TITLES)) {
			if (cardArticle(link).href === article.href) tagCard(link, true);
		}
	}

	async function loadListing(input: { cache: DownloadCache; page: URL; request: DownloadRequest }): Promise<Document> {
		const response = await deps.fetchFn(input.page.href, input.request);
		if (response.redirected) throw new SignedOut();
		await ownership.adopt(input.cache, response);
		if (!isWholePage(response)) throw new Error(`the unread listing at ${input.page.href} answered ${response.status}`);
		await keep(input.cache, offlineCacheKey(input.page), response.clone());
		return deps.parseHtml(await response.text());
	}

	function nextListingPage(listingPage: Document, page: URL): NextListingPage | undefined {
		const next = listingPage.querySelector(NEXT_PAGE);
		return next
			? {
					page: withoutCampaignParams(new URL(attribute(next, "href"), page)),
					offlinePrefetch: next.getAttribute(OFFLINE_PREFETCH_ATTR) === "true",
				}
			: undefined;
	}

	function isAnotherListingPage(input: { listing: URL; page: URL; target: string }): boolean {
		const target = new URL(input.target, input.page);
		return target.pathname === input.listing.pathname && target.href !== input.page.href;
	}

	async function refetchListing(input: { cache: DownloadCache; listing: URL; page: URL }): Promise<Refetch> {
		let response: DownloadResponse;
		try {
			response = await deps.fetchFn(input.page.href, PREFETCH_LISTING_REQUEST);
		} catch {
			return { kind: "failed" };
		}
		if (response.redirected) {
			if (isAnotherListingPage({ listing: input.listing, page: input.page, target: response.url })) return { kind: "gone" };
			throw new SignedOut();
		}
		await ownership.adopt(input.cache, response);
		if (!isWholePage(response)) return { kind: "failed" };
		await keep(input.cache, offlineCacheKey(input.page), response.clone());
		return { kind: "answered", cards: listedCards(deps.parseHtml(await response.text()), input.page) };
	}

	async function waitForHeldCards(input: {
		cache: DownloadCache;
		listing: URL;
		held: Map<string, HeldCard>;
		pages: URL[];
		found: (listed: ListedArticle) => void;
		stopped: () => boolean;
	}): Promise<void> {
		const { held } = input;
		const release = (card: HeldCard) => {
			held.delete(card.key);
			input.found(card);
		};
		const releaseUnseen = (card: HeldCard) => release({ ...card, contentState: null });
		const waitStarted = deps.now();
		while (held.size > 0 && !input.stopped() && deps.now() - waitStarted < SETTLE_WAIT_CAP_MS) {
			await deps.delay(Math.min(...Array.from(held.values(), (card) => card.pollIntervalMs)));
			if (input.stopped()) return;
			const holding = new Set(Array.from(held.values(), (card) => card.page));
			const answered = new Set<string>();
			const observed = new Set<string>();
			for (const page of input.pages.filter((candidate) => holding.has(candidate.href))) {
				const outcome = await refetchListing({ cache: input.cache, listing: input.listing, page });
				if (outcome.kind === "failed") continue;
				if (outcome.kind === "gone") {
					for (const card of Array.from(held.values())) {
						if (card.page === page.href && !observed.has(card.key)) releaseUnseen(card);
					}
					continue;
				}
				answered.add(page.href);
				for (const card of outcome.cards) {
					const waiting = held.get(card.key);
					if (waiting === undefined) {
						input.found(card);
					} else if (card.processing) {
						observed.add(card.key);
						held.set(card.key, { ...card, page: page.href });
					} else {
						release({ ...card, page: page.href });
					}
				}
			}
			for (const card of Array.from(held.values())) {
				if (answered.has(card.page) && !observed.has(card.key)) releaseUnseen(card);
			}
		}
		for (const card of Array.from(held.values())) release(card);
	}

	async function walkListing(input: {
		cache: DownloadCache;
		listing: URL;
		found: (listed: ListedArticle) => void;
		stopped: () => boolean;
	}): Promise<void> {
		const held = new Map<string, HeldCard>();
		const resolvingPages: URL[] = [];
		let next: NextListingPage | undefined = { page: input.listing, offlinePrefetch: false };
		while (next && !next.offlinePrefetch && !input.stopped()) {
			const { page } = next;
			const listingPage = await loadListing({ cache: input.cache, page, request: LISTING_REQUEST });
			resolvingPages.push(page);
			for (const card of listedCards(listingPage, page)) {
				if (card.processing) {
					if (!held.has(card.key)) held.set(card.key, { ...card, page: page.href });
				} else {
					input.found(card);
				}
			}
			next = nextListingPage(listingPage, page);
		}
		const prefetchRest = async (from: URL | undefined) => {
			let rest = from;
			while (rest && !input.stopped()) {
				const listingPage = await loadListing({ cache: input.cache, page: rest, request: PREFETCH_LISTING_REQUEST });
				for (const card of listedCards(listingPage, rest)) input.found(card);
				rest = nextListingPage(listingPage, rest)?.page;
			}
		};
		await Promise.all([waitForHeldCards({ ...input, held, pages: resolvingPages }), prefetchRest(next?.page)]);
	}

	async function keepImage(cache: DownloadCache, input: { source: string; article: URL }): Promise<void> {
		try {
			const image = new URL(input.source, input.article).href;
			const held = await ownership.freshCopy(cache, image);
			const response = held ?? (await deps.fetchFn(image, IMAGE_REQUEST));
			if (response.ok) await keep(cache, image, response);
		} catch {
			return;
		}
	}

	async function currentCopy(cache: DownloadCache, listed: ListedArticle): Promise<Document | undefined> {
		const { article } = listed;
		const stored = await ownership.freshCopy(cache, offlineCacheKey(article));
		if (stored === undefined || !isCurrentCopy(stored, article)) return undefined;
		const copy = stored.clone();
		const readerPage = deps.parseHtml(await stored.text());
		const storedState = readerPage.querySelector("main")?.getAttribute("data-content-state");
		if (listed.contentState === null || storedState !== listed.contentState) return undefined;
		await keep(cache, offlineCacheKey(article), copy);
		return readerPage;
	}

	async function freshCopy(cache: DownloadCache, article: URL): Promise<Document | undefined> {
		const response = await deps.fetchFn(article.href, ARTICLE_REQUEST);
		if (response.redirected) throw new SignedOut();
		await ownership.adopt(cache, response);
		if (!isWholePage(response)) return undefined;
		const copy = response.clone();
		const readerPage = deps.parseHtml(await response.text());
		if (readerPage.querySelector(STILL_GENERATING) !== null) return undefined;
		await keep(cache, offlineCacheKey(article), copy);
		return readerPage;
	}

	async function keepArticle(cache: DownloadCache, listed: ListedArticle): Promise<boolean> {
		const { article } = listed;
		try {
			const readerPage = (await currentCopy(cache, listed)) ?? (await freshCopy(cache, article));
			if (readerPage === undefined) return false;
			const images = Array.from(imageSources(readerPage), (source) => keepImage(cache, { source, article }));
			await Promise.all(images);
			return true;
		} catch (error) {
			if (error instanceof SignedOut) throw error;
			return false;
		}
	}

	async function download(listingHref: string): Promise<string> {
		const listing = new URL(listingHref, deps.document.baseURI);
		const headerTotal = knownTabTotal(deps.document);
		const queue: ListedArticle[] = [];
		const seen = new Set<string>();
		const waiting: Array<() => void> = [];
		const run: { walking: boolean; kept: number; notReady: number; failure: unknown } = {
			walking: true,
			kept: 0,
			notReady: 0,
			failure: undefined,
		};

		function wake(): void {
			for (const resume of waiting.splice(0)) resume();
		}

		function record(): void {
			deps.runRecord.write(
				JSON.stringify({ listing: offlineCacheKey(listing), kept: run.kept, total: state.total ?? seen.size }),
			);
		}

		function progressed(): void {
			if (state.total !== undefined) state.status = downloadingStatus({ done: state.done, total: state.total, ...wording() });
			paint();
		}

		const cache = await storage.open(OFFLINE_CACHE_NAME);

		async function worker(): Promise<void> {
			while (run.failure === undefined) {
				const listed = queue.shift();
				if (listed === undefined) {
					if (!run.walking) return;
					await new Promise<void>((resume) => waiting.push(resume));
					continue;
				}
				try {
					const kept = await keepArticle(cache, listed);
					if (page.leaving) return;
					if (kept) {
						run.kept += 1;
						tagKeptArticle(listed.article);
					} else {
						run.notReady += 1;
					}
				} catch (error) {
					run.failure = error;
					wake();
					return;
				}
				state.done += 1;
				record();
				progressed();
			}
		}

		const walk = walkListing({
			cache,
			listing,
			found: (listed) => {
				const key = offlineCacheKey(listed.article);
				if (seen.has(key)) return;
				seen.add(key);
				queue.push({ article: listed.article, contentState: listed.contentState });
				if (headerTotal !== undefined) state.total = Math.max(headerTotal, seen.size);
				wake();
			},
			stopped: () => run.failure !== undefined,
		})
			.catch((error: unknown) => {
				run.failure = error;
			})
			.finally(() => {
				run.walking = false;
				if (run.failure === undefined) state.total = seen.size;
				progressed();
				wake();
			});

		await Promise.all([walk, ...Array.from({ length: ARTICLES_IN_FLIGHT }, worker)]);

		if (run.failure instanceof SignedOut) return signedOutStatus({ kept: run.kept, ...wording() });
		if (run.failure !== undefined || page.leaving) return wording().copy.listingUnavailable;
		deps.runRecord.clear();
		return finishedStatus({ total: seen.size, notReady: run.notReady, ...wording() });
	}

	function start(listingHref: string): void {
		const total = knownTabTotal(deps.document);
		Object.assign(state, {
			running: true,
			started: true,
			done: 0,
			total,
			status: total === undefined ? wording().copy.preparing : downloadingStatus({ done: 0, total, ...wording() }),
		});
		paint();
		download(listingHref)
			.catch(() => wording().copy.listingUnavailable)
			.then((status) => {
				Object.assign(state, { running: false, status });
				paint();
			});
	}

	deps.document.addEventListener("click", (event) => {
		const target = event.target;
		const button = isElement(target) ? target.closest(START) : null;
		if (button === null || state.running) return;
		const control = button.closest(`[${CONTROL_ATTR}]`);
		assert(control, "the download button always sits inside its control");
		start(attribute(control, CONTROL_ATTR));
	});

	function retag(): void {
		tagCards().catch(() => undefined);
	}

	deps.addPageHideListener(() => {
		page.leaving = true;
	});
	deps.addSettleListener(() => {
		paint();
		retag();
	});
	showUnfinishedRun();
	paint();
	retag();
}
