import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import request from "supertest";
import type { UserId } from "@packages/domain/user";
import { TEST_APP_ORIGIN, createDefaultTestAppFixture } from "@packages/test-fixtures";
import { SIREN_MEDIA_TYPE } from "../../api/siren";
import { loginAgent, useTestServer, type TestAppHarness } from "../../../test-app";

const useApp = useTestServer();
const useMeteredApp = useTestServer({ isDailyLimited: () => true });

const DAILY_LIMIT_MESSAGE = "You've reached today's limit for new saves. Links you already saved still open.";
const FORM_LIMIT_MESSAGE = "You've reached today's limit for new saves.";
const VALID_HTML = Buffer.from("<html><body>Hello world</body></html>");
const VALID_PDF = Buffer.concat([Buffer.from("%PDF-1.4"), Buffer.alloc(64, 0x20)]);
const UPLOAD_ATTEMPT = "a5d68419-dc83-4f6c-84a9-67e6808acb57";

function fixtureWithDailyLimit(limit: number) {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	fixture.rateLimit = {
		...fixture.rateLimit,
		rules: { ...fixture.rateLimit.rules, dailySaves: { limit, windowSeconds: 86_400 } },
	};
	return fixture;
}

function concurrentSaveFixture(limit = 1) {
	const fixture = fixtureWithDailyLimit(limit);
	const claim = fixture.rateLimit.claimRateLimitUnits;
	fixture.rateLimit.claimRateLimitUnits = async input => {
		const result = await claim(input);
		if (input.preview) await claim({ bucket: input.bucket, key: input.key, requested: 1, rule: input.rule });
		return result;
	};
	return fixture;
}

async function signedInReader(harness: TestAppHarness) {
	const agent = await loginAgent(harness.server, harness.auth);
	const user = await harness.auth.findUserByEmail("test@example.com");
	assert(user, "the logged-in reader must exist");
	const client = await harness.oauthModel.getClient("hutch-firefox-extension", "");
	assert(client, "the oauth client must exist");
	const token = await harness.oauthModel.saveToken(
		{
			accessToken: "daily-limit-access-token",
			accessTokenExpiresAt: new Date(Date.now() + 3_600_000),
			refreshToken: "daily-limit-refresh-token",
			refreshTokenExpiresAt: new Date(Date.now() + 30 * 24 * 3_600_000),
			client,
			user: { id: user.userId },
		},
		client,
		{ id: user.userId },
	);
	assert(token, "the token must be saved");
	return { agent, userId: user.userId, accessToken: token.accessToken };
}

function sirenPost(harness: TestAppHarness, accessToken: string, path: string) {
	return request(harness.server)
		.post(path)
		.set("Accept", SIREN_MEDIA_TYPE)
		.set("Authorization", `Bearer ${accessToken}`);
}

async function isSaved(harness: TestAppHarness, input: { userId: UserId; url: string }): Promise<boolean> {
	const saved = await harness.articleStore.findSavedUrls({ userId: input.userId, urls: [input.url] });
	return saved.length === 1;
}

function saveErrorText(html: string): string | undefined {
	const error = new JSDOM(html).window.document.querySelector("[data-test-save-error]");
	assert(error, "the page shows a save error");
	return error.textContent?.trim();
}

function newUrls(count: number): string[] {
	return Array.from({ length: count }, (_value, index) => `https://example.com/daily-${index}`);
}

