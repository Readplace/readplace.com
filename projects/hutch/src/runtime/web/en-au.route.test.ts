import assert from "node:assert/strict";
import type { UserId } from "@packages/domain/user";
import {
	createDefaultTestAppFixture,
	TEST_APP_ORIGIN,
} from "@packages/test-fixtures";
import { translator } from "@packages/translations";
import { hutchAuth } from "@packages/translations/hutch-auth";
import { hutchIntegrations } from "@packages/translations/hutch-integrations";
import type { SupportedLocale } from "@packages/translations/locale";
import { JSDOM } from "jsdom";
import request from "supertest";
import { BROWSER_REQUEST_HEADERS, useTestServer } from "../test-app";

const useApp = useTestServer();

type Harness = ReturnType<ReturnType<typeof useTestServer>>;

const SELF_REGISTERED_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const ONE_DAY_MS = 86_400_000;

const MCP_CONNECT_OVERRIDES = [
	"mcpConnect.setup.chatgpt.steps.s1",
	"mcpConnect.setup.gemini.steps.s3",
	"mcpConnect.setup.claude.steps.s1",
	"mcpConnect.setup.perplexity.steps.s3",
] as const;

function headersFor(locale: SupportedLocale): Record<string, string> {
	return { ...BROWSER_REQUEST_HEADERS, "Accept-Language": locale };
}

function documentOf(html: string): Document {
	return new JSDOM(html).window.document;
}

function pageTextOf(html: string): string {
	return documentOf(html).body.textContent ?? "";
}

function ogLocaleOf(document: Document): string | null {
	const meta = document.querySelector('meta[property="og:locale"]');
	assert(meta, "every page must carry og:locale");
	return meta.getAttribute("content");
}

async function signedInAgent(input: {
	harness: Harness;
	email: string;
	locale: SupportedLocale;
}) {
	await input.harness.auth.createUser({
		email: input.email,
		password: "password123",
	});
	const user = await input.harness.auth.findUserByEmail(input.email);
	assert(user, "the reader must exist once created");
	const agent = request
		.agent(input.harness.server)
		.set(headersFor(input.locale));
	await agent
		.post("/login")
		.type("form")
		.send({ email: input.email, password: "password123" });
	return { agent, userId: user.userId };
}

async function consentPage(input: {
	harness: Harness;
	locale: SupportedLocale;
}) {
	const registration = await request(input.harness.server)
		.post("/oauth/register")
		.send({
			redirect_uris: [SELF_REGISTERED_CALLBACK],
			client_name: "Definitely Readplace",
		});
	const { agent } = await signedInAgent({
		harness: input.harness,
		email: `consent-${input.locale}@example.com`,
		locale: input.locale,
	});
	return agent.get("/oauth/authorize").query({
		client_id: registration.body.client_id,
		redirect_uri: SELF_REGISTERED_CALLBACK,
		response_type: "code",
		code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
		code_challenge_method: "S256",
	});
}

async function plansPageAmounts(input: {
	harness: Harness;
	locale: SupportedLocale;
	userId: UserId;
	agent: request.Agent;
}) {
	input.harness.subscriptionProviders.seedRow({
		userId: input.userId,
		provider: "stripe",
		status: "trialing",
		trialEndsAt: new Date(Date.now() + 5 * ONE_DAY_MS).toISOString(),
		createdAt: new Date(Date.now() - 10 * ONE_DAY_MS).toISOString(),
		updatedAt: new Date(Date.now() - 10 * ONE_DAY_MS).toISOString(),
	});
	const response = await input.agent.get("/account/plans");
	expect(response.status).toBe(200);
	expect(response.headers["content-language"]).toBe(input.locale);
	const page = documentOf(response.text).querySelector(
		"[data-test-plans-page]",
	);
	assert(page, "the plans page must render");
	return (page.textContent ?? "").match(/\$[\d.,]+/g) ?? [];
}

