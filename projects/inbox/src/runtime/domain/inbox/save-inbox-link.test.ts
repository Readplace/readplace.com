import assert from "node:assert/strict";
import { newSaveAttemptId } from "@packages/domain/article";
import { formatEmailLinkOrdinal, linkOutputKey } from "@packages/domain/inbox";
import { DEFAULT_READLIST_SLUG, ReadlistSlugSchema } from "@packages/domain/readlist";
import { UserIdSchema } from "@packages/domain/user";
import { ArticlePurgedAfterRequest } from "@packages/provider-contracts/article-store";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-store";
import { emailLinkAttemptId, initSaveInboxLink, type AutomaticInboxLink, type ManualInboxLink } from "./save-inbox-link";

const userId = UserIdSchema.parse("reader");
const provenance = { kind: "email", senderEmail: "publisher@example.com" } as const;
const requestedAt = "2026-12-17T01:00:00.000Z";
const emailOutput = { receivedAtMessageId: `${requestedAt}#<issue@example.com>`, outputKey: linkOutputKey(formatEmailLinkOrdinal(0)) };
const tracker = "https://link.mail.beehiiv.com/ss/c/u001.signed-tracker";
const destination = "https://example.com/story";

function selection(url: string): AutomaticInboxLink {
	return { userId, url, provenance, requestedAt, emailOutput, readlist: DEFAULT_READLIST_SLUG, saveTrigger: "automatic", saveAttemptId: emailLinkAttemptId(userId, emailOutput) };
}

function manual(url: string, personalPickAt: string): ManualInboxLink {
	return { userId, url, provenance, personalPickAt, readlist: DEFAULT_READLIST_SLUG, saveTrigger: "manual", saveAttemptId: newSaveAttemptId() };
}

function setup(overrides: Partial<Parameters<typeof initSaveInboxLink>[0]> = {}, store = initInMemoryArticleStore()) {
	const calls: string[] = [];
	const attempts = new Set<string>();
	const save = initSaveInboxLink({
		...store,
		isAccountLive: async () => true,
		publishSubmitLink: async ({ userId, url, saveAttemptId }) => {
			attempts.add(saveAttemptId);
			const queue = await store.findArticlesByUser({ userId });
			assert(queue.articles.some((article) => article.url === url));
			calls.push("enrich");
		},
		publishLinkQueued: async () => { calls.push("queued"); },
		publishEmailOutputSaved: async (event) => {
			assert.deepEqual(event, { userId, ...emailOutput });
			calls.push("confirmed");
		},
		logError: (message) => { calls.push(message); },
		...overrides,
	});
	return { store, save, calls, attempts };
}

it("saves the selected tracker in All and its matching readlist before confirming the email output", async () => {
	const { store, save, calls, attempts } = setup();
	const work = ReadlistSlugSchema.parse("work");
	await store.createReadlistDefinition({ userId, slug: work, label: "Work", createdAt: new Date() });
	const selected = { ...selection(tracker), readlists: [work] };

	await save(selected);
	assert.deepEqual(calls, ["enrich", "queued", "confirmed"]);
	await save(selected);

	const queue = await store.findArticlesByUser({ userId });
	assert.deepEqual(queue.articles.map((article) => article.url), [tracker]);
	assert.deepEqual((await store.findReadlistArticles({ userId, readlist: work })).articles.map((article) => article.url), [tracker]);
	assert.equal(await store.findArticleByUrl(tracker), null);
	assert.deepEqual([...attempts], [selected.saveAttemptId]);
	assert.equal(calls.at(-1), "confirmed");
});

it("keeps an admitted direct URL longer than the storage key limit in a private bookmark", async () => {
	const { store, save } = setup();
	const url = `https://example.com/${"a".repeat(1200)}`;

	await save(selection(url));

	const queue = await store.findArticlesByUser({ userId });
	assert.deepEqual(queue.articles.map((article) => article.url), [url]);
	assert.equal(queue.articles[0].bookmark?.submittedUrl, url);
});

