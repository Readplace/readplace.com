import { formatTagOf } from "@packages/translations/locale";
import { extensionCopy, extensionLocale } from "../extension-locale";
import { type WindowId, WindowIdSchema } from "../domain/window-id";
import { isAppUrl } from "./is-app-url";
import type { BulkSaveResult } from "../reading-list/reading-list.types";

/** A saveable tab the popup hands to the background for bulk capture: a real
 * http(s) page that isn't Readplace's own. `tabId` lets the background message
 * the tab's content script to capture its DOM; `title` seeds the page entry. */
export type SaveableTab = { url: string; title: string; tabId?: number };

const { t, tPlural } = extensionCopy;

const SKIP_REASON_APP_PAGE = "Readplace's own pages aren't saved";
const SKIP_REASON_DUPLICATE = "Already open in another tab";

export const isWebPageUrl = (url: string | undefined): url is string => typeof url === "string" && /^https?:/i.test(url);

/** The saveable subset of a window's tabs. Duplicate URLs collapse to the
 * first tab seen (the save is idempotent on userId:url server-side), so two
 * tabs on one URL save, count, and capture once. */
export function classifyTabs(
	tabs: readonly { id?: number; url?: string; title?: string; pendingUrl?: string }[],
	appDomains: readonly string[],
): { saveable: SaveableTab[]; skipped: { tabId: number | null; reason: string }[] } {
	const seen = new Set<string>();
	const saveable: SaveableTab[] = [];
	const skipped: { tabId: number | null; reason: string }[] = [];
	for (const tab of tabs) {
		const tabId = tab.id ?? null;
		const url = tab.url || tab.pendingUrl;
		if (!isWebPageUrl(url)) continue;
		if (isAppUrl({ tabUrl: url, appDomains })) {
			skipped.push({ tabId, reason: SKIP_REASON_APP_PAGE });
			continue;
		}
		if (seen.has(url)) {
			skipped.push({ tabId, reason: SKIP_REASON_DUPLICATE });
			continue;
		}
		seen.add(url);
		saveable.push({ url, title: tab.title ?? url, tabId: tab.id });
	}
	return { saveable, skipped };
}

export function windowIdOf(tabs: readonly { windowId: number }[]): WindowId {
	return WindowIdSchema.parse(tabs[0]?.windowId);
}

export function savingTabsTitle(count: number): string {
	if (count === 0) return t("popup.saveAll.title.saving");
	return tPlural("popup.saveAll.title.savingCount", { count });
}

export function saveAllTabsLabel(tabCount: number): string {
	return tPlural("popup.saveAll.button", { count: tabCount });
}

/** Folds the server's bulk-save summary into the popup's title, summary line and
 * an optional "too big" detail line. The tabs filtered out before the request
 * (clientSkipped = tabCount - saveableCount) never reached the server, so they
 * are added to its skipped count; a Failed segment is appended only when the
 * server reports failures; the too-big line lists pages whose captured content
 * was over the per-page cap and so were saved as links only. */
export function summarizeBulkSave(params: {
	result: BulkSaveResult;
	tabCount: number;
	saveableCount: number;
}): { title: string; summary: string; tooBig: string | null } {
	const clientSkipped = params.tabCount - params.saveableCount;
	const skipped = params.result.skipped + clientSkipped;
	const segments = [t("popup.saveAll.summary.saved", { count: params.result.saved - params.result.alreadySaved })];
	if (params.result.alreadySaved > 0)
		segments.push(t("popup.saveAll.summary.alreadySaved", { count: params.result.alreadySaved }));
	segments.push(t("popup.saveAll.summary.skipped", { count: skipped }));
	if (params.result.failed > 0) segments.push(t("popup.saveAll.summary.failed", { count: params.result.failed }));
	if (params.result.queued > 0) segments.push(t("popup.saveAll.summary.queued", { count: params.result.queued }));
	if (params.result.pendingRetry > 0)
		segments.push(t("popup.saveAll.summary.retrying", { count: params.result.pendingRetry }));
	const summary = segments.join(" · ");
	const tooBig =
		params.result.tooBig.length > 0
			? t("popup.saveAll.tooBig.message", {
					pages: new Intl.ListFormat(formatTagOf(extensionLocale()), { type: "conjunction", style: "narrow" }).format(
						params.result.tooBig.map((page) => t("popup.saveAll.tooBig.page", { url: page.url, mb: page.mb })),
					),
				})
			: null;
	return {
		title: params.result.unauthorized ? t("popup.saveAll.title.signedOut") : t("popup.saveAll.title.saved"),
		summary,
		tooBig,
	};
}

const MAX_LISTED_FAILED_URLS = 5;
const MAX_LISTED_SKIP_REASONS = 5;

export type SaveAllDetailLine = { kind: "failed" | "skipped" | "more"; text: string };

/** Failures stay per-URL so the reader knows which tabs to retry; skips
 * collapse to their distinct reasons, because a skipped tab isn't coming back
 * and the only actionable fact is why its kind was left behind. */
export function buildSaveAllDetailLines(result: {
	failedUrls: readonly { url: string }[];
	skippedUrls: readonly { url: string; code: string; message?: string }[];
	clientSkipReasons: readonly string[];
}): SaveAllDetailLine[] {
	const failedLines = result.failedUrls.map((entry): SaveAllDetailLine => ({ kind: "failed", text: t("popup.saveAll.detail.failedUrl", { url: entry.url }) }));
	const lines = failedLines.slice(0, MAX_LISTED_FAILED_URLS);
	const moreFailed = failedLines.length - lines.length;
	if (moreFailed > 0) lines.push({ kind: "more", text: t("popup.saveAll.detail.moreFailed", { count: moreFailed }) });

	const reasons = new Set<string>(result.clientSkipReasons);
	for (const entry of result.skippedUrls) {
		if (entry.message !== undefined) reasons.add(entry.message);
	}
	lines.push(...[...reasons].slice(0, MAX_LISTED_SKIP_REASONS).map((reason): SaveAllDetailLine => ({ kind: "skipped", text: reason })));
	if (reasons.size > MAX_LISTED_SKIP_REASONS) lines.push({ kind: "more", text: t("popup.saveAll.detail.moreReasons") });
	return lines;
}

/** Set the instant the popup paints the summary above. The perf suite reads it
 * against the popup document's own navigation start, so one sample spans the
 * whole bulk critical path — enumerating the window, capturing every tab, and
 * every chunked request — and none of the WebDriver round trips spent watching
 * it. */
export const SAVE_ALL_RENDERED_MARK = "save-all-rendered";
