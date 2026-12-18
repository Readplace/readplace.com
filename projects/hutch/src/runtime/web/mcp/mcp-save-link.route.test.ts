import request from "supertest";
import { ReadlistSlugSchema } from "@packages/domain/readlist";
import { UserIdSchema } from "@packages/domain/user";
import { TEST_APP_ORIGIN, createDefaultTestAppFixture } from "@packages/test-fixtures";
import { useTestServer } from "../../test-app";
import { createAccessToken } from "../test-helpers/oauth-token";

const useApp = useTestServer();

it("returns the private bookmark id and readlists from save_link while the destination is unknown", async () => {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const harness = useApp(fixture);
	const token = await createAccessToken(harness);
	const userId = UserIdSchema.parse("test-user-123");
	const work = ReadlistSlugSchema.parse("work");
	await harness.articleStore.createReadlistDefinition({ userId, slug: work, label: "Work", createdAt: new Date() });
	const url = "https://archive.ph/abc";
	const response = await request(harness.server)
		.post("/mcp")
		.set("Authorization", `Bearer ${token}`)
		.set("Content-Type", "application/json")
		.send(JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: { name: "save_link", arguments: { url, readlists: [work] } },
		}));

	expect(response.status).toBe(200);
	const { articles } = await harness.articleStore.findArticlesByUser({ userId });
	expect(articles.map((article) => article.url)).toEqual([url]);
	expect(response.body.result.structuredContent).toMatchObject({
		id: articles[0].id.value,
		url: expect.stringContaining(articles[0].id.value),
		readlists: expect.arrayContaining([{ id: work, name: "Work" }]),
	});
	expect(fixture.submitLink.submitLinks).toHaveLength(1);
});
