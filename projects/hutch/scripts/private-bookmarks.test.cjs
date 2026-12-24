const assert = require("node:assert/strict");
const { initDynamoDbSavedArticleStore, initDynamoDbFindQueueRowKeys, initExhaustSavedBookmark } = require("@packages/article-store");
const { ArticleResourceUniqueId } = require("@packages/article-resource-unique-id");
const { bookmarkKey } = require("@packages/domain/article");
const { DailySaveLimitExceeded } = require("@packages/provider-contracts/rate-limit");
const { Logger, noopLogger } = require("@packages/logger");

async function unresolvedLinkReplacesLeftoverRow({ store, put, get, saves, userId, save, now }) {
	for (const readlist of ["leftover-source", "leftover-target"]) {
		await put(saves, { userId, url: `readplace:queue-def/${readlist}`, queueSlug: readlist, createdAt: now().toISOString() });
	}
	for (const through of ["assignSavedArticleToReadlist", "moveReadlistArticles"]) {
		const submittedUrl = `https://link.mail.beehiiv.com/ss/c/${through}`;
		const target = { userId: `${userId}#queue/leftover-target`, url: bookmarkKey(userId, submittedUrl) };
		await put(saves, { ...target, bookmarkTarget: "destination.invalid/earlier", submittedUrl, resolvedAt: now().toISOString(), resolvedAttempt: "earlier" });
		const { saved } = await store.saveArticle({
			...save, savedAt: now(), requestedAt: now(), url: submittedUrl, readlists: ["leftover-source"],
			bookmark: { submittedUrl, attemptId: through, status: "pending" },
		});
		if (through === "moveReadlistArticles") {
			assert.deepEqual(await store.moveReadlistArticles({ userId, from: "leftover-source", to: "leftover-target" }), { outcome: "moved", moved: 1 });
			assert.equal(await store.findReadlistArticleById({ userId, readlist: "leftover-source", id: saved.id }), null);
		} else {
			assert.deepEqual(await store.assignSavedArticleToReadlist({
				userId, url: submittedUrl, from: "leftover-source", readlist: "leftover-target", savedAt: now(),
			}), { outcome: "assigned" });
			assert.equal(await store.deleteReadlistArticle({ userId, readlist: "leftover-source", id: saved.id }), true);
		}
		assert.equal((await store.findReadlistArticleById({ userId, readlist: "leftover-target", id: saved.id })).url, submittedUrl);
		assert.equal((await get(saves, target)).bookmark.attemptId, through);
	}
}

