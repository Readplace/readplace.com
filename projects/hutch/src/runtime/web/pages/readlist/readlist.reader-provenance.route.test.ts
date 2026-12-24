import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { type EmailDelivery, MinutesSchema } from "@packages/domain/article";
import { ForwardableSenderSchema } from "@packages/domain/gmail";
import { NewsletterNameSchema } from "@packages/domain/newsletter-catalog";
import { TEST_APP_ORIGIN, createDefaultTestAppFixture } from "@packages/test-fixtures";
import { initInMemoryNewsletterCatalog } from "@packages/test-fixtures/providers/newsletter-catalog";
import { loginAgent, useTestServer } from "../../../test-app";

const useApp = useTestServer();

function facts(html: string): [string | null, string][] {
	const header = new JSDOM(html).window.document.querySelector("#article-header");
	assert(header, "the header must render");
	return Array.from(header.querySelectorAll("[data-test-reader-fact]"), (fact): [string | null, string] => [
		fact.getAttribute("data-test-reader-fact"),
		fact.textContent?.trim() ?? "",
	]);
}

describe("Reader save-provenance tag", () => {
	async function saveFromTheSaveBar(): Promise<{
		agent: Awaited<ReturnType<typeof loginAgent>>;
		articleId: string;
	}> {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const agent = await loginAgent(harness.server, harness.auth);

		await agent
			.post("/queue/save")
			.type("form")
			.send({ url: "https://example.com/provenance-post" });

		const readlistDoc = new JSDOM((await agent.get("/queue")).text).window.document;
		const articleId = readlistDoc
			.querySelector("[data-test-article-list] .readlist-article")
			?.getAttribute("data-test-article");
		assert(articleId, "the saved article must appear in the readlist");
		return { agent, articleId };
	}

	it("tags an article saved from the web app's own save bar", async () => {
		const { agent, articleId } = await saveFromTheSaveBar();

		const response = await agent.get(`/queue/${articleId}/view`);

		expect(response.status).toBe(200);
		expect(facts(response.text)).toEqual([
			["site", "example.com"],
			["saved", "Saved just now"],
			["read-time", "1 min read"],
			["provenance", "via Web"],
			["original", "Original article"],
		]);
	});

	it("keeps the tag on the header a reader poll swaps in, so the crawl settling does not drop it", async () => {
		const { agent, articleId } = await saveFromTheSaveBar();

		const response = await agent.get(`/queue/${articleId}/reader?poll=1`);

		expect(response.status).toBe(200);
		const header = new JSDOM(response.text).window.document.querySelector("#reader-article-meta");
		assert(header, "the poll response must carry the header as an OOB swap");
		expect(header.getAttribute("hx-swap-oob")).toBe("outerHTML");
		expect(
			header.querySelector("[data-test-reader-provenance]")?.textContent?.trim(),
		).toBe("via Web");
		const saved = header.querySelector("[data-test-reader-saved]");
		assert(saved, "the swapped-in header must keep the saved time");
		expect([saved.getAttribute("data-local-time"), saved.textContent]).toEqual(["relative", "just now"]);
	});

	describe("for a link saved from an email", () => {
		const AT = "2026-09-30T00:00:00.000Z";

		async function savedFromEmail(senderEmail: string, email: { subject?: string; delivery?: EmailDelivery } = {}): Promise<{
			agent: Awaited<ReturnType<typeof loginAgent>>;
			articleId: string;
		}> {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const catalog = initInMemoryNewsletterCatalog({
				version: 1,
				records: [
					{ from: ForwardableSenderSchema.parse("dan@tldr.tech"), name: NewsletterNameSchema.parse("TLDR"), status: "approved", evidence: [], createdAt: AT, updatedAt: AT },
				],
			});
			const harness = useApp({
				...fixture,
				newsletterCatalog: { ...fixture.newsletterCatalog, readNewsletterCatalog: catalog.readCatalog },
			});
			const agent = await loginAgent(harness.server, harness.auth);
			const userId = (await harness.auth.findUserByEmail("test@example.com"))?.userId;
			assert(userId, "the seeded login user must exist");
			const { saved } = await harness.articleStore.saveArticle({
				userId,
				url: "https://example.com/from-a-newsletter",
				metadata: { title: "From a newsletter", siteName: "example.com", excerpt: "", wordCount: 0 },
				estimatedReadTime: MinutesSchema.parse(0),
				provenance: { kind: "email", senderEmail, ...email },
				savedAt: new Date(),
				saveTrigger: "manual",
			});
			return { agent, articleId: saved.id.value };
		}

		function provenanceTag(html: string): string | undefined {
			return new JSDOM(html).window.document.querySelector("[data-test-reader-provenance]")?.textContent?.trim();
		}

		it("names the newsletter the catalog records for the sender, on the page and on each header a poll swaps in", async () => {
			const { agent, articleId } = await savedFromEmail("dan@tldr.tech");

			const [view, reader, summary] = await Promise.all([
				agent.get(`/queue/${articleId}/view`),
				agent.get(`/queue/${articleId}/reader?poll=1`),
				agent.get(`/queue/${articleId}/summary?poll=1`),
			]);

			expect([view, reader, summary].map((response) => provenanceTag(response.text))).toEqual(["via TLDR", "via TLDR", "via TLDR"]);
		});

		it("keeps the catalogued sender's address on the named tag, on hover, behind a tap, and on the plain tag a browser without popovers shows", async () => {
			const { agent, articleId } = await savedFromEmail("dan@tldr.tech");

			const doc = new JSDOM((await agent.get(`/queue/${articleId}/view`)).text).window.document;

			const tag = doc.querySelector("[data-test-reader-provenance]");
			assert(tag, "the provenance tag must render");
			expect(tag.getAttribute("title")).toBe("dan@tldr.tech");
			const popoverId = tag.getAttribute("popovertarget");
			assert(popoverId, "the named tag must open the sender popover");
			const popover = doc.getElementById(popoverId);
			assert(popover, "the sender popover must render beside the named tag");
			expect(Array.from(popover.children, (line) => line.textContent)).toEqual(["TLDR", "dan@tldr.tech"]);
			const fallback = doc.querySelector("[data-test-reader-provenance-fallback]");
			assert(fallback, "the plain tag must render for a browser without popovers");
			expect(fallback.className).toBe("article-body__fact article-body__provenance sender-popover__fallback");
			expect([fallback.textContent?.trim(), fallback.getAttribute("title")]).toEqual(["via TLDR", "dan@tldr.tech"]);
		});

		const INBOX_DELIVERY: EmailDelivery = {
			channel: "inbox",
			receivedAtMessageId: "2026-12-11T22:26:31.530Z#<issue@example.com>",
			inboxAddress: "inbox-abc123@read.place",
		};
		const GMAIL_DELIVERY: EmailDelivery = {
			channel: "gmail",
			receivedAtMessageId: "2026-12-11T22:26:31.530Z#<issue@example.com>",
		};
		const EMAIL_PATH = "/inbox/2026-12-11T22%3A26%3A31.530Z%23%3Cissue%40example.com%3E?utm_source=reader&utm_medium=internal&utm_content=open-source-email";

		function sourceEmail(html: string) {
			const doc = new JSDOM(html).window.document;
			const trigger = doc.querySelector("[data-test-reader-provenance]");
			assert(trigger, "the provenance trigger must render");
			const panelId = trigger.getAttribute("popovertarget");
			assert(panelId, "the trigger must name the panel it opens");
			const panel = doc.getElementById(panelId);
			assert(panel, "the source email panel must render with the page");
			const title = doc.getElementById(panel.getAttribute("aria-labelledby") ?? "");
			return {
				label: trigger.textContent?.trim(),
				fallbackHref: doc.querySelector("[data-test-reader-provenance-fallback]")?.getAttribute("href"),
				title: title?.textContent,
				details: Array.from(panel.querySelectorAll("dt"), (term) => [
					term.textContent,
					term.nextElementSibling?.textContent,
				]),
				openHref: panel.querySelector("[data-test-source-email-open]")?.getAttribute("href"),
			};
		}

		it("names the email by its subject and opens a panel about it", async () => {
			const { agent, articleId } = await savedFromEmail("stranger@example.com", { subject: "Fwd: New Local Stories", delivery: INBOX_DELIVERY });

			const response = await agent.get(`/queue/${articleId}/view`);

			expect(sourceEmail(response.text)).toEqual({
				label: 'From the email "Fwd: New Local Stories"',
				fallbackHref: EMAIL_PATH,
				title: "Fwd: New Local Stories",
				details: [
					["From", "stranger@example.com"],
					["Sent to", "inbox-abc123@read.place"],
					["Received", "Dec 11, 2026, 22:26 UTC"],
				],
				openHref: EMAIL_PATH,
			});
		});

		it("opens the same panel, titled by how the article arrived, for an email saved before its subject was stored", async () => {
			const { agent, articleId } = await savedFromEmail("stranger@example.com", { delivery: INBOX_DELIVERY });

			const response = await agent.get(`/queue/${articleId}/view`);

			expect(sourceEmail(response.text)).toEqual({
				label: "From an email",
				fallbackHref: EMAIL_PATH,
				title: "This article was saved from an email sent to your custom email.",
				details: [
					["From", "stranger@example.com"],
					["Sent to", "inbox-abc123@read.place"],
					["Received", "Dec 11, 2026, 22:26 UTC"],
				],
				openHref: EMAIL_PATH,
			});
		});

		it("names the catalogued newsletter in the panel of an email that arrived through Gmail", async () => {
			const { agent, articleId } = await savedFromEmail("dan@tldr.tech", { subject: "TLDR 2026-12-11", delivery: GMAIL_DELIVERY });

			const response = await agent.get(`/queue/${articleId}/view`);

			expect(sourceEmail(response.text)).toEqual({
				label: 'From the email "TLDR 2026-12-11"',
				fallbackHref: EMAIL_PATH,
				title: "TLDR 2026-12-11",
				details: [
					["From", "TLDR dan@tldr.tech"],
					["Arrived by", "Gmail Integration"],
					["Received", "Dec 11, 2026, 22:26 UTC"],
				],
				openHref: EMAIL_PATH,
			});
		});

		it("swaps in a label that still opens the panel the page rendered, on each poll", async () => {
			const { agent, articleId } = await savedFromEmail("dan@tldr.tech", { subject: "TLDR 2026-12-11", delivery: GMAIL_DELIVERY });

			const [view, reader, summary] = await Promise.all([
				agent.get(`/queue/${articleId}/view`),
				agent.get(`/queue/${articleId}/reader?poll=1`),
				agent.get(`/queue/${articleId}/summary?poll=1`),
			]);

			const panel = new JSDOM(view.text).window.document.querySelector("#article-header > [data-test-source-email]");
			assert(panel, "the page must render the panel in the header");
			expect(panel.id).toBe("article-source-email");
			const swapped = [reader, summary].map((response) => {
				const doc = new JSDOM(response.text).window.document;
				const trigger = doc.querySelector("#reader-article-meta [data-test-reader-provenance]");
				assert(trigger, "the poll must swap in the provenance trigger");
				return {
					label: trigger.textContent?.trim(),
					opens: trigger.getAttribute("popovertarget"),
					panels: doc.querySelectorAll("[data-test-source-email]").length,
				};
			});
			const label = { label: 'From the email "TLDR 2026-12-11"', opens: panel.id, panels: 0 };
			expect(swapped).toEqual([label, label]);
		});

		it("falls back to the sender address, as the plain tag alone, when the catalog does not know the sender", async () => {
			const { agent, articleId } = await savedFromEmail("stranger@example.com");

			const doc = new JSDOM((await agent.get(`/queue/${articleId}/view`)).text).window.document;

			const tag = doc.querySelector("[data-test-reader-provenance]");
			assert(tag, "the provenance tag must render");
			expect(tag.textContent?.trim()).toBe("via stranger@example.com");
			expect(tag.className).toBe("article-body__fact article-body__provenance");
			expect(doc.querySelector("[data-test-reader-provenance-fallback]")?.isSameNode(tag)).toBe(true);
		});
	});
});