describe("an en-AU reader end to end", () => {
	describe("the OAuth consent page", () => {
		it("reads authorisation and organise, and declares en-AU as its language", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { t } = translator(hutchAuth, "en-AU");

			const response = await consentPage({ harness, locale: "en-AU" });

			expect(response.status).toBe(200);
			expect(response.headers["content-language"]).toBe("en-AU");
			const document = documentOf(response.text);
			expect(document.documentElement.getAttribute("lang")).toBe("en-AU");
			expect(ogLocaleOf(document)).toBe("en_AU");
			const text = document.body.textContent ?? "";
			expect(text).toContain(
				t("oauthConsent.selfRegisteredBody", {
					clientName: "Definitely Readplace",
				}),
			);
			expect(text).toContain("organise them into readlists");
			expect(text).toContain("will send your authorisation to");
			expect(text).not.toContain("authorization");
			expect(text).not.toContain("organize");
		});

		it("shows an en-US reader today's spelling", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await consentPage({ harness, locale: "en-US" });

			expect(response.headers["content-language"]).toBe("en-US");
			const document = documentOf(response.text);
			expect(document.documentElement.getAttribute("lang")).toBe("en-US");
			expect(ogLocaleOf(document)).toBe("en_US");
			const text = document.body.textContent ?? "";
			expect(text).toContain("organize them into readlists");
			expect(text).toContain("will send your authorization to");
			expect(text).not.toContain("authorisation");
		});

		it("asks an en-AU reader who skipped the consent to reopen the authorisation page", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { agent } = await signedInAgent({
				harness,
				email: "skipped-consent@example.com",
				locale: "en-AU",
			});

			const response = await agent.post("/oauth/authorize").type("form").send({
				client_id: "hutch-firefox-extension",
				redirect_uri: "http://127.0.0.1:3000/oauth/callback",
				response_type: "code",
				code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
				code_challenge_method: "S256",
				action: "approve",
			});

			expect(response.status).toBe(400);
			expect(response.body.error_description).toBe(
				"Reopen the authorisation page and choose Allow access to connect this app.",
			);
		});
	});

	describe("the OAuth completion page", () => {
		it.each([
			["en-AU", "en_AU", "Authorisation Complete", "Authorization Complete"],
			["en-US", "en_US", "Authorization Complete", "Authorisation Complete"],
		] as const)("serves %s with og:locale %s and reads %s", async (locale, ogLocale, expected, other) => {
			const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(server)
				.get("/oauth/callback")
				.set(headersFor(locale));

			expect(response.status).toBe(200);
			expect(response.headers["content-language"]).toBe(locale);
			const document = documentOf(response.text);
			expect(document.documentElement.getAttribute("lang")).toBe(locale);
			expect(ogLocaleOf(document)).toBe(ogLocale);
			expect(document.title).toBe(`${expected} — Readplace`);
			expect(document.body.textContent).toContain(expected);
			expect(response.text).not.toContain(other);
		});
	});

	describe("the MCP connect page", () => {
		it.each([
			["en-AU", "en-US"],
			["en-US", "en-AU"],
		] as const)("shows a %s reader the four setup steps in that locale's spelling", async (locale, other) => {
			const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const own = translator(hutchIntegrations, locale);
			const others = translator(hutchIntegrations, other);

			const response = await request(server)
				.get("/mcp")
				.set(headersFor(locale));

			expect(response.status).toBe(200);
			expect(response.headers["content-language"]).toBe(locale);
			const text = pageTextOf(response.text);
			for (const key of MCP_CONNECT_OVERRIDES) {
				expect(own.t(key)).not.toBe(others.t(key));
				expect(text).toContain(own.t(key));
				expect(text).not.toContain(others.t(key));
			}
		});
	});

	describe("prices", () => {
		it("shows the same dollar amounts on the plans page in en-US and en-AU", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const us = await signedInAgent({
				harness,
				email: "plans-us@example.com",
				locale: "en-US",
			});
			const au = await signedInAgent({
				harness,
				email: "plans-au@example.com",
				locale: "en-AU",
			});

			const usAmounts = await plansPageAmounts({
				harness,
				locale: "en-US",
				...us,
			});
			const auAmounts = await plansPageAmounts({
				harness,
				locale: "en-AU",
				...au,
			});

			expect(usAmounts.length).toBeGreaterThan(0);
			expect(auAmounts).toEqual(usAmounts);
		});

		it("keeps every structured-data price in USD for an en-AU reader", async () => {
			const { server } = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const response = await request(server).get("/").set(headersFor("en-AU"));

			expect(response.status).toBe(200);
			expect(response.headers["content-language"]).toBe("en-AU");
			const structuredData = Array.from(
				documentOf(response.text).querySelectorAll(
					'script[type="application/ld+json"]',
				),
				(script) => script.textContent ?? "",
			).join("\n");
			const currencies = Array.from(
				structuredData.matchAll(/"priceCurrency":\s*"([^"]*)"/g),
				(match) => match[1],
			);
			expect(currencies.length).toBeGreaterThan(0);
			expect(new Set(currencies)).toEqual(new Set(["USD"]));
		});
	});
});
