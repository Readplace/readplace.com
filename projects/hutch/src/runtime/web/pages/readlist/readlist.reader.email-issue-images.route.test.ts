import assert from "node:assert/strict";
import { MinutesSchema } from "@packages/domain/article";
import { emailIssueArticleUrl } from "@packages/domain/inbox";
import { TEST_APP_ORIGIN, createDefaultTestAppFixture } from "@packages/test-fixtures";
import { JSDOM } from "jsdom";
import { loginAgent, useTestServer } from "../../../test-app";

const useApp = useTestServer();

const FOOTER = `<p>The last recommendation.</p>
<table><tbody><tr><td><table><tbody><tr>
<td><a href="https://tracking.readplace.test/CL0/opaque/1" target="_blank" rel="noopener noreferrer"><img src="https://cdn.readplace.test/icon.png" alt="in" width="22" height="22"></a></td>
</tr></tbody></table></td></tr></tbody></table>
<p>Unsubscribe from this list.</p>`;

async function buildHarness() {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const harness = useApp(fixture);
	const agent = await loginAgent(harness.server, harness.auth);
	const signedInUser = await fixture.auth.findUserByEmail("test@example.com");
	assert(signedInUser, "loginAgent creates the user it signs in as");
	const { userId } = signedInUser;

	const save = async (url: string) => {
		await fixture.articleStore.saveArticle({
			userId,
			url,
			metadata: { title: "Nobody asked you to protect me", siteName: "Manager.dev", excerpt: "", wordCount: 480 },
			estimatedReadTime: MinutesSchema.parse(2),
			provenance: { kind: "email", senderEmail: "editor@manager.readplace.test" },
			savedAt: new Date("2026-11-24T09:01:00.000Z"),
			saveTrigger: "manual",
		});
		await fixture.articleStore.writeContent({ url, content: FOOTER });
		await fixture.articleCrawl.markCrawlReady({ url });
		const saved = await fixture.articleStore.findArticleByUrl(url);
		assert(saved, "the seeded save exists");
		return saved.id.value;
	};

	return {
		agent,
		issueId: await save(emailIssueArticleUrl({ userId, receivedAtMessageId: "2026-11-24T09:00:00.000Z#<issue@manager.dev>" })),
		articleId: await save("https://manager.readplace.test/p/nobody-asked"),
	};
}

function readerFooter(html: string) {
	const content = new JSDOM(html).window.document.querySelector("[data-test-reader-content]");
	assert(content, "the ready reader content must be rendered");
	const link = content.querySelector('a[href="https://tracking.readplace.test/CL0/opaque/1"]');
	const icon = content.querySelector('img[src="https://cdn.readplace.test/icon.png"]');
	assert(link && icon, "the footer link and its icon must be rendered");
	return {
		classes: Array.from(content.classList),
		iconSize: icon.getAttribute("data-reader-declared-size"),
		linkLabel: link.getAttribute("aria-label"),
	};
}

const ISSUE_FOOTER = { classes: ["article-body__content", "article-body__content--email-issue"], iconSize: "22x22", linkLabel: "in" };
const ARTICLE_FOOTER = { classes: ["article-body__content"], iconSize: null, linkLabel: null };

it("renders the saved issue with the sender's image sizes on the page, the boosted page and the reader fragment", async () => {
	const { agent, issueId } = await buildHarness();

	const page = await agent.get(`/queue/${issueId}/view`).expect(200);
	const boosted = await agent.get(`/queue/${issueId}/view`).set("HX-Request", "true").set("HX-Boosted", "true").expect(200);
	const fragment = await agent.get(`/queue/${issueId}/reader`).query({ poll: "1" }).expect(200);

	expect([readerFooter(page.text), readerFooter(boosted.text), readerFooter(fragment.text)]).toEqual([
		ISSUE_FOOTER,
		ISSUE_FOOTER,
		ISSUE_FOOTER,
	]);
});

it("renders an article saved from the same newsletter with its ordinary web layout", async () => {
	const { agent, articleId } = await buildHarness();

	const page = await agent.get(`/queue/${articleId}/view`).expect(200);
	const fragment = await agent.get(`/queue/${articleId}/reader`).query({ poll: "1" }).expect(200);

	expect([readerFooter(page.text), readerFooter(fragment.text)]).toEqual([ARTICLE_FOOTER, ARTICLE_FOOTER]);
});
