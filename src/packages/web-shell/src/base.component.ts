import assert from "node:assert";
import { translator } from "@packages/translations";
import { SUPPORTED_LOCALES, type SupportedLocale } from "@packages/translations/locale";
import { currentReaderLocale, readerTranslator } from "@packages/translations/reader-locale";
import { shell } from "@packages/translations/shell";
import {
	BANNER_AREA_STYLES,
	BANNER_BAR_STYLES,
	BASE_CSS_VARIABLES,
	BASE_RESET_STYLES,
	BUTTON_STYLES,
	CHIP_STYLES,
	FORM_CONTROL_STYLES,
	CHANGELOG_BANNER_STYLES,
	DISTRACTION_FREE_STYLES,
	FOOTER_STYLES,
	HEADER_STYLES,
	NAV_STYLES,
	NEWER_VERSION_BANNER_STYLES,
	OFFLINE_BANNER_STYLES,
	VERIFY_BANNER_STYLES,
	UTILITY_STYLES,
	appearanceBodyClass,
	type AppearanceSetting,
} from "./base.styles";
import { BASE_TEMPLATE, EPUB_VIEW_TEMPLATE } from "./base.template";
import { FOOTER_TEMPLATE } from "./footer.template";
import type { BannerState } from "./banner-state";
import { renderChangelogBannerSlot } from "./changelog-banner";
import type { Component, ParsedComponent } from "./component.types";
import type { CspNonce } from "./csp-nonce.middleware";
import { HtmlPage } from "./html-page";
import { type HtmxDelivery, HtmxLoaded } from "./htmx-script";
import { LOCALE_QUERY_PARAMETER, localeAlternates, localeVersionUrl } from "./locale-alternates";
import { currentUrlLocale } from "./url-locale";
import { injectPageStylesIntoMain, insertAfterMainOpenTag } from "./inject-page-styles";
import {
	NEWER_READER_VERSION,
	OFFLINE_COPY_PATH_ATTRIBUTE,
	OFFLINE_COPY_READER_SOURCE,
	OFFLINE_COPY_SAVED_AT_ATTRIBUTE,
	OFFLINE_SAVED_AT_HEADER,
	READER_SOURCE_MESSAGE_TYPE,
	READER_VERSION_MESSAGE_TYPE,
	REVALIDATE_READER_MESSAGE_TYPE,
} from "./offline-reader-protocol";
import { htmlToMarkdown } from "./html-to-markdown";
import { MarkdownPage } from "./markdown-page";
import { buildMarkdownFrontmatter } from "./markdown-frontmatter";
import type { ClickSurface } from "./internal-link-tracking";
import type { NavProps } from "./nav.component";
import type { PageBody, SeoMetadata } from "./page-body.types";
import { render } from "./render";
import {
	EXTENSION_SUGGESTION_BANNER_SCRIPT,
	renderExtensionSuggestionBanner,
} from "./shared/extension-suggestion-banner/extension-suggestion-banner.component";
import { EXTENSION_SUGGESTION_BANNER_STYLES } from "./shared/extension-suggestion-banner/extension-suggestion-banner.styles";
import { NEEDS_UPGRADE_STYLES } from "./shared/needs-upgrade/needs-upgrade.component";
import { renderVerifyBanner } from "./shared/verify-banner/verify-banner.component";
import { TOAST_SCRIPT } from "./shared/toast/toast.component";
import { TOAST_STYLES } from "./shared/toast/toast.styles";

interface FooterLocale {
	code: SupportedLocale;
	href: string;
	ownName: string;
	current: boolean;
}

function footerLocales(currentPath: string | undefined): FooterLocale[] {
	if (currentPath === undefined) return [];
	return SUPPORTED_LOCALES.map((code) => {
		const query = new URLSearchParams(currentPath.replace(/^[^?]*/, ""));
		query.set(LOCALE_QUERY_PARAMETER, code);
		return {
			code,
			href: `?${query}`,
			ownName: translator(shell, code).t("localeChoice.ownName"),
			current: code === currentReaderLocale(),
		};
	});
}

function renderFooter(input: { clickSurface: ClickSurface | undefined; currentPath: string | undefined }): string {
	return render(FOOTER_TEMPLATE, {
		year: new Date().getFullYear(),
		clickSurface: input.clickSurface,
		locales: footerLocales(input.currentPath),
	});
}

