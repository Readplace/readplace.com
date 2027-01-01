import assert from "node:assert";
import { currentReaderLocale } from "@packages/translations/reader-locale";
import {
	BANNER_BAR_STYLES,
	BASE_CSS_VARIABLES,
	BASE_RESET_STYLES,
	BUTTON_STYLES,
	CHIP_STYLES,
	FORM_CONTROL_STYLES,
	CHANGELOG_BANNER_STYLES,
	CHROMELESS_BANNER_AREA_STYLES,
	UTILITY_STYLES,
	appearanceBodyClass,
	type AppearanceSetting,
} from "./base.styles";
import type { BannerState } from "./banner-state";
import { renderChangelogBannerSlot } from "./changelog-banner";
import { CHROMELESS_TEMPLATE } from "./chromeless-page.template";
import type { Component } from "./component.types";
import type { CspNonce } from "./csp-nonce.middleware";
import { HtmlPage } from "./html-page";
import { HtmxLoaded } from "./htmx-script";
import { injectPageStylesIntoMain } from "./inject-page-styles";
import type { PageBody, SeoMetadata } from "./page-body.types";
import { render } from "./render";
import { TOAST_SCRIPT } from "./shared/toast/toast.component";
import { TOAST_STYLES } from "./shared/toast/toast.styles";

export interface ChromelessPageConfig {
	staticBaseUrl: string;
	liveReload: boolean;
	/** Markup appended to every page this shell serves, after the page's own
	 * scripts. Mirrors `BaseConfig.siteScripts`, so a script the whole site relies
	 * on (rewriting `<time data-local-time>` into the viewer's timezone) reaches
	 * the chromeless pages too rather than freezing at the server's baseline. */
	siteScripts: string;
}

/** The only shell state the chromeless reader renders: the site-wide
 * announcement and the path its dismiss form returns to. A narrow slice rather
 * than the whole `BannerState` — this shell has no header, nav,
 * verify banner, or toast to feed, so accepting the full state would advertise
 * inputs it silently drops. */
export interface ChromelessBannerState {
	changelogBanner?: BannerState["changelogBanner"];
	currentPath?: string;
	appearance?: AppearanceSetting;
	cspNonce: CspNonce;
}

export type RenderChromelessPage = (body: PageBody, state: ChromelessBannerState) => Component;

/** A shell with no header, nav, footer, or social metadata — just the
 * page's own <main>, an optional site-wide changelog announcement, its styles,
 * and htmx. The iOS app loads its in-app pages (the reader, the account page)
 * through this so the WKWebView shows the page alone, with the native app as its
 * chrome instead of the web shell. */
export function initChromelessPage(config: ChromelessPageConfig): RenderChromelessPage {
	const liveReloadScript = config.liveReload
		? `\n<script src="http://localhost:35729/livereload.js?snipver=1"></script>`
		: "";
	const siteScripts = config.siteScripts;

	return (body: PageBody, state: ChromelessBannerState): Component => {
		const seo: SeoMetadata = body.seo;
		assert(seo.robots, "chromeless pages must declare robots so the reader stays noindex");
		const rendered = render(CHROMELESS_TEMPLATE, {
			staticBaseUrl: config.staticBaseUrl,
			cspNonce: state.cspNonce,
			title: seo.title,
			description: seo.description,
			robots: seo.robots,
			bodyClass: appearanceBodyClass(body.bodyClass, state.appearance ?? "system"),
			baseStyles: BASE_CSS_VARIABLES,
			resetStyles: BASE_RESET_STYLES,
			buttonStyles: BUTTON_STYLES,
			formControlStyles: FORM_CONTROL_STYLES,
			chipStyles: CHIP_STYLES,
			utilityStyles: UTILITY_STYLES,
			bannerAreaStyles: CHROMELESS_BANNER_AREA_STYLES,
			bannerBarStyles: BANNER_BAR_STYLES,
			changelogBannerStyles: CHANGELOG_BANNER_STYLES,
			toastStyles: TOAST_STYLES,
			changelogBanner: renderChangelogBannerSlot({
				locale: currentReaderLocale(),
				banner: state.changelogBanner,
				returnTo: state.currentPath,
			}),
			content: injectPageStylesIntoMain({
				content: body.content.html,
				styles: body.styles,
				cspNonce: state.cspNonce,
			}),
			scripts: HtmxLoaded.script + TOAST_SCRIPT + (body.scripts ?? "") + siteScripts + liveReloadScript,
		});
		return HtmlPage(rendered, body.statusCode);
	};
}