describe("daily new-save limit on the save routes", () => {
	describe("POST /queue (save-article)", () => {
		it("starts warning strictly below a quarter and updates each count without offering plans", async () => {
			const fixture = fixtureWithDailyLimit(28);
			const harness = useMeteredApp(fixture);
			const { accessToken, userId } = await signedInReader(harness);
			await fixture.rateLimit.claimRateLimitUnits({ bucket: "daily-saves", key: userId, requested: 20, rule: fixture.rateLimit.rules.dailySaves });

			for (const remaining of [7, 6, 5]) {
				const response = await sirenPost(harness, accessToken, "/queue").send({ url: `https://example.com/left-${remaining}` });
				expect(response.status).toBe(201);
				if (remaining === 7) expect(response.body.properties.messages.map((message: { type: string }) => message.type)).toEqual(["success", "success"]);
				else expect(response.body.properties.messages.at(-1).content.body).toContain(`${remaining} free saves left today`);
				expect(response.body.links).not.toContainEqual(expect.objectContaining({ rel: ["related"] }));
			}
		});

		it.each(["https://link.mail.beehiiv.com/ss/c/u001.try", "https://example.org/direct"])(
			"leaves the last slot available for a different link after a failed write for %s",
			async url => {
				const fixture = fixtureWithDailyLimit(1);
				const save = fixture.articleStore.saveArticle;
				fixture.articleStore.saveArticle = async input => {
					if (input.url === url) throw new Error("Storage unavailable");
					return save(input);
				};
				const harness = useMeteredApp(fixture);
				const { accessToken, userId } = await signedInReader(harness);
				const failed = await sirenPost(harness, accessToken, "/queue").send({ url }).expect(500);
				assert.equal(failed.body.properties.messages, undefined);
				const another = "https://example.com/another";
				await sirenPost(harness, accessToken, "/queue").send({ url: another }).expect(201);
				assert.deepEqual(await harness.articleStore.findSavedUrls({ userId, urls: [url, another] }), [another]);
				await sirenPost(harness, accessToken, "/queue").send({ url: "https://example.com/extra" }).expect(429);
			},
		);

		it("charges one slot for the committed tracker and keeps it saved when the day fills", async () => {
			const harness = useMeteredApp(fixtureWithDailyLimit(1));
			const { accessToken } = await signedInReader(harness);
			const url = "https://link.mail.beehiiv.com/ss/c/u001.keep";
			const saved = await sirenPost(harness, accessToken, "/queue").send({ url }).expect(201);
			expect(saved.body.properties.messages.at(-1)).toMatchObject({ type: "warning" });
			const repeated = await sirenPost(harness, accessToken, "/queue").send({ url }).expect(201);
			expect(repeated.body.properties.messages).not.toContainEqual(expect.objectContaining({ type: "warning" }));
			await sirenPost(harness, accessToken, "/queue").send({ url: "https://example.com/extra" }).expect(429);
		});

		it("returns the daily-limit response when another save commits first", async () => {
			const harness = useMeteredApp(concurrentSaveFixture());
			const { accessToken } = await signedInReader(harness);
			const response = await sirenPost(harness, accessToken, "/queue").send({ url: "https://example.com/raced" }).expect(429);
			assert.equal(response.body.properties.code, "daily_save_limit");
			expect(Number(response.headers["retry-after"])).toBeGreaterThan(0);
		});

		it("saves a metered account's new link while the day's allowance lasts", async () => {
			const harness = useMeteredApp(fixtureWithDailyLimit(1));
			const { accessToken, userId } = await signedInReader(harness);

			const response = await sirenPost(harness, accessToken, "/queue").send({ url: "https://example.com/first" });

			expect(response.status).toBe(201);
			assert.equal(await isSaved(harness, { userId, url: "https://example.com/first" }), true);
		});

		it("refuses a metered account's next new link with a 429 daily_save_limit Siren error", async () => {
			const harness = useMeteredApp(fixtureWithDailyLimit(1));
			const { accessToken, userId } = await signedInReader(harness);
			await sirenPost(harness, accessToken, "/queue").send({ url: "https://example.com/first" });

			const response = await sirenPost(harness, accessToken, "/queue").send({ url: "https://example.com/second" });

			expect(response.status).toBe(429);
			expect(Number(response.headers["retry-after"])).toBeGreaterThan(0);
			assert.equal(response.body.properties.code, "daily_save_limit");
			expect(response.body.properties.message).toContain(FORM_LIMIT_MESSAGE);
			assert.equal(response.body.properties.messages, undefined);
			expect(response.body.links).toContainEqual(expect.objectContaining({ rel: ["related"], href: expect.stringContaining("/account/plans") }));
			assert.equal(await isSaved(harness, { userId, url: "https://example.com/second" }), false);
			expect(harness.analytics.events).toContainEqual(
				expect.objectContaining({ event: "save_refused", code: "daily_save_limit", status: 429 }),
			);
		});

		it.each(["ios", "android"])("serves a native account link with the last successful save for %s", async platform => {
			const harness = useMeteredApp(fixtureWithDailyLimit(1));
			const { accessToken } = await signedInReader(harness);
			const response = await sirenPost(harness, accessToken, "/queue").set("x-readplace-client", platform).send({ url: "https://example.com/first" });
			assert.equal(response.status, 201);
			expect(response.body.properties.messages.at(-1)).toMatchObject({ type: "warning" });
			expect(response.body.links).toContainEqual(expect.objectContaining({
				rel: ["related"], title: "Account", href: expect.stringContaining(`/account?platform=${platform}&summary=1`),
			}));
		});

		it("never charges a link the metered account already holds", async () => {
			const harness = useMeteredApp(fixtureWithDailyLimit(1));
			const { accessToken } = await signedInReader(harness);
			await sirenPost(harness, accessToken, "/queue").send({ url: "https://example.com/first" });

			const response = await sirenPost(harness, accessToken, "/queue").send({ url: "https://example.com/first" });

			expect(response.status).toBe(201);
		});

		it("does not count a full-access account's saves", async () => {
			const harness = useApp(fixtureWithDailyLimit(0));
			const { accessToken } = await signedInReader(harness);

			const response = await sirenPost(harness, accessToken, "/queue").send({ url: "https://example.com/first" });

			expect(response.status).toBe(201);
		});
	});

	describe("POST /queue/save-articles", () => {
		function bulkSave(harness: TestAppHarness, input: { accessToken: string; urls: readonly string[] }) {
			return sirenPost(harness, input.accessToken, "/queue/save-articles").field(
				"manifest",
				JSON.stringify(input.urls.map((url) => ({ url }))),
			);
		}

		it("does not warn that the allowance is spent when a tab failed to save", async () => {
			const fixture = fixtureWithDailyLimit(2);
			const urls = newUrls(2);
			const save = fixture.articleStore.saveArticle;
			fixture.articleStore.saveArticle = async input => {
				if (input.url === urls[1]) throw new Error("Storage unavailable");
				return save(input);
			};
			const harness = useMeteredApp(fixture);
			const { accessToken } = await signedInReader(harness);
			const response = await bulkSave(harness, { accessToken, urls }).expect(200);
			assert.equal(response.body.properties.saved, 1);
			assert.equal(response.body.properties.failed, 1);
			assert.equal(response.body.properties.messages, undefined);
			await sirenPost(harness, accessToken, "/queue").send({ url: "https://example.com/another" }).expect(201);
		});

		it("skips only the tab that lost its slot to a concurrent save", async () => {
			const harness = useMeteredApp(concurrentSaveFixture(2));
			const { accessToken } = await signedInReader(harness);
			const urls = newUrls(2);
			const response = await bulkSave(harness, { accessToken, urls }).expect(200);
			assert.equal(response.body.properties.saved, 1);
			assert.equal(response.body.properties.failed, 0);
			assert.deepEqual(response.body.properties.skippedUrls, [{ url: urls[1], code: "daily_save_limit", message: DAILY_LIMIT_MESSAGE }]);
			assert.deepEqual(response.body.properties.results[1], { url: urls[1], outcome: "skipped", code: "daily_save_limit" });
		});

		it("answers 429 when a concurrent save wins the last slot for every tab", async () => {
			const harness = useMeteredApp(concurrentSaveFixture());
			const { accessToken } = await signedInReader(harness);
			const response = await bulkSave(harness, { accessToken, urls: newUrls(2) }).expect(429);
			assert.equal(response.body.properties.code, "daily_save_limit");
		});

		it("saves 28 of 30 new links sent in two chunks from a metered account and skips the rest as daily_save_limit", async () => {
			const harness = useMeteredApp(fixtureWithDailyLimit(28));
			const { accessToken } = await signedInReader(harness);
			const urls = newUrls(30);
			const first = await bulkSave(harness, { accessToken, urls: urls.slice(0, 20) });
			assert.equal(first.body.properties.saved, 20);
			assert.equal(first.body.properties.messages, undefined);

			const response = await bulkSave(harness, { accessToken, urls: urls.slice(20) });

			expect(response.status).toBe(200);
			assert.equal(response.body.properties.saved, 8);
			expect(response.body.properties.messages).toMatchObject([{ type: "warning" }]);
			expect(response.body.links).toMatchObject([{ rel: ["related"], title: "View plans" }]);
			assert.equal(response.body.properties.skipped, 2);
			assert.deepEqual(response.body.properties.skippedUrls, [
				{ url: urls[28], code: "daily_save_limit", message: DAILY_LIMIT_MESSAGE },
				{ url: urls[29], code: "daily_save_limit", message: DAILY_LIMIT_MESSAGE },
			]);
			assert.deepEqual(response.body.properties.results[9], { url: urls[29], outcome: "skipped", code: "daily_save_limit" });
		});

		it("answers 429 when none of a metered account's new links fit", async () => {
			const harness = useMeteredApp(fixtureWithDailyLimit(0));
			const { accessToken } = await signedInReader(harness);

			const response = await bulkSave(harness, { accessToken, urls: newUrls(2) });

			expect(response.status).toBe(429);
			assert.equal(response.body.properties.code, "daily_save_limit");
		});

		function keepPositionSave(harness: TestAppHarness, input: { accessToken: string; url: string }) {
			return sirenPost(harness, input.accessToken, "/queue/save-articles")
				.field("manifest", JSON.stringify([{ url: input.url, mediaType: "text/html", keepPosition: true }]))
				.attach("content-0", VALID_HTML, "content-0");
		}

		it("keeps a saved link's page and claims nothing once a metered account's allowance is spent", async () => {
			const harness = useMeteredApp(fixtureWithDailyLimit(1));
			const { accessToken } = await signedInReader(harness);
			const [url] = newUrls(1);
			await bulkSave(harness, { accessToken, urls: [url] }).expect(200);

			const response = await keepPositionSave(harness, { accessToken, url });

			expect(response.status).toBe(200);
			assert.deepEqual(response.body.properties.results, [{ url, outcome: "merged" }]);
		});

		it("keeps the page of a tracker or alias URL whose link is stored under another identity, claiming nothing", async () => {
			const fixture = fixtureWithDailyLimit(1);
			const harness = useMeteredApp(fixture);
			const { accessToken } = await signedInReader(harness);
			const canonicalUrl = "https://example.com/daily-canonical";
			const aliasUrl = "https://example.com/daily-alias";
			await bulkSave(harness, { accessToken, urls: [canonicalUrl] }).expect(200);
			await fixture.articleStore.claimAlias({ aliasUrl, targetOriginalUrl: canonicalUrl, now: new Date() });

			const response = await keepPositionSave(harness, { accessToken, url: aliasUrl });

			expect(response.status).toBe(200);
			assert.deepEqual(response.body.properties.results, [{ url: aliasUrl, outcome: "merged" }]);
		});

		it("refuses a keep-position page for a link the metered account does not hold like any new link", async () => {
			const harness = useMeteredApp(fixtureWithDailyLimit(0));
			const { accessToken, userId } = await signedInReader(harness);
			const [url] = newUrls(1);

			const response = await keepPositionSave(harness, { accessToken, url });

			expect(response.status).toBe(429);
			assert.equal(response.body.properties.code, "daily_save_limit");
			assert.equal(await isSaved(harness, { userId, url }), false);
		});

		it("claims a keep-position page whose link is still unresolved behind a tracker like any new link", async () => {
			const harness = useMeteredApp(fixtureWithDailyLimit(0));
			const { accessToken } = await signedInReader(harness);

			const response = await keepPositionSave(harness, { accessToken, url: "https://javascriptweekly.com/link/100000/rss" });

			expect(response.status).toBe(429);
			assert.equal(response.body.properties.code, "daily_save_limit");
		});

		it("does not count a full-access account's saves", async () => {
			const harness = useApp(fixtureWithDailyLimit(0));
			const { accessToken } = await signedInReader(harness);

			const response = await bulkSave(harness, { accessToken, urls: newUrls(2) });

			expect(response.status).toBe(200);
			assert.equal(response.body.properties.saved, 2);
		});
	});

	describe("POST /queue/save-content", () => {
		it("returns a quota refusal for an inline capture that loses a race for the last slot", async () => {
			const harness = useMeteredApp(concurrentSaveFixture());
			const { accessToken } = await signedInReader(harness);
			const response = await sirenPost(harness, accessToken, "/queue/save-content")
				.field("url", "https://example.com/captured")
				.field("mediaType", "text/html")
				.attach("content", VALID_HTML, { filename: "page.html", contentType: "text/html" })
				.expect(429);
			assert.equal(response.body.properties.code, "daily_save_limit");
			expect(Number(response.headers["retry-after"])).toBeGreaterThan(0);
		});

		it("reserves the slot when issuing an upload URL", async () => {
			const harness = useMeteredApp(fixtureWithDailyLimit(1));
			const { accessToken } = await signedInReader(harness);
			await sirenPost(harness, accessToken, "/queue/save-content")
				.field("url", "https://example.com/big.pdf")
				.field("mediaType", "application/pdf")
				.field("size", "1000")
				.expect(200);
			await sirenPost(harness, accessToken, "/queue").send({ url: "https://example.com/other" }).expect(429);
		});

		it("refuses inline content from a metered account whose new saves are spent with a 429 and a Retry-After", async () => {
			const harness = useMeteredApp(fixtureWithDailyLimit(0));
			const { accessToken, userId } = await signedInReader(harness);

			const response = await sirenPost(harness, accessToken, "/queue/save-content")
				.field("url", "https://example.com/captured")
				.field("mediaType", "text/html")
				.attach("content", VALID_HTML, { filename: "page.html", contentType: "text/html" });

			expect(response.status).toBe(429);
			expect(Number(response.headers["retry-after"])).toBeGreaterThan(0);
			assert.equal(response.body.properties.code, "daily_save_limit");
			expect(response.body.properties.message).toContain(FORM_LIMIT_MESSAGE);
			assert.equal(response.body.properties.messages, undefined);
			expect(response.body.links).toContainEqual(expect.objectContaining({ rel: ["related"], href: expect.stringContaining("/account/plans") }));
			assert.equal(await isSaved(harness, { userId, url: "https://example.com/captured" }), false);
			expect(harness.analytics.events).toContainEqual(
				expect.objectContaining({ event: "save_refused", code: "daily_save_limit" }),
			);
		});

		it("refuses an upload slot to a metered account whose new saves are spent with a 429 and a Retry-After", async () => {
			const harness = useMeteredApp(fixtureWithDailyLimit(0));
			const { accessToken } = await signedInReader(harness);

			const response = await sirenPost(harness, accessToken, "/queue/save-content")
				.field("url", "https://example.com/big.pdf")
				.field("mediaType", "application/pdf")
				.field("size", "1000");

			expect(response.status).toBe(429);
			expect(Number(response.headers["retry-after"])).toBeGreaterThan(0);
			assert.equal(response.body.properties.code, "daily_save_limit");
		});

		it("completes an upload without claiming again, so a spent day still finishes it", async () => {
			const harness = useMeteredApp(fixtureWithDailyLimit(0));
			const { accessToken } = await signedInReader(harness);
			const url = "https://example.com/big.pdf";
			await harness.pendingUpload.stageUploaded({ saveAttemptId: UPLOAD_ATTEMPT, url, mediaType: "application/pdf", bytes: VALID_PDF });

			const response = await sirenPost(harness, accessToken, "/queue/save-content")
				.field("url", url)
				.field("mediaType", "application/pdf")
				.field("saveAttemptId", UPLOAD_ATTEMPT)
				.field("uploaded", "true");

			expect(response.status).toBe(201);
		});
	});

	describe("POST /queue/save (the add-link form)", () => {
		it("shows the remaining free save once on the landing page, then offers plans after the final save", async () => {
			const fixture = fixtureWithDailyLimit(5);
			const harness = useMeteredApp(fixture);
			const { agent, userId } = await signedInReader(harness);
			await fixture.rateLimit.claimRateLimitUnits({ bucket: "daily-saves", key: userId, requested: 3, rule: fixture.rateLimit.rules.dailySaves });

			const saved = await agent.post("/queue/save").type("form").send({ url: "https://example.com/penultimate" });
			const otherTab = await agent.get("/queue?queue=default&tab=read");
			expect(new JSDOM(otherTab.text).window.document.querySelectorAll('[data-test-alert="daily-saves"]')).toHaveLength(0);
			const page = await agent.get(saved.headers.location);
			const alert = new JSDOM(page.text).window.document.querySelector('[data-test-alert="daily-saves"]');
			assert(alert, "a metered save below one quarter shows the count");
			expect(alert.textContent).toContain("1 free save left today");
			expect(alert.querySelectorAll("a")).toHaveLength(0);
			const refreshed = await agent.get(saved.headers.location);
			expect(new JSDOM(refreshed.text).window.document.querySelectorAll('[data-test-alert="daily-saves"]')).toHaveLength(0);

			const last = await agent.post("/queue/save").set("HX-Request", "true").type("form").send({ url: "https://example.com/last" });
			expect(last.status).toBe(204);
			const landing = await agent.get(JSON.parse(last.headers["hx-location"]).path);
			const finalAlert = new JSDOM(landing.text).window.document.querySelector('[data-test-alert="daily-saves"]');
			assert(finalAlert, "the last successful save shows the reset and plans");
			expect(finalAlert.textContent).toContain(FORM_LIMIT_MESSAGE);
			expect(finalAlert.querySelector("a")?.getAttribute("href")).toMatch(/^\/account\/plans\?/);
			expect(finalAlert.querySelector("time")?.getAttribute("data-local-time")).toBe("datetime");
		});

		it("does not show yesterday's allowance when the day changes during the redirect", async () => {
			const fixture = fixtureWithDailyLimit(1);
			const now = new Date();
			fixture.shared.now = () => now;
			const harness = useMeteredApp(fixture);
			const { agent } = await signedInReader(harness);
			const saved = await agent.post("/queue/save").type("form").send({ url: "https://example.com/yesterday" });
			now.setUTCDate(now.getUTCDate() + 1);
			const page = await agent.get(saved.headers.location);
			expect(page.status).toBe(200);
			expect(new JSDOM(page.text).window.document.querySelectorAll('[data-test-alert="daily-saves"]')).toHaveLength(0);
		});

		it("keeps the last save private when another account signs in before the redirect", async () => {
			const harness = useMeteredApp(fixtureWithDailyLimit(1));
			const { agent } = await signedInReader(harness);
			const saved = await agent.post("/queue/save").type("form").send({ url: "https://example.com/last" });
			await agent.post("/logout");
			const other = { email: "other@example.com", password: "password123" };
			await harness.auth.createUser(other);
			await agent.post("/login").type("form").send(other);
			const page = await agent.get(saved.headers.location);
			expect(page.status).toBe(200);
			expect(new JSDOM(page.text).window.document.querySelectorAll('[data-test-alert="daily-saves"]')).toHaveLength(0);
		});

		it("keeps commerce out of a native sheet when refusing a new save", async () => {
			const harness = useMeteredApp(fixtureWithDailyLimit(0));
			const { agent } = await signedInReader(harness);
			const response = await agent.post("/queue/save?platform=ios&shell=app").set("HX-Request", "true").type("form").send({ url: "https://example.com/native" });
			const link = new JSDOM(response.text).window.document.querySelector("[data-test-daily-save-action]");
			assert(link, "the app has a way back to account");
			expect(link.textContent).toBe("Account");
			expect(link.getAttribute("href")).toMatch(/^\/account\?platform=ios&shell=app&/);
		});

		it("shows the daily-limit form error when a concurrent save wins the last slot", async () => {
			const harness = useMeteredApp(concurrentSaveFixture());
			const { agent } = await signedInReader(harness);
			const response = await agent.post("/queue/save").type("form").send({ url: "https://example.com/form" }).expect(303);
			expect(response.headers.location).toContain("error_code=daily_save_limit");
		});

		it("returns a metered reader to the queue with the daily-limit error", async () => {
			const harness = useMeteredApp(fixtureWithDailyLimit(0));
			const { agent, userId } = await signedInReader(harness);

			const response = await agent.post("/queue/save").type("form").send({ url: "https://example.com/form" });

			expect(response.status).toBe(303);
			expect(response.headers.location).toContain("error_code=daily_save_limit");
			assert.equal(await isSaved(harness, { userId, url: "https://example.com/form" }), false);
			const queue = await agent.get(response.headers.location);
			expect(saveErrorText(queue.text)).toContain(FORM_LIMIT_MESSAGE);
			expect(new JSDOM(queue.text).window.document.querySelector("[data-test-daily-save-action]")?.textContent).toBe("View plans");
		});

		it("re-renders the dialog form with the daily-limit error", async () => {
			const harness = useMeteredApp(fixtureWithDailyLimit(0));
			const { agent } = await signedInReader(harness);

			const response = await agent
				.post("/queue/save")
				.set("HX-Request", "true")
				.type("form")
				.send({ url: "https://example.com/form" });

			expect(response.status).toBe(422);
			expect(saveErrorText(response.text)).toBe(FORM_LIMIT_MESSAGE);
			expect(new JSDOM(response.text).window.document.querySelector("[data-test-daily-save-action]")?.textContent).toBe("View plans");
		});
	});
});
