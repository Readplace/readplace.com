import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AllowanceNotice } from "@packages/domain/rate-limit";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import { currentReaderLocale, readerTranslator } from "@packages/translations/reader-locale";
import { SAVE_CLIENTS } from "@packages/web-analytics";
import { isAppShell, render, renderAlert, surfaceOf, toAbsoluteDateTime, withInternalTracking, withSurface } from "@packages/web-shell";
import type { Request, Response } from "express";
import { z } from "zod";
import { sessionCookie } from "../../session-cookie";
import { saveClientOf } from "../../shared/save-client";
import { ACCOUNT_PLANS_URL, buildAccountUrl } from "../account/account.url";

const { t, tPlural } = readerTranslator(hutchReadlist);
const TEMPLATE = readFileSync(join(__dirname, "daily-save-notice.template.html"), "utf-8");

interface DailySaveNotice {
	text: string;
	link?: { title: string; href: string };
}

function actionFor(req: Request, summary = false) {
	const client = saveClientOf(req);
	if (client === SAVE_CLIENTS.iosApp || client === SAVE_CLIENTS.androidApp) {
		const account = buildAccountUrl({ summary, surfacePlatform: client === SAVE_CLIENTS.iosApp ? "ios" : "android", appShell: isAppShell(req) });
		return { title: t("readlistSaveLimit.account"), href: withInternalTracking(account, { source: "daily-save-limit", content: "account" }) };
	}
	return { title: t("readlistSaveLimit.plans"), href: withInternalTracking(ACCOUNT_PLANS_URL, { source: "daily-save-limit", content: "view-plans" }) };
}

function allowanceText(remaining: number) {
	return remaining === 0 ? t("readlistSaveLimit.formError") : tPlural("readlistSaveLimit.remaining", { count: remaining });
}

export function dailySaveNotice(req: Request, notice: AllowanceNotice): DailySaveNotice {
	const reset = toAbsoluteDateTime({ iso: notice.resetsAt, locale: currentReaderLocale() });
	const text = `${allowanceText(notice.remaining)} ${t("readlistSaveLimit.reset", { at: reset.label })}`;
	return notice.remaining === 0 ? { text, link: actionFor(req, true) } : { text };
}

export function renderDailySaveNotice(req: Request, notice: AllowanceNotice | undefined, mode: "alert" | "details" | "message" = "alert", linkClass?: string): string {
	if (!notice) return "";
	const html = render(TEMPLATE, {
		text: mode === "details" ? undefined : allowanceText(notice.remaining),
		reset: toAbsoluteDateTime({ iso: notice.resetsAt, locale: currentReaderLocale() }),
		link: notice.remaining === 0 ? actionFor(req) : undefined,
		linkClass,
	});
	if (mode !== "alert") return html;
	return renderAlert({ key: "daily-saves", content: { variant: "warning", message: { html } } });
}

/** Keep a redirect's one-time feedback out of shared URLs and out of another
 * session or tab that happens to load a different page first. Only numbers and
 * the reset time cross the redirect. The server chooses the account link. */
const FLASH = "hutch_daily_saves";
const FlashSchema = z.object({ scope: z.string(), remaining: z.int().nonnegative(), resetsAt: z.iso.datetime() });

export function dailySaveScope(req: Request, path: string) {
	return createHash("sha256").update(JSON.stringify([req.userId, sessionCookie.read(req), path.split("#")[0]])).digest("hex");
}

function landingScope(req: Request, path: string, submittedUrl?: string | null) {
	return dailySaveScope(req, submittedUrl ? `save:${encodeURIComponent(submittedUrl)}` : path);
}

export function dailySaveLanding(input: { req: Request; res: Response; path: string; secure: boolean; notice: AllowanceNotice | undefined; submittedUrl?: string | null }): string {
	if (!input.notice) return input.path;
	const path = withSurface(input.path, surfaceOf(input.req));
	input.res.cookie(FLASH, { ...input.notice, scope: landingScope(input.req, path, input.submittedUrl) }, {
		path: "/", maxAge: 60_000, sameSite: "lax", httpOnly: true, secure: input.secure,
	});
	return path;
}

export function takeDailySaveNotice(req: Request, res: Response, now: Date, submittedUrl?: string): AllowanceNotice | undefined {
	const flash = FlashSchema.safeParse(req.cookies[FLASH]);
	if (!flash.success || flash.data.scope !== landingScope(req, req.originalUrl, submittedUrl)) return undefined;
	res.clearCookie(FLASH, { path: "/" });
	if (Date.parse(flash.data.resetsAt) <= now.getTime()) return undefined;
	return flash.data;
}
