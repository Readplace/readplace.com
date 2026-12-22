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

		async function savedFromEmail(senderEmail: string, delivery?: EmailDelivery): Promise<{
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
				provenance: { kind: "email", senderEmail, delivery },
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

		it("opens the email the article came from", async () => {
			const { agent, articleId } = await savedFromEmail("stranger@example.com", {
				channel: "inbox",
				receivedAtMessageId: "2026-12-11T22:26:31.530Z#<issue@example.com>",
				inboxAddress: "inbox-abc123@read.place",
			});

			const doc = new JSDOM((await agent.get(`/queue/${articleId}/view`)).text).window.document;

			const tag = doc.querySelector("[data-test-reader-provenance]");
			assert(tag, "the provenance tag must render");
			expect([tag.tagName.toLowerCase(), tag.textContent?.trim(), tag.getAttribute("href")]).toEqual([
				"a",
				"From stranger@example.com via Inbox Email inbox-abc123@read.place",
				"/inbox/2026-12-11T22%3A26%3A31.530Z%23%3Cissue%40example.com%3E?utm_source=reader&utm_medium=internal&utm_content=open-source-email",
			]);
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
