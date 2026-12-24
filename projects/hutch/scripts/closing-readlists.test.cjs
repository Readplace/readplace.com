const assert = require("node:assert/strict");
const { initDynamoDbSavedArticleStore, initDynamoDbReadlistDefinitions, initDynamoDbRemovedLinks } = require("@packages/article-store");
const { ArticleResourceUniqueId } = require("@packages/article-resource-unique-id");
const { bookmarkKey } = require("@packages/domain/article");
const { DEFAULT_READLIST_SLUG } = require("@packages/domain/readlist");
const { Logger, noopLogger } = require("@packages/logger");

const GONE = { outcome: "readlist-gone" };
const SENDER = "newsletter@example.org";

module.exports = async function exerciseClosingReadlists({ client, saves, articles, get, now, remove }) {
	const storeOver = connection => initDynamoDbSavedArticleStore({ client: connection, tableName: articles, userArticlesTableName: saves, logger: Logger.from(noopLogger), now });
	const store = storeOver(client);
	const definitions = initDynamoDbReadlistDefinitions({ client, userArticlesTableName: saves });
	const held = initDynamoDbRemovedLinks({ client, userArticlesTableName: saves, articlesTableName: articles });
	const userId = "closing-readlist-owner";
	const save = () => ({
		userId, savedAt: now(), saveTrigger: "manual", provenance: { kind: "email", senderEmail: SENDER },
		metadata: { title: "Story", siteName: "Publisher", excerpt: "", wordCount: 0 }, estimatedReadTime: 1,
	});
	const open = async slug => {
		await definitions.createReadlistDefinition({ userId, slug, label: slug, createdAt: now() });
		const { revision } = await definitions.setSmartReadlistRule({ userId, slug, purpose: "Everything", effectiveAt: now() });
		return revision;
	};
	const keyOf = url => ArticleResourceUniqueId.parse(url).value;
	const rowIn = (slug, key) => get(saves, { userId: `${userId}#queue/${slug}`, url: key });

	const revisions = { open: await open("open"), closing: await open("closing") };
	await open("source");
	const writers = {
		save: async ({ slug, url }) => store.saveReadlistArticle({ ...save(), url, readlist: slug }),
		"save as requested": async ({ slug, url }) => store.saveReadlistArticleAsRequested({ ...save(), requestedAt: now(), url, readlist: slug }),
		assign: async ({ slug, url }) => store.assignSavedArticleToReadlist({ userId, url, from: DEFAULT_READLIST_SLUG, readlist: slug, savedAt: now() }),
		file: async ({ slug, url }) => store.fileIntoLiveReadlist({ ...save(), url, readlist: slug, requestedAt: now(), landsAs: { status: "unread" } }),
		"smart match": async ({ slug, url }) => store.fileSmartReadlistMatch({ ...save(), url, readlist: slug, landsAs: { status: "unread" },
			filing: { revision: revisions[slug], requestedAt: now(), rowSavedAt: now(), sharedSavedAt: now() } }),
		move: async ({ slug, url }) => {
			await store.saveReadlistArticle({ ...save(), url, readlist: "source" });
			return store.moveReadlistArticles({ userId, from: "source", to: slug });
		},
	};
	const landed = { save: "saved", "save as requested": "saved", assign: "assigned", file: "filed", "smart match": "filed", move: "moved" };
	const urlOf = (slug, name) => `https://closing.invalid/${slug}/${name.replaceAll(" ", "-")}`;
	const exercise = async (slug, check) => {
		for (const [name, write] of Object.entries(writers)) {
			const url = urlOf(slug, name);
			await store.saveArticle({ ...save(), url });
			await check({ name, key: keyOf(url), result: await write({ slug, url }) });
		}
	};

	await exercise("open", async ({ name, key, result }) => {
		assert.equal(result.outcome, landed[name], name);
		assert.equal((await rowIn("open", key)).status, "unread", name);
	});

	const newsletter = "https://closing.invalid/newsletter";
	await store.saveArticle({ ...save(), url: newsletter, saveTrigger: "automatic" });
	await store.saveReadlistArticle({ ...save(), url: newsletter, readlist: "closing" });
	const hold = await held.moveNewsletterLinkToHold({
		userId, jobId: "closing-job", storedKey: keyOf(newsletter), cutoff: now(), senders: "all", readlists: ["closing"], kind: "link", now: now(),
	});
	assert.equal(hold.outcome, "held");
	const { heldKey } = await held.findHeldLink({ userId, storedKey: keyOf(newsletter), now: now() });

	const deletingAt = now();
	assert.deepEqual(await definitions.closeReadlistDefinition({ userId, slug: "closing", deletingAt }), { closed: true });
	assert.deepEqual(await definitions.closeReadlistDefinition({ userId, slug: "closing", deletingAt: now() }), { closed: true });
	assert.deepEqual(await definitions.closeReadlistDefinition({ userId, slug: "never-created", deletingAt }), { closed: false });
	assert.equal(await get(saves, { userId, url: "readplace:queue-def/never-created" }), undefined);
	const listed = await definitions.listReadlistDefinitions(userId);
	assert.deepEqual(listed.filter(definition => definition.deletingAt).map(definition => [definition.slug, definition.deletingAt]), [["closing", deletingAt]]);

	await exercise("closing", async ({ name, key, result }) => {
		assert.deepEqual(result, name === "move" ? { ...GONE, moved: 0 } : name === "smart match" ? { outcome: "smart-rule-changed" } : GONE, name);
		assert.equal(await rowIn("closing", key), undefined, name);
		assert.equal((await get(saves, { userId, url: key })).status, "unread", name);
	});
	assert((await rowIn("source", keyOf(urlOf("closing", "move")))).savedAt, "a refused move keeps the article in its source");

	assert.deepEqual(await held.restoreHeldLink({ userId, heldKey, now: now() }), { outcome: "restored", storedKey: keyOf(newsletter) });
	assert((await get(saves, { userId, url: keyOf(newsletter) })).savedAt);
	assert.equal(await rowIn("closing", keyOf(newsletter)), undefined, "a restore leaves a closing readlist alone");

	const submittedUrl = "https://link.mail.beehiiv.com/ss/c/closing";
	const unresolved = await store.saveArticle({
		...save(), requestedAt: now(), url: submittedUrl, bookmark: { submittedUrl, attemptId: "closing", status: "pending" }, readlists: ["open", "closing"],
	});
	assert.deepEqual(unresolved.notFiledInto, ["closing"]);
	assert((await rowIn("open", bookmarkKey(userId, submittedUrl))).savedAt);
	assert.equal(await rowIn("closing", bookmarkKey(userId, submittedUrl)), undefined);

	const vanishing = "https://closing.invalid/vanishing";
	await store.saveArticle({ ...save(), url: vanishing });
	const removing = storeOver({ ...client, send: async command => {
		if (command.constructor.name === "TransactWriteCommand") await remove(saves, { userId, url: keyOf(vanishing) });
		return client.send(command);
	} });
	assert.deepEqual(await removing.assignSavedArticleToReadlist({ userId, url: vanishing, from: DEFAULT_READLIST_SLUG, readlist: "open", savedAt: now() }), { outcome: "not-in-source" });
	assert.equal(await rowIn("open", keyOf(vanishing)), undefined);
	await store.deleteAllUserArticles(userId);
};