module.exports = async function exercisePrivateBookmarks({ client, saves, articles, limits, put, get, now }) {
	const store = initDynamoDbSavedArticleStore({ client, tableName: articles, userArticlesTableName: saves, rateLimitsTableName: limits, logger: Logger.from(noopLogger), now });
	const queueKeys = initDynamoDbFindQueueRowKeys({ client, userArticlesTableName: saves });
	const userId = "private-bookmark-owner";
	const readlist = "news";
	const submittedUrl = "https://link.mail.beehiiv.com/ss/c/private";
	const url = "https://destination.invalid/story";
	const savedAt = now();
	const bookmark = { submittedUrl, attemptId: "first", status: "pending" };
	const save = {
		userId, savedAt, requestedAt: savedAt, saveTrigger: "manual", provenance: { kind: "web" },
		metadata: { title: "Story", siteName: "Publisher", excerpt: "", wordCount: 0 }, estimatedReadTime: 1,
	};
	const submission = { userId, saveAttemptId: bookmark.attemptId, readlist, url: submittedUrl,
		provenance: save.provenance, saveTrigger: save.saveTrigger, bookmarkCommitted: true };
	const key = { userId, url: bookmarkKey(userId, submittedUrl) };
	const outbox = { userId, url: "readplace:submission/first" };
	const dailySaveCharge = { rule: { limit: 3, windowSeconds: 86400 }, windowStartSeconds: 86400, retryAfterSeconds: 1000 };
	const counter = { pk: `daily-saves#${userId}#86400` };
	const unfiled = { submittedUrl: submittedUrl + "-unfiled", attemptId: "unfiled", status: "pending" };
	const unfiledKey = bookmarkKey(userId, unfiled.submittedUrl);
	const savedInAll = await store.saveArticle({
		...save, bookmark: unfiled, submission: { ...submission, url: unfiled.submittedUrl, saveAttemptId: unfiled.attemptId },
		dailySaveCharge, url: unfiled.submittedUrl, readlists: ["missing-list"],
	});
	assert.deepEqual(savedInAll.notFiledInto, ["missing-list"]);
	assert.equal((await get(limits, counter)).count, 1);
	assert.deepEqual((await get(saves, { userId, url: unfiledKey })).bookmark, unfiled);
	assert.equal(await get(saves, { userId: `${userId}#queue/missing-list`, url: unfiledKey }), undefined);
	assert.equal(await store.deleteArticle(savedInAll.saved.id, userId), true);
	const earlier = new Date(savedAt.getTime() - 1000);
	await store.saveArticle({ ...save, dailySaveCharge, url, savedAt: earlier, requestedAt: earlier });
	assert.equal((await get(limits, counter)).count, 2);
	await put(saves, { userId, url: "readplace:queue-def/news", queueSlug: readlist, createdAt: now().toISOString() });
	const { saved } = await store.saveArticle({
		...save, bookmark, submission, dailySaveCharge, url: submittedUrl, readlists: [readlist],
		personalPick: { attemptId: bookmark.attemptId, requestedAt: savedAt.toISOString() },
	});
	assert.equal((await get(limits, counter)).count, 3);
	const refused = { ...bookmark, submittedUrl: submittedUrl + "-another", attemptId: "denied" };
	await assert.rejects(store.saveArticle({
		...save, bookmark: refused, dailySaveCharge, url: refused.submittedUrl,
		submission: { ...submission, url: refused.submittedUrl, saveAttemptId: refused.attemptId },
	}), DailySaveLimitExceeded);
	assert.equal(await get(saves, { userId, url: bookmarkKey(userId, refused.submittedUrl) }), undefined);
	assert.equal(await get(saves, { userId, url: "readplace:submission/denied" }), undefined);
	assert.deepEqual((await get(saves, key)).bookmark, bookmark);
	assert.equal(JSON.parse((await get(saves, outbox)).submission).url, submittedUrl);
	assert.equal(await get(articles, { url: key.url }), undefined);
	assert.equal(await get(articles, { url: ArticleResourceUniqueId.parse(submittedUrl).value }), undefined);
	assert.equal(await store.findArticleById(saved.id, "other-owner"), null);
	assert.equal(await store.findArticleUrlById(saved.id), null);
	assert.equal((await store.findArticleById(saved.id, userId)).url, submittedUrl);
	assert.equal((await store.findReadlistArticleById({ userId, readlist, id: saved.id })).url, submittedUrl);
	assert.equal(await store.countArticlesByUser({ userId, personalScope: "picked", status: "unread" }), 1);
	assert.deepEqual((await store.findArticlesByUser({ userId })).articles.map(article => article.url).sort(), [submittedUrl, url].sort());
	assert.equal((await store.findReadlistArticles({ userId, readlist })).articles[0].id.value, saved.id.value);
	assert.equal((await store.findArticlesAcrossReadlists({ userId, includeTotal: true })).total, 2);
	assert.equal((await queueKeys({ userId, urls: [submittedUrl] })).length, 2);
	const exhaust = initExhaustSavedBookmark({ client, userArticlesTableName: saves });
	assert.equal(await exhaust({ userId, url: submittedUrl, attemptId: "stale" }), false);
	assert.equal((await store.findArticleById(saved.id, userId)).bookmark.status, "pending");
	assert.equal(await exhaust({ userId, url: submittedUrl, attemptId: bookmark.attemptId }), true);
	assert.equal((await store.findArticleById(saved.id, userId)).bookmark.status, "exhausted");
	assert.equal((await store.findReadlistArticleById({ userId, readlist, id: saved.id })).bookmark.status, "exhausted");
	assert.equal(await get(saves, outbox), undefined);
	await store.updateArticleStatusAcrossReadlists({ userId, addressed: readlist, id: saved.id, status: "read" });
	assert.equal((await store.findArticleById(saved.id, userId)).status, "read");
	const result = await store.saveArticleAsRequested({ ...save, url, resolvingBookmark: bookmark });
	assert.equal(result.saved.url, url);
	assert.equal((await get(limits, counter)).count, 3);
	assert.equal(await get(saves, outbox), undefined);
	assert.equal((await get(saves, key)).bookmarkTarget, ArticleResourceUniqueId.parse(url).value);
	assert.equal((await store.findArticleById(saved.id, userId)).url, url);
	assert.equal((await store.findReadlistArticleById({ userId, readlist, id: saved.id })).status, "read");
	assert.deepEqual((await store.findArticlesByUser({ userId })).articles.map(article => article.url), [url]);
	assert.equal(await store.deleteReadlistArticle({ userId, readlist, id: saved.id }), true);
	assert.equal(await store.deleteArticle(saved.id, userId), true);
	assert.equal(await store.findArticleById(saved.id, userId), null);
	assert.deepEqual(await queueKeys({ userId, urls: [submittedUrl, url] }), []);

	const longUrl = "https://long.invalid/" + "a".repeat(1200);
	const second = { submittedUrl: longUrl, attemptId: "second", status: "pending" };
	const another = await store.saveArticle({
		...save, url: longUrl, bookmark: second, savedAt: now(), submission: { ...submission, url: longUrl, saveAttemptId: second.attemptId },
	});
	assert.deepEqual(await store.findSavedUrls({ userId, urls: [longUrl] }), [longUrl]);
	assert.equal(await store.deleteArticle(another.saved.id, userId), true);
	assert.equal(await get(saves, { userId, url: "readplace:submission/second" }), undefined);
	assert.equal(await store.findArticleById(another.saved.id, userId), null);
	await unresolvedLinkReplacesLeftoverRow({ store, put, get, saves, userId, save, now });
	await store.deleteAllUserArticles(userId);
	assert.equal(await get(saves, key), undefined);
};
