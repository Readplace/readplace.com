import assert from "node:assert/strict";
import { DEFAULT_LOCALE } from "@packages/translations/locale";
import { withReaderLocale } from "@packages/translations/reader-locale";
import { JSDOM, VirtualConsole } from "jsdom";
import { initBase, newerVersionBannerText, offlineBannerText } from "./base.component";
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
import { DISTRACTION_FREE_BODY_CLASS } from "./base.styles";
import {
	CLIPBOARD_COPY_SELECTOR,
	CLIPBOARD_TEXT_ATTR,
	initClipboardCopy,
} from "./shared/clipboard-copy/clipboard-copy.client";
import { NEEDS_UPGRADE_STYLES } from "./shared/needs-upgrade/needs-upgrade.component";
import { type HtmxDelivery, HtmxLoaded, HtmxOmitted } from "./htmx-script";
import { GlobalNav } from "./nav.component";
import { FETCH_CHANGELOG_BANNER_IN_BROWSER, isChangelogVersion } from "./changelog-banner";
import { type BannerState, bannerStateFromRequest } from "./banner-state";
import { generateCspNonce } from "./csp-nonce.middleware";
import { withUrlLocale } from "./url-locale";
import type { PageBody } from "./page-body.types";

const Base = initBase({ staticBaseUrl: "", liveReload: false, renderNav: GlobalNav, htmx: HtmxLoaded });

const CSP_NONCE = generateCspNonce();

const CHANGELOG_VERSION = "a1b2c3d4";
assert(isChangelogVersion(CHANGELOG_VERSION));

function createTestPageBody(overrides: Partial<PageBody> = {}): PageBody {
	return {
		seo: {
			title: "Test Page",
			description: "Test description",
			canonicalUrl: "https://readplace.com/test",
		},
		styles: "",
		content: { html: "<main><p>Test content</p></main>" },
		...overrides,
	};
}

const GUEST_STATE: BannerState = {
	cspNonce: CSP_NONCE,
	isAuthenticated: false,
	emailVerified: undefined,
};

const FREE_PLAN_STATE: BannerState = {
	cspNonce: CSP_NONCE,
	isAuthenticated: true,
	emailVerified: true,
	paidFeaturesLocked: true,
};

const READER_PAGE_URL = "https://readplace.com/queue/abc123/view?v=token";
const READER_PAGE_PATH = "/queue/abc123/view";
const STORED_COPY_SAVED_AT = "2026-10-04T12:00:00.000Z";
const STORED_COPY_VERSION = "5f3c0e9a7b21d844";
const STORED_COPY = {
	type: READER_SOURCE_MESSAGE_TYPE,
	source: OFFLINE_COPY_READER_SOURCE,
	path: READER_PAGE_PATH,
	savedAt: STORED_COPY_SAVED_AT,
	version: STORED_COPY_VERSION,
};
const LIVE_PAGE = { type: READER_SOURCE_MESSAGE_TYPE, source: "network", path: READER_PAGE_PATH };

function renderUnderOfflineWorker() {
	const channels: EventTarget[] = [];
	const messageStarts: string[] = [];
	const posted: unknown[] = [];
	const navigations: string[] = [];
	const virtualConsole = new VirtualConsole();
	virtualConsole.on("jsdomError", (error) => navigations.push(error.message));
	const dom = new JSDOM(Base(createTestPageBody(), GUEST_STATE).to("text/html").body, {
		url: READER_PAGE_URL,
		runScripts: "dangerously",
		virtualConsole,
		beforeParse(window) {
			const channel = new window.EventTarget();
			Object.defineProperty(channel, "startMessages", {
				value: () => messageStarts.push("started"),
			});
			Object.defineProperty(channel, "controller", {
				value: { postMessage: (message: unknown) => posted.push(message) },
			});
			Object.defineProperty(window.navigator, "serviceWorker", { value: channel });
			Object.defineProperty(window.navigator, "onLine", { get: () => true });
			channels.push(channel);
		},
	});
	const [channel] = channels;
	assert(channel, "the page must be given a service worker channel");
	const banner = dom.window.document.querySelector(".offline-banner");
	assert(banner, "the offline banner must be rendered");
	const newerVersion = dom.window.document.querySelector(".newer-version-banner");
	assert(newerVersion, "the newer-version bar must be rendered");
	const placeSender = (input: { markup: string; sender: string }) => {
		dom.window.document.body.insertAdjacentHTML("beforeend", input.markup);
		const sender = dom.window.document.querySelector(input.sender);
		assert(sender, `the markup must hold the element that sent the request: ${input.sender}`);
		return sender;
	};
	const answered = (input: { sender: Element; status: number; headers: Record<string, string> }) => {
		const answer = new Headers(input.headers);
		return new dom.window.CustomEvent("htmx:afterRequest", {
			bubbles: true,
			detail: {
				requestConfig: { elt: input.sender },
				xhr: { status: input.status, getResponseHeader: (name: string) => answer.get(name) },
			},
		});
	};
	return {
		dom,
		banner,
		newerVersion,
		root: dom.window.document.documentElement,
		messageStarts,
		posted,
		navigations,
		workerSays: (data: unknown) =>
			channel.dispatchEvent(new dom.window.MessageEvent("message", { data })),
		requestFails: (input: { markup: string; sender: string }) => {
			placeSender(input).dispatchEvent(new dom.window.CustomEvent("htmx:sendError", { bubbles: true }));
		},
		requestAnswered: (input: { markup: string; sender: string; status: number; headers: Record<string, string> }) => {
			const sender = placeSender(input);
			sender.dispatchEvent(answered({ sender, status: input.status, headers: input.headers }));
		},
		requestAnsweredAfterSwappingItsSenderAway: (input: {
			markup: string;
			sender: string;
			status: number;
			headers: Record<string, string>;
		}) => {
			const sender = placeSender(input);
			sender.remove();
			dom.window.document.body.dispatchEvent(answered({ sender, status: input.status, headers: input.headers }));
		},
	};
}

const CARD_TITLE_REQUEST = {
	markup: `<a class="card-title" href="/queue/abc123/view" hx-boost="true">Title</a>`,
	sender: ".card-title",
};

const IMPORT_TOGGLE_REQUEST = {
	markup: `<form class="import-toggle" method="POST" action="/import/abc123/toggle" hx-boost="true"></form>`,
	sender: ".import-toggle",
};

const CARD_POLL_REQUEST = {
	markup: `<article class="card-poll" data-background-request hx-get="/queue/abc123/card" hx-trigger="every 3s" hx-swap="outerHTML"></article>`,
	sender: ".card-poll",
};

/** Every meta the page's SeoMetadata can produce. Reading each name from this
 * fixed list — rather than a selector typed into the assertion — means a typo
 * cannot make an expectation pass for the wrong reason. */
const SEO_META_NAMES = ["description", "robots", "author", "keywords", "apple-itunes-app"];

function seoMetas(doc: Document): [string, string | null][] {
	return SEO_META_NAMES.map((name) => [
		name,
		doc.head.querySelector(`meta[name="${name}"]`)?.getAttribute("content") ?? null,
	]);
}

/** Every element a `script-src`/`style-src` nonce has to cover: a script with no
 * `src` and every `<style>` block. Enumerating them from the rendered document —
 * rather than asserting on a hand-written selector per emission site — means a
 * newly added inline script fails this test instead of silently shipping
 * unnonced. */
function inlineNonces(doc: Document): { script: (string | null)[]; style: (string | null)[] } {
	return {
		script: Array.from(doc.querySelectorAll("script:not([src])")).map((el) =>
			el.getAttribute("nonce"),
		),
		style: Array.from(doc.querySelectorAll("style")).map((el) => el.getAttribute("nonce")),
	};
}

function headDeclaration(doc: Document, query: { selector: string; property: string }): string {
	const rules = Array.from(doc.styleSheets).flatMap((sheet) => Array.from(sheet.cssRules));
	const rule = rules.find(
		(candidate): candidate is CSSStyleRule =>
			"selectorText" in candidate &&
			typeof candidate.selectorText === "string" &&
			candidate.selectorText
				.split(",")
				.map((selector) => selector.trim())
				.includes(query.selector),
	);
	assert(rule, `the shell head must style ${query.selector}`);
	return rule.style.getPropertyValue(query.property);
}

function loadedClientScripts(doc: Document): string[] {
	return Array.from(doc.querySelectorAll('script[src*="/client-dist/"]')).map((el) => {
		const src = el.getAttribute("src");
		assert(src, "a script matched by [src*='/client-dist/'] must carry a src");
		return src;
	});
}

