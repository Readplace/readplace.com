/// <reference lib="dom" />
import type { Logger } from "@packages/logger";
import type { SupportedLocale } from "@packages/translations/locale";
import { type IconName, iconSvg } from "@packages/ui-icons";
import type { ZodType } from "zod";
import { advertisesBulkSave } from "../advertised-capabilities";
import type { GuardedResult } from "../auth/auth.types";
import { BULK_SAVE_FAILED_TITLE } from "../bulk-save-notification";
import {
	BULK_SAVE_RUNS_KEY,
	type BulkSaveRun,
	BulkSaveRunIdSchema,
	parseBulkSaveRuns,
} from "../bulk-save-run/bulk-save-run";
import {
	AcknowledgeSaveAllReplySchema,
	FollowSaveAllReplySchema,
	type SaveAllMessage,
	SaveAllStartReplySchema,
} from "../bulk-save-run/save-all-messages";
import {
	type ContentShortcuts,
	DEFAULT_SAVE_ALL_SHORTCUT,
	DEFAULT_SAVE_SHORTCUT,
	commandBindingsFromGetAll,
	matchesShortcut,
	resolveShortcut,
	shortcutHintSegments,
} from "../command-shortcuts";
import type { ReadingListItem } from "../domain/reading-list-item.types";
import { extensionCopy, extensionLocale } from "../extension-locale";
import { assert } from "../invariant";
import { installShortcuts } from "../keydown-shortcuts";
import type { PopupMessage, PopupReplyFor } from "../popup-protocol";
import type {
	CollectionPage,
	CollectionReadlist,
	CollectionTotal,
	Message,
	PageDescriptor,
	SaveUrlResult,
	SortDescriptor,
} from "../reading-list/reading-list.types";
import type { SaveNotice } from "../reading-list/siren-wire";
import { ADVERTISED_CAPABILITIES_STORAGE_KEY, parseStoredCapabilities } from "../sync-context-menus";
import {
	type ActionVariant,
	actionLabel,
	actionVariant,
	isUserControl,
	isUserControlLink,
	linkLabel,
	linkPresentation,
} from "./action-affordance";
import { filterByQuery } from "./filter-by-query";
import { isAppUrl } from "./is-app-url";
import { isMacPlatform } from "./is-mac-platform";
import { buildListHeaderView } from "./list-header-view";
import { buildMessageView } from "./message-view";
import { LIST_SKELETON_DELAY_MS, initPaintAfterDelay } from "./paint-after-delay";
import { type PaginationView, buildPaginationView } from "./pagination-view";
import { type PendingTarget, parsePendingTarget } from "./pending-target";
import { LOST, type Lost, initSaveAllFollower } from "./save-all-follower";
import { SAVE_ALL_RENDERED_MARK, type SaveAllDetailLine, classifyTabs, saveAllTabsLabel, windowIdOf } from "./save-all-tabs";
import { type SaveAllView, buildSaveAllView, routeToolbarOpen } from "./save-all-view";
import { type RowFactKind, rowFacts } from "./row-facts";
import { SAVE_RENDERED_MARK, buildSavedView } from "./saved-view";

interface PopupBrowser {
	runtime: { sendMessage: (message: unknown) => Promise<unknown> };
	storage: {
		session: {
			get: (key: string | string[]) => Promise<Record<string, unknown>>;
			remove: (key: string) => Promise<void>;
		};
		local: { get: (key: string) => Promise<Record<string, unknown>> };
		onChanged: {
			addListener: (callback: (changes: Record<string, { newValue?: unknown }>, areaName: string) => void) => void;
		};
	};
	tabs: {
		query: (queryInfo: { active?: boolean; currentWindow?: boolean }) => Promise<
			{ id?: number; url?: string; title?: string; windowId: number }[]
		>;
	};
	commands: { getAll: () => Promise<readonly { name?: string; shortcut?: string }[]> };
}

const { t } = extensionCopy;

/** The client's own presentation map: an action variant -> the popup's CSS
 * class. The server never sends a class; the variant comes from mapping the
 * action `name` client-side (actionVariant), and an unknown name falls back to
 * the default. */
const ACTION_CLASS_BY_VARIANT: Record<ActionVariant, string> = {
	toggle: "btn btn--secondary btn--s list-view__action list-view__control",
	default: "btn btn--neutral btn--s list-view__control",
};

const FACT_CLASS: Record<RowFactKind, string> = {
	site: "list-view__fact list-view__fact--site",
	saved: "list-view__fact list-view__fact--saved",
};

const DETAIL_LINE_CLASS: Record<SaveAllDetailLine["kind"], string> = {
	failed: "save-all-view__failed-item",
	skipped: "save-all-view__failed-item",
	more: "save-all-view__failed-item save-all-view__failed-item--more",
};

