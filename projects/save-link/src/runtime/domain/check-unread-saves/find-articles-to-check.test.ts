import assert from "node:assert/strict";
import { bookmarkKey, MinutesSchema, SaveAttemptIdSchema, type SaveProvenance } from "@packages/domain/article";
import { emailIssueArticleUrl } from "@packages/domain/inbox";
import { DEFAULT_READLIST_SLUG, ReadlistSlugSchema } from "@packages/domain/readlist";
import { UserIdSchema } from "@packages/domain/user";
import type { ArticleCrawl } from "@packages/provider-contracts/article-crawl";
import type { FindUnreadSaves, UnreadSave } from "@packages/provider-contracts/article-store";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-store";
import { initFindArticlesToCheck } from "./find-articles-to-check";

const USER = UserIdSchema.parse("user-a");
const WORK = ReadlistSlugSchema.parse("work");
const REVISION = 2;
const SAVED_AT = new Date("2026-11-20T08:00:00.000Z");
const PRESSED_AT = new Date("2026-12-01T00:00:00.000Z");
const FROM_EMAIL: SaveProvenance = { kind: "email", senderEmail: "news@example.com" };
const ISSUE_ID = "2026-11-20T08:00:00.000Z#<m-1@example.com>";
const scope = { userId: USER, readlist: WORK, revision: REVISION, savedAtOrBefore: PRESSED_AT };

async function makeHarness(opts: { crawls?: Record<string, ArticleCrawl>; wrap?: (real: FindUnreadSaves) => FindUnreadSaves } = {}) {
	const store = initInMemoryArticleStore();
	await store.createReadlistDefinition({ userId: USER, slug: WORK, label: "Work", createdAt: SAVED_AT });
	const crawlReads: string[][] = [];
	const standingReads: string[][] = [];
	const find = initFindArticlesToCheck({
		findUnreadSaves: (opts.wrap ?? ((real) => real))(store.findUnreadSaves),
		findReadlistStandings: async (params) => {
			standingReads.push([...params.storedKeys]);
			return store.findReadlistStandings(params);
		},
		findArticleCrawlStatuses: async (urls) => {
			crawlReads.push([...urls]);
			return new Map(urls.map((url) => [url, opts.crawls?.[url]]));
		},
	});
	const saveParams = (url: string, provenance: SaveProvenance = { kind: "web" }) => ({
		userId: USER,
		url,
		metadata: { title: "A title", siteName: "Blog", excerpt: "An excerpt.", wordCount: 900 },
		estimatedReadTime: MinutesSchema.parse(4),
		provenance,
		savedAt: SAVED_AT,
		saveTrigger: "manual" as const,
	});
	const save = (url: string, provenance?: SaveProvenance) => store.saveArticle(saveParams(url, provenance));
	const saveUnresolved = (url: string, provenance?: SaveProvenance) =>
		store.saveArticle({
			...saveParams(url, provenance),
			bookmark: { submittedUrl: url, attemptId: SaveAttemptIdSchema.parse("first"), status: "pending" },
		});
	return { store, save, saveUnresolved, crawlReads, standingReads, ...find };
}

function unreadSave(overrides: Partial<UnreadSave> & { storedKey: string }): UnreadSave {
	return {
		savedAt: SAVED_AT,
		provenance: { kind: "web" },
		revisions: new Map(),
		filings: new Map(),
		removedAt: undefined,
		cursor: { savedAt: SAVED_AT.toISOString(), url: overrides.storedKey },
		...overrides,
	};
}