describe("Base component", () => {
	it("declares the default locale as the og:locale, in Open Graph's underscore form", () => {
		const doc = new JSDOM(Base(createTestPageBody(), GUEST_STATE).to("text/html").body).window.document;

		expect(doc.querySelector('meta[property="og:locale"]')?.getAttribute("content")).toBe(
			DEFAULT_LOCALE.replace("-", "_"),
		);
	});

	it("declares the reader's locale as the document language and og:locale inside a reader-locale scope", () => {
		const html = withReaderLocale("en-AU", () => Base(createTestPageBody(), GUEST_STATE).to("text/html").body);
		const doc = new JSDOM(html).window.document;

		expect(doc.documentElement.getAttribute("lang")).toBe("en-AU");
		expect(doc.querySelector('meta[property="og:locale"]')?.getAttribute("content")).toBe("en_AU");
	});

	it("declares en-US as the document language outside a reader-locale scope", () => {
		const doc = new JSDOM(Base(createTestPageBody(), GUEST_STATE).to("text/html").body).window.document;

		expect(doc.documentElement.getAttribute("lang")).toBe("en-US");
		expect(doc.querySelector('meta[property="og:locale"]')?.getAttribute("content")).toBe("en_US");
	});

	it("gives the clipboard-copy bundle the labels its copy buttons flash", () => {
		const page = createTestPageBody({
			content: {
				html: '<main><button type="button" data-clipboard-copy data-clipboard-text="https://readplace.com/mcp" hidden>Copy</button></main>',
			},
		});
		const doc = new JSDOM(Base(page, GUEST_STATE).to("text/html").body).window.document;

		initClipboardCopy({
			document: doc,
			navigator: { clipboard: { writeText: () => Promise.resolve() } },
			setTimeoutFn: setTimeout,
			clearTimeoutFn: clearTimeout,
			copySelector: CLIPBOARD_COPY_SELECTOR,
			textAttr: CLIPBOARD_TEXT_ATTR,
		}).attach();

		const button = doc.querySelector<HTMLButtonElement>(CLIPBOARD_COPY_SELECTOR);
		assert(button, "the page content must hold the copy button");
		expect(button.hidden).toBe(false);
		const stack = button.firstElementChild;
		assert(stack, "the copy button must hold its label stack");
		expect([stack.getAttribute("data-reserve-1"), stack.getAttribute("data-reserve-2")]).toEqual([
			"Copied",
			"Press Ctrl+C",
		]);
	});

	it("should render a complete HTML page with the provided title", () => {
		const page = createTestPageBody({ seo: { title: "My Title", description: "Desc", canonicalUrl: "https://readplace.com" } });
		const result = Base(page, GUEST_STATE).to("text/html");

		expect(result.statusCode).toBe(200);
		const doc = new JSDOM(result.body).window.document;
		expect(doc.title).toBe("My Title");
	});

	it("renders the head metas a page declares, in order, and nothing it does not", () => {
		const page = createTestPageBody({
			seo: {
				title: "Install",
				description: "Desc",
				canonicalUrl: "https://readplace.com/install",
				robots: "index, follow",
				author: "Fayner Brack",
				keywords: "read it later",
				appleItunesApp: "app-id=6777107238",
			},
		});
		const doc = new JSDOM(Base(page, GUEST_STATE).to("text/html").body).window.document;

		expect(seoMetas(doc)).toEqual([
			["description", "Desc"],
			["robots", "index, follow"],
			["author", "Fayner Brack"],
			["keywords", "read it later"],
			["apple-itunes-app", "app-id=6777107238"],
		]);
	});

	it("renders only the mandatory head metas for a page that declares no optional ones", () => {
		const doc = new JSDOM(Base(createTestPageBody(), GUEST_STATE).to("text/html").body).window
			.document;

		expect(seoMetas(doc)).toEqual([
			["description", "Test description"],
			["robots", "index, follow"],
			["author", null],
			["keywords", null],
			["apple-itunes-app", null],
		]);
	});

	it("should render the Readplace brand name in the header", () => {
		const page = createTestPageBody();
		const result = Base(page, GUEST_STATE).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const brand = doc.querySelector(".header__brand") as HTMLAnchorElement;
		const brandText = brand.querySelector(".header__brand-text");
		assert(brandText, "brand link must contain the wordmark text span");
		expect(brandText.textContent).toBe("Readplace");
		const brandIcon = brand.querySelector("svg.header__brand-icon");
		assert(brandIcon, "brand link must contain the inline mark");
		const tile = brandIcon.querySelector("rect");
		assert(tile, "the mark must contain the navy tile");
		expect(tile.getAttribute("fill")).toBe("#2B3A55");
		expect(tile.getAttribute("stroke-opacity")).toBe("0.4");
		expect(brand.getAttribute("href")).toBe("/?utm_source=header&utm_medium=internal&utm_content=brand");
	});

	it("should include page content in the body", () => {
		const page = createTestPageBody({ content: { html: "<main><h1>Hello World</h1></main>" } });
		const result = Base(page, GUEST_STATE).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const heading = doc.querySelector("main h1");
		expect(heading?.textContent).toBe("Hello World");
	});

	it("injects page-specific styles as a <style> element at the start of <main>", () => {
		const page = createTestPageBody({
			styles: ".lead { color: rebeccapurple; }",
			content: { html: "<main><p>Test content</p></main>" },
		});
		const result = Base(page, GUEST_STATE).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const main = doc.querySelector("main");
		expect(main?.firstElementChild?.tagName).toBe("STYLE");
		expect(main?.querySelector("style")?.textContent).toBe(".lead { color: rebeccapurple; }");
	});

	it("preserves the reader iframe's double-escaped srcdoc when injecting page styles, so code samples stay text", () => {
		const srcdoc =
			"&lt;!doctype html&gt;&lt;body&gt;&lt;code&gt;&amp;lt;input&amp;gt;&lt;/code&gt;&lt;/body&gt;";
		const page = createTestPageBody({
			styles: ".reader { color: rebeccapurple; }",
			content: { html: `<main><iframe data-reader-iframe srcdoc="${srcdoc}"></iframe></main>` },
		});
		const result = Base(page, GUEST_STATE).to("text/html");

		// Byte-level guard: the double-escaping must survive style injection. A DOM
		// re-parse of the page decodes one level and would turn the code sample into
		// a live <input> inside the frame, so assert on the raw output bytes.
		expect(result.body).toContain("&amp;lt;input&amp;gt;");

		const doc = new JSDOM(result.body).window.document;
		const iframeSrcdoc = doc.querySelector("iframe[data-reader-iframe]")?.getAttribute("srcdoc");
		assert(iframeSrcdoc, "reader iframe must carry a srcdoc");
		const innerDoc = new JSDOM(iframeSrcdoc).window.document;
		const codeSample = innerDoc.querySelector("code");
		assert(codeSample, "the code sample must survive into the framed document");
		expect(codeSample.textContent).toBe("<input>");
		expect(innerDoc.querySelectorAll("input").length).toBe(0);

		const main = doc.querySelector("main");
		assert(main, "page styles inject a <style> as the first child of <main>");
		expect(main.firstElementChild?.tagName).toBe("STYLE");
	});

	it("ships the shared form controls in the head, so a page's .form-input markup is styled without page CSS", () => {
		const html = Base(createTestPageBody(), GUEST_STATE).to("text/html").body;
		const doc = new JSDOM(html).window.document;
		const css = Array.from(doc.head.querySelectorAll("style"))
			.map((style) => style.textContent ?? "")
			.join("");

		expect(css).toContain(".form-input {");
		expect(css).toContain(".form-field__error {");
		expect(css).toContain(".form-choice {");
	});

	it("ships the shared chip system in the head, so a partial's .chip markup is a chip without page CSS", () => {
		const html = Base(createTestPageBody(), GUEST_STATE).to("text/html").body;
		const doc = new JSDOM(html).window.document;
		const css = Array.from(doc.head.querySelectorAll("style"))
			.map((style) => style.textContent ?? "")
			.join("");

		expect(css).toContain(".chip {");
		expect(css).toContain(".chip--accent {");
		expect(css).toContain(".chip__remove {");
	});

	it("should apply bodyClass when provided", () => {
		const page = createTestPageBody({ bodyClass: "page-home" });
		const result = Base(page, GUEST_STATE).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		expect(doc.body.classList.contains("page-home")).toBe(true);
	});

	it("hides the header, changelog banner and verify banner from the shell head for a distraction-free page, so a page swapped into <main> still loses the chrome", () => {
		const page = createTestPageBody({ bodyClass: `page-reader ${DISTRACTION_FREE_BODY_CLASS}` });
		const doc = new JSDOM(Base(page, GUEST_STATE).to("text/html").body).window.document;

		expect(doc.body.classList.contains(DISTRACTION_FREE_BODY_CLASS)).toBe(true);
		for (const chrome of [".header", ".changelog-banner", ".verify-banner"]) {
			expect(headDeclaration(doc, { selector: `.${DISTRACTION_FREE_BODY_CLASS} ${chrome}`, property: "display" })).toBe("none");
		}
		expect(
			headDeclaration(doc, { selector: `html:has(> body.${DISTRACTION_FREE_BODY_CLASS})`, property: "scroll-padding-top" }),
		).toBe("var(--banner-area-height, 52px)");
	});

	function themeColorMetas(doc: Document): { content: string | null; media: string | null }[] {
		return Array.from(doc.head.querySelectorAll('meta[name="theme-color"]')).map((el) => ({
			content: el.getAttribute("content"),
			media: el.getAttribute("media"),
		}));
	}

	const SYSTEM_THEME_COLORS = [
		{ content: "#2B3A55", media: "(prefers-color-scheme: light)" },
		{ content: "#121212", media: "(prefers-color-scheme: dark)" },
	];

	it("pins the light theme class and a single light theme-color for a guest page", () => {
		const result = Base(createTestPageBody(), GUEST_STATE).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		expect(doc.body.classList.contains("theme-light")).toBe(true);
		expect(themeColorMetas(doc)).toEqual([{ content: "#2B3A55", media: null }]);
	});

	it("stamps no theme class and both media theme-colors for a logged-out reader that follows the system theme", () => {
		const page = createTestPageBody({ followsSystemTheme: true });
		const result = Base(page, GUEST_STATE).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		expect(doc.body.classList.contains("theme-light")).toBe(false);
		expect(doc.body.classList.contains("theme-dark")).toBe(false);
		expect(themeColorMetas(doc)).toEqual(SYSTEM_THEME_COLORS);
	});

	it("follows the system theme (no class, both media theme-colors) for a signed-in reader with no stored preference", () => {
		const result = Base(createTestPageBody(), {
			cspNonce: CSP_NONCE,
			isAuthenticated: true,
			emailVerified: true,
		}).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		expect(doc.body.classList.contains("theme-light")).toBe(false);
		expect(doc.body.classList.contains("theme-dark")).toBe(false);
		expect(themeColorMetas(doc)).toEqual(SYSTEM_THEME_COLORS);
	});

	it("pins the light theme class and a single light theme-color when a signed-in reader chose Light", () => {
		const result = Base(createTestPageBody(), {
			cspNonce: CSP_NONCE,
			isAuthenticated: true,
			emailVerified: true,
			appearance: "light",
		}).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		expect(doc.body.classList.contains("theme-light")).toBe(true);
		expect(themeColorMetas(doc)).toEqual([{ content: "#2B3A55", media: null }]);
	});

	it("pins the dark theme class and the dark theme-color when a signed-in reader chose Dark", () => {
		const result = Base(createTestPageBody({ bodyClass: "page-home" }), {
			cspNonce: CSP_NONCE,
			isAuthenticated: true,
			emailVerified: true,
			appearance: "dark",
		}).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		expect(doc.body.classList.contains("page-home")).toBe(true);
		expect(doc.body.classList.contains("theme-dark")).toBe(true);
		expect(themeColorMetas(doc)).toEqual([{ content: "#121212", media: null }]);
	});

	it("should include navigation links", () => {
		const page = createTestPageBody();
		const result = Base(page, GUEST_STATE).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const navLinks = doc.querySelectorAll(".nav__link");
		expect(navLinks.length).toBeGreaterThan(0);
	});

	it("should render guest navigation when state is unauthenticated", () => {
		const page = createTestPageBody();
		const result = Base(page, GUEST_STATE).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const nav = doc.querySelector("[data-test-nav-variant]");
		assert(nav, "nav container must be rendered");
		expect(nav.getAttribute("data-test-nav-variant")).toBe("guest");
	});

	it("should render authenticated navigation when state is authenticated", () => {
		const page = createTestPageBody();
		const result = Base(page, { cspNonce: CSP_NONCE, isAuthenticated: true, emailVerified: true }).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const nav = doc.querySelector("[data-test-nav-variant]");
		assert(nav, "nav container must be rendered");
		expect(nav.getAttribute("data-test-nav-variant")).toBe("authenticated");
	});

	it("renders the Import Links nav item for unauthenticated requests so guests can start a migration", () => {
		const page = createTestPageBody();
		const result = Base(page, GUEST_STATE).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const button = doc.querySelector('[data-test-nav-item="import"]');
		assert(button, "Import Links nav item must be rendered for guests");
		expect(button.textContent).toBe("Import Links");
		const form = button.closest("form");
		assert(form, "Import Links nav item must be wrapped in a form");
		const action = form.getAttribute("action");
		assert(action, "Import Links form must have an action");
		expect(new URL(action, "https://readplace.com").pathname).toBe("/import");
	});

	it("renders the Account nav item for authenticated full-access users", () => {
		const page = createTestPageBody();
		const result = Base(page, { cspNonce: CSP_NONCE, isAuthenticated: true, emailVerified: true }).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const button = doc.querySelector('[data-test-nav-item="account"]');
		assert(button, "Account nav item must be rendered for authenticated users");
		expect(button.textContent).toBe("Account");
		const form = button.closest("form");
		assert(form, "Account nav item must be wrapped in a form");
		expect(form.getAttribute("method")?.toUpperCase()).toBe("GET");
		expect(form.getAttribute("action")).toBe("/account?utm_source=header-nav&utm_medium=internal&utm_content=account");
	});

	it("hides the Account nav item for unauthenticated requests", () => {
		const page = createTestPageBody();
		const result = Base(page, { cspNonce: CSP_NONCE, isAuthenticated: false, emailVerified: undefined }).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const navItems = Array.from(doc.querySelectorAll("[data-test-nav-item]")).map(
			(el) => el.getAttribute("data-test-nav-item"),
		);
		expect(navItems).toEqual(["install", "import", "features", "login"]);
	});

	it("renders the full nav (queue + install + inbox + integrations + account + blog + privacy + terms + logout) for an authenticated full-access user", () => {
		const page = createTestPageBody();
		const result = Base(page, {
			cspNonce: CSP_NONCE,
			isAuthenticated: true,
			emailVerified: true,
			paidFeaturesLocked: false,
		}).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const navItems = Array.from(doc.querySelectorAll("[data-test-nav-item]")).map(
			(el) => el.getAttribute("data-test-nav-item"),
		);
		expect(navItems).toEqual(["queue", "install", "inbox", "integrations", "account", "blog", "privacy", "terms", "logout"]);
	});

	it("hands the signed-in user to the header so the account section renders as the user menu", () => {
		const page = createTestPageBody();
		const result = Base(page, {
			cspNonce: CSP_NONCE,
			isAuthenticated: true,
			emailVerified: true,
			signedInUser: { email: "ana_lu@example.com", displayName: undefined },
		}).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const menu = doc.querySelector("[data-test-nav-user]");
		assert(menu, "the user menu must render when the banner state carries the email");
		expect(menu.querySelector(".nav__avatar")?.textContent).toBe("AL");
		expect(menu.querySelector("[data-test-nav-user-name]")?.textContent).toBe("ana_lu@example.com");
	});

	it("keeps Install, Integrations and Account for a free-plan user (trial-expired / subscription-cancelled), but hides Inbox, a paid feature", () => {
		const page = createTestPageBody();
		const result = Base(page, {
			cspNonce: CSP_NONCE,
			isAuthenticated: true,
			emailVerified: true,
			paidFeaturesLocked: true,
		}).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const navItems = Array.from(doc.querySelectorAll("[data-test-nav-item]")).map(
			(el) => el.getAttribute("data-test-nav-item"),
		);
		expect(navItems).toEqual(["queue", "install", "integrations", "account", "blog", "privacy", "terms", "logout"]);
	});

	it("should include the footer with copyright", () => {
		const page = createTestPageBody();
		const result = Base(page, GUEST_STATE).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const footer = doc.querySelector(".footer__copyright");
		expect(footer?.textContent).toContain("Readplace");
	});

	it("renders the footer for a guest but not for a signed-in reader, whose account menu carries Privacy and Terms instead", () => {
		const landmarks = (state: BannerState) =>
			Array.from(
				new JSDOM(Base(createTestPageBody(), state).to("text/html").body).window.document.querySelectorAll(
					"header, main, footer",
				),
			).map((el) => el.tagName.toLowerCase());

		expect(landmarks(GUEST_STATE)).toEqual(["header", "main", "footer"]);
		expect(landmarks({ cspNonce: CSP_NONCE, isAuthenticated: true, emailVerified: true })).toEqual(["header", "main"]);
	});

	it("hands the request path to the header so the page's own destination is the current nav item", () => {
		const page = createTestPageBody();
		const result = Base(page, {
			cspNonce: CSP_NONCE,
			isAuthenticated: true,
			emailVerified: true,
			currentPath: "/queue/abc123/view",
		}).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const current = Array.from(doc.querySelectorAll('[aria-current="page"]')).map((el) =>
			el.getAttribute("data-test-nav-item"),
		);
		expect(current).toEqual(["queue"]);
	});

	it("renders one empty persistent live region for toast announcements, outside <main> so a main-targeted swap never replaces it", () => {
		const page = createTestPageBody();
		const result = Base(page, GUEST_STATE).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const regions = doc.querySelectorAll("#toast-live-region");
		expect(regions.length).toBe(1);
		const region = regions[0];
		expect(region.getAttribute("role")).toBe("status");
		expect(region.getAttribute("aria-live")).toBe("polite");
		expect(region.textContent).toBe("");
		expect(region.closest("main")).toBeNull();
	});

	it("should include the offline banner", () => {
		const page = createTestPageBody();
		const result = Base(page, GUEST_STATE).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const banner = doc.querySelector(".offline-banner");
		expect(banner?.getAttribute("aria-hidden")).toBe("true");
		expect(banner?.classList.contains("banner-bar")).toBe(true);
	});

	it("words the offline banner to tell a reader without a connection that their reading is offline and Readplace is read-only", () => {
		const doc = new JSDOM(Base(createTestPageBody(), GUEST_STATE).to("text/html").body).window.document;

		const banner = doc.querySelector(".offline-banner");
		assert(banner, "the offline banner must be rendered");
		expect(offlineBannerText()).toBe(
			"Your internet is not working, your reading is offline. Readplace is read-only until you're back online.",
		);
		expect(banner.textContent.trim()).toBe(offlineBannerText());
	});

	it("shows the offline sentence while the browser reports no connection, then 'Back online' once it returns", () => {
		const connection = { online: false };
		const dom = new JSDOM(Base(createTestPageBody(), GUEST_STATE).to("text/html").body, {
			runScripts: "dangerously",
			beforeParse(window) {
				Object.defineProperty(window.navigator, "onLine", { get: () => connection.online });
			},
		});
		const banner = dom.window.document.querySelector(".offline-banner");
		assert(banner, "the offline banner must be rendered");

		expect(banner.textContent).toBe(offlineBannerText());
		expect(banner.classList.contains("offline-banner--visible")).toBe(true);
		expect(banner.getAttribute("aria-hidden")).toBe("false");

		connection.online = true;
		dom.window.dispatchEvent(new dom.window.Event("online"));

		expect(banner.textContent).toBe("Back online");
		expect(banner.classList.contains("offline-banner--visible")).toBe(true);

		dom.window.close();
	});

	it("shows the offline sentence when the worker served a stored copy, even while the browser reports a connection", () => {
		const page = renderUnderOfflineWorker();
		expect(page.banner.getAttribute("aria-hidden")).toBe("true");

		page.workerSays(STORED_COPY);

		expect(page.banner.textContent).toBe(offlineBannerText());
		expect(page.banner.classList.contains("offline-banner--visible")).toBe(true);
		expect(page.banner.getAttribute("aria-hidden")).toBe("false");

		page.dom.window.close();
	});

	it("flashes 'Back online' once the worker serves a live page after a stored copy", () => {
		const page = renderUnderOfflineWorker();
		page.workerSays(STORED_COPY);

		page.workerSays(LIVE_PAGE);

		expect(page.banner.textContent).toBe("Back online");
		expect(page.banner.classList.contains("offline-banner--visible")).toBe(true);

		page.dom.window.close();
	});

	it("flashes 'Back online' when the connection returns while a stored copy is on screen", () => {
		const page = renderUnderOfflineWorker();
		page.workerSays(STORED_COPY);

		page.dom.window.dispatchEvent(new page.dom.window.Event("online"));

		expect(page.banner.textContent).toBe("Back online");
		expect(page.banner.classList.contains("offline-banner--visible")).toBe(true);

		page.dom.window.close();
	});

	it("keeps the banner hidden when a live page arrives with nothing to recover from", () => {
		const page = renderUnderOfflineWorker();

		page.workerSays(LIVE_PAGE);

		expect(page.banner.textContent.trim()).toBe(offlineBannerText());
		expect(page.banner.classList.contains("offline-banner--visible")).toBe(false);
		expect(page.banner.getAttribute("aria-hidden")).toBe("true");

		page.dom.window.close();
	});

	it("keeps the banner hidden on a message of another kind from the worker", () => {
		const page = renderUnderOfflineWorker();

		page.workerSays({ type: "readplace:something-else", source: OFFLINE_COPY_READER_SOURCE });

		expect(page.banner.classList.contains("offline-banner--visible")).toBe(false);
		expect(page.banner.getAttribute("aria-hidden")).toBe("true");

		page.dom.window.close();
	});

	it("shows the offline sentence when a request the reader made cannot reach the network, even while the browser reports a connection", () => {
		const page = renderUnderOfflineWorker();

		page.requestFails(CARD_TITLE_REQUEST);

		expect(page.banner.textContent).toBe(offlineBannerText());
		expect(page.banner.classList.contains("offline-banner--visible")).toBe(true);
		expect(page.banner.getAttribute("aria-hidden")).toBe("false");

		page.dom.window.close();
	});

	it("shows the offline sentence when the reader's tap fails on a card that polls in the background", () => {
		const page = renderUnderOfflineWorker();

		page.requestFails({
			markup: `<article data-background-request hx-get="/queue/abc123/card" hx-trigger="every 3s">${CARD_TITLE_REQUEST.markup}</article>`,
			sender: CARD_TITLE_REQUEST.sender,
		});

		expect(page.banner.classList.contains("offline-banner--visible")).toBe(true);

		page.dom.window.close();
	});

	it("keeps the banner hidden when only a background request cannot reach the network", () => {
		const page = renderUnderOfflineWorker();

		page.requestFails({
			markup: `<span class="counts" data-background-request hx-get="/queue/counts" hx-trigger="load"></span>`,
			sender: ".counts",
		});

		expect(page.banner.classList.contains("offline-banner--visible")).toBe(false);
		expect(page.banner.getAttribute("aria-hidden")).toBe("true");

		page.dom.window.close();
	});

	it("flashes 'Back online' once the worker serves a live page after a request failed", () => {
		const page = renderUnderOfflineWorker();
		page.requestFails(CARD_TITLE_REQUEST);

		page.workerSays(LIVE_PAGE);

		expect(page.banner.textContent).toBe("Back online");
		expect(page.banner.classList.contains("offline-banner--visible")).toBe(true);

		page.dom.window.close();
	});

	it("flashes 'Back online' when the connection returns after a request failed", () => {
		const page = renderUnderOfflineWorker();
		page.requestFails(CARD_TITLE_REQUEST);

		page.dom.window.dispatchEvent(new page.dom.window.Event("online"));

		expect(page.banner.textContent).toBe("Back online");
		expect(page.banner.classList.contains("offline-banner--visible")).toBe(true);

		page.dom.window.close();
	});

	it.each([200, 500])(
		"flashes 'Back online' when the reader's next request reaches the server and is answered %i, though the browser never reported the connection lost",
		(status) => {
			const page = renderUnderOfflineWorker();
			page.requestFails(IMPORT_TOGGLE_REQUEST);

			page.requestAnswered({ ...IMPORT_TOGGLE_REQUEST, status, headers: {} });

			expect(page.banner.textContent).toBe("Back online");
			expect(page.banner.classList.contains("offline-banner--visible")).toBe(true);
			expect(page.banner.getAttribute("aria-hidden")).toBe("false");

			page.dom.window.close();
		},
	);

	it("keeps the offline sentence when the request htmx reports on is one that never reached the server", () => {
		const page = renderUnderOfflineWorker();
		page.requestFails(IMPORT_TOGGLE_REQUEST);

		page.requestAnswered({ ...IMPORT_TOGGLE_REQUEST, status: 0, headers: {} });

		expect(page.banner.textContent).toBe(offlineBannerText());
		expect(page.banner.classList.contains("offline-banner--visible")).toBe(true);

		page.dom.window.close();
	});

	it("keeps the offline sentence, asking for no revalidation, when the device's stored copy answers the reader's request", () => {
		const page = renderUnderOfflineWorker();
		page.workerSays(STORED_COPY);

		page.requestAnswered({
			...CARD_TITLE_REQUEST,
			status: 200,
			headers: { [OFFLINE_SAVED_AT_HEADER]: STORED_COPY_SAVED_AT },
		});

		expect(page.banner.textContent).toBe(offlineBannerText());
		expect(page.banner.classList.contains("offline-banner--visible")).toBe(true);
		expect(page.posted).toEqual([]);

		page.dom.window.close();
	});

	it("keeps the offline sentence when only a background request reaches the server", () => {
		const page = renderUnderOfflineWorker();
		page.requestFails(IMPORT_TOGGLE_REQUEST);

		page.requestAnswered({ ...CARD_POLL_REQUEST, status: 200, headers: {} });

		expect(page.banner.textContent).toBe(offlineBannerText());
		expect(page.banner.classList.contains("offline-banner--visible")).toBe(true);

		page.dom.window.close();
	});

	it("keeps the offline sentence when a background request that swapped itself away reaches the server, though htmx reports it on the page around it", () => {
		const page = renderUnderOfflineWorker();
		page.requestFails(IMPORT_TOGGLE_REQUEST);

		page.requestAnsweredAfterSwappingItsSenderAway({ ...CARD_POLL_REQUEST, status: 200, headers: {} });

		expect(page.banner.textContent).toBe(offlineBannerText());
		expect(page.banner.classList.contains("offline-banner--visible")).toBe(true);

		page.dom.window.close();
	});

	it("asks the worker to revalidate the stored copy on screen when the reader's next request reaches the server", () => {
		const page = renderUnderOfflineWorker();
		page.workerSays(STORED_COPY);

		page.requestAnswered({ ...IMPORT_TOGGLE_REQUEST, status: 200, headers: {} });

		expect(page.banner.textContent).toBe("Back online");
		expect(page.posted).toEqual([
			{ type: REVALIDATE_READER_MESSAGE_TYPE, url: READER_PAGE_URL, version: STORED_COPY_VERSION },
		]);

		page.dom.window.close();
	});

	it("asks for the stored copy's revalidation once when the reader's request reaches the server after the returning connection already asked", () => {
		const page = renderUnderOfflineWorker();
		page.workerSays(STORED_COPY);
		page.dom.window.dispatchEvent(new page.dom.window.Event("online"));

		page.requestAnswered({ ...IMPORT_TOGGLE_REQUEST, status: 200, headers: {} });

		expect(page.posted).toEqual([
			{ type: REVALIDATE_READER_MESSAGE_TYPE, url: READER_PAGE_URL, version: STORED_COPY_VERSION },
		]);

		page.dom.window.close();
	});

	it("keeps the 'Back online' flash the reader's request started running when the worker then reports the live page that request brought", () => {
		const page = renderUnderOfflineWorker();
		page.requestFails(CARD_TITLE_REQUEST);
		page.requestAnswered({ ...CARD_TITLE_REQUEST, status: 200, headers: {} });

		page.workerSays(LIVE_PAGE);

		expect(page.banner.textContent).toBe("Back online");
		expect(page.banner.classList.contains("offline-banner--visible")).toBe(true);
		expect(page.banner.getAttribute("aria-hidden")).toBe("false");

		page.dom.window.close();
	});

	it("asks for the messages the worker posted before the page's script ran", () => {
		const page = renderUnderOfflineWorker();

		expect(page.messageStarts).toEqual(["started"]);

		page.dom.window.close();
	});

	it("renders the newer-version bar hidden in the banner area, worded for the reader with a small secondary Refresh button", () => {
		const doc = new JSDOM(Base(createTestPageBody(), GUEST_STATE).to("text/html").body).window.document;

		const bar = doc.querySelector(".banner-area > .newer-version-banner");
		assert(bar, "the newer-version bar must sit in the banner area");
		const refresh = bar.querySelector("button[data-newer-version-refresh]");
		assert(refresh, "the newer-version bar must carry its Refresh button");
		expect(newerVersionBannerText()).toBe("There's a newer version of this article reader, want to refresh?");
		expect(bar.querySelector("[data-test-newer-version-message]")?.textContent).toBe(newerVersionBannerText());
		expect(bar.classList.contains("banner-bar")).toBe(true);
		expect(bar.getAttribute("aria-hidden")).toBe("true");
		expect(bar.hasAttribute("inert")).toBe(true);
		expect(refresh.textContent).toBe("Refresh");
		expect(Array.from(refresh.classList)).toEqual(expect.arrayContaining(["btn", "btn--secondary", "btn--s"]));
	});

	it("records the stored copy on screen on <html>, where a later script or a <main> htmx swaps in can find it, until a live page arrives", () => {
		const page = renderUnderOfflineWorker();

		page.workerSays(STORED_COPY);

		expect(page.root.getAttribute(OFFLINE_COPY_PATH_ATTRIBUTE)).toBe(READER_PAGE_PATH);
		expect(page.root.getAttribute(OFFLINE_COPY_SAVED_AT_ATTRIBUTE)).toBe(STORED_COPY_SAVED_AT);

		page.workerSays(LIVE_PAGE);

		expect(page.root.hasAttribute(OFFLINE_COPY_PATH_ATTRIBUTE)).toBe(false);
		expect(page.root.hasAttribute(OFFLINE_COPY_SAVED_AT_ATTRIBUTE)).toBe(false);

		page.dom.window.close();
	});

	it("shows the newer-version bar in place of the offline banner when the worker says the article on screen has a newer version online", () => {
		const page = renderUnderOfflineWorker();
		page.workerSays(STORED_COPY);

		page.workerSays({ type: READER_VERSION_MESSAGE_TYPE, path: READER_PAGE_PATH, version: NEWER_READER_VERSION });

		expect(page.newerVersion.classList.contains("newer-version-banner--visible")).toBe(true);
		expect(page.newerVersion.getAttribute("aria-hidden")).toBe("false");
		expect(page.newerVersion.hasAttribute("inert")).toBe(false);
		expect(page.banner.classList.contains("offline-banner--visible")).toBe(false);
		expect(page.banner.getAttribute("aria-hidden")).toBe("true");
		expect(page.root.getAttribute(OFFLINE_COPY_PATH_ATTRIBUTE)).toBe(READER_PAGE_PATH);

		page.dom.window.close();
	});

	it("ignores a version message about a page the reader has moved on from", () => {
		const page = renderUnderOfflineWorker();
		page.workerSays(STORED_COPY);

		page.workerSays({ type: READER_VERSION_MESSAGE_TYPE, path: "/queue/another/view", version: NEWER_READER_VERSION });
		page.workerSays({ type: READER_VERSION_MESSAGE_TYPE, path: "/queue/another/view", version: "same" });

		expect(page.newerVersion.classList.contains("newer-version-banner--visible")).toBe(false);
		expect(page.banner.textContent).toBe(offlineBannerText());
		expect(page.banner.classList.contains("offline-banner--visible")).toBe(true);
		expect(page.root.getAttribute(OFFLINE_COPY_PATH_ATTRIBUTE)).toBe(READER_PAGE_PATH);

		page.dom.window.close();
	});

	it("lets the stored copy go and flashes 'Back online' when the worker says the copy on screen is the current version", () => {
		const page = renderUnderOfflineWorker();
		page.workerSays(STORED_COPY);

		page.workerSays({ type: READER_VERSION_MESSAGE_TYPE, path: READER_PAGE_PATH, version: "same" });

		expect(page.root.hasAttribute(OFFLINE_COPY_PATH_ATTRIBUTE)).toBe(false);
		expect(page.root.hasAttribute(OFFLINE_COPY_SAVED_AT_ATTRIBUTE)).toBe(false);
		expect(page.banner.textContent).toBe("Back online");
		expect(page.banner.classList.contains("offline-banner--visible")).toBe(true);
		expect(page.newerVersion.classList.contains("newer-version-banner--visible")).toBe(false);

		page.dom.window.close();
	});

	it("leaves the 'Back online' flash the returning connection started running when the worker then says the copy is current", () => {
		const page = renderUnderOfflineWorker();
		page.workerSays(STORED_COPY);
		page.dom.window.dispatchEvent(new page.dom.window.Event("online"));

		page.workerSays({ type: READER_VERSION_MESSAGE_TYPE, path: READER_PAGE_PATH, version: "same" });

		expect(page.root.hasAttribute(OFFLINE_COPY_PATH_ATTRIBUTE)).toBe(false);
		expect(page.banner.textContent).toBe("Back online");
		expect(page.banner.classList.contains("offline-banner--visible")).toBe(true);

		page.dom.window.close();
	});

	it("asks the worker to revalidate the article when the connection returns over its stored copy, naming the version on screen", () => {
		const page = renderUnderOfflineWorker();
		page.workerSays(STORED_COPY);

		page.dom.window.dispatchEvent(new page.dom.window.Event("online"));

		expect(page.posted).toEqual([
			{ type: REVALIDATE_READER_MESSAGE_TYPE, url: READER_PAGE_URL, version: STORED_COPY_VERSION },
		]);

		page.dom.window.close();
	});

	it("asks for no revalidation when the connection returns over a live page", () => {
		const page = renderUnderOfflineWorker();
		page.workerSays(LIVE_PAGE);

		page.dom.window.dispatchEvent(new page.dom.window.Event("online"));

		expect(page.posted).toEqual([]);

		page.dom.window.close();
	});

	it("asks for no revalidation of a stored copy the reader has moved on from", () => {
		const page = renderUnderOfflineWorker();
		page.workerSays({ ...STORED_COPY, path: "/queue/another/view" });

		page.dom.window.dispatchEvent(new page.dom.window.Event("online"));

		expect(page.posted).toEqual([]);

		page.dom.window.close();
	});

	it("puts the newer-version bar away once the worker serves the next page", () => {
		const page = renderUnderOfflineWorker();
		page.workerSays(STORED_COPY);
		page.workerSays({ type: READER_VERSION_MESSAGE_TYPE, path: READER_PAGE_PATH, version: NEWER_READER_VERSION });

		page.workerSays(LIVE_PAGE);

		expect(page.newerVersion.classList.contains("newer-version-banner--visible")).toBe(false);
		expect(page.newerVersion.getAttribute("aria-hidden")).toBe("true");
		expect(page.newerVersion.hasAttribute("inert")).toBe(true);

		page.dom.window.close();
	});

	it("reloads the article when the reader presses Refresh", () => {
		const page = renderUnderOfflineWorker();
		page.workerSays(STORED_COPY);
		page.workerSays({ type: READER_VERSION_MESSAGE_TYPE, path: READER_PAGE_PATH, version: NEWER_READER_VERSION });
		const refresh = page.newerVersion.querySelector<HTMLElement>("[data-newer-version-refresh]");
		assert(refresh, "the newer-version bar must carry its Refresh button");
		expect(page.navigations).toEqual([]);

		refresh.click();

		expect(page.navigations).toEqual(["Not implemented: navigation (except hash changes)"]);

		page.dom.window.close();
	});

	it("ships the shared banner bar rules ahead of every bar's own modifiers, so a modifier wins where they overlap", () => {
		const doc = new JSDOM(Base(createTestPageBody(), GUEST_STATE).to("text/html").body).window.document;
		const css = Array.from(doc.head.querySelectorAll("style"))
			.map((style) => style.textContent ?? "")
			.join("");

		const bar = css.indexOf(".banner-bar {");
		expect(bar).toBeGreaterThan(-1);
		for (const modifier of [
			".changelog-banner--visible",
			".offline-banner {",
			".newer-version-banner {",
			".verify-banner--visible",
			".extension-suggestion-banner {",
		]) {
			expect(css.indexOf(modifier)).toBeGreaterThan(bar);
		}
	});

	it("renders the extension suggestion banner element with data-show='false' by default", () => {
		const page = createTestPageBody();
		const result = Base(page, GUEST_STATE).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const banner = doc.querySelector("[data-test-extension-suggestion-banner]");
		assert(banner, "extension suggestion banner must always be in the DOM");
		expect(banner.getAttribute("data-show-extension-suggestion")).toBe("false");
	});

	it("sets data-show='true' on the extension suggestion banner when state asks for it", () => {
		const page = createTestPageBody();
		const result = Base(page, {
			cspNonce: CSP_NONCE,
			isAuthenticated: true,
			emailVerified: true,
			showExtensionSuggestionBanner: true,
		}).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const banner = doc.querySelector("[data-test-extension-suggestion-banner]");
		assert(banner, "extension suggestion banner must always be in the DOM");
		expect(banner.getAttribute("data-show-extension-suggestion")).toBe("true");
	});

	it("loads the extension suggestion banner client bundle", () => {
		const page = createTestPageBody();
		const result = Base(page, GUEST_STATE).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const script = doc.querySelector(
			'script[src$="/client-dist/extension-suggestion-banner.client.js"]',
		);
		assert(script, "extension suggestion banner client script must be rendered");
		expect(script.hasAttribute("defer")).toBe(true);
	});

	it("loads every script from this origin, with htmx's config on a <head> meta instead of an inline script", () => {
		const page = createTestPageBody();
		const doc = new JSDOM(Base(page, GUEST_STATE).to("text/html").body).window.document;

		const htmx = doc.querySelector('script[src="/client-dist/htmx.client.js"]');
		assert(htmx, "htmx must load from the same-origin client-dist mount");
		expect(htmx.hasAttribute("defer")).toBe(true);

		expect(
			Array.from(doc.querySelectorAll("script[src]")).map((script) => {
				const src = script.getAttribute("src");
				assert(src, "a script matched by [src] must carry a src");
				return new URL(src, "https://readplace.com").origin;
			}),
		).toEqual(["https://readplace.com", "https://readplace.com", "https://readplace.com", "https://readplace.com"]);

		const configMeta = doc.head.querySelector('meta[name="htmx-config"]');
		assert(configMeta, "htmx config must ride a <head> meta so htmx reads it at init");
		expect(JSON.parse(configMeta.getAttribute("content") ?? "")).toEqual({
			scrollBehavior: "smooth",
			responseHandling: [
				{ code: "204", swap: false },
				{ code: "[23]..", swap: true },
				{ code: "422", swap: true },
				{ code: "[45]..", swap: false, error: true },
			],
		});
	});

	it("emits the htmx bundle and its config meta only for a site that opts in", () => {
		const page = createTestPageBody();
		const htmxConfig = (doc: Document): string =>
			doc.head.querySelector('meta[name="htmx-config"]')?.getAttribute("content") ?? "";
		const rendered = (htmx: HtmxDelivery): Document =>
			new JSDOM(
				initBase({ staticBaseUrl: "", liveReload: false, renderNav: GlobalNav, htmx })(
					page,
					GUEST_STATE,
				).to("text/html").body,
			).window.document;

		const loaded = rendered(HtmxLoaded);
		const omitted = rendered(HtmxOmitted);

		expect(htmxConfig(loaded)).toBe(
			'{"scrollBehavior":"smooth","responseHandling":[{"code":"204","swap":false},{"code":"[23]..","swap":true},{"code":"422","swap":true},{"code":"[45]..","swap":false,"error":true}]}',
		);
		expect(htmxConfig(omitted)).toBe("");
		expect(loadedClientScripts(loaded)).toEqual([
			"/client-dist/htmx.client.js",
			"/client-dist/extension-suggestion-banner.client.js",
			"/client-dist/toast.client.js",
			"/client-dist/menu.client.js",
		]);
		expect(loadedClientScripts(omitted)).toEqual([
			"/client-dist/extension-suggestion-banner.client.js",
			"/client-dist/toast.client.js",
			"/client-dist/menu.client.js",
		]);
	});

	it("renders the changelog banner hidden by default (no announcement in state)", () => {
		const page = createTestPageBody();
		const result = Base(page, GUEST_STATE).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const banner = doc.querySelector("[data-test-changelog-banner]");
		assert(banner, "changelog banner element must always be in the DOM");
		expect(banner.classList.contains("changelog-banner--hidden")).toBe(true);
	});

	it("renders the changelog banner visible inside the banner area when state carries an announcement", () => {
		const page = createTestPageBody();
		const result = Base(page, {
			...GUEST_STATE,
			changelogBanner: {
				hook: "I added keyboard shortcuts to the reader",
				href: "/blog/keyboard-shortcuts?utm_source=changelog-banner&utm_medium=internal&utm_content=read-more",
				version: CHANGELOG_VERSION,
			},
		}).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const bannerArea = doc.querySelector(".banner-area");
		assert(bannerArea, "banner area must be rendered");
		const banner = bannerArea.querySelector("[data-test-changelog-banner]");
		assert(banner, "changelog banner must render inside the banner area");
		expect(banner.classList.contains("changelog-banner--visible")).toBe(true);
		expect(banner.querySelector(".changelog-banner__hook")?.textContent).toBe(
			"I added keyboard shortcuts to the reader",
		);
		expect(banner.querySelector("script")).toBeNull();
	});

	it("threads currentPath into the changelog dismiss form so dismissing stays on the current page", () => {
		const page = createTestPageBody();
		const result = Base(page, {
			...GUEST_STATE,
			currentPath: "/blog/keyboard-shortcuts",
			changelogBanner: {
				hook: "I added keyboard shortcuts to the reader",
				href: "/blog/keyboard-shortcuts?utm_source=changelog-banner&utm_medium=internal&utm_content=read-more",
				version: CHANGELOG_VERSION,
			},
		}).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const returnTo = doc.querySelector('.changelog-banner__dismiss input[name="returnTo"]');
		assert(returnTo, "the dismiss form must carry the return path");
		expect(returnTo.getAttribute("value")).toBe("/blog/keyboard-shortcuts");
	});

	it("leaves the changelog banner for the browser to fetch inside the banner area, carrying the page's path and click surface", () => {
		const page = createTestPageBody({ clickSurface: "reader-public" });
		const result = Base(page, {
			...GUEST_STATE,
			currentPath: "/view?url=https%3A%2F%2Fexample.com",
			changelogBanner: FETCH_CHANGELOG_BANNER_IN_BROWSER,
		}).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const banner = doc.querySelector(".banner-area [data-test-changelog-banner]");
		assert(banner, "the banner placeholder must render inside the banner area");
		expect(banner.classList.contains("changelog-banner--hidden")).toBe(true);
		const url = new URL(String(banner.getAttribute("hx-get")), "https://readplace.com");
		expect(url.pathname).toBe("/blog/changelog-banner");
		expect(url.searchParams.get("returnTo")).toBe("/view?url=https%3A%2F%2Fexample.com");
		expect(url.searchParams.get("surface")).toBe("reader-public");
	});

	it("should set meta description from seo", () => {
		const page = createTestPageBody({ seo: { title: "T", description: "My desc", canonicalUrl: "https://readplace.com" } });
		const result = Base(page, GUEST_STATE).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const meta = doc.querySelector('meta[name="description"]');
		expect(meta?.getAttribute("content")).toBe("My desc");
	});

	it("renders markdown when text/markdown is requested, prefixing the title and description", () => {
		const page = createTestPageBody({
			seo: {
				title: "My Markdown Title",
				description: "Markdown description.",
				canonicalUrl: "https://readplace.com/test",
			},
			content: { html: "<main><h2>Section</h2><p>Body copy.</p></main>" },
		});

		const result = Base(page, GUEST_STATE).to("text/markdown");

		expect(result.statusCode).toBe(200);
		expect(result.headers["content-type"]).toBe("text/markdown; charset=utf-8");
		expect(result.body.startsWith("# My Markdown Title")).toBe(true);
		expect(result.body).toContain("Markdown description.");
		expect(result.body).toContain("Body copy.");
		expect(result.body).not.toContain("<main>");
	});

	it("uses markdown content verbatim when provided, skipping HTML conversion", () => {
		const page = createTestPageBody({
			content: { html: "<main><p>HTML body.</p></main>", markdown: "## Article\n\nClean prose." },
		});

		const result = Base(page, GUEST_STATE).to("text/markdown");

		expect(result.body).toContain("## Article");
		expect(result.body).toContain("Clean prose.");
		expect(result.body).not.toContain("HTML body.");
	});

	it("should render structured data when provided", () => {
		const page = createTestPageBody({
			seo: {
				title: "T",
				description: "D",
				canonicalUrl: "https://readplace.com",
				structuredData: [{ "@context": "https://schema.org", "@type": "WebSite", name: "Readplace" }],
			},
		});
		const result = Base(page, GUEST_STATE).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const ldJson = doc.querySelector('script[type="application/ld+json"]');
		const data = JSON.parse(ldJson?.textContent || "{}");
		expect(data.name).toBe("Readplace");
	});

	function extractJsonLdBlock(html: string): string {
		const openTag = `<script type="application/ld+json" nonce="${CSP_NONCE}">`;
		const start = html.indexOf(openTag);
		assert(start >= 0, "JSON-LD script block must be rendered");
		const innerStart = start + openTag.length;
		const innerEnd = html.indexOf("</script>", innerStart);
		assert(innerEnd >= 0, "JSON-LD script block must be closed");
		return html.slice(innerStart, innerEnd);
	}

	it("escapes a </script> payload in structured data so it cannot terminate the JSON-LD block", () => {
		const hostileHeadline = "</script><script>alert(1)</script>";
		const page = createTestPageBody({
			seo: {
				title: "T",
				description: "D",
				canonicalUrl: "https://readplace.com",
				structuredData: [{ "@type": "Article", headline: hostileHeadline }],
			},
		});
		const result = Base(page, GUEST_STATE).to("text/html");

		// Everything up to the first real closing tag must be the complete JSON,
		// with the payload's tags emitted only in their JSON-escaped form.
		const inner = extractJsonLdBlock(result.body);
		expect(inner).toBe(
			'{"@type":"Article","headline":"\\u003c/script\\u003e\\u003cscript\\u003ealert(1)\\u003c/script\\u003e"}',
		);
		expect(JSON.parse(inner)).toEqual({ "@type": "Article", headline: hostileHeadline });
	});

	it("escapes <!-- and the U+2028/U+2029 line separators in structured data", () => {
		const page = createTestPageBody({
			seo: {
				title: "T",
				description: "D",
				canonicalUrl: "https://readplace.com",
				structuredData: [
					{
						"@type": "Article",
						headline: "line\u2028paragraph\u2029end",
						description: "<!-- sneaky comment -->",
					},
				],
			},
		});
		const result = Base(page, GUEST_STATE).to("text/html");

		const inner = extractJsonLdBlock(result.body);
		expect(inner).toBe(
			'{"@type":"Article","headline":"line\\u2028paragraph\\u2029end","description":"\\u003c!-- sneaky comment --\\u003e"}',
		);
	});

	it("round-trips structured data through escaping: parsing the JSON-LD block deep-equals the input", () => {
		const original = {
			"@context": "https://schema.org",
			"@type": "Article",
			headline: '</script><!--<script>alert(1)</script>-->',
			description: 'Ampersands & angle <brackets> with "quotes", back\\slashes and line\u2028paragraph\u2029separators',
			isBasedOn: { "@type": "Article", url: "https://example.com/a?b=1&c=<2>" },
			keywords: ["a<b", "c>d", "e&f"],
		};
		const page = createTestPageBody({
			seo: {
				title: "T",
				description: "D",
				canonicalUrl: "https://readplace.com",
				structuredData: [original],
			},
		});
		const result = Base(page, GUEST_STATE).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const ldJson = doc.querySelector('script[type="application/ld+json"]');
		assert(ldJson?.textContent, "JSON-LD script must survive HTML parsing as a single block");
		expect(JSON.parse(ldJson.textContent)).toEqual(original);
	});

	it("should show verification banner when authenticated and email not verified", () => {
		const page = createTestPageBody();
		const result = Base(page, { cspNonce: CSP_NONCE, isAuthenticated: true, emailVerified: false }).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const banner = doc.querySelector("[data-test-verify-banner]");
		assert(banner, "verify banner must be rendered");
		expect(banner.classList.contains("verify-banner--visible")).toBe(true);
		expect(banner.textContent).toContain("Please verify your email");
	});

	it("should show the days-only countdown when a verification deadline is approaching", () => {
		const page = createTestPageBody();
		const result = Base(page, {
			cspNonce: CSP_NONCE,
			isAuthenticated: true,
			emailVerified: false,
			verification: { state: "counting-down", daysLeft: 3 },
		}).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const banner = doc.querySelector("[data-test-verify-banner]");
		assert(banner, "verify banner must be rendered");
		expect(banner.getAttribute("data-verification-state")).toBe("counting-down");
		expect(banner.textContent).toContain("within 3 days to keep your account active");
	});

	it("should switch to the locked contact-support copy once the account is locked", () => {
		const page = createTestPageBody();
		const result = Base(page, {
			cspNonce: CSP_NONCE,
			isAuthenticated: true,
			emailVerified: false,
			verification: { state: "locked" },
		}).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const banner = doc.querySelector("[data-test-verify-banner]");
		assert(banner, "verify banner must be rendered");
		expect(banner.getAttribute("data-verification-state")).toBe("locked");
		expect(
			banner.querySelector(".verify-banner__contact")?.getAttribute("href"),
		).toBe("mailto:readplace+verification@readplace.com");
	});

	it("should hide verification banner when email is verified", () => {
		const page = createTestPageBody();
		const result = Base(page, { cspNonce: CSP_NONCE, isAuthenticated: true, emailVerified: true }).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const banner = doc.querySelector("[data-test-verify-banner]");
		assert(banner, "verify banner must be rendered");
		expect(banner.classList.contains("verify-banner--hidden")).toBe(true);
	});

	it("should hide verification banner when not authenticated", () => {
		const page = createTestPageBody();
		const result = Base(page, { cspNonce: CSP_NONCE, isAuthenticated: false, emailVerified: false }).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const banner = doc.querySelector("[data-test-verify-banner]");
		assert(banner, "verify banner must be rendered");
		expect(banner.classList.contains("verify-banner--hidden")).toBe(true);
	});

	it("should hide verification banner when emailVerified is undefined", () => {
		const page = createTestPageBody();
		const result = Base(page, { cspNonce: CSP_NONCE, isAuthenticated: true, emailVerified: undefined }).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const banner = doc.querySelector("[data-test-verify-banner]");
		assert(banner, "verify banner must be rendered");
		expect(banner.classList.contains("verify-banner--hidden")).toBe(true);
	});

	it("should rewrite relative canonical URLs to absolute readplace.com URLs", () => {
		const page = createTestPageBody({
			seo: { title: "T", description: "D", canonicalUrl: "/login" },
		});
		const result = Base(page, GUEST_STATE).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		expect(
			doc.querySelector('link[rel="canonical"]')?.getAttribute("href"),
		).toBe("https://readplace.com/login");
		expect(
			doc
				.querySelector('meta[property="og:url"]')
				?.getAttribute("content"),
		).toBe("https://readplace.com/login");
	});

	it("should leave absolute readplace.com canonical URLs unchanged", () => {
		const page = createTestPageBody({
			seo: {
				title: "T",
				description: "D",
				canonicalUrl: "https://readplace.com/blog/my-post",
			},
		});
		const result = Base(page, GUEST_STATE).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		expect(
			doc.querySelector('link[rel="canonical"]')?.getAttribute("href"),
		).toBe("https://readplace.com/blog/my-post");
	});

	it("should rewrite non-readplace hosts to readplace.com in canonical URLs", () => {
		const page = createTestPageBody({
			seo: {
				title: "T",
				description: "D",
				canonicalUrl: "https://hutch-app.com/queue",
			},
		});
		const result = Base(page, GUEST_STATE).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		expect(
			doc.querySelector('link[rel="canonical"]')?.getAttribute("href"),
		).toBe("https://readplace.com/queue");
	});

	it("preserves a cross-origin canonical (no readplace.com rewrite) when canonicalIsExternal is set", () => {
		const page = createTestPageBody({
			seo: {
				title: "T",
				description: "D",
				canonicalUrl: "https://example.com/original-post",
				canonicalIsExternal: true,
			},
		});
		const result = Base(page, GUEST_STATE).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		expect(
			doc.querySelector('link[rel="canonical"]')?.getAttribute("href"),
		).toBe("https://example.com/original-post");
	});

	describe("locale alternates", () => {
		function hreflangLinks(doc: Document): [string | null, string | null][] {
			return Array.from(
				doc.querySelectorAll('link[rel="alternate"][hreflang]'),
			).map((link) => [
				link.getAttribute("hreflang"),
				link.getAttribute("href"),
			]);
		}

		function canonicalOf(doc: Document): string | null | undefined {
			return doc.querySelector('link[rel="canonical"]')?.getAttribute("href");
		}

		const INSTALL_ALTERNATES = [
			["en-US", "https://readplace.com/install"],
			["en-AU", "https://readplace.com/install?locale=en-AU"],
			["x-default", "https://readplace.com/install"],
		];

		function installPage(seo: Partial<PageBody["seo"]>): PageBody {
			return createTestPageBody({
				seo: {
					title: "Install",
					description: "D",
					canonicalUrl: "/install",
					...seo,
				},
			});
		}

		it("renders a bare canonical and an alternate per locale on a page with the default robots", () => {
			const doc = new JSDOM(
				Base(installPage({}), GUEST_STATE).to("text/html").body,
			).window.document;

			expect(canonicalOf(doc)).toBe("https://readplace.com/install");
			expect(hreflangLinks(doc)).toEqual(INSTALL_ALTERNATES);
		});

		it("names the URL's locale version as the canonical and keeps the same alternates", () => {
			const html = withUrlLocale(
				"en-AU",
				() => Base(installPage({}), GUEST_STATE).to("text/html").body,
			);
			const doc = new JSDOM(html).window.document;

			expect(canonicalOf(doc)).toBe(
				"https://readplace.com/install?locale=en-AU",
			);
			expect(hreflangLinks(doc)).toEqual(INSTALL_ALTERNATES);
		});

		it.each([
			"noindex, follow",
			"noindex, nofollow",
		] as const)("renders no alternate on a page with robots %s and keeps its canonical", (robots) => {
			const doc = new JSDOM(
				Base(installPage({ robots }), GUEST_STATE).to("text/html").body,
			).window.document;

			expect(canonicalOf(doc)).toBe("https://readplace.com/install");
			expect(hreflangLinks(doc)).toEqual([]);
		});

		it("renders no alternate and keeps an external canonical, even in a URL locale", () => {
			const page = installPage({
				canonicalUrl: "https://example.com/post",
				canonicalIsExternal: true,
			});
			const html = withUrlLocale(
				"en-AU",
				() => Base(page, GUEST_STATE).to("text/html").body,
			);
			const doc = new JSDOM(html).window.document;

			expect(canonicalOf(doc)).toBe("https://example.com/post");
			expect(hreflangLinks(doc)).toEqual([]);
		});
	});

	it("throws a clear invariant error when canonicalIsExternal is set with a relative URL (the branch tolerates only absolute http(s) URLs)", () => {
		const page = createTestPageBody({
			seo: {
				title: "T",
				description: "D",
				canonicalUrl: "/relative-path",
				canonicalIsExternal: true,
			},
		});

		expect(() => Base(page, GUEST_STATE).to("text/html")).toThrow(
			/canonicalIsExternal requires an absolute http\(s\) URL/,
		);
	});

	it("defaults og:url to the canonical when seo.ogUrl is absent (keeps existing pages backward-compatible)", () => {
		const page = createTestPageBody({
			seo: {
				title: "T",
				description: "D",
				canonicalUrl: "https://readplace.com/login",
			},
		});
		const result = Base(page, GUEST_STATE).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		expect(
			doc.querySelector('link[rel="canonical"]')?.getAttribute("href"),
		).toBe("https://readplace.com/login");
		expect(
			doc.querySelector('meta[property="og:url"]')?.getAttribute("content"),
		).toBe("https://readplace.com/login");
	});

	it("decouples og:url from canonical when seo.ogUrl is set, normalizing the OG identity onto readplace.com while canonical stays on the external source", () => {
		const page = createTestPageBody({
			seo: {
				title: "T",
				description: "D",
				canonicalUrl: "https://example.com/original-post",
				canonicalIsExternal: true,
				ogUrl: "http://localhost:3000/view/example.com/original-post",
			},
		});
		const result = Base(page, GUEST_STATE).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		expect(
			doc.querySelector('link[rel="canonical"]')?.getAttribute("href"),
		).toBe("https://example.com/original-post");
		expect(
			doc.querySelector('meta[property="og:url"]')?.getAttribute("content"),
		).toBe("https://readplace.com/view/example.com/original-post");
	});

	it("loads no trial countdown bundle for a signed-in reader, since the header carries no trial chip", () => {
		const page = createTestPageBody();
		const result = Base(page, { cspNonce: CSP_NONCE, isAuthenticated: true, emailVerified: true }).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		expect(loadedClientScripts(doc)).toEqual([
			"/client-dist/htmx.client.js",
			"/client-dist/extension-suggestion-banner.client.js",
			"/client-dist/toast.client.js",
			"/client-dist/menu.client.js",
		]);
	});

	it("should preserve query string when normalizing canonical URLs", () => {
		const page = createTestPageBody({
			seo: {
				title: "T",
				description: "D",
				canonicalUrl: "/install?client=firefox",
			},
		});
		const result = Base(page, GUEST_STATE).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		expect(
			doc.querySelector('link[rel="canonical"]')?.getAttribute("href"),
		).toBe("https://readplace.com/install?client=firefox");
	});
});