const navScript = (cspNonce: CspNonce) => `
<script nonce="${cspNonce}">
(function() {
	var disclosure = document.querySelector('.nav__disclosure');
	var toggle = document.querySelector('.nav__toggle');
	var userMenu = document.querySelector('.nav__user');
	if (!disclosure || !toggle) return;

	document.addEventListener('click', function(e) {
		var isToggleVisible = window.getComputedStyle(toggle).display !== 'none';
		if (isToggleVisible && !e.target.closest('.nav')) {
			disclosure.open = false;
		}
		if (userMenu && !e.target.closest('.nav__user')) {
			userMenu.open = false;
		}
	});
	document.addEventListener('keydown', function(e) {
		if (e.key === 'Escape' && userMenu) userMenu.open = false;
	});
})();
</script>`;

const CANONICAL_ORIGIN = "https://readplace.com";

function normalizeCanonicalUrl(canonicalUrl: string): string {
	const url = new URL(canonicalUrl, CANONICAL_ORIGIN);
	return `${CANONICAL_ORIGIN}${url.pathname}${url.search}${url.hash}`;
}

function externalCanonicalUrl(canonicalUrl: string): string {
	assert(
		/^https?:\/\//i.test(canonicalUrl),
		`canonicalIsExternal requires an absolute http(s) URL, received: ${canonicalUrl}`,
	);
	return new URL(canonicalUrl).href;
}

const MENU_SCRIPT = `<script src="/client-dist/menu.client.js" defer></script>`;

const { t } = readerTranslator(shell);

export function offlineBannerText(): string {
	return t("offlineBanner.message");
}

export function newerVersionBannerText(): string {
	return t("newerVersionBanner.message");
}

const offlineIndicatorScript = (cspNonce: CspNonce) => `
<script nonce="${cspNonce}">
(function() {
	var banner = document.querySelector('.offline-banner');
	if (!banner) return;
	var newerVersion = document.querySelector('.newer-version-banner');
	var root = document.documentElement;

	var wasOffline = false;
	var networkUnreachable = false;
	var hideTimeout = null;
	var copyOnScreen = null;

	function updateOnlineStatus() {
		if (hideTimeout) {
			clearTimeout(hideTimeout);
			hideTimeout = null;
		}

		if (navigator.onLine && !networkUnreachable) {
			if (wasOffline) {
				banner.textContent = ${JSON.stringify(t("offlineBanner.backOnline"))};
				banner.classList.add('offline-banner--visible');
				banner.setAttribute('aria-hidden', 'false');
				hideTimeout = setTimeout(function() {
					banner.classList.remove('offline-banner--visible');
					banner.setAttribute('aria-hidden', 'true');
				}, 2000);
			} else {
				banner.classList.remove('offline-banner--visible');
				banner.setAttribute('aria-hidden', 'true');
			}
			wasOffline = false;
		} else {
			wasOffline = true;
			banner.textContent = ${JSON.stringify(offlineBannerText())};
			banner.classList.add('offline-banner--visible');
			banner.setAttribute('aria-hidden', 'false');
		}
	}

	function showNewerVersion(visible) {
		newerVersion.classList.toggle('newer-version-banner--visible', visible);
		newerVersion.setAttribute('aria-hidden', String(!visible));
		newerVersion.toggleAttribute('inert', !visible);
	}

	function keepCopyOnScreen(copy) {
		copyOnScreen = copy;
		if (copy) {
			root.setAttribute(${JSON.stringify(OFFLINE_COPY_PATH_ATTRIBUTE)}, copy.path);
			root.setAttribute(${JSON.stringify(OFFLINE_COPY_SAVED_AT_ATTRIBUTE)}, copy.savedAt);
		} else {
			root.removeAttribute(${JSON.stringify(OFFLINE_COPY_PATH_ATTRIBUTE)});
			root.removeAttribute(${JSON.stringify(OFFLINE_COPY_SAVED_AT_ATTRIBUTE)});
		}
	}

	newerVersion.querySelector('[data-newer-version-refresh]').addEventListener('click', function() {
		location.reload();
	});

	function cameBackOnline() {
		networkUnreachable = false;
		updateOnlineStatus();
		if (copyOnScreen && copyOnScreen.path === location.pathname) {
			navigator.serviceWorker.controller.postMessage({
				type: ${JSON.stringify(REVALIDATE_READER_MESSAGE_TYPE)},
				url: location.href,
				version: copyOnScreen.version
			});
		}
	}
	window.addEventListener('online', cameBackOnline);
	window.addEventListener('offline', updateOnlineStatus);
	document.addEventListener('htmx:sendError', function(event) {
		if (event.target.hasAttribute('data-background-request')) return;
		networkUnreachable = true;
		updateOnlineStatus();
	});
	document.addEventListener('htmx:afterRequest', function(event) {
		var request = event.detail;
		if (!networkUnreachable || request.requestConfig.elt.hasAttribute('data-background-request') || request.xhr.status === 0 || request.xhr.getResponseHeader(${JSON.stringify(OFFLINE_SAVED_AT_HEADER)}) !== null) return;
		cameBackOnline();
	});
	if (navigator.serviceWorker) {
		navigator.serviceWorker.addEventListener('message', function(event) {
			var message = event.data;
			if (message.type === ${JSON.stringify(READER_SOURCE_MESSAGE_TYPE)}) {
				var servedOffline = message.source === ${JSON.stringify(OFFLINE_COPY_READER_SOURCE)};
				keepCopyOnScreen(servedOffline ? message : null);
				showNewerVersion(false);
				if (servedOffline === networkUnreachable) return;
				networkUnreachable = servedOffline;
				updateOnlineStatus();
				return;
			}
			if (message.type !== ${JSON.stringify(READER_VERSION_MESSAGE_TYPE)} || message.path !== location.pathname) return;
			if (message.version === ${JSON.stringify(NEWER_READER_VERSION)}) {
				networkUnreachable = false;
				wasOffline = false;
				updateOnlineStatus();
				showNewerVersion(true);
				return;
			}
			keepCopyOnScreen(null);
			if (!networkUnreachable) return;
			networkUnreachable = false;
			updateOnlineStatus();
		});
		navigator.serviceWorker.startMessages();
	}
	updateOnlineStatus();
})();
</script>`;

