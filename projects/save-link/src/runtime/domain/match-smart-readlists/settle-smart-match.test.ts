import assert from "node:assert/strict";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { MinutesSchema } from "@packages/domain/article";
import { ReadlistSlugSchema, readlistPurposeVersion } from "@packages/domain/readlist";
import { UserIdSchema } from "@packages/domain/user";
import { type Logger, noopLogger } from "@packages/logger";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-store";
import { isSmart } from "./decide-smart-match";
import { initSettleSmartMatch } from "./settle-smart-match";
import type { SmartReadlistMatchDecidedLine } from "./smart-readlist-match-log-lines.types";

const USER = UserIdSchema.parse("00000000000000000000000000000001");
const SAVED_AT = new Date("2026-09-23T09:00:00.000Z");
const RULE_SET_AT = new Date("2026-10-01T09:00:00.000Z");
const URL = "https://blog.example.com/small-prs";
const STORED_KEY = ArticleResourceUniqueId.parse(URL).value;
const WORK = ReadlistSlugSchema.parse("work");
const PURPOSE = "Engineering practice: code review, testing, and shipping small changes.";

describe("initSettleSmartMatch", () => {
	it("files a keep with the dates the caller gives", async () => {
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
		await store.createReadlistDefinition({ userId: USER, slug: WORK, label: "Work", createdAt: RULE_SET_AT });
		const rule = await store.setSmartReadlistRule({ userId: USER, slug: WORK, purpose: PURPOSE, effectiveAt: RULE_SET_AT });
		assert(rule.kind === "set");
		const [definition] = (await store.listReadlistDefinitions(USER)).filter(isSmart);
		assert(definition);
		const lines: SmartReadlistMatchDecidedLine[] = [];
		const write = (line: SmartReadlistMatchDecidedLine) => {
			lines.push(line);
		};
		const decisionLog: Logger.Typed<SmartReadlistMatchDecidedLine> = { info: write, error: write, warn: write, debug: write };
		const sharedBefore = await store.findArticleByUrl(URL);
		assert(sharedBefore);
		const { settleDecision } = initSettleSmartMatch({
			fileSmartReadlistMatch: store.fileSmartReadlistMatch,
			completeSmartReadlistFiling: store.completeSmartReadlistFiling,
			recordSmartMatchRevision: store.recordSmartMatchRevision,
			logger: noopLogger,
			decisionLog,
			logPrefix: "[settle-test]",
		});

		const settled = await settleDecision({
			userId: USER,
			storedKey: STORED_KEY,
			definition,
			article,
			decision: {
				verdict: "keep",
				reason: "On topic.",
				purposeVersion: readlistPurposeVersion(PURPOSE),
				engine: "deepseek-flash",
				model: "deepseek-chat",
				usage: { inputTokens: 900, outputTokens: 400, reasoningTokens: 300 },
			},
			dates: { requestedAt: SAVED_AT, rowSavedAt: SAVED_AT, sharedSavedAt: SAVED_AT },
			source: "new-save",
		});

		assert.deepEqual(settled, { readlist: WORK, revision: rule.revision, verdict: "keep", filing: "filed" });
		assert.deepEqual(await store.findReadlistFiling({ userId: USER, readlist: WORK, url: URL }), {
			savedAt: SAVED_AT,
			status: "unread",
			readAt: undefined,
		});
		assert.deepEqual((await store.findArticleByUrl(URL))?.savedAt, sharedBefore.savedAt);
		const markers = await store.findSmartMatchRevisions({ userId: USER, storedKey: STORED_KEY });
		assert(markers.kind === "in-all");
		assert.equal(markers.revisions.get(WORK), rule.revision);
		assert.deepEqual(
			lines.map(({ source, filing }) => ({ source, filing })),
			[{ source: "new-save", filing: "filed" }],
		);
	});
});