describe("initBase config", () => {
	it("prefixes static asset URLs with the configured staticBaseUrl", () => {
		const Base = initBase({ staticBaseUrl: "https://static.readplace.com", liveReload: false, renderNav: GlobalNav, htmx: HtmxLoaded });
		const page = createTestPageBody();
		const result = Base(page, GUEST_STATE).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		const icon = doc.querySelector('link[rel="icon"]');
		assert(icon, "favicon link must be rendered");
		expect(icon.getAttribute("href")?.startsWith("https://static.readplace.com")).toBe(true);
	});

	it("injects the livereload script only when liveReload is enabled", () => {
		const page = createTestPageBody();

		const withReload = initBase({ staticBaseUrl: "", liveReload: true, renderNav: GlobalNav, htmx: HtmxLoaded })(page, GUEST_STATE).to("text/html");
		const withoutReload = initBase({ staticBaseUrl: "", liveReload: false, renderNav: GlobalNav, htmx: HtmxLoaded })(page, GUEST_STATE).to("text/html");

		expect(withReload.body).toContain("livereload.js?snipver=1");
		expect(withoutReload.body).not.toContain("livereload.js?snipver=1");
	});

	it("appends siteScripts to every page when configured, and nothing when omitted", () => {
		const page = createTestPageBody();
		const marker = '<script src="/client-dist/webmcp.client.js" defer></script>';

		const withScripts = initBase({
			staticBaseUrl: "",
			liveReload: false,
			siteScripts: marker,
			renderNav: GlobalNav,
			htmx: HtmxLoaded,
		})(page, GUEST_STATE).to("text/html");
		const withoutScripts = initBase({ staticBaseUrl: "", liveReload: false, renderNav: GlobalNav, htmx: HtmxLoaded })(
			page,
			GUEST_STATE,
		).to("text/html");

		expect(withScripts.body).toContain(marker);
		expect(withoutScripts.body).not.toContain(marker);
	});

	it("stamps the request's nonce on every inline script and style, so a CSP can trust exactly these and nothing an injection adds", () => {
		const page = createTestPageBody({
			styles: ".lead { color: rebeccapurple; }",
			scripts: '<script src="/client-dist/page.client.js" defer></script>',
			seo: {
				title: "Structured",
				description: "Desc",
				canonicalUrl: "https://readplace.com/structured",
				structuredData: [{ "@context": "https://schema.org", "@type": "WebPage" }],
			},
		});
		const result = Base(page, {
			...GUEST_STATE,
			changelogBanner: {
				hook: "I added keyboard shortcuts to the reader",
				href: "/blog/keyboard-shortcuts",
				version: CHANGELOG_VERSION,
			},
		}).to("text/html");
		const doc = new JSDOM(result.body).window.document;

		expect(inlineNonces(doc)).toEqual({
			script: [CSP_NONCE, CSP_NONCE, CSP_NONCE, CSP_NONCE, CSP_NONCE],
			style: [CSP_NONCE, CSP_NONCE],
		});
	});

	it("leaves <script src> bundles unnonced, since a source expression already authorises them", () => {
		const page = createTestPageBody({
			scripts: '<script src="/client-dist/page.client.js" defer></script>',
		});
		const doc = new JSDOM(Base(page, GUEST_STATE).to("text/html").body).window.document;

		const nonces = Array.from(doc.querySelectorAll("script[src]")).map((el) =>
			el.getAttribute("nonce"),
		);
		expect(nonces).toEqual(nonces.map(() => null));
		expect(nonces.length).toBeGreaterThan(0);
	});

	it("links a guest from the footer to the book upload, tracked to the footer", () => {
		const doc = new JSDOM(Base(createTestPageBody(), GUEST_STATE).to("text/html").body).window.document;
		const upload = Array.from(doc.querySelectorAll(".footer__link")).find((el) => el.textContent === "Upload a book");
		assert(upload, "the footer must link to the book upload");
		const url = new URL(upload.getAttribute("href") ?? "", "https://internal.invalid");
		expect(url.pathname).toBe("/upload");
		expect(url.searchParams.get("utm_source")).toBe("footer");
		expect(url.searchParams.get("utm_content")).toBe("upload");
	});

	it("leaves the footer links untagged by a surface when the page body sets none", () => {
		const doc = new JSDOM(Base(createTestPageBody(), GUEST_STATE).to("text/html").body).window.document;
		const blog = doc.querySelector(".footer__link");
		assert(blog, "the footer must render its links");
		expect(new URL(blog.getAttribute("href") ?? "", "https://internal.invalid").searchParams.has("utm_term")).toBe(false);
	});

	it("stamps the page's click surface onto the footer links so a footer click is attributable to the page", () => {
		const doc = new JSDOM(
			Base(createTestPageBody({ clickSurface: "reader-public" }), GUEST_STATE).to("text/html").body,
		).window.document;
		const links = Array.from(doc.querySelectorAll(".footer__link")).map(
			(el) => new URL(el.getAttribute("href") ?? "", "https://internal.invalid").searchParams.get("utm_term"),
		);
		expect(links).toEqual(["reader-public", "reader-public", "reader-public", "reader-public"]);
	});
});