/**
 * Escape HTML-significant code points inside a JSON string before embedding it
 * in a <script>. JSON.stringify does NOT escape `<`, `>`, `&`, or the Unicode
 * line separators, so a value containing `</script>` would break out of the
 * JSON-LD block and inject executable markup. Structured-data values can come
 * from crawled, attacker-controlled metadata (e.g. an article's <title> on
 * /view), so this is mandatory. The escaped sequences decode back during JSON
 * parsing; schema.org consumers are unaffected.
 */
function escapeJsonForScript(json: string): string {
	return json
		.replace(/</g, "\\u003c")
		.replace(/>/g, "\\u003e")
		.replace(/&/g, "\\u0026")
		.replace(/\u2028/g, "\\u2028")
		.replace(/\u2029/g, "\\u2029");
}

function renderStructuredData(data: object[] | undefined, cspNonce: CspNonce): string {
	if (!data || data.length === 0) return "";
	return data
		.map(
			(item) =>
				`<script type="application/ld+json" nonce="${cspNonce}">${escapeJsonForScript(JSON.stringify(item))}</script>`,
		)
		.join("\n  ");
}

function renderMarkdown(body: PageBody): string {
	const frontmatter = buildMarkdownFrontmatter(body.seo, {
		formattedDate: body.markdownFormattedDate,
	});
	const content = body.content.markdown ?? htmlToMarkdown(body.content.html);
	return `${frontmatter}\n\n${content}`;
}

/** Site-level configuration the shell cannot read for itself. `staticBaseUrl`
 * is the origin that fronts the favicons/fonts referenced in the page template
 * (each consuming site points it at static.readplace.com); `liveReload`
 * injects the dev livereload script. Both are injected rather than read from
 * the environment so the package stays free of process.env coupling and can
 * be reused by sites that resolve these values differently. */
interface ThemeColorMeta {
	content: string;
	media?: string;
}