const DETAIL_MARKER_CLASS: Partial<Record<SaveAllDetailLine["kind"], string>> = {
	failed: "save-all-view__marker save-all-view__marker--failed",
	skipped: "save-all-view__marker save-all-view__marker--skipped",
};

type ListError = { title: string; body: string; retry?: () => void };

type CollectionRequest = Extract<PopupMessage, { type: "load-page" | "load-sort" }>;

function elementById(id: string): HTMLElement {
	const element = document.getElementById(id);
	if (!element) throw new Error(`${id} element not found`);
	return element;
}

function iconElement(input: { name: IconName; className: string }): HTMLSpanElement {
	const holder = document.createElement("span");
	holder.className = input.className;
	holder.setAttribute("aria-hidden", "true");
	holder.innerHTML = iconSvg(input.name);
	return holder;
}

function screenReaderText(text: string): HTMLSpanElement {
	const span = document.createElement("span");
	span.className = "sr-only";
	span.textContent = text;
	return span;
}

function inFlightDots(): HTMLSpanElement {
	const dots = document.createElement("span");
	dots.className = "in-flight-dots";
	dots.setAttribute("aria-hidden", "true");
	for (let index = 0; index < 3; index += 1) dots.appendChild(document.createElement("span"));
	return dots;
}

function lowerFirst(text: string): string {
	return text.charAt(0).toLowerCase() + text.slice(1);
}