describe("Base upgrade slot", () => {
	function mainOf(html: string): Element {
		const main = new JSDOM(html).window.document.querySelector("main");
		assert(main, "the page must render a <main>");
		return main;
	}

	const UPGRADE = { popoverId: "subscribe-plans", plansPath: "/account/plans" };
	const SITE_DIALOG = { html: '<div id="subscribe-plans" popover></div>', styles: ".subscribe-plans { color: red; }" };

	it("places the site dialog inside <main> so a boosted main swap carries it", () => {
		const main = mainOf(
			Base(createTestPageBody(), { ...FREE_PLAN_STATE, upgrade: UPGRADE, siteDialog: SITE_DIALOG }).to("text/html").body,
		);
		expect(main.querySelector("#subscribe-plans")).not.toBeNull();
		expect(main.querySelector("p")?.textContent).toBe("Test content");
	});

	it("ships the page's styles, the dialog's styles and the lock styles together in the one <main> style tag", () => {
		const main = mainOf(
			Base(createTestPageBody({ styles: ".page { color: blue; }" }), {
				...FREE_PLAN_STATE,
				upgrade: UPGRADE,
				siteDialog: SITE_DIALOG,
			}).to("text/html").body,
		);
		expect(main.querySelectorAll("style")).toHaveLength(1);
		expect(main.querySelector("style")?.textContent).toBe(
			`.page { color: blue; }${SITE_DIALOG.styles}${NEEDS_UPGRADE_STYLES}`,
		);
	});

	it("draws the nav lock from the state's upgrade", () => {
		const doc = new JSDOM(Base(createTestPageBody(), { ...FREE_PLAN_STATE, upgrade: UPGRADE }).to("text/html").body).window.document;
		expect(doc.querySelector('button[data-test-needs-upgrade="inbox"]')?.getAttribute("popovertarget")).toBe("subscribe-plans");
	});

	it("ships neither the dialog nor the lock styles to a state without them", () => {
		const html = Base(createTestPageBody(), FREE_PLAN_STATE).to("text/html").body;
		expect(html).not.toContain("needs-upgrade");
		expect(mainOf(html).querySelector("style")).toBeNull();
	});

	it("refuses a site dialog on a page with no <main>", () => {
		const body = createTestPageBody({ content: { html: "<p>No main</p>" } });
		expect(() => Base(body, { ...FREE_PLAN_STATE, siteDialog: SITE_DIALOG }).to("text/html")).toThrow(
			"PageBody.content must contain a <main> element when a site dialog is provided",
		);
	});
});