describe("findArticlesToCheck", () => {
	it("sorts each unread save by the first rule that matches", async () => {
		const reservedRow = unreadSave({ storedKey: "readplace:submission/1" });
		const harness = await makeHarness({
			crawls: {
				"https://example.com/crawling": { status: "pending", startedAt: SAVED_AT.toISOString() },
				"https://example.com/ready": { status: "ready" },
			},
			wrap: (real) => async (query) => {
				const page = await real(query);
				return { ...page, saves: [...page.saves, reservedRow] };
			},
		});
		const { store } = harness;
		const filing = { revision: REVISION, requestedAt: SAVED_AT, rowSavedAt: SAVED_AT, sharedSavedAt: SAVED_AT };
		await harness.save("https://example.com/newsletter", FROM_EMAIL);
		await harness.saveUnresolved("https://example.com/newsletter-unresolved", FROM_EMAIL);
		const issueUrl = emailIssueArticleUrl({ userId: USER, receivedAtMessageId: ISSUE_ID });
		await harness.save(issueUrl, FROM_EMAIL);
		for (const [name, revision] of [["same-revision", REVISION], ["newer-revision", 3], ["older-revision", 1]] as const) {
			await harness.save(`https://example.com/${name}`);
			await store.recordSmartMatchRevision({ userId: USER, storedKey: `example.com/${name}`, readlist: WORK, revision });
		}
		await store.setSmartReadlistRule({ userId: USER, slug: WORK, purpose: "Work", effectiveAt: SAVED_AT });
		await store.setSmartReadlistRule({ userId: USER, slug: WORK, purpose: "Work now", effectiveAt: SAVED_AT });
		await harness.save("https://example.com/half-filed");
		const filed = await store.fileSmartReadlistMatch({
			userId: USER,
			readlist: WORK,
			url: "https://example.com/half-filed",
			provenance: { kind: "web" },
			landsAs: { status: "unread" },
			filing,
		});
		assert.equal(filed.outcome, "filed");
		await harness.save("https://mail.google.com/mail/u/0/");
		await harness.save("https://example.com/held");
		await store.assignSavedArticleToReadlist({
			userId: USER,
			url: "https://example.com/held",
			from: DEFAULT_READLIST_SLUG,
			readlist: WORK,
			savedAt: SAVED_AT,
		});
		await harness.saveUnresolved("https://example.com/unresolved");
		await harness.save("https://example.com/crawling");
		await harness.save("https://example.com/ready");
		await harness.save("https://example.com/no-crawl-row");

		const { articles, nextCursor } = await harness.findArticlesToCheck({ ...scope, cursor: undefined });

		assert.equal(nextCursor, undefined);
		const issueKey = `inbox/${USER}/${encodeURIComponent(ISSUE_ID)}`;
		assert.deepEqual(new Map(articles.map(({ storedKey, kind }) => [storedKey, kind])), new Map([
			["example.com/newsletter", "newsletter-link"],
			[bookmarkKey(USER, "https://example.com/newsletter-unresolved"), "newsletter-link"],
			[issueKey, "ask"],
			["example.com/same-revision", "passed-over"],
			["example.com/newer-revision", "passed-over"],
			["example.com/older-revision", "ask"],
			["readplace:submission/1", "passed-over"],
			["example.com/half-filed", "half-filed"],
			["mail.google.com/mail/u/0/", "settled"],
			["example.com/held", "settled"],
			[bookmarkKey(USER, "https://example.com/unresolved"), "unchecked"],
			["example.com/crawling", "unchecked"],
			["example.com/ready", "ask"],
			["example.com/no-crawl-row", "ask"],
		]));
		assert.deepEqual(articles.find(({ kind }) => kind === "half-filed"), {
			storedKey: "example.com/half-filed",
			savedAt: SAVED_AT,
			cursor: { savedAt: SAVED_AT.toISOString(), url: "example.com/half-filed" },
			kind: "half-filed",
			filing,
		});
		assert.deepEqual(articles.find(({ storedKey }) => storedKey === "example.com/ready"), {
			storedKey: "example.com/ready",
			savedAt: SAVED_AT,
			cursor: { savedAt: SAVED_AT.toISOString(), url: "example.com/ready" },
			kind: "ask",
		});
		assert.deepEqual(harness.crawlReads.map((urls) => [...urls].sort()), [
			[
				"https://example.com/crawling",
				"https://example.com/no-crawl-row",
				"https://example.com/older-revision",
				"https://example.com/ready",
				`https://${issueKey}`,
			].sort(),
		]);
	});

	it("a removal counts only when it is later than the save", async () => {
		const before = new Date(SAVED_AT.getTime() - 1);
		const after = new Date(SAVED_AT.getTime() + 1);
		const times = { before, same: SAVED_AT, after };
		const harness = await makeHarness({
			wrap: (real) => async (query) => {
				const page = await real(query);
				const onTheSave = Object.entries(times).map(([name, removedAt]) =>
					unreadSave({ storedKey: `example.com/on-the-save/${name}`, removedAt }),
				);
				return { ...page, saves: [...page.saves, ...onTheSave] };
			},
		});
		for (const [name, removedAt] of Object.entries(times)) {
			const url = `https://example.com/in-the-readlist/${name}`;
			await harness.save(url);
			await harness.store.assignSavedArticleToReadlist({ userId: USER, url, from: DEFAULT_READLIST_SLUG, readlist: WORK, savedAt: SAVED_AT });
			assert(harness.store.holdBulkArticle(USER, url, removedAt, WORK));
		}

		const { articles } = await harness.findArticlesToCheck({ ...scope, cursor: undefined });

		assert.deepEqual(new Map(articles.map(({ storedKey, kind }) => [storedKey, kind])), new Map([
			["example.com/in-the-readlist/before", "ask"],
			["example.com/in-the-readlist/same", "ask"],
			["example.com/in-the-readlist/after", "settled"],
			["example.com/on-the-save/before", "ask"],
			["example.com/on-the-save/same", "ask"],
			["example.com/on-the-save/after", "settled"],
		]));
	});

	it("reads one page of 200 saves and hands back the page's own next cursor", async () => {
		const queries: Parameters<FindUnreadSaves>[0][] = [];
		const cursor = { savedAt: "2026-11-21T08:00:00.000Z", url: "example.com/before" };
		const nextCursor = { savedAt: "2026-11-19T08:00:00.000Z", url: "example.com/last" };
		const harness = await makeHarness({
			wrap: () => async (query) => {
				queries.push(query);
				return { saves: [], nextCursor };
			},
		});

		assert.deepEqual(await harness.findArticlesToCheck({ ...scope, cursor }), { articles: [], nextCursor });
		assert.deepEqual(queries, [{ userId: USER, readlist: WORK, savedAtOrBefore: PRESSED_AT, limit: 200, cursor }]);
	});
});