export function initPopup(deps: {
	browser: PopupBrowser;
	appDomains: readonly string[];
	logger: Logger;
	views: Readonly<Record<SupportedLocale, string>>;
}): void {
	const { browser, appDomains, logger } = deps;

	const locale = extensionLocale();
	document.documentElement.lang = locale;
	document.body.innerHTML = deps.views[locale];
	document.body.classList.remove("popup-shell");

	const suppressed: ContentShortcuts = {
		save: DEFAULT_SAVE_SHORTCUT,
		saveAll: DEFAULT_SAVE_ALL_SHORTCUT,
	};

	installShortcuts(document, [
		{ matches: (event) => suppressed.save !== null && matchesShortcut(suppressed.save)(event) },
		{ matches: (event) => suppressed.saveAll !== null && matchesShortcut(suppressed.saveAll)(event) },
	]);

	function showView(id: string) {
		document.querySelectorAll<HTMLElement>(".view").forEach((view) => {
			view.hidden = true;
		});
		elementById(id).hidden = false;
	}

	const paintAfterDelay = initPaintAfterDelay({
		setTimeoutFn: (callback, ms) => window.setTimeout(callback, ms),
		clearTimeoutFn: (id) => window.clearTimeout(id),
		delayMs: LIST_SKELETON_DELAY_MS,
	});

	/** Isolated boundary wrapper: the single contained assertion for the untyped
	 * response, so call sites stay free of `as`. */
	function send<M extends PopupMessage>(message: M): Promise<PopupReplyFor<M>> {
		return browser.runtime.sendMessage(message) as Promise<PopupReplyFor<M>>;
	}

	async function performLogout() {
		await send({ type: "logout" });
		showLoginPrompt();
	}

	function showLoginPrompt() {
		showView("login-view");
		void send({ type: "login-prompt-shown" }).catch(() => {});
	}

	function isNotLoggedIn(result: { ok: boolean; reason?: string }): boolean {
		return !result.ok && result.reason === "not-logged-in";
	}

	let currentItems: ReadingListItem[] = [];
	let pageList: PageDescriptor[] = [];
	let currentTotal: CollectionTotal | undefined;
	let currentReadlist: CollectionReadlist | undefined;
	let currentSort: SortDescriptor[] = [];
	let listBusy = false;

	function adoptCollection(page: CollectionPage): void {
		currentItems = page.items;
		pageList = page.pages;
		currentTotal = page.total;
		currentReadlist = page.readlist;
		currentSort = page.sort;
	}

	async function whileListPending<T>(work: () => Promise<T>): Promise<T> {
		const linkList = elementById("link-list");
		const pagination = elementById("pagination");
		linkList.classList.add("list-view__links--pending");
		linkList.setAttribute("aria-busy", "true");
		pagination.classList.add("pagination--pending");
		try {
			return await work();
		} finally {
			linkList.classList.remove("list-view__links--pending");
			linkList.setAttribute("aria-busy", "false");
			pagination.classList.remove("pagination--pending");
		}
	}

	function stepControl(step: {
		className: string;
		icon: IconName;
		label: string;
		target: number | undefined;
	}): HTMLElement {
		const icon = iconElement({ name: step.icon, className: "pagination__step-icon" });
		const label = screenReaderText(step.label);
		const target = step.target;
		if (target === undefined) {
			const disabled = document.createElement("span");
			disabled.className = `pagination__step ${step.className} pagination__step--disabled`;
			disabled.setAttribute("aria-disabled", "true");
			disabled.append(icon, label);
			return disabled;
		}
		const button = document.createElement("button");
		button.type = "button";
		button.className = `pagination__step ${step.className}`;
		button.append(icon, label);
		button.addEventListener("click", () => {
			void followCollection({ type: "load-page", index: target });
		});
		return button;
	}

	function showPressedPage(pressed: HTMLElement): void {
		const pagination = elementById("pagination");
		for (const current of Array.from(pagination.querySelectorAll(".pagination__page--current"))) {
			current.classList.remove("pagination__page--current");
			current.removeAttribute("aria-current");
		}
		pressed.classList.add("pagination__page--current");
	}

	function renderPagination(view: PaginationView) {
		const pagination = elementById("pagination");

		pagination.replaceChildren();
		pagination.hidden = view.hidden;
		if (view.hidden) return;

		pagination.appendChild(
			stepControl({
				className: "pagination__step--previous",
				icon: "chevron-left",
				label: t("popup.pagination.previous"),
				target: view.previous,
			}),
		);

		for (const page of view.pages) {
			if ("gap" in page) {
				const gap = document.createElement("span");
				gap.className = "pagination__gap";
				gap.append(iconElement({ name: "ellipsis", className: "pagination__gap-icon" }), screenReaderText("…"));
				pagination.appendChild(gap);
				continue;
			}
			if (page.active) {
				const current = document.createElement("span");
				current.className = "pagination__page pagination__page--current";
				current.setAttribute("aria-current", "page");
				current.textContent = page.label;
				pagination.appendChild(current);
				continue;
			}
			const pageButton = document.createElement("button");
			pageButton.type = "button";
			pageButton.className = "pagination__page";
			pageButton.textContent = page.label;
			pageButton.addEventListener("click", () => {
				if (listBusy) return;
				showPressedPage(pageButton);
				void followCollection({ type: "load-page", index: page.index });
			});
			pagination.appendChild(pageButton);
		}

		pagination.appendChild(
			stepControl({
				className: "pagination__step--next",
				icon: "chevron-right",
				label: t("popup.pagination.next"),
				target: view.next,
			}),
		);
	}

	function renderRow(item: ReadingListItem): HTMLElement {
		const row = document.createElement("div");
		row.className = "list-view__row";

		const itemLink = document.createElement("a");
		itemLink.className = "list-view__item";
		itemLink.target = "_blank";
		itemLink.rel = "noopener noreferrer";

		const title = document.createElement("span");
		title.className = "list-view__item-title";
		title.textContent = item.title;
		title.title = item.title;

		const meta = document.createElement("span");
		meta.className = "list-view__meta";

		for (const fact of rowFacts(item)) {
			const factElement = document.createElement("span");
			factElement.className = FACT_CLASS[fact.kind];
			factElement.title = fact.text;
			const text = document.createElement("span");
			text.className = "list-view__fact-text";
			text.textContent = fact.text;
			factElement.append(iconElement({ name: fact.iconName, className: "list-view__fact-icon" }), text);
			meta.appendChild(factElement);
		}

		itemLink.append(title, meta);
		row.appendChild(itemLink);

		const controls = document.createElement("div");
		controls.className = "list-view__controls";

		// One control per advertised SEMANTIC link — loop the item's link
		// descriptors generically. `read` (row-anchor presentation) drives the
		// row's primary open anchor; any other semantic rel renders as a standalone
		// link control, so a future rel (e.g. `summary`) renders with no popup
		// change. Presentation comes from the one client-side rel map, never a
		// per-rel `if`.
		for (const link of item.links.filter(isUserControlLink)) {
			if (linkPresentation(link.rel) === "row-anchor") {
				itemLink.href = link.href;
				continue;
			}
			const control = document.createElement("a");
			control.className = "btn btn--neutral btn--s list-view__control";
			control.href = link.href;
			control.target = "_blank";
			control.rel = "noopener noreferrer";
			control.textContent = linkLabel(link);
			controls.appendChild(control);
		}

		// One control per advertised affordance — loop the item's action
		// descriptors and render a button each. No per-capability boolean and no
		// hardcoded "does the client know action X" check, so a newly-advertised
		// server action renders here with no popup change.
		for (const action of item.actions.filter(isUserControl)) {
			const button = document.createElement("button");
			button.type = "button";
			button.className = ACTION_CLASS_BY_VARIANT[actionVariant(action.name)];
			const label = actionLabel(action);
			const content = document.createElement("span");
			content.className = "list-view__control-label";
			content.setAttribute("aria-hidden", "true");
			content.textContent = label;
			button.append(content, screenReaderText(label), inFlightDots());
			button.addEventListener("click", async () => {
				if (listBusy) return;
				listBusy = true;
				button.classList.add("list-view__control--pending");
				try {
					await whileListPending(async () => {
						const result = await send({
							type: "invoke-action",
							id: item.id,
							name: action.name,
						});

						if (isNotLoggedIn(result)) {
							showLoginPrompt();
							return;
						}

						if (result.ok && result.value.ok) {
							/** The mutation answered with the list as it now stands, page list
							 * and all, so the reader lands wherever that answer says — there is
							 * no page counter here to reconcile against it. */
							adoptCollection(result.value);
							renderLinks(filterItems());
						} else if (result.ok) {
							/** not-found: the item was removed elsewhere or the server no
							 * longer advertises this action. Reload so the stale phantom row
							 * drops instead of lingering until the popup is reopened. */
							await loadAllItems();
						} else {
							/** Generic failure (server 5xx / transient network) — the
							 * not-logged-in case already returned above. The action didn't
							 * apply and the row is unchanged, so surface an error. */
							setListError({
								title: t("popup.listError.actionFailedTitle", { action: lowerFirst(label) }),
								body: t("popup.listError.actionFailedBody"),
							});
						}
					});
				} finally {
					button.classList.remove("list-view__control--pending");
					listBusy = false;
				}
			});
			controls.appendChild(button);
		}

		if (controls.childElementCount > 0) row.appendChild(controls);
		return row;
	}

	function renderListHeader(): void {
		const view = buildListHeaderView({ total: currentTotal, readlist: currentReadlist, sort: currentSort });
		const header = elementById("list-header");
		const readlist = header.querySelector<HTMLElement>(".list-view__readlist");
		assert(readlist, "list readlist element not found");
		readlist.textContent = view.readlistLabel ?? "";
		readlist.hidden = view.readlistLabel === null;
		const count = header.querySelector(".list-view__count");
		if (!count) throw new Error("list count element not found");
		count.textContent = view.countLabel ?? "";

		const sortButton = elementById("sort-button");
		const sort = view.sort;
		sortButton.replaceChildren();
		sortButton.onclick = null;
		sortButton.hidden = sort === null;
		if (sort !== null) {
			sortButton.append(sort.label, iconElement({ name: sort.iconName, className: "list-view__sort-icon" }));
			sortButton.onclick = () => {
				void followCollection({ type: "load-sort", index: sort.toggleIndex });
			};
		}

		header.hidden = view.readlistLabel === null && view.countLabel === null && sort === null;
	}

	function setNoMatches(shown: boolean): void {
		const noMatches = elementById("no-matches");
		const message = shown ? String(noMatches.dataset.message) : "";
		if (noMatches.textContent !== message) noMatches.textContent = message;
	}

	function renderLinks(items: ReadingListItem[]) {
		const linkList = elementById("link-list");
		const emptyList = elementById("empty-list");
		const search = document.querySelector<HTMLElement>(".list-view__search");
		if (!search) throw new Error("list search element not found");

		linkList.replaceChildren();
		emptyList.hidden = true;
		setListError(null);

		if (currentItems.length === 0) {
			search.hidden = true;
			setNoMatches(false);
			elementById("list-header").hidden = true;
			emptyList.hidden = false;
			renderPagination(buildPaginationView([]));
			return;
		}

		search.hidden = false;
		renderListHeader();
		setNoMatches(items.length === 0);

		if (items.length === 0) {
			renderPagination(buildPaginationView(visiblePageList()));
			return;
		}

		for (const item of items) {
			linkList.appendChild(renderRow(item));
		}

		renderPagination(buildPaginationView(visiblePageList()));
	}

	function filterQuery(): string {
		const filterInput = document.getElementById("filter-input");
		if (!(filterInput instanceof HTMLInputElement)) throw new Error("filter-input element not found");
		return filterInput.value;
	}

	function filterItems(): ReadingListItem[] {
		return filterByQuery(currentItems, filterQuery());
	}

	/** No pager while a filter is on: the filter searches the page in hand, so
	 * offering the other pages would promise the reader results from pages it never
	 * looked at. */
	function visiblePageList(): PageDescriptor[] {
		return filterQuery() === "" ? pageList : [];
	}

	async function loadAllItems(): Promise<"loaded" | "failed" | "logged-out"> {
		const result = await send({
			type: "get-all-items",
		});

		if (isNotLoggedIn(result)) {
			showLoginPrompt();
			return "logged-out";
		}

		if (!result.ok) {
			setListError(listLoadFailed());
			return "failed";
		}

		adoptCollection(result.value);
		renderLinks(filterItems());
		return "loaded";
	}

	async function followCollection(request: CollectionRequest): Promise<void> {
		if (listBusy) return;
		listBusy = true;
		try {
			await whileListPending(() => fetchCollection(request));
		} finally {
			listBusy = false;
			renderPagination(buildPaginationView(visiblePageList()));
		}
	}

	async function fetchCollection(request: CollectionRequest): Promise<void> {
		const result = await send(request);

		if (isNotLoggedIn(result)) {
			showLoginPrompt();
			return;
		}

		if (!result.ok) {
			setListError(listLoadFailed());
			return;
		}

		if ("pageList" in result.value) {
			await loadAllItems();
			return;
		}

		adoptCollection(result.value);
		renderLinks(filterItems());
	}

	function setListWarning(message: string | null): void {
		const warningEl = elementById("list-warning");
		const messageEl = warningEl.querySelector(".alert__message");
		if (!messageEl) throw new Error("list warning message element not found");
		messageEl.textContent = message ?? "";
		warningEl.hidden = !message;
	}

	// Each caller passes its own message so the surface never shows a stale one — a
	// failed action and a failed load read differently. Error counterpart of
	// setListWarning.
	function setListError(error: ListError | null): void {
		elementById("list-error-title").textContent = error === null ? "" : error.title;
		elementById("list-error-body").textContent = error === null ? "" : error.body;
		const retryButton = elementById("list-error-retry");
		retryButton.onclick = error?.retry ?? null;
		retryButton.hidden = error?.retry === undefined;
		elementById("list-error").hidden = error === null;
	}

	function listLoadFailed(): ListError {
		return {
			title: t("popup.listError.loadFailedTitle"),
			body: t("popup.listError.loadFailedBody"),
			retry: () => {
				void showListView().catch(showListLoadFailure);
			},
		};
	}

	function setSaveFailure(retry: (() => void) | null): void {
		elementById("saving-view").setAttribute("aria-busy", String(retry === null));
		elementById("saving-progress").hidden = retry !== null;
		elementById("saving-status").hidden = retry !== null;
		elementById("save-failure").hidden = retry === null;
		elementById("save-retry-button").onclick = retry;
	}

	function showSaving(): void {
		setSaveFailure(null);
		showView("saving-view");
	}

	function showListLoadFailure(error: unknown): void {
		logger.error("Failed to initialize popup", { error: error });
		showView("list-view");
		setListError(listLoadFailed());
	}

	// Server-driven messages: the extension knows only how to render them, never
	// what they mean. A shared helper makes every rendering decision; this glue
	// only paints it. The body is server-authored HTML, injected as HTML and
	// trusted by contract.
	function renderMessages(id: "messages" | "save-all-notice", notice?: SaveNotice): void {
		const container = elementById(id);
		const view = buildMessageView(notice?.messages ?? []);
		container.replaceChildren();
		container.setAttribute("role", view.role);
		for (const item of view.items) {
			const alert = document.createElement("div");
			alert.className = item.className;
			const content = document.createElement("div");
			content.className = "alert__content";
			const message = document.createElement("div");
			message.className = "alert__message";
			message.innerHTML = item.html;
			if (notice?.related && item === view.items.at(-1)) {
				const link = document.createElement("a");
				link.href = notice.related.href;
				link.textContent = notice.related.title;
				link.target = "_blank";
				link.rel = "noopener noreferrer";
				message.append(" ", link);
			}
			content.appendChild(message);
			alert.append(iconElement({ name: item.iconName, className: "alert__icon" }), content);
			container.appendChild(alert);
		}
		container.hidden = view.hidden;
	}

	/** Paints the outcome the server described: its messages, then one control per
	 * semantic link it offered. Nothing here is client-authored copy, and only the
	 * reader choosing the list surface fetches the collection. */
	function renderSavedView(saved: { item: ReadingListItem; messages: Message[] }): void {
		const lines = document.getElementById("saved-messages");
		if (lines) {
			lines.replaceChildren();
			for (const line of buildSavedView(saved.messages)) {
				const el = document.createElement("p");
				el.className = line.className;
				el.innerHTML = line.html;
				lines.appendChild(el);
			}
		}
		const affordances = document.getElementById("saved-affordances");
		if (!affordances) return;
		affordances.replaceChildren();
		for (const link of saved.item.links.filter(isUserControlLink)) {
			const presentation = linkPresentation(link.rel);
			if (presentation === "row-anchor") continue;
			const control =
				presentation === "list-view"
					? document.createElement("button")
					: document.createElement("a");
			control.className = "btn btn--neutral";
			control.textContent = linkLabel(link);
			if (control instanceof HTMLAnchorElement) {
				control.href = link.href;
				control.target = "_blank";
				control.rel = "noopener noreferrer";
			} else {
				control.type = "button";
				control.addEventListener("click", () => {
					void showListView().catch(showListLoadFailure);
				});
			}
			affordances.appendChild(control);
		}
	}

	async function loadThenRevealList(): Promise<void> {
		const outcome = await paintAfterDelay({
			paint: () => showView("list-skeleton-view"),
			load: loadAllItems,
		});
		if (outcome === "logged-out") return;
		showView("list-view");
	}

	async function showListView() {
		setListWarning(null);
		renderMessages("messages");
		await loadThenRevealList();
	}

	async function readExplicitTarget(): Promise<PendingTarget | null> {
		const stored = await browser.storage.session.get("pendingTarget");
		const pending = parsePendingTarget(stored.pendingTarget);
		if (pending) {
			await browser.storage.session.remove("pendingTarget").catch(() => {});
			return pending;
		}

		const params = new URLSearchParams(window.location.search);
		const paramUrl = params.get("url");
		if (paramUrl) return { url: paramUrl, title: params.get("title") ?? paramUrl };
		return null;
	}

	async function queryActiveTab(): Promise<{ target: PendingTarget; windowTabs: { windowId: number }[] }> {
		const tabs = await browser.tabs.query({ active: true, currentWindow: true });
		const tab = tabs[0];
		if (!tab?.url) throw new Error("No active tab or URL parameters");
		return { target: { url: tab.url, title: tab.title ?? tab.url, tabId: tab.id }, windowTabs: tabs };
	}

	async function saveOrShowList(target: PendingTarget) {
		if (isAppUrl({ tabUrl: target.url, appDomains })) {
			showView("list-skeleton-view");
			await showListView();
			return;
		}

		await saveTarget(target);
	}

	async function saveAndShowList() {
		const explicit = await readExplicitTarget();
		await saveOrShowList(explicit ?? (await queryActiveTab()).target);
	}

	async function saveTarget(target: PendingTarget) {
		showSaving();

		let saveResult: GuardedResult<SaveUrlResult>;
		try {
			saveResult = await send({
				type: "save-current-tab",
				url: target.url,
				title: target.title,
				tabId: target.tabId,
			});
		} catch (error) {
			logger.error("Failed to save the current tab", { error: error });
			setSaveFailure(() => void saveTarget(target));
			return;
		}

		if (isNotLoggedIn(saveResult)) {
			showLoginPrompt();
			return;
		}

		if (!saveResult.ok) {
			setSaveFailure(() => void saveTarget(target));
			return;
		}

		if (saveResult.value.ok) {
			renderSavedView(saveResult.value);
			showView("saved-view");
			performance.mark(SAVE_RENDERED_MARK);
			return;
		}

		if ("reason" in saveResult.value && saveResult.value.reason === "not-saveable") {
			adoptCollection(saveResult.value);
			showView("list-view");
			renderMessages("messages");
			setListWarning(saveResult.value.warning?.message ?? null);
			renderLinks(filterItems());
		}

		if ("messages" in saveResult.value) {
			/** Interceptor: the server refused the save with messages to show.
			 * Render them and drop the user into their list — existing items stay
			 * manageable, but the new link was not saved. The two server-message
			 * channels are mutually exclusive, so clear the warning one. */
			setListWarning(null);
			renderMessages("messages", saveResult.value);
			await loadThenRevealList();
		}
	}

	function paintSaveAllSummary(element: HTMLElement, summary: string): void {
		element.replaceChildren();
		summary.split(" \u00B7 ").forEach((fact, index) => {
			if (index > 0) element.append(" \u00B7 ");
			const span = document.createElement("span");
			span.className = "save-all-view__fact";
			span.textContent = fact;
			element.append(span);
		});
	}

	function renderSaveAllDetailLines(list: HTMLElement, lines: SaveAllDetailLine[]): void {
		for (const line of lines) {
			const item = document.createElement("li");
			item.className = DETAIL_LINE_CLASS[line.kind];
			const markerClass = DETAIL_MARKER_CLASS[line.kind];
			if (markerClass !== undefined) item.appendChild(iconElement({ name: "x", className: markerClass }));
			const text = document.createElement("span");
			text.textContent = line.text;
			item.appendChild(text);
			list.append(item);
		}
		list.hidden = lines.length === 0;
	}

	let provisionalCount: number | null = null;

	function resetSaveAllView(): void {
		provisionalCount = null;
		elementById("save-all-progress").hidden = false;
		elementById("save-all-summary").textContent = "";
		elementById("save-all-too-big").hidden = true;
		elementById("save-all-failed").replaceChildren();
		elementById("save-all-failed").hidden = true;
		elementById("save-all-failure").hidden = true;
		elementById("save-all-view-readlist").hidden = true;
		paintSaveAllView(buildSaveAllView({ provisionalCount, run: null }));
		showView("save-all-view");
	}

	function showSaveAllFailure(): void {
		elementById("save-all-progress").hidden = true;
		elementById("save-all-progress").setAttribute("aria-busy", "false");
		elementById("save-all-failure-title").textContent = BULK_SAVE_FAILED_TITLE;
		elementById("save-all-failure").hidden = false;
		elementById("save-all-view-readlist").hidden = false;
		showView("save-all-view");
	}

	function paintSaveAllView(view: SaveAllView): void {
		const saving = view.kind === "saving";
		const count = elementById("save-all-count");
		const pending = [count, elementById("save-all-hint"), elementById("save-all-continue")];
		elementById("save-all-progress").setAttribute("aria-busy", String(view.ariaBusy));
		elementById("save-all-title").textContent = view.title;
		elementById("save-all-count-text").textContent = view.countLine;
		for (const element of pending) {
			element.hidden = !saving;
			element.classList.toggle("save-all-view__pending", !view.revealPending);
		}
		count.classList.toggle("save-all-view__pending", view.countLine === "");
		paintSaveAllSummary(elementById("save-all-summary"), view.summary);
		const tooBigEl = elementById("save-all-too-big");
		tooBigEl.textContent = view.tooBig ?? "";
		tooBigEl.hidden = view.tooBig === null;
		renderMessages("save-all-notice", view.notice);
		const failedListEl = elementById("save-all-failed");
		failedListEl.replaceChildren();
		renderSaveAllDetailLines(failedListEl, view.detailLines);
		elementById("save-all-view-readlist").hidden = !view.showReadlist;
	}

	function paintSaveAllRun(run: BulkSaveRun): void {
		const view = buildSaveAllView({ provisionalCount, run });
		if (view.kind === "login") {
			showLoginPrompt();
			return;
		}
		if (view.kind === "failed") {
			showSaveAllFailure();
			return;
		}
		paintSaveAllView(view);
		showView("save-all-view");
	}

	async function sendSaveAll<T>(
		message: SaveAllMessage,
		schema: ZodType<T>,
	): Promise<T | Lost> {
		try {
			const parsed = schema.safeParse(await browser.runtime.sendMessage(message));
			return parsed.success ? parsed.data : LOST;
		} catch (error) {
			logger.error("Lost the save-all reply", { error: error });
			return LOST;
		}
	}

	const follower = initSaveAllFollower({
		sendFollow: (runId) => sendSaveAll({ type: "follow-save-all", runId }, FollowSaveAllReplySchema),
		sendAcknowledge: (runId) => sendSaveAll({ type: "acknowledge-save-all", runId }, AcknowledgeSaveAllReplySchema),
		paint: paintSaveAllRun,
		showFailure: showSaveAllFailure,
		showLogin: showLoginPrompt,
		mark: () => performance.mark(SAVE_ALL_RENDERED_MARK),
		logger,
	});

	browser.storage.onChanged.addListener((changes, areaName) => {
		if (areaName !== "session" || !(BULK_SAVE_RUNS_KEY in changes)) return;
		follower.recordsChanged(parseBulkSaveRuns(changes[BULK_SAVE_RUNS_KEY]?.newValue));
	});

	async function startSaveAll(): Promise<void> {
		const runId = BulkSaveRunIdSchema.parse(crypto.randomUUID());
		follower.bind(runId);
		resetSaveAllView();
		let request: SaveAllMessage;
		try {
			const tabs = await browser.tabs.query({ currentWindow: true });
			const { saveable, skipped } = classifyTabs(tabs, appDomains);
			provisionalCount = saveable.length;
			paintSaveAllView(buildSaveAllView({ provisionalCount, run: null }));
			request = { type: "save-all-tabs", runId, windowId: windowIdOf(tabs), tabs: saveable, skipped };
		} catch (error) {
			logger.error("Failed to save all tabs", { error: error });
			showSaveAllFailure();
			return;
		}
		const reply = await sendSaveAll(request, SaveAllStartReplySchema);
		await follower.started({ runId, reply });
	}

	async function revealSaveAllTabs() {
		const stored = await browser.storage.local.get(
			ADVERTISED_CAPABILITIES_STORAGE_KEY,
		);
		const advertised = advertisesBulkSave(
			parseStoredCapabilities(stored[ADVERTISED_CAPABILITIES_STORAGE_KEY]),
		);
		const tabs = await browser.tabs.query({ currentWindow: true });
		const { saveable, skipped } = classifyTabs(tabs, appDomains);
		const count = document.querySelector(".list-view__save-all-count");
		if (count) count.textContent = saveAllTabsLabel(saveable.length + skipped.length);
		const button = document.getElementById("save-all-tabs-button");
		if (button) button.hidden = !advertised;
		const hint = document.getElementById("save-all-shortcut-hint");
		if (hint) hint.hidden = !advertised;
	}

	async function bootstrap() {
		const stored = await browser.storage.session.get(["pendingBulkSave", BULK_SAVE_RUNS_KEY]);
		if (stored.pendingBulkSave) {
			await browser.storage.session.remove("pendingBulkSave").catch(() => {});
			await startSaveAll();
			return;
		}
		const explicit = await readExplicitTarget();
		if (explicit) {
			await saveOrShowList(explicit);
			return;
		}
		const active = await queryActiveTab();
		const route = routeToolbarOpen({
			runs: parseBulkSaveRuns(stored[BULK_SAVE_RUNS_KEY]),
			activeTab: { url: active.target.url, tabId: active.target.tabId, windowId: windowIdOf(active.windowTabs) },
		});
		if (route.kind === "follow") {
			resetSaveAllView();
			await follower.followRun(route.run);
			return;
		}
		await saveOrShowList(active.target);
	}

	elementById("login-button").addEventListener("click", async () => {
		const loginError = elementById("login-error");
		loginError.hidden = true;

		try {
			const result = await send({ type: "login" });
			if (!result.ok) {
				logger.error("Sign-in failed", { reason: result.reason, error: result.error });
				loginError.hidden = false;
				return;
			}
		} catch (err) {
			logger.error("Sign-in failed", { error: err });
			loginError.hidden = false;
			return;
		}

		showSaving();
		await saveAndShowList().catch(showListLoadFailure);
	});

	elementById("save-all-tabs-button").addEventListener("click", () => {
		startSaveAll().catch((error) => {
			logger.error("Failed to save all tabs", { error: error });
			showSaveAllFailure();
		});
	});

	elementById("save-all-continue").addEventListener("click", () => {
		window.close();
	});

	elementById("logout-button").addEventListener("click", performLogout);

	elementById("filter-input").addEventListener("input", () => {
		renderLinks(filterItems());
	});

	function paintShortcutHint(hint: {
		id: string;
		lead: string;
		segments: string[];
		trail: string;
	}): void {
		const element = document.getElementById(hint.id);
		if (!element) return;
		element.replaceChildren(document.createTextNode(hint.lead));
		hint.segments.forEach((segment, index) => {
			if (index > 0) element.appendChild(document.createTextNode("+"));
			const key = document.createElement("kbd");
			key.className = "shortcut-hint__key";
			key.textContent = segment;
			element.appendChild(key);
		});
		element.appendChild(document.createTextNode(hint.trail));
	}

	/** Read straight from the browser rather than the binding the background cached:
	 * the popup can open before the worker has woken to refresh that cache, and a
	 * hint naming a key the user no longer has is worse than no hint. */
	async function renderShortcutHints() {
		const bindings = commandBindingsFromGetAll(await browser.commands.getAll());
		const mac = isMacPlatform(navigator);

		paintShortcutHint({
			id: "save-shortcut-hint",
			lead: t("popup.shortcutHint.save.before"),
			segments: shortcutHintSegments({ stored: bindings.save, fallback: DEFAULT_SAVE_SHORTCUT, mac }),
			trail: t("popup.shortcutHint.save.after"),
		});
		paintShortcutHint({
			id: "save-all-shortcut-hint",
			lead: t("popup.shortcutHint.saveAll.before"),
			segments: shortcutHintSegments({ stored: bindings.saveAll, fallback: DEFAULT_SAVE_ALL_SHORTCUT, mac }),
			trail: t("popup.shortcutHint.saveAll.after"),
		});

		suppressed.save = resolveShortcut({ stored: bindings.save, fallback: DEFAULT_SAVE_SHORTCUT });
		suppressed.saveAll = resolveShortcut({ stored: bindings.saveAll, fallback: DEFAULT_SAVE_ALL_SHORTCUT });
	}

	renderShortcutHints().catch((error) =>
		logger.error("Failed to read command shortcuts", { error: error }),
	);

	revealSaveAllTabs().catch((error) =>
		logger.error("Failed to read advertised capabilities", { error: error }),
	);

	bootstrap().catch(showListLoadFailure);
}