describe("EPUB return visit confirmation", () => {
	const token = "opaque'&\"<test>";
	const state = bannerStateFromRequest({ cspNonce: CSP_NONCE, metaEpubView: token });
	const endpoint = "/article-to-epub/pageview";

	it.each([HtmxLoaded, HtmxOmitted])("sends just one escaped header from inside main with %j", (htmx) => {
		const base = initBase({ staticBaseUrl: "", liveReload: false, renderNav: GlobalNav, htmx });
		const response = base(createTestPageBody(), state).to("text/html");
		expect(response.headers["cache-control"]).toBe("private, no-store");
		const doc = new JSDOM(response.body).window.document;
		expect(doc.querySelectorAll('script[src="/client-dist/htmx.client.js"]')).toHaveLength(1);
		expect(doc.querySelectorAll(`[hx-post="${endpoint}"]`)).toHaveLength(1);
		const trigger = doc.querySelector(`main [hidden][data-background-request][hx-post="${endpoint}"]`);
		assert(trigger);
		expect(trigger.getAttribute("hx-trigger")).toBe("load");
		expect(trigger.getAttribute("hx-params")).toBe("none");
		expect(trigger.getAttribute("hx-swap")).toBe("none");
		expect(trigger.getAttribute("hx-headers")).toBe(JSON.stringify({ "X-Epub-View": token }));
	});

	it("does not put confirmations in Markdown, authenticated pages, redirects or errors", () => {
		const responses = [
			Base(createTestPageBody(), state).to("text/markdown"),
			Base(createTestPageBody(), { ...state, isAuthenticated: true }).to("text/html"),
			Base(createTestPageBody({ statusCode: 303 }), state).to("text/html"),
			Base(createTestPageBody({ statusCode: 404 }), state).to("text/html"),
		];
		for (const response of responses) {
			expect(response.body).not.toContain(endpoint);
			expect(response.body).not.toContain("X-Epub-View");
		}
	});
});

describe("the footer's language menu", () => {
	function footerLinks(state: BannerState): { href: string | null; current: string | null }[] {
		const { document } = new JSDOM(Base(createTestPageBody(), state).to("text/html").body).window;
		return Array.from(document.querySelectorAll("[data-test-footer-locales] a"), (link) => ({
			href: link.getAttribute("href"),
			current: link.getAttribute("aria-current"),
		}));
	}

	it("links a signed-out page to itself in every language, keeping its parameters and marking the current one", () => {
		expect(footerLinks({ ...GUEST_STATE, currentPath: "/install?client=chrome" })).toEqual([
			{ href: "?client=chrome&locale=en-US", current: "true" },
			{ href: "?client=chrome&locale=en-AU", current: null },
		]);
	});

	it("offers no menu on a page that does not know its own path", () => {
		const { document } = new JSDOM(Base(createTestPageBody(), GUEST_STATE).to("text/html").body).window;

		expect(document.querySelectorAll("footer.footer")).toHaveLength(1);
		expect(document.querySelectorAll("[data-test-footer-locales]")).toHaveLength(0);
	});
});