const THEME_COLOR_METAS: Record<AppearanceSetting, ThemeColorMeta[]> = {
	system: [
		{ content: "#2B3A55", media: "(prefers-color-scheme: light)" },
		{ content: "#121212", media: "(prefers-color-scheme: dark)" },
	],
	light: [{ content: "#2B3A55" }],
	dark: [{ content: "#121212" }],
};

function resolveAppearance(body: PageBody, state: BannerState): AppearanceSetting {
	if (state.isAuthenticated) return state.appearance ?? "system";
	return body.followsSystemTheme ? "system" : "light";
}

export interface BaseConfig {
	staticBaseUrl: string;
	liveReload: boolean;
	/** Markup appended to every page this site serves, after the page's own
	 * scripts. Lets a consuming site inject a site-wide script (e.g. hutch's
	 * WebMCP tool registration) without each page opting in, while a site that
	 * omits it — like the blog, which ships no such bundle — stays untouched. */
	siteScripts?: string;
	/** The site's nav renderer. Mandatory (no default) so every shell states its
	 * nav explicitly: a site with a nav passes `GlobalNav`. */
	renderNav: RenderSiteNav;
	/** Whether this site's pages load htmx: `HtmxLoaded` for a site whose markup
	 * carries `hx-*` attributes, `HtmxOmitted` for one that renders none.
	 * Mandatory for the same reason as `renderNav` — a fifth deployable adopting
	 * the shell has to answer the question rather than inherit an answer. */
	htmx: HtmxDelivery;
}

export type RenderSiteNav = (props: NavProps) => string;

export type RenderBase = (body: PageBody, state: BannerState) => Component;

interface HeadMeta {
	name: string;
	content: string;
}

function headMetas(seo: SeoMetadata, robots: string): HeadMeta[] {
	const metas: HeadMeta[] = [
		{ name: "description", content: seo.description },
		{ name: "robots", content: robots },
	];
	if (seo.author) metas.push({ name: "author", content: seo.author });
	if (seo.keywords) metas.push({ name: "keywords", content: seo.keywords });
	if (seo.appleItunesApp) metas.push({ name: "apple-itunes-app", content: seo.appleItunesApp });
	return metas;
}

function renderMainContent(body: PageBody, state: BannerState, view: string | undefined): string {
	// Boosted navigation can replace just <main>. Keep this confirmation
	// with the document it identifies, including on a main-only swap.
	const content = view ? insertAfterMainOpenTag({
		content: body.content.html,
		html: render(EPUB_VIEW_TEMPLATE, { headers: JSON.stringify({ "X-Epub-View": view }) }),
		missingMainMessage: "PageBody.content must contain a <main> element for a return visit",
	}) : body.content.html;
	const dialogs = state.siteDialog === undefined ? [] : [state.siteDialog];
	const upgradeStyles = state.upgrade === undefined ? [] : [NEEDS_UPGRADE_STYLES];
	return injectPageStylesIntoMain({
		content: dialogs.reduce(
			(content, dialog) =>
				insertAfterMainOpenTag({
					content,
					html: dialog.html,
					missingMainMessage: "PageBody.content must contain a <main> element when a site dialog is provided",
				}),
			content,
		),
		styles: [body.styles, ...dialogs.map((dialog) => dialog.styles), ...upgradeStyles].join(""),
		cspNonce: state.cspNonce,
	});
}

