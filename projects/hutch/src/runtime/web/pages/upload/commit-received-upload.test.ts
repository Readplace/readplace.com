import assert from "node:assert/strict";
import type { MediaUploadSession } from "@packages/domain";
import { SaveAttemptIdSchema } from "@packages/domain/article";
import { ReadlistSlugSchema } from "@packages/domain/readlist";
import { UserIdSchema } from "@packages/domain/user";
import { AUDIO, BOOK, mintPrivateItemUrl, UploadIdSchema } from "@packages/media-contracts";
import { initFileArticleIntoReadlist } from "@packages/save-article";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-store";
import {
	initInMemoryMediaUploadCommitted,
	initInMemoryMediaUploadSessions,
} from "@packages/test-fixtures/providers/media-upload-session";
import { initCommitReceivedUpload } from "./commit-received-upload";

const uploadId = UploadIdSchema.parse("0123456789abcdef0123456789abcdef");
const userId = UserIdSchema.parse("00000000000000000000000000000001");
const saveAttemptId = SaveAttemptIdSchema.parse("attempt-1");

function filingInto(articleStore: ReturnType<typeof initInMemoryArticleStore>) {
	return {
		findArticleById: articleStore.findArticleById,
		listReadlistDefinitions: articleStore.listReadlistDefinitions,
		fileArticleIntoReadlist: initFileArticleIntoReadlist({
			allocateSavedAt: articleStore.allocateSavedAt,
			saveReadlistArticle: articleStore.saveReadlistArticle,
			updateArticleStatusAcrossReadlists: articleStore.updateArticleStatusAcrossReadlists,
		}),
	};
}

const WORK = ReadlistSlugSchema.parse("work");

async function uploadChosenForWork() {
	const sessions = initInMemoryMediaUploadSessions();
	const committed = initInMemoryMediaUploadCommitted();
	const articleStore = initInMemoryArticleStore();
	await articleStore.createReadlistDefinition({ userId, slug: WORK, label: "Work", createdAt: new Date("2026-11-01T00:00:00.000Z") });
	const session: MediaUploadSession = {
		uploadId,
		userId,
		kind: "book",
		fileName: "dune.epub",
		saveAttemptId,
		status: "staged",
		readlists: [WORK],
	};
	await sessions.createAnyMediaUploadSession(session);
	return { sessions, committed, articleStore, session };
}

describe("initCommitReceivedUpload", () => {
	it("saves the item before it files it", async () => {
		const { sessions, committed, articleStore, session } = await uploadChosenForWork();
		const filing = filingInto(articleStore);
		const steps: string[] = [];
		const settle = initCommitReceivedUpload({
			...filing,
			savePrivateItem: async (params) => {
				steps.push("saved");
				return articleStore.savePrivateItem(params);
			},
			fileArticleIntoReadlist: async (params) => {
				steps.push(`filed into ${params.readlist} as ${params.provenance.kind}`);
				return filing.fileArticleIntoReadlist(params);
			},
			publishMediaUploadCommitted: async (params) => {
				steps.push("published");
				await committed.publishMediaUploadCommitted(params);
			},
			markMediaUploadCommitted: sessions.markMediaUploadCommitted,
			now: () => new Date("2026-11-05T00:00:00.000Z"),
		});

		await settle({ session, kind: BOOK, etag: '"e1"' });

		assert.deepEqual(steps, ["saved", "filed into work as upload", "published"]);
	});

	it("files it once when a confirm is repeated", async () => {
		const { sessions, committed, articleStore, session } = await uploadChosenForWork();
		let publishes = 0;
		const settle = initCommitReceivedUpload({
			...filingInto(articleStore),
			savePrivateItem: articleStore.savePrivateItem,
			publishMediaUploadCommitted: async (params) => {
				publishes += 1;
				if (publishes === 1) throw new Error("the bus refused the event");
				await committed.publishMediaUploadCommitted(params);
			},
			markMediaUploadCommitted: sessions.markMediaUploadCommitted,
			now: () => new Date("2026-11-05T00:00:00.000Z"),
		});
		await assert.rejects(settle({ session, kind: BOOK, etag: '"e1"' }), /the bus refused the event/);
		assert.equal((await sessions.findMediaUploadByCapability({ uploadId, userId }))?.status, "staged");

		assert.deepEqual(await settle({ session, kind: BOOK, etag: '"e1"' }), { outcome: "committed", uploadId });

		const saves = await articleStore.listUserSavesForUrls({ userId, urls: [mintPrivateItemUrl(uploadId)], readlists: [WORK] });
		assert.deepEqual([...saves.values()].flat().map((save) => save.readlist), [WORK]);
	});

	it("saves the item, publishes the session's save attempt and commits; a retry publishes the same attempt", async () => {
		const sessions = initInMemoryMediaUploadSessions();
		const committed = initInMemoryMediaUploadCommitted();
		const articleStore = initInMemoryArticleStore();
		const session: MediaUploadSession = { uploadId, userId, kind: "book", fileName: "Book upload", saveAttemptId, status: "staged" };
		await sessions.createAnyMediaUploadSession(session);
		const settle = initCommitReceivedUpload({
			savePrivateItem: articleStore.savePrivateItem,
			publishMediaUploadCommitted: committed.publishMediaUploadCommitted,
			markMediaUploadCommitted: sessions.markMediaUploadCommitted,
			...filingInto(articleStore),
			now: () => new Date("2026-11-05T00:00:00.000Z"),
		});

		const first = await settle({ session, kind: BOOK, etag: '"e1"' });
		const retry = await settle({ session, kind: BOOK, etag: '"e1"' });

		assert.deepEqual(first, { outcome: "committed", uploadId });
		assert.deepEqual(retry, first);
		assert.equal((await sessions.findMediaUploadByCapability({ uploadId, userId }))?.status, "committed");
		const expected = { uploadId, kind: "book", url: mintPrivateItemUrl(uploadId), userId, saveAttemptId, etag: '"e1"', attempt: 1 };
		assert.deepEqual(committed.publishedMediaUploadCommitted, [expected, expected]);
	});

	it("names an upload without a file name after its kind and saves it under the kind's label", async () => {
		const sessions = initInMemoryMediaUploadSessions();
		const committed = initInMemoryMediaUploadCommitted();
		const articleStore = initInMemoryArticleStore();
		const session: MediaUploadSession = { uploadId, userId, saveAttemptId, status: "staged" };
		await sessions.createAnyMediaUploadSession(session);
		const settle = initCommitReceivedUpload({
			savePrivateItem: articleStore.savePrivateItem,
			publishMediaUploadCommitted: committed.publishMediaUploadCommitted,
			markMediaUploadCommitted: sessions.markMediaUploadCommitted,
			...filingInto(articleStore),
			now: () => new Date("2026-11-05T00:00:00.000Z"),
		});

		await settle({ session, kind: AUDIO, etag: '"e1"' });

		const saved = await articleStore.findArticleByUrl(
			mintPrivateItemUrl(uploadId),
			{ kind: "reader", userId },
		);
		assert.equal(saved?.metadata.title, "Audio upload");
		assert.equal(saved?.metadata.siteName, "Audio");
		assert.equal(committed.publishedMediaUploadCommitted[0]?.kind, "audio");
	});
});
