import assert from "node:assert/strict";
import { MinutesSchema } from "@packages/domain/article";
import { ReadlistSlugSchema, readlistPurposeVersion } from "@packages/domain/readlist";
import { UserIdSchema } from "@packages/domain/user";
import type { DecideReadlistFit } from "@packages/readlist-fit";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-store";
import { initDecideSmartMatch, isSmart } from "./decide-smart-match";

const USER = UserIdSchema.parse("00000000000000000000000000000001");
const SAVED_AT = new Date("2026-09-23T09:00:00.000Z");
const URL = "https://blog.example.com/small-prs";
const WORK = ReadlistSlugSchema.parse("work");
const PURPOSE = "Engineering practice: code review, testing, and shipping small changes.";
const USAGE = { inputTokens: 900, outputTokens: 400, reasoningTokens: 300 };

describe("initDecideSmartMatch", () => {
	it("asks about one article and returns the verdict", async () => {
		const store = initInMemoryArticleStore();
		const { saved: article } = await store.saveArticle({
			userId: USER,
			url: URL,
			metadata: { title: "Ship small PRs", siteName: "Blog", excerpt: "Why small changes win.", wordCount: 900 },
			estimatedReadTime: MinutesSchema.parse(4),
			provenance: { kind: "web" },
			savedAt: SAVED_AT,
			saveTrigger: "manual",
		});
		await store.createReadlistDefinition({ userId: USER, slug: WORK, label: "Work", createdAt: SAVED_AT });
		await store.setSmartReadlistRule({ userId: USER, slug: WORK, purpose: PURPOSE, effectiveAt: SAVED_AT });
		const [definition] = (await store.listReadlistDefinitions(USER)).filter(isSmart);
		assert(definition);
		const asked: Parameters<DecideReadlistFit>[0][] = [];
		const decideSmartMatch = initDecideSmartMatch({
			listReadlistFitOverrides: async () => [],
			decideReadlistFit: async (input) => {
				asked.push(input);
				return {
					decisions: [{ id: "0000", verdict: "keep", reason: "On topic." }],
					engine: "deepseek-flash",
					model: "deepseek-chat",
					usage: USAGE,
				};
			},
		});

		const decision = await decideSmartMatch({ userId: USER, definition, article });

		assert.deepEqual(
			asked.map(({ candidates }) => candidates),
			[[{ id: "0000", url: URL, text: "Ship small PRs\nWhy small changes win." }]],
		);
		assert.deepEqual(decision, {
			verdict: "keep",
			reason: "On topic.",
			purposeVersion: readlistPurposeVersion(PURPOSE),
			engine: "deepseek-flash",
			model: "deepseek-chat",
			usage: USAGE,
		});
	});
});