export function initBase(config: BaseConfig): RenderBase {
	const liveReloadScript = config.liveReload
		? `\n<script src="http://localhost:35729/livereload.js?snipver=1"></script>`
		: "";

	const siteScripts = config.siteScripts ?? "";

	function renderBaseTemplate(body: PageBody, state: BannerState, view: string | undefined): string {
		const htmx = view ? HtmxLoaded : config.htmx;
		const headerVariant = body.headerVariant || "default";
		const seo: SeoMetadata = body.seo;

		const ogType = seo.ogType || "website";
		const robots = seo.robots || "index, follow";

		const pageCanonical = normalizeCanonicalUrl(seo.canonicalUrl);
		const canonicalUrl = seo.canonicalIsExternal
			? externalCanonicalUrl(seo.canonicalUrl)
			: localeVersionUrl({ canonicalUrl: pageCanonical, locale: currentUrlLocale() });
		const ogUrl = seo.ogUrl ? normalizeCanonicalUrl(seo.ogUrl) : canonicalUrl;
		const appearance = resolveAppearance(body, state);

		return render(BASE_TEMPLATE, {
			staticBaseUrl: config.staticBaseUrl,
			htmxConfigMeta: htmx.configMeta,
			cspNonce: state.cspNonce,
			title: seo.title,
			description: seo.description,
			headMetas: headMetas(seo, robots),
			canonicalUrl,
			localeAlternates:
				robots === "index, follow" && !seo.canonicalIsExternal ? localeAlternates(pageCanonical) : [],
			ogUrl,
			ogType,
			ogImage: seo.ogImage,
			ogImageAlt: seo.ogImageAlt,
			ogImageType: seo.ogImageType,
			twitterImage: seo.twitterImage ?? seo.ogImage,
			structuredDataScript: renderStructuredData(seo.structuredData, state.cspNonce),
			baseStyles: BASE_CSS_VARIABLES,
			resetStyles: BASE_RESET_STYLES,
			buttonStyles: BUTTON_STYLES,
			formControlStyles: FORM_CONTROL_STYLES,
			chipStyles: CHIP_STYLES,
			utilityStyles: UTILITY_STYLES,
			bannerAreaStyles: BANNER_AREA_STYLES,
			bannerBarStyles: BANNER_BAR_STYLES,
			changelogBannerStyles: CHANGELOG_BANNER_STYLES,
			headerStyles: HEADER_STYLES,
			navStyles: NAV_STYLES,
			footerStyles: FOOTER_STYLES,
			offlineBannerStyles: OFFLINE_BANNER_STYLES,
			offlineBannerText: offlineBannerText(),
			newerVersionBannerStyles: NEWER_VERSION_BANNER_STYLES,
			newerVersionBannerText: newerVersionBannerText(),
			toastStyles: TOAST_STYLES,
			verifyBannerStyles: VERIFY_BANNER_STYLES,
			extensionSuggestionBannerStyles: EXTENSION_SUGGESTION_BANNER_STYLES,
			distractionFreeStyles: DISTRACTION_FREE_STYLES,
			changelogBanner: renderChangelogBannerSlot({
				locale: currentReaderLocale(),
				banner: state.changelogBanner,
				returnTo: state.currentPath,
				clickSurface: body.clickSurface,
			}),
			verifyBanner: renderVerifyBanner(state),
			extensionSuggestionBanner: renderExtensionSuggestionBanner({
				show: state.showExtensionSuggestionBanner ?? false,
				extensionInstalled: state.extensionInstalled ?? false,
				clickSurface: body.clickSurface,
			}),
			bodyClass: appearanceBodyClass(body.bodyClass, appearance),
			themeColorMetas: THEME_COLOR_METAS[appearance],
			header: config.renderNav({
				variant: headerVariant,
				isAuthenticated: state.isAuthenticated,
				paidFeaturesLocked: state.paidFeaturesLocked ?? false,
				upgrade: state.upgrade,
				currentPath: state.currentPath,
				clickSurface: body.clickSurface,
				signedInUser: state.signedInUser,
			}),
			content: renderMainContent(body, state, view),
			footer: state.isAuthenticated ? "" : renderFooter({ clickSurface: body.clickSurface, currentPath: state.currentPath }),
			navScript: navScript(state.cspNonce),
			offlineScript: offlineIndicatorScript(state.cspNonce),
			scripts:
				htmx.script +
				EXTENSION_SUGGESTION_BANNER_SCRIPT +
				TOAST_SCRIPT +
				MENU_SCRIPT +
				(body.scripts ?? "") +
				siteScripts +
				liveReloadScript,
		});
	}

	return (body, state): Component => ({
		to: (mediaType): ParsedComponent => {
			if (mediaType === "text/markdown") {
				return MarkdownPage(renderMarkdown(body), body.statusCode).to(mediaType);
			}
			const view = !state.isAuthenticated && (body.statusCode ?? 200) === 200 ? state.metaEpubView : undefined;
			const page = HtmlPage(renderBaseTemplate(body, state, view), body.statusCode).to(mediaType);
			if (view) page.headers["cache-control"] = "private, no-store";
			return page;
		},
	});
}