it("uses an existing tracker binding and keeps only the destination card", async () => {
	const { store, save } = setup();
	await store.claimAlias({ aliasUrl: tracker, targetOriginalUrl: destination, sourceBinding: { contentSourceUrl: tracker, sourceOriginalUrl: destination }, now: new Date() });
	await save(selection(destination));
	await save(manual(tracker, "2030-01-01T00:00:00.000Z"));

	const queue = await store.findArticlesByUser({ userId });
	assert.deepEqual(queue.articles.map((article) => article.url), [destination]);
});

it("resurfaces a read article on an explicit save", async () => {
	const { store, save } = setup();
	await save(selection(destination));
	const article = (await store.findArticlesByUser({ userId })).articles[0];
	await store.updateArticleStatus(article.id, userId, "read");

	await save(manual(destination, "2030-01-01T00:00:00.000Z"));

	assert.equal((await store.findArticleById(article.id, userId))?.status, "unread");
});

it.each([new Error("bus down"), "bus down"])("confirms an existing save after both notification publishers fail with %s", async (error) => {
	const failure = async () => { throw error; };
	const { store, save, calls } = setup({ publishLinkQueued: failure, publishSubmitLink: failure });

	await save(selection(destination));

	assert.deepEqual((await store.findArticlesByUser({ userId })).articles.map((article) => article.url), [destination]);
	assert.deepEqual(calls, ["Failed to announce a saved inbox link", "Failed to request content for a saved inbox link", "confirmed"]);
});

it("does not confirm an output when ownership was not written", async () => {
	const { save, calls } = setup({ saveArticle: async () => { throw new Error("storage unavailable"); } });

	await assert.rejects(save(selection(tracker)), /storage unavailable/);

	assert.deepEqual(calls, []);
});

it.each([destination, tracker])("skips a removed automatic link at %s and confirms only the next output", async (url) => {
	const store = initInMemoryArticleStore();
	const sibling = "https://example.com/second";
	const nextOutput = { ...emailOutput, outputKey: linkOutputKey(formatEmailLinkOrdinal(1)) };
	const confirmations: string[] = [];
	const { save, calls } = setup({
		saveArticle: async (input) => {
			if (input.url === url) throw new ArticlePurgedAfterRequest(url);
			return store.saveArticle(input);
		},
		publishEmailOutputSaved: async ({ outputKey }) => { confirmations.push(outputKey); },
	}, store);

	await save(selection(url));
	await save({ ...selection(sibling), emailOutput: nextOutput, saveAttemptId: emailLinkAttemptId(userId, nextOutput) });

	assert.deepEqual(confirmations, [nextOutput.outputKey]);
	assert.deepEqual(calls, ["queued", "enrich"]);
	assert.deepEqual((await store.findArticlesByUser({ userId })).articles.map((article) => article.url), [sibling]);
});

it("does not report a superseded manual save as successful", async () => {
	const { save, calls } = setup({ saveArticle: async () => { throw new ArticlePurgedAfterRequest(destination); } });

	await assert.rejects(save(manual(destination, requestedAt)), ArticlePurgedAfterRequest);
	assert.deepEqual(calls, []);
});

it("skips automatic links before looking up identity or allocating a position for a closed account", async () => {
	const { save, calls, store } = setup({
		isAccountLive: async (id) => { assert.equal(id, userId); return false; },
		findIdentityRow: async () => assert.fail("unexpected identity lookup"),
		allocateSavedAt: async () => assert.fail("unexpected position allocation"),
	});

	await save(selection(tracker));

	assert.deepEqual(calls, []);
	assert.deepEqual((await store.findArticlesByUser({ userId })).articles, []);
});

it("retries an automatic save when the account check fails", async () => {
	const { save, calls } = setup({ isAccountLive: async () => { throw new Error("accounts unavailable"); } });

	await assert.rejects(save(selection(destination)), /accounts unavailable/);
	assert.deepEqual(calls, []);
});
