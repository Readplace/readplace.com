import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import request from "supertest";
import { SESSION_COOKIE_NAME } from "@packages/web-session";
import { BROWSER_USER_AGENT } from "@packages/web-test-harness";
import {
	TEST_APP_ORIGIN,
	createDefaultTestAppFixture,
} from "@packages/test-fixtures";
import { useTestServer } from "../../../test-app";

const useApp = useTestServer();

const HTML = "text/html,application/xhtml+xml";
const LANGUAGE_SECTION = "/account#account-section-language";

async function signedInReader(harness: ReturnType<ReturnType<typeof useTestServer>>, email: string) {
	await harness.auth.createUser({ email, password: "password123" });
	const lookup = await harness.auth.findUserByEmail(email);
	assert(lookup, "the reader's account must exist");
	const first = await harness.auth.createSession({ userId: lookup.userId, emailVerified: true });
	const second = await harness.auth.createSession({ userId: lookup.userId, emailVerified: true });
	return {
		userId: lookup.userId,
		firstSession: first,
		secondSession: second,
		cookie: `${SESSION_COOKIE_NAME}=${first}`,
	};
}

function languageSection(html: string): Element {
	const doc = new JSDOM(html).window.document;
	const section = doc.querySelector('[data-test-account-section="language"]');
	assert(section, "the Account page must render the Language section");
	return section;
}

function selectedTags(section: Element): string[] {
	return Array.from(section.querySelectorAll("option"))
		.filter((option) => option.hasAttribute("selected"))
		.map((option) => option.getAttribute("value") ?? "");
}

