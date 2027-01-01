import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type ReadlistSlug, UNREAD_CHECK_RULE, type UnreadCheckView } from "@packages/domain/readlist";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import { formatTagOf } from "@packages/translations/locale";
import { currentReaderLocale, readerTranslator } from "@packages/translations/reader-locale";
import { type AlertContent, type AppSurface, render, renderAlert, toAbsoluteDateTime, withSurface } from "@packages/web-shell";
import { readlistPreferencesPath } from "./readlist.url";

const TEMPLATE = readFileSync(join(__dirname, "readlist-smart-unread.template.html"), "utf-8");
const LIMIT_TEMPLATE = readFileSync(join(__dirname, "readlist-smart-unread-limit.template.html"), "utf-8");

export const READLIST_SMART_UNREAD_SECTION_ID = "readlist-smart-unread";

export function readlistSmartUnreadPath(slug: ReadlistSlug): string {
	return `${readlistPreferencesPath(slug)}/smart/unread`;
}

type CountedView = Extract<UnreadCheckView, { checked: number }>;

const { t, tPlural } = readerTranslator(hutchReadlist);

function formatted(count: number): string {
	return new Intl.NumberFormat(formatTagOf(currentReaderLocale())).format(count);
}

function counted(key: "leftOut" | "unchecked", count: number): string[] {
	return count === 0 ? [] : [tPlural(`readlistSmart.unread.${key}`, { count, formatted: formatted(count) })];
}

function partial(view: CountedView): string[] {
	if (view.total === undefined) return [];
	return [
		tPlural("readlistSmart.unread.partial", {
			count: view.total,
			checked: formatted(view.checked),
			total: formatted(view.total),
			added: formatted(view.added),
		}),
	];
}

function progress(view: CountedView): string {
	if (view.total === undefined) return "";
	return t("readlistSmart.unread.progress", {
		checked: formatted(view.checked),
		total: formatted(view.total),
		added: formatted(view.added),
	});
}

function done(view: CountedView): string[] {
	const leftOut = counted("leftOut", view.leftOut);
	const unchecked = counted("unchecked", view.unchecked);
	if (view.checked === 0) {
		return [...(view.unchecked === 0 ? [t("readlistSmart.unread.nothing")] : unchecked), ...leftOut];
	}
	const count = { count: view.checked, formatted: formatted(view.checked) };
	const result =
		view.added === 0
			? [tPlural("readlistSmart.unread.noneAdded", count), t("readlistSmart.unread.edit")]
			: [tPlural("readlistSmart.unread.result", { ...count, added: formatted(view.added) })];
	return [...result, ...leftOut, ...unchecked];
}

function sentencesOf(view: UnreadCheckView): string[] {
	switch (view.kind) {
		case "ready":
			return [t("readlistSmart.unread.note", { limit: formatted(UNREAD_CHECK_RULE.limit) })];
		case "busy":
			return [t("readlistSmart.unread.busy")];
		case "running":
			return [];
		case "done":
			return done(view);
		case "limit":
			return [...partial(view), ...counted("leftOut", view.leftOut), ...counted("unchecked", view.unchecked)];
		case "stopped":
			return partial(view);
	}
}

function alertOf(view: Exclude<UnreadCheckView, { kind: "running" | "busy" }>): AlertContent | undefined {
	if (view.limitResetsAt !== undefined) {
		return {
			variant: "warning",
			title: { text: t("readlistSmart.unread.limitTitle"), element: "p" },
			message: {
				html: render(LIMIT_TEMPLATE, {
					limit: formatted(UNREAD_CHECK_RULE.limit),
					reset: toAbsoluteDateTime({ iso: view.limitResetsAt.toISOString(), locale: currentReaderLocale() }),
				}),
			},
		};
	}
	if (view.kind !== "stopped") return undefined;
	return {
		variant: "error",
		title: { text: t("readlistSmart.unread.stoppedTitle"), element: "p" },
		message: { text: t("readlistSmart.unread.stoppedBody") },
	};
}

export function renderReadlistSmartUnread(vm: { slug: ReadlistSlug; view: UnreadCheckView; surface: AppSurface }): string {
	const { slug, view, surface } = vm;
	const path = withSurface(readlistSmartUnreadPath(slug), surface);
	const section = { sectionId: READLIST_SMART_UNREAD_SECTION_ID, kind: view.kind };
	if (view.kind === "running" || view.kind === "busy") {
		return render(TEMPLATE, {
			...section,
			running: view.kind === "running" ? { progress: progress(view) } : undefined,
			sentences: sentencesOf(view).map((text) => ({ text, spoken: false })),
			poll: { url: path, refreshHref: withSurface(readlistPreferencesPath(slug), surface) },
		});
	}
	const alert = alertOf(view);
	const speaksResult = view.kind !== "ready" && alert === undefined;
	return render(TEMPLATE, {
		...section,
		sentences: sentencesOf(view).map((text, index) => ({ text, spoken: speaksResult && index === 0 })),
		alertHtml: alert === undefined ? "" : renderAlert({ key: "smart-unread", content: alert }),
		checkAction: view.limitResetsAt === undefined ? path : undefined,
	});
}