describe("countArticlesToCheck", () => {
	it("counts what it will go through and the newsletter links it leaves out", async () => {
		const link = { savedAt: "2026-11-20T08:00:00.000Z", url: "example.com/1" };
		const empty = { savedAt: "2026-11-19T08:00:00.000Z", url: "example.com/2" };
		const pages = new Map([
			[undefined, {
				saves: [
					unreadSave({ storedKey: "example.com/ask" }),
					unreadSave({ storedKey: "example.com/link", provenance: FROM_EMAIL }),
					unreadSave({ storedKey: "example.com/judged", revisions: new Map([[WORK, REVISION]]) }),
				],
				nextCursor: link,
			}],
			[link.url, { saves: [], nextCursor: empty }],
			[empty.url, {
				saves: [
					unreadSave({ storedKey: "mail.google.com/mail/u/0" }),
					unreadSave({ storedKey: "example.com/removed", removedAt: PRESSED_AT }),
				],
				nextCursor: undefined,
			}],
		]);
		const harness = await makeHarness({
			wrap: () => async ({ cursor }) => {
				const page = pages.get(cursor?.url);
				assert(page);
				return page;
			},
		});

		assert.deepEqual(await harness.countArticlesToCheck(scope), { total: 3, leftOut: 1 });
		assert.deepEqual(harness.crawlReads, []);
		assert.deepEqual(harness.standingReads, []);
	});
});