describe("the Account page's Language section", () => {
	describe("rendering", () => {
		it("offers System Settings first, then each supported locale with its flag, country and tag", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const reader = await signedInReader(harness, "language-render@example.com");

			const response = await request(harness.server)
				.get("/account")
				.set("User-Agent", BROWSER_USER_AGENT)
				.set("Accept", HTML)
				.set("Cookie", reader.cookie);

			expect(response.status).toBe(200);
			const section = languageSection(response.text);
			expect(section.getAttribute("aria-labelledby")).toBe("account-section-language");
			expect(section.querySelector("#account-section-language")?.textContent).toBe("Language");
			expect(Array.from(section.querySelectorAll("option")).map((option) => option.textContent)).toEqual([
				"System Settings",
				"🇺🇸 United States (en-US)",
				"🇦🇺 Australia (en-AU)",
			]);
			expect(Array.from(section.querySelectorAll("option")).map((option) => option.getAttribute("value"))).toEqual([
				"system",
				"en-US",
				"en-AU",
			]);
			const select = section.querySelector("select");
			assert(select, "the section must hold a select");
			expect(select.getAttribute("id")).toBe("account-locale");
			expect(select.getAttribute("name")).toBe("locale");
			expect(section.querySelector('label[for="account-locale"]')?.textContent).toBe("Language and spelling");
			const hintId = select.getAttribute("aria-describedby");
			assert(hintId, "the select must be described by its hint");
			expect(section.querySelector(`#${hintId}`)?.textContent).toBe(
				"Choose how Readplace spells its pages and emails.",
			);
			expect(section.querySelector(".account-row__icon svg")).not.toBeNull();
			const form = section.querySelector("form");
			assert(form, "the section must hold a form");
			expect(form.getAttribute("method")).toBe("POST");
			expect(form.getAttribute("action")).toMatch(/^\/account\/locale\?/);
			expect(form.getAttribute("hx-post")).toBe(form.getAttribute("action"));
			expect(form.getAttribute("hx-trigger")).toBe("change");
			expect(form.getAttribute("hx-target")).toBe("main");
			expect(form.getAttribute("hx-select")).toBe("main");
			expect(form.getAttribute("hx-swap")).toBe("outerHTML show:none");
			const noscript = section.querySelector("noscript");
			assert(noscript, "the section must offer a button without JavaScript");
			expect(noscript.innerHTML).toContain("Apply");
			expect(noscript.innerHTML).toContain('type="submit"');
		});
	});

	describe("the selected option", () => {
		it("selects System Settings when nothing is stored and no language is asked for", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const reader = await signedInReader(harness, "language-default@example.com");

			const response = await request(harness.server)
				.get("/account")
				.set("User-Agent", BROWSER_USER_AGENT)
				.set("Accept", HTML)
				.set("Cookie", reader.cookie);

			expect(selectedTags(languageSection(response.text))).toEqual(["system"]);
		});

		it("selects en-AU when the reader stored en-AU", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const reader = await signedInReader(harness, "language-stored@example.com");
			await harness.auth.setUserLocale({ userId: reader.userId, locale: "en-AU" });

			const response = await request(harness.server)
				.get("/account")
				.set("User-Agent", BROWSER_USER_AGENT)
				.set("Accept", HTML)
				.set("Cookie", reader.cookie);

			expect(selectedTags(languageSection(response.text))).toEqual(["en-AU"]);
		});

		it("selects System Settings and serves en-AU when nothing is stored and Accept-Language asks for en-AU", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const reader = await signedInReader(harness, "language-accept@example.com");

			const response = await request(harness.server)
				.get("/account")
				.set("User-Agent", BROWSER_USER_AGENT)
				.set("Accept", HTML)
				.set("Accept-Language", "en-AU")
				.set("Cookie", reader.cookie);

			expect(response.headers["content-language"]).toBe("en-AU");
			expect(selectedTags(languageSection(response.text))).toEqual(["system"]);
		});

		it("keeps System Settings selected and stores nothing after the reader followed ?locale=en-AU", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const reader = await signedInReader(harness, "language-query@example.com");

			const response = await request(harness.server)
				.get("/account?locale=en-AU")
				.set("User-Agent", BROWSER_USER_AGENT)
				.set("Accept", HTML)
				.set("Cookie", reader.cookie);

			expect(response.status).toBe(200);
			expect(selectedTags(languageSection(response.text))).toEqual(["system"]);
		});
	});

	describe("posting a choice", () => {
		it("stores the choice on the reader's row and every session, and answers 303 to the section without JavaScript", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const reader = await signedInReader(harness, "language-post@example.com");

			const post = await request(harness.server)
				.post("/account/locale")
				.set("User-Agent", BROWSER_USER_AGENT)
				.set("Cookie", reader.cookie)
				.type("form")
				.send({ locale: "en-AU" });

			expect(post.status).toBe(303);
			expect(post.headers.location).toBe(LANGUAGE_SECTION);
			expect((await harness.auth.findUserById(reader.userId))?.locale).toBe("en-AU");
			expect((await harness.auth.getSessionUserId(reader.firstSession))?.locale).toBe("en-AU");
			expect((await harness.auth.getSessionUserId(reader.secondSession))?.locale).toBe("en-AU");
		});

		it("clears the stored choice from the reader's row and every session when System Settings is posted", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const reader = await signedInReader(harness, "language-system@example.com");
			await harness.auth.setUserLocale({ userId: reader.userId, locale: "en-AU" });

			const post = await request(harness.server)
				.post("/account/locale")
				.set("User-Agent", BROWSER_USER_AGENT)
				.set("Cookie", reader.cookie)
				.type("form")
				.send({ locale: "system" });

			expect(post.status).toBe(303);
			expect(post.headers.location).toBe(LANGUAGE_SECTION);
			expect((await harness.auth.findUserById(reader.userId))?.locale).toBeUndefined();
			expect((await harness.auth.getSessionUserId(reader.firstSession))?.locale).toBeUndefined();
			expect((await harness.auth.getSessionUserId(reader.secondSession))?.locale).toBeUndefined();
		});

		it("answers an htmx post with the Account page in the chosen locale, a saved toast and no redirect", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const reader = await signedInReader(harness, "language-htmx@example.com");

			const post = await request(harness.server)
				.post("/account/locale")
				.set("User-Agent", BROWSER_USER_AGENT)
				.set("Accept", HTML)
				.set("HX-Request", "true")
				.set("Cookie", reader.cookie)
				.type("form")
				.send({ locale: "en-AU" });

			expect(post.status).toBe(200);
			expect(post.headers["hx-redirect"]).toBeUndefined();
			expect(post.headers["content-language"]).toBe("en-AU");
			const doc = new JSDOM(post.text).window.document;
			expect(doc.documentElement.getAttribute("lang")).toBe("en-AU");
			expect(doc.querySelector("main #status-toast [data-test-toast-message]")?.textContent).toBe("Language saved");
			expect(selectedTags(languageSection(post.text))).toEqual(["en-AU"]);
			expect((await harness.auth.findUserById(reader.userId))?.locale).toBe("en-AU");
		});

		it("answers an htmx post of System Settings with the Account page in the Accept-Language locale and a saved toast", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const reader = await signedInReader(harness, "language-htmx-system@example.com");
			await harness.auth.setUserLocale({ userId: reader.userId, locale: "en-US" });

			const post = await request(harness.server)
				.post("/account/locale")
				.set("User-Agent", BROWSER_USER_AGENT)
				.set("Accept", HTML)
				.set("Accept-Language", "en-AU")
				.set("HX-Request", "true")
				.set("Cookie", reader.cookie)
				.type("form")
				.send({ locale: "system" });

			expect(post.status).toBe(200);
			expect(post.headers["content-language"]).toBe("en-AU");
			const doc = new JSDOM(post.text).window.document;
			expect(doc.documentElement.getAttribute("lang")).toBe("en-AU");
			expect(doc.querySelector("main #status-toast [data-test-toast-message]")?.textContent).toBe("Language saved");
			expect(selectedTags(languageSection(post.text))).toEqual(["system"]);
			expect((await harness.auth.findUserById(reader.userId))?.locale).toBeUndefined();
		});

		it.each(["ios", "android"])("answers an htmx post from the %s app's web view in place with the chromeless page, a saved toast and no redirect", async (platform) => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const reader = await signedInReader(harness, `language-htmx-shell-${platform}@example.com`);

			const post = await request(harness.server)
				.post(`/account/locale?shell=app&platform=${platform}`)
				.set("User-Agent", BROWSER_USER_AGENT)
				.set("Accept", HTML)
				.set("HX-Request", "true")
				.set("Cookie", reader.cookie)
				.type("form")
				.send({ locale: "en-AU" });

			expect(post.status).toBe(200);
			expect(post.headers["hx-redirect"]).toBeUndefined();
			expect(post.headers["content-language"]).toBe("en-AU");
			const doc = new JSDOM(post.text).window.document;
			const form = languageSection(post.text).querySelector("form");
			assert(form, "the Language section must post its choice through a form");
			const formAction = new URL(String(form.getAttribute("hx-post")), TEST_APP_ORIGIN);
			expect({
				lang: doc.documentElement.getAttribute("lang"),
				header: doc.querySelector(".header"),
				toast: doc.querySelector("main #status-toast [data-test-toast-message]")?.textContent,
				liveRegionOutsideMain: doc.getElementById("toast-live-region")?.closest("main"),
				toastScript: doc.querySelectorAll('script[src="/client-dist/toast.client.js"]').length,
				localeScript: doc.querySelectorAll('script[src="/client-dist/account-locale.client.js"]').length,
				formShell: formAction.searchParams.get("shell"),
				formPlatform: formAction.searchParams.get("platform"),
				selected: selectedTags(languageSection(post.text)),
			}).toEqual({
				lang: "en-AU",
				header: null,
				toast: "Language saved",
				liveRegionOutsideMain: null,
				toastScript: 1,
				localeScript: 1,
				formShell: "app",
				formPlatform: platform,
				selected: ["en-AU"],
			});
			expect((await harness.auth.findUserById(reader.userId))?.locale).toBe("en-AU");
		});

		it("renders no toast on a plain visit to the Account page", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const reader = await signedInReader(harness, "language-no-toast@example.com");

			const response = await request(harness.server)
				.get("/account")
				.set("User-Agent", BROWSER_USER_AGENT)
				.set("Accept", HTML)
				.set("Cookie", reader.cookie);

			expect(new JSDOM(response.text).window.document.querySelector("[data-test-toast]")).toBeNull();
		});

		it("answers an unsupported locale with 303 to the section and stores nothing", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp(fixture);
			const reader = await signedInReader(harness, "language-invalid@example.com");
			const writes = jest.spyOn(fixture.auth, "setUserLocale");

			const post = await request(harness.server)
				.post("/account/locale")
				.set("User-Agent", BROWSER_USER_AGENT)
				.set("Cookie", reader.cookie)
				.type("form")
				.send({ locale: "fr-FR" });

			expect(post.status).toBe(303);
			expect(post.headers.location).toBe(LANGUAGE_SECTION);
			expect(writes).not.toHaveBeenCalled();
			expect((await harness.auth.findUserById(reader.userId))?.locale).toBeUndefined();
		});

		it("keeps the app shell markers and the fragment when the app's web view posts", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const reader = await signedInReader(harness, "language-shell@example.com");

			const post = await request(harness.server)
				.post("/account/locale?shell=app&platform=ios")
				.set("User-Agent", BROWSER_USER_AGENT)
				.set("Cookie", reader.cookie)
				.type("form")
				.send({ locale: "en-AU" });

			expect(post.status).toBe(303);
			const location = new URL(post.headers.location, TEST_APP_ORIGIN);
			expect(location.pathname).toBe("/account");
			expect(location.searchParams.get("shell")).toBe("app");
			expect(location.hash).toBe("#account-section-language");
		});
	});

	describe("after the change", () => {
		it("serves the Account page in en-AU once en-AU is chosen", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const reader = await signedInReader(harness, "language-after@example.com");

			await request(harness.server)
				.post("/account/locale")
				.set("User-Agent", BROWSER_USER_AGENT)
				.set("Cookie", reader.cookie)
				.type("form")
				.send({ locale: "en-AU" });
			const response = await request(harness.server)
				.get("/account")
				.set("User-Agent", BROWSER_USER_AGENT)
				.set("Accept", HTML)
				.set("Cookie", reader.cookie);

			expect(response.headers["content-language"]).toBe("en-AU");
			expect(new JSDOM(response.text).window.document.documentElement.getAttribute("lang")).toBe("en-AU");
			expect(selectedTags(languageSection(response.text))).toEqual(["en-AU"]);
		});

		it("follows Accept-Language once System Settings replaces a stored en-US", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const reader = await signedInReader(harness, "language-after-system@example.com");
			await harness.auth.setUserLocale({ userId: reader.userId, locale: "en-US" });

			await request(harness.server)
				.post("/account/locale")
				.set("User-Agent", BROWSER_USER_AGENT)
				.set("Cookie", reader.cookie)
				.type("form")
				.send({ locale: "system" });
			const response = await request(harness.server)
				.get("/account")
				.set("User-Agent", BROWSER_USER_AGENT)
				.set("Accept", HTML)
				.set("Accept-Language", "en-AU")
				.set("Cookie", reader.cookie);

			expect(response.headers["content-language"]).toBe("en-AU");
			expect(new JSDOM(response.text).window.document.documentElement.getAttribute("lang")).toBe("en-AU");
			expect(selectedTags(languageSection(response.text))).toEqual(["system"]);
		});

		it("keeps a stored en-AU over an en-US Accept-Language", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const reader = await signedInReader(harness, "language-over-header@example.com");

			await request(harness.server)
				.post("/account/locale")
				.set("User-Agent", BROWSER_USER_AGENT)
				.set("Cookie", reader.cookie)
				.type("form")
				.send({ locale: "en-AU" });
			const response = await request(harness.server)
				.get("/account")
				.set("User-Agent", BROWSER_USER_AGENT)
				.set("Accept", HTML)
				.set("Accept-Language", "en-US")
				.set("Cookie", reader.cookie);

			expect(response.headers["content-language"]).toBe("en-AU");
			expect(selectedTags(languageSection(response.text))).toEqual(["en-AU"]);
		});

		it.each([
			["the storefront header", { "x-readplace-storefront": "CHN" }],
			["the storefront cookie", { Cookie: "readplace_storefront=CHN" }],
		])("gives a request carrying %s the same redirect with its fragment", async (_name, headers) => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const reader = await signedInReader(harness, "language-storefront@example.com");
			const cookie = "Cookie" in headers ? `${reader.cookie}; ${headers.Cookie}` : reader.cookie;
			const extra = "x-readplace-storefront" in headers ? headers : {};

			const post = await request(harness.server)
				.post("/account/locale")
				.set("User-Agent", BROWSER_USER_AGENT)
				.set(extra)
				.set("Cookie", cookie)
				.type("form")
				.send({ locale: "en-AU" });

			expect(post.status).toBe(303);
			expect(post.headers.location).toBe(LANGUAGE_SECTION);
			expect((await harness.auth.findUserById(reader.userId))?.locale).toBe("en-AU");
		});
	});
});
