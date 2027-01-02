import assert from "node:assert/strict";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { CandidateIdSchema, GENERATED_CONTENT_OUTSIDE_A_REQUEST, HighlightIdSchema, SaveAttemptIdSchema, MinutesSchema, ReaderArticleHashId, SavedLinksJobIdSchema, resolveArticleDiscovery, shownSummary, viewerFor } from "@packages/domain/article";
import type { Minutes } from "@packages/domain/article";
import { toEventInstant } from "@packages/domain/event-envelope";
import { formatEmailLinkOrdinal } from "@packages/domain/inbox";
import {
	DEFAULT_READLIST_SLUG,
	HAND_PICKED_SCOPE,
	READLIST_MAX_PER_USER,
	ReadlistLimitReachedError,
	type ReadlistSlug,
	ReadlistSlugSchema,
	UnreadCheckRunIdSchema,
} from "@packages/domain/readlist";
import type { UserId } from "@packages/domain/user";
import { type AcceptedSmartFiling, ArticlePurgedAfterRequest } from "@packages/provider-contracts/article-store";
import { DailySaveLimitExceeded } from "@packages/provider-contracts/rate-limit";
import { EnclosureSchema } from "@packages/media-contracts";
import { initInMemoryHighlights } from "../highlights/in-memory-highlights";
import { initInMemoryRateLimit } from "../rate-limit/in-memory-rate-limit";
import type { SaveArticleParams } from "./article-store.types";
import { initInMemoryArticleStore } from "./in-memory-article-store";

const USER_A = "user-a" as UserId;
const USER_B = "user-b" as UserId;
const URL = "https://example.com/article";
const WORK = ReadlistSlugSchema.parse("work");
const LATER = ReadlistSlugSchema.parse("later");

function makeArticleParams(
	overrides?: Partial<SaveArticleParams>,
): SaveArticleParams {
	return {
		userId: USER_A,
		url: "https://example.com/article",
		metadata: {
			title: "Test Article",
			siteName: "example.com",
			excerpt: "A test article excerpt",
			wordCount: 500,
		},
		estimatedReadTime: 3 as Minutes,
		provenance: { kind: "web" },
		savedAt: new Date(),
		saveTrigger: "manual",
		...overrides,
	};
}

async function openReadlistsIn(store: ReturnType<typeof initInMemoryArticleStore>) {
	for (const userId of [USER_A, USER_B]) {
		for (const slug of [WORK, LATER]) {
			await store.createReadlistDefinition({ userId, slug, label: slug, createdAt: new Date("2026-01-01T00:00:00.000Z") });
		}
	}
	return store;
}

describe("a readlist that is being deleted", () => {
	const DELETING_AT = new Date("2026-12-24T09:00:00.000Z");
	const closing = async () => {
		const store = await openReadlistsIn(initInMemoryArticleStore());
		const { saved } = await store.saveArticle(makeArticleParams());
		await store.saveReadlistArticle({ ...makeArticleParams(), readlist: LATER });
		assert.deepEqual(await store.closeReadlistDefinition({ userId: USER_A, slug: WORK, deletingAt: DELETING_AT }), { closed: true });
		return { store, saved };
	};
	const expectNothingFiled = async (store: ReturnType<typeof initInMemoryArticleStore>) =>
		expect(await store.countReadlistArticles({ userId: USER_A, readlist: WORK })).toBe(0);

	it("keeps the first closing time and lists it, and says when the readlist is already gone", async () => {
		const { store } = await closing();
		await store.closeReadlistDefinition({ userId: USER_A, slug: WORK, deletingAt: new Date("2026-12-25T09:00:00.000Z") });
		const definitions = await store.listReadlistDefinitions(USER_A);
		expect(definitions.map(({ slug, deletingAt }) => ({ slug, deletingAt }))).toEqual([
			{ slug: LATER, deletingAt: undefined }, { slug: WORK, deletingAt: DELETING_AT },
		]);
		await store.deleteReadlistDefinition({ userId: USER_A, slug: WORK });
		expect(await store.closeReadlistDefinition({ userId: USER_A, slug: WORK, deletingAt: DELETING_AT })).toEqual({ closed: false });
	});

	it("takes no save, no copy and no move, and the article stays where it was", async () => {
		const { store, saved } = await closing();
		const gone = { outcome: "readlist-gone" };
		expect(await store.saveReadlistArticle({ ...makeArticleParams(), readlist: WORK })).toEqual(gone);
		expect(await store.saveReadlistArticleAsRequested({ ...makeArticleParams(), requestedAt: new Date(), readlist: WORK })).toEqual(gone);
		expect(await store.assignSavedArticleToReadlist({ userId: USER_A, url: URL, from: DEFAULT_READLIST_SLUG, readlist: WORK, savedAt: new Date() })).toEqual(gone);
		expect(await store.fileIntoLiveReadlist({ userId: USER_A, url: URL, readlist: WORK, savedAt: new Date(), requestedAt: new Date(),
			provenance: makeArticleParams().provenance, landsAs: { status: "unread" } })).toEqual(gone);
		expect(await store.moveReadlistArticles({ userId: USER_A, from: LATER, to: WORK })).toEqual({ outcome: "readlist-gone", moved: 0 });
		await expectNothingFiled(store);
		expect((await store.findReadlistArticleById({ id: saved.id, userId: USER_A, readlist: LATER }))?.url).toBe(URL);
	});

	it("leaves an unresolved link in \"All\" and names the readlist it left out, on the save and on its repeats", async () => {
		const { store } = await closing();
		const submittedUrl = "https://link.example.com/unresolved";
		const attemptId = SaveAttemptIdSchema.parse("attempt");
		const bookmark = { submittedUrl, attemptId, status: "pending" as const };
		const save = { ...makeArticleParams({ url: submittedUrl }), bookmark, readlists: [LATER, WORK] };
		const first = await store.saveArticle(save);
		expect(first).toMatchObject({ createdUserArticle: true, notFiledInto: [WORK] });
		expect(await store.saveArticle(save)).toMatchObject({ createdUserArticle: false, notFiledInto: [WORK] });
		await store.saveArticleAsRequested({ ...makeArticleParams({ url: "https://example.com/resolved" }), requestedAt: new Date(), resolvingBookmark: bookmark });
		expect(await store.saveArticle(save)).toMatchObject({ createdUserArticle: false, notFiledInto: [WORK] });
		await expectNothingFiled(store);
	});
});

describe("daily allowance when a reader saves an article", () => {
	async function meteredStore() {
		const { claimRateLimitUnits, commitDailySave } = initInMemoryRateLimit({ now: () => new Date(0) });
		const store = initInMemoryArticleStore({ commitDailySave });
		const preview = () => claimRateLimitUnits({
			bucket: "daily-saves", key: USER_A, rule: { limit: 1, windowSeconds: 86400 }, requested: 1, preview: true,
		});
		const { charge } = await preview();
		assert(charge);
		return { store, preview, input: makeArticleParams({ dailySaveCharge: charge }) };
	}

	it("counts only the new owner membership and preserves the last slot on a failed write", async () => {
		const { store, preview, input } = await meteredStore();
		const saved = await store.saveArticle(makeArticleParams({ url: "https://example.com/removed" }));
		await store.deleteArticle(saved.saved.id, USER_A);
		await assert.rejects(store.saveArticleAsRequested({
			...input, url: saved.saved.url, requestedAt: new Date(0),
		}), ArticlePurgedAfterRequest);
		assert.equal((await preview()).granted, 1);
		const [first, repeated] = await Promise.all([store.saveArticle(input), store.saveArticle(input)]);
		assert.equal(first.saved.id.value, repeated.saved.id.value);
		assert.equal((await preview()).granted, 0);
		await store.saveReadlistArticle({ ...input, readlist: WORK });
		await assert.rejects(store.saveArticle({ ...input, url: "https://example.com/another" }), DailySaveLimitExceeded);
		const { articles } = await store.findArticlesByUser({ userId: USER_A });
		assert.deepEqual(articles.map(article => article.url), [URL]);
	});

	it("spends once on a private link and keeps the charge through exhaustion and resolution", async () => {
		const { store, preview, input } = await meteredStore();
		const url = "https://link.mail.beehiiv.com/ss/c/u001.test";
		const bookmark = { status: "pending" as const, submittedUrl: url, attemptId: SaveAttemptIdSchema.parse("first") };
		const tracker = { ...input, url, bookmark };
		const first = await store.saveArticleKeepingPosition(tracker);
		assert.equal((await preview()).granted, 0);
		await store.saveArticle(tracker);
		await store.saveArticle({ ...tracker, bookmark: { ...bookmark, status: "exhausted" } });
		await store.saveArticleAsRequested({ ...input, resolvingBookmark: bookmark, requestedAt: input.savedAt });
		assert.equal((await store.findArticleById(first.saved.id, USER_A))?.url, URL);
		const other = "https://link.mail.beehiiv.com/ss/c/u001.other";
		await assert.rejects(store.saveArticle({
			...tracker, url: other, bookmark: { ...bookmark, submittedUrl: other },
		}), DailySaveLimitExceeded);
		assert.equal((await preview()).granted, 0);
		assert.equal(await store.countArticlesByUser({ userId: USER_A }), 1);
	});
});

describe("initInMemoryArticleStore", () => {
	it("counts shared Smart Readlist articles once and caps progress at ten", async () => {
		const store = initInMemoryArticleStore();
		const count = () => store.countSmartReadlistArticles({ userId: USER_A, readlists: [WORK, LATER] });
		for (const slug of [WORK, LATER]) {
			await store.createReadlistDefinition({ userId: USER_A, slug, label: slug, createdAt: new Date() });
			await store.setSmartReadlistRule({ userId: USER_A, slug, purpose: "Things to study", effectiveAt: new Date() });
			for (let i = 0; i < 5; i++) {
				const index = i + (slug === WORK ? 0 : 4);
				await store.saveReadlistArticle({ ...makeArticleParams({ url: URL + index }), readlist: slug });
			}
		}
		expect(await count()).toBe(9);
		await store.turnOffSmartReadlistMatching({ userId: USER_A, slug: LATER });
		expect(await count()).toBe(5);
		await store.setSmartReadlistRule({ userId: USER_A, slug: LATER, purpose: "Review", effectiveAt: new Date() });
		await store.setReadlistArticleStatus({ id: ReaderArticleHashId.from(URL + 4), userId: USER_A, readlist: WORK, status: "read" });
		await store.deleteReadlistArticle({ id: ReaderArticleHashId.from(URL + 4), userId: USER_A, readlist: WORK });
		expect(await count()).toBe(9);
		await store.deleteReadlistArticle({ id: ReaderArticleHashId.from(URL + 4), userId: USER_A, readlist: LATER });
		expect(await count()).toBe(8);
		await store.saveReadlistArticle({ ...makeArticleParams({ userId: USER_B }), readlist: WORK });
		expect(await count()).toBe(8);
		for (const i of [9, 10, 11]) {
			await store.saveReadlistArticle({ ...makeArticleParams({ url: URL + i, saveTrigger: "automatic" }), readlist: WORK });
		}
		expect(await count()).toBe(10);
	});

	describe("personal readlists", () => {
		const attemptId = SaveAttemptIdSchema.parse("pick-1");
		const request = { requestedAt: "2026-11-20T00:00:00.000Z", attemptId };
		const query = { userId: USER_A, personalScope: "picked", status: "unread", includeTotal: true, pageSize: 10 } as const;

		it("removes an individually reviewed save from the uncertain index and preserves its canonical copy", async () => {
			const store = initInMemoryArticleStore();
			const { saved } = await store.saveArticle(makeArticleParams());
			store.seedUncertainSave({ userId: USER_A, url: URL });
			const pending = { ...query, personalScope: "uncertain" as const };
			expect((await store.findArticlesByUser(pending)).articles[0]?.personalReviewPending).toBe(true);
			await store.changePersonalPick({ userId: USER_A, url: URL, request, picked: false });
			expect(await store.countArticlesByUser(pending)).toBe(0);
			expect((await store.findArticleById(saved.id, USER_A))?.status).toBe("unread");
		});

		it("shows the individual save on page one after 20,000 automatic saves", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(makeArticleParams({ savedAt: new Date(request.requestedAt), personalPick: request }));
			for (let n = 0; n < 20_000; n++) {
				await store.saveArticle(makeArticleParams({
					url: `https://example.com/news/${n}`, saveTrigger: "automatic",
					provenance: { kind: "email", senderEmail: "letter@example.com" },
				}));
			}
			const page = await store.findArticlesByUser(query);
			expect(page.articles.map(article => article.url)).toEqual([URL]);
			expect(page.total).toBe(1);
			expect(page.hasMore).toBe(false);
			expect(await store.countArticlesByUser({ userId: USER_A })).toBe(20_001);
		});

		it("restores a removed row once and honors later saves, purges and erasure", async () => {
			const store = initInMemoryArticleStore();
			expect(store.holdBulkArticle(USER_A, URL, new Date())).toBeUndefined();
			const { saved } = await store.saveArticle(makeArticleParams());
			expect(store.holdBulkArticle(USER_B, URL, new Date())).toBeUndefined();
			const first = store.holdBulkArticle(USER_A, URL, new Date());
			assert(first);
			expect(first()).toBe(true);
			expect(first()).toBe(false);
			expect((await store.findArticleById(saved.id, USER_A))?.savedAt).toEqual(saved.savedAt);
			const second = store.holdBulkArticle(USER_A, URL, new Date());
			await store.saveArticle(makeArticleParams());
			expect(second?.()).toBe(false);
			const third = store.holdBulkArticle(USER_A, URL, new Date());
			await store.setPurgedAt({ url: URL, at: new Date() });
			expect(third?.()).toBe(false);
			expect(store.holdBulkArticle(USER_A, URL, new Date())).toBeUndefined();
			await store.saveArticle(makeArticleParams());
			expect(third?.()).toBe(false);
			const fourth = store.holdBulkArticle(USER_A, URL, new Date());
			await store.deleteAllUserArticles(USER_A);
			expect(fourth?.()).toBe(false);
		});

		it("unpick and restore affect only the captured personal choice", async () => {
			const at = new Date("2026-11-26T10:00:00.000Z");
			const store = initInMemoryArticleStore({ now: () => at });
			const { saved } = await store.saveArticle(makeArticleParams());
			expect(store.holdBulkArticle(USER_A, URL, at, HAND_PICKED_SCOPE)).toBeUndefined();
			const request = { requestedAt: at.toISOString(), attemptId: SaveAttemptIdSchema.parse("00000000-0000-4000-8000-000000000001") };
			await store.changePersonalPick({ userId: USER_A, url: URL, picked: true, request });
			const restore = store.holdBulkArticle(USER_A, URL, at, HAND_PICKED_SCOPE);
			assert(restore);
			expect((await store.findArticleById(saved.id, USER_A))?.personalPickedAt).toBeUndefined();
			expect(restore()).toBe(true);
			expect(restore()).toBe(false);
			expect((await store.findArticleById(saved.id, USER_A))?.personalPickedAt).toEqual(at);
			const older = store.holdBulkArticle(USER_A, URL, at, HAND_PICKED_SCOPE);
			await store.changePersonalPick({ userId: USER_A, url: URL, picked: true, request: { ...request, observedDecision: await store.readPersonalDecision({ userId: USER_A, url: URL }), requestedAt: new Date(at.getTime() + 1000).toISOString() } });
			expect(older?.()).toBe(false);
		});

		it("marks every live unread holding of a selected save read once, keeping an earlier read time", async () => {
			const store = initInMemoryArticleStore();
			const at = new Date("2026-11-26T10:00:00.000Z");
			const earlier = new Date("2026-11-20T10:00:00.000Z");
			expect(store.markReadEverywhereForBulk({ userId: USER_A, url: URL, at, isSelected: () => true })).toBe(false);
			const { saved } = await store.saveArticle(makeArticleParams());
			for (const slug of [WORK, LATER]) {
				await store.createReadlistDefinition({ userId: USER_A, slug, label: slug, createdAt: earlier });
				await store.assignSavedArticleToReadlist({ userId: USER_A, readlist: slug, from: DEFAULT_READLIST_SLUG, url: URL, savedAt: earlier });
			}
			await store.setReadlistArticleStatus({ id: saved.id, userId: USER_A, readlist: LATER, status: "read" });
			const later = await store.findReadlistArticleById({ id: saved.id, userId: USER_A, readlist: LATER });
			const orphan = ReadlistSlugSchema.parse("orphan");
			await store.createReadlistDefinition({ userId: USER_A, slug: orphan, label: "Orphan", createdAt: earlier });
			await store.assignSavedArticleToReadlist({ userId: USER_A, readlist: orphan, from: DEFAULT_READLIST_SLUG, url: URL, savedAt: earlier });
			await store.deleteReadlistDefinition({ userId: USER_A, slug: orphan });
			expect(store.markReadEverywhereForBulk({ userId: USER_A, url: URL, at, isSelected: () => false })).toBe(false);
			expect(store.markReadEverywhereForBulk({ userId: USER_B, url: URL, at, isSelected: () => true })).toBe(false);
			expect(store.markReadEverywhereForBulk({ userId: USER_A, url: URL, at, isSelected: () => true })).toBe(true);
			expect(await store.findArticleById(saved.id, USER_A)).toMatchObject({ status: "read", readAt: at });
			expect(await store.findReadlistArticleById({ id: saved.id, userId: USER_A, readlist: WORK })).toMatchObject({ status: "read", readAt: at });
			expect(await store.findReadlistArticleById({ id: saved.id, userId: USER_A, readlist: LATER }))
				.toMatchObject({ status: "read", readAt: later?.readAt, statusRevision: later?.statusRevision });
			expect(await store.findReadlistArticleById({ id: saved.id, userId: USER_A, readlist: orphan })).toMatchObject({ status: "unread" });
			await store.setPurgedAt({ url: URL, at });
			expect(store.markReadEverywhereForBulk({ userId: USER_A, url: URL, at, isSelected: () => true })).toBe(false);
		});

		it("rejects delayed work after a deletion and allows a genuinely later save", async () => {
			const store = initInMemoryArticleStore();
			const stale = { ...request, requestedAt: "2001-01-01T00:00:00.000Z" };
			const { saved } = await store.saveArticle(makeArticleParams({ personalPick: stale }));
			await store.deleteArticle(saved.id, USER_A);
			await expect(store.saveArticleAsRequested({
				...makeArticleParams({ personalPick: stale }), requestedAt: new Date(stale.requestedAt),
			})).rejects.toBeInstanceOf(ArticlePurgedAfterRequest);
			expect(await store.findArticleById(saved.id, USER_A)).toBeNull();
			const later = { ...request, requestedAt: "2099-01-01T00:00:00.000Z" };
			await store.saveArticle(makeArticleParams({ personalPick: later }));
			expect(await store.changePersonalPick({ userId: USER_A, url: URL, picked: false, request: stale })).toBe("superseded");
			expect(await store.countArticlesByUser(query)).toBe(1);
		});

		it("orders membership decisions and preserves the read article in All", async () => {
			const store = initInMemoryArticleStore();
			const input = { userId: USER_A, url: URL, picked: true, request };
			expect(await store.changePersonalPick(input)).toBe("missing");
			const { saved } = await store.saveArticle(makeArticleParams({ provenance: { kind: "import" } }));
			expect(await store.countArticlesByUser(query)).toBe(0);
			const read = await store.updateArticleStatus(saved.id, USER_A, "read");
			expect(await store.changePersonalPick(input)).toBe("updated");
			expect(await store.countArticlesByUser({ ...query, status: "read" })).toBe(1);
			expect(await store.changePersonalPick({ ...input, userId: USER_B })).toBe("missing");
			const newer = { ...request, requestedAt: "2026-11-21T00:00:00.000Z" };
			expect(await store.changePersonalPick({ ...input, picked: false, request: newer })).toBe("updated");
			expect(await store.changePersonalPick(input)).toBe("superseded");
			expect(await store.countArticlesByUser({ ...query, status: "read" })).toBe(0);
			expect((await store.findArticleById(saved.id, USER_A))?.readAt).toEqual(read?.readAt);
		});

		it("orders an immediate Save again by the time it was requested, independently of its new list position", async () => {
			const store = initInMemoryArticleStore();
			const originalPosition = new Date("2001-01-01T00:00:00.000Z");
			const { saved } = await store.saveArticle(makeArticleParams({ savedAt: originalPosition }));
			const read = await store.updateArticleStatus(saved.id, USER_A, "read");
			assert(read?.readAt);
			const pick = { attemptId, requestedAt: new Date(read.readAt.getTime() - 1_000).toISOString() };
			const newPosition = new Date(read.readAt.getTime() + 2_000);

			const delayed = await store.saveArticle(makeArticleParams({ personalPick: pick, savedAt: newPosition }));
			expect(delayed.wroteUserArticle).toBe(false);
			expect(delayed.saved.readAt).toEqual(read.readAt);
			expect(delayed.saved.savedAt).toEqual(originalPosition);
			expect(delayed.saved.personalPickedAt?.getTime()).toBeGreaterThanOrEqual(read.readAt.getTime());

			const laterPick = { attemptId, requestedAt: new Date(read.readAt.getTime() + 1_000).toISOString() };
			const newer = await store.saveArticle(makeArticleParams({ personalPick: laterPick, savedAt: newPosition }));
			expect(newer.wroteUserArticle).toBe(true);
			expect(newer.saved.savedAt).toEqual(newPosition);
		});

		it("does not recreate a deleted save from an earlier bulk operation", async () => {
			const store = initInMemoryArticleStore();
			const requestedAt = new Date("2001-01-02T00:00:00Z");
			const { saved } = await store.saveArticle(makeArticleParams({ savedAt: new Date("2001-01-01T00:00:00Z") }));
			await store.deleteArticle(saved.id, USER_A);
			await expect(store.saveArticle(makeArticleParams({ requestedAt, bulkSave: true }))).rejects.toBeInstanceOf(ArticlePurgedAfterRequest);
			expect(await store.findArticleById(saved.id, USER_A)).toBeNull();
		});
	});

	describe("canonical aliases and the pinned content source", () => {
		const NOW = new Date("2026-07-15T10:00:00.000Z");

		it("claims an alias once and keeps the first claim afterwards", async () => {
			const store = initInMemoryArticleStore();

			await store.claimAlias({ aliasUrl: "https://wrapper.example/x", targetOriginalUrl: URL, now: NOW });
			expect(await store.findIdentityRow("https://wrapper.example/x")).toEqual({ kind: "alias", targetUrl: URL });
			await store.claimAlias({ aliasUrl: "https://wrapper.example/x", targetOriginalUrl: "https://other.example/y", now: NOW });
			expect(await store.findIdentityRow("https://wrapper.example/x")).toEqual({ kind: "alias", targetUrl: URL });
			expect(await store.resolveAlias("https://wrapper.example/x")).toBe(URL);
		});

		it("refuses to alias an identity a real article already occupies", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(makeArticleParams());

			await store.claimAlias({ aliasUrl: URL, targetOriginalUrl: "https://other.example/y", now: NOW });
			expect(await store.findIdentityRow(URL)).toEqual({ kind: "article", originalUrl: URL });
			expect(await store.resolveAlias(URL)).toBeUndefined();
		});

		it("tells an article row, an alias row and an absent identity apart", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(makeArticleParams());
			await store.claimAlias({ aliasUrl: "https://wrapper.example/x", targetOriginalUrl: URL, now: NOW });

			expect(await store.findIdentityRow(URL)).toEqual({ kind: "article", originalUrl: URL });
			expect(await store.findIdentityRow("https://wrapper.example/x")).toEqual({
				kind: "alias",
				targetUrl: URL,
			});
			expect(await store.findIdentityRow("https://nowhere.example/z")).toEqual({ kind: "absent" });
		});

		it("re-crawls an adopted article from its destination and records an archive capture beside it", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(makeArticleParams());

			expect(await store.findAdoptedFetchUrl(URL)).toBeUndefined();
			await store.setDisplayUrl({ url: URL, displayUrl: "https://example.com/article-final" });
			await store.pinContentSource({ articleUrl: URL, contentSourceUrl: "https://archive.example/snapshot", sourceOriginalUrl: "https://example.com/article-final" });
			expect(await store.findAdoptedFetchUrl(URL)).toBe("https://example.com/article-final");
			expect(await store.findContentSourceUrl(URL)).toBe("https://archive.example/snapshot");
		});

		it("rejects a pin for an unknown article and finds no fetch url", async () => {
			const store = initInMemoryArticleStore();

			await expect(store.pinContentSource({ articleUrl: URL, contentSourceUrl: "https://archive.example/snapshot", sourceOriginalUrl: URL })).rejects.toThrow("Content source identity changed");

			expect(await store.findAdoptedFetchUrl(URL)).toBeUndefined();
			expect(await store.findContentSourceUrl(URL)).toBeUndefined();
		});
	});

	it("upgrades a compatible legacy alias with its verified source binding", async () => {
		const store = initInMemoryArticleStore();
		const params = { aliasUrl: "https://archive.ph/abc", targetOriginalUrl: URL, now: new Date() };
		await store.claimAlias(params);
		const sourceBinding = { contentSourceUrl: params.aliasUrl, sourceOriginalUrl: URL };
		await store.claimAlias({ ...params, sourceBinding });
		expect(await store.findIdentityRow(params.aliasUrl)).toEqual({ kind: "alias", targetUrl: URL, sourceBinding });
		await store.claimAlias({ ...params, targetOriginalUrl: "https://another.example/page", sourceBinding });
		expect(await store.findIdentityRow(params.aliasUrl)).toEqual({ kind: "alias", targetUrl: URL, sourceBinding });
	});
	it("pins a re-saved purged article under the string the re-save stored", async () => {
		const store = initInMemoryArticleStore();
		const resaved = "https://example.com/article";
		await store.saveArticle(makeArticleParams({ url: "http://example.com/article" }));
		await store.setPurgedAt({ url: resaved, at: new Date("2026-07-16T10:00:00.000Z") });
		const purged = await store.findIdentityRow(resaved);
		assert.equal(purged.kind, "article");
		const sourceOriginalUrl = purged.originalUrl ?? resaved;
		await store.saveArticle(makeArticleParams({ url: resaved }));
		await store.pinContentSource({ articleUrl: resaved, contentSourceUrl: "https://archive.ph/abc", sourceOriginalUrl });
		expect(await store.findIdentityRow(resaved)).toEqual({ kind: "article", originalUrl: resaved, sourceBinding: { contentSourceUrl: "https://archive.ph/abc", sourceOriginalUrl: resaved } });
	});
	it("keeps an adopted article's destination as its identity through purge and revive", async () => {
		const store = initInMemoryArticleStore();
		const displayUrl = "https://victim.example/a";
		await store.saveArticle(makeArticleParams());
		await store.setDisplayUrl({ url: URL, displayUrl });
		await store.setPurgedAt({ url: URL, at: new Date("2026-07-16T10:00:00.000Z") });
		expect(await store.findIdentityRow(URL)).toEqual({ kind: "article", originalUrl: displayUrl });
		await store.saveArticleGlobally({ url: URL, metadata: makeArticleParams().metadata, estimatedReadTime: makeArticleParams().estimatedReadTime, savedAt: new Date("2026-07-17T10:00:00.000Z") });
		expect(await store.findIdentityRow(URL)).toEqual({ kind: "article", originalUrl: displayUrl });
	});
	it("reads the effective original and paired source proof from a pinned article", async () => {
		const store = initInMemoryArticleStore();
		await store.saveArticle(makeArticleParams());
		await store.pinContentSource({ articleUrl: URL, contentSourceUrl: "https://archive.ph/abc", sourceOriginalUrl: URL });
		expect(await store.findIdentityRow(URL)).toEqual({ kind: "article", originalUrl: URL, sourceBinding: { contentSourceUrl: "https://archive.ph/abc", sourceOriginalUrl: URL } });
		await expect(store.pinContentSource({ articleUrl: URL, contentSourceUrl: "https://archive.ph/other", sourceOriginalUrl: "https://other.example/page" })).rejects.toThrow("Content source identity changed");
	});

	describe("saveArticle + findArticleById", () => {
		it("should save and retrieve an article", async () => {
			const store = initInMemoryArticleStore();
			const { saved } = await store.saveArticle(makeArticleParams());

			const found = await store.findArticleById(saved.id, USER_A);

			expect(found?.url).toBe("https://example.com/article");
			expect(found?.status).toBe("unread");
		});

		it("serves the legacy body of an article saved without content", async () => {
			const store = initInMemoryArticleStore();
			const { saved } = await store.saveArticle(makeArticleParams());

			expect((await store.findArticleById(saved.id, USER_A))?.servedBody).toEqual({ kind: "legacy" });
		});

		it("serves a committed body named after the content that was written", async () => {
			const store = initInMemoryArticleStore();
			const { saved } = await store.saveArticle(makeArticleParams());

			await store.writeContent({ url: URL, content: "<p>First body</p>" });
			const first = (await store.findArticleById(saved.id, USER_A))?.servedBody;
			await store.writeContent({ url: URL, content: "<p>Second body</p>" });
			const second = (await store.findArticleById(saved.id, USER_A))?.servedBody;

			assert.equal(first?.kind, "committed");
			assert.equal(second?.kind, "committed");
			assert.notDeepEqual(first, second);
		});

		it("withholds the body of a purged article", async () => {
			const store = initInMemoryArticleStore();
			const { saved } = await store.saveArticle(makeArticleParams());
			await store.writeContent({ url: URL, content: "<p>Body</p>" });

			await store.setPurgedAt({ url: URL, at: new Date("2026-07-16T10:00:00.000Z") });

			expect((await store.findArticleById(saved.id, USER_A))?.servedBody).toEqual({ kind: "withheld" });
		});

		it("should return null when user has no relationship to the article", async () => {
			const store = initInMemoryArticleStore();
			const { saved } = await store.saveArticle(makeArticleParams({ userId: USER_A }));

			const found = await store.findArticleById(saved.id, USER_B);

			expect(found).toBeNull();
		});
	});

	describe("findArticleByUrl", () => {
		it("should return null for unknown URL", async () => {
			const store = initInMemoryArticleStore();

			const found = await store.findArticleByUrl("https://unknown.com/page");

			expect(found).toBeNull();
		});

		it("should return article data for known URL", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(makeArticleParams());

			const found = await store.findArticleByUrl("https://example.com/article");

			expect(found?.url).toBe("https://example.com/article");
			expect(found?.metadata.title).toBe("Test Article");
		});

		it("should return the global savedAt so downstream consumers can compute time-based policies", async () => {
			const store = initInMemoryArticleStore();
			const savedAt = new Date("2026-04-01T12:00:00.000Z");
			await store.saveArticleGlobally({
				url: "https://example.com/article",
				metadata: { title: "T", siteName: "example.com", excerpt: "", wordCount: 0 },
				estimatedReadTime: 0 as Minutes,
				savedAt,
			});

			const found = await store.findArticleByUrl("https://example.com/article");

			expect(found?.savedAt).toEqual(savedAt);
		});

		describe("for a private upload", () => {
			const privateUrl = "https://uploads.readplace.invalid/0123456789abcdef0123456789abcdef";

			async function seedPrivateUpload() {
				const store = initInMemoryArticleStore();
				await store.saveArticleGlobally({
					url: privateUrl,
					metadata: { title: "My private book", siteName: "Private press", excerpt: "", wordCount: 3 },
					estimatedReadTime: 1 as Minutes,
					savedAt: new Date("2026-09-01T00:00:00.000Z"),
				});
				await store.recordItemOwner({ url: privateUrl, ownerUserId: USER_A });
				return store;
			}

			it("shows the owner the upload's own title", async () => {
				const store = await seedPrivateUpload();

				const found = await store.findArticleByUrl(privateUrl, viewerFor(USER_A));

				expect(found?.metadata.title).toBe("My private book");
			});

			it("shows the private stub to another reader and to a read for no particular reader", async () => {
				const store = await seedPrivateUpload();

				const forOther = await store.findArticleByUrl(privateUrl, viewerFor(USER_B));
				const forNobody = await store.findArticleByUrl(privateUrl);

				expect([forOther?.metadata.title, forNobody?.metadata.title]).toEqual(["Private upload", "Private upload"]);
			});
		});
	});

	describe("saveArticleGlobally savedAt semantics", () => {
		it("reports created=true on the first insert and created=false on subsequent calls", async () => {
			const store = initInMemoryArticleStore();
			const url = "https://example.com/article";
			const baseMetadata = { title: "T", siteName: "example.com", excerpt: "", wordCount: 0 };

			const first = await store.saveArticleGlobally({
				url,
				metadata: baseMetadata,
				estimatedReadTime: 0 as Minutes,
				savedAt: new Date("2026-04-01T12:00:00.000Z"),
			});
			const second = await store.saveArticleGlobally({
				url,
				metadata: baseMetadata,
				estimatedReadTime: 0 as Minutes,
				savedAt: new Date("2026-04-02T12:00:00.000Z"),
			});

			expect(first).toEqual({ created: true });
			expect(second).toEqual({ created: false });
		});

		it("revives a tombstoned row on re-save: reports created=true and clears purgedAt so the tombstone gate reopens", async () => {
			const store = initInMemoryArticleStore();
			const url = "https://example.com/article";
			const metadata = { title: "T", siteName: "example.com", excerpt: "", wordCount: 0 };
			await store.saveArticleGlobally({ url, metadata, estimatedReadTime: 0 as Minutes, savedAt: new Date("2026-04-01T12:00:00.000Z") });
			await store.setPurgedAt({ url, at: new Date("2026-07-16T10:00:00.000Z") });

			const revived = await store.saveArticleGlobally({
				url,
				metadata,
				estimatedReadTime: 0 as Minutes,
				savedAt: new Date("2026-07-20T12:00:00.000Z"),
			});

			expect(revived).toEqual({ created: true });
			expect((await store.findArticleByUrl(url))?.purgedAt).toBeUndefined();
		});

		it("does not clobber real parsed metadata when a stub re-save lands on an existing row", async () => {
			const store = initInMemoryArticleStore();
			const url = "https://example.com/article";
			const realMetadata = {
				title: "Real Parsed Title",
				siteName: "example.com",
				excerpt: "Real parsed excerpt.",
				wordCount: 500,
			};
			const firstSavedAt = new Date("2026-04-01T12:00:00.000Z");

			await store.saveArticleGlobally({
				url,
				metadata: realMetadata,
				estimatedReadTime: 3 as Minutes,
				savedAt: firstSavedAt,
			});

			await store.saveArticle(makeArticleParams({
				url,
				metadata: { title: "example.com", siteName: "example.com", excerpt: "", wordCount: 0 },
				estimatedReadTime: 0 as Minutes,
			}));

			const found = await store.findArticleByUrl(url);
			expect(found?.metadata).toEqual(realMetadata);
			expect(found?.estimatedReadTime).toBe(3);
			expect(found?.savedAt.getTime()).toBeGreaterThan(firstSavedAt.getTime());
		});

		it("bumps the global savedAt when the same user re-saves the article", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(makeArticleParams());
			const firstFound = await store.findArticleByUrl(
				"https://example.com/article",
			);
			assert(firstFound, "article must exist after first save");
			await new Promise((resolve) => setTimeout(resolve, 10));

			await store.saveArticle(makeArticleParams());
			const secondFound = await store.findArticleByUrl(
				"https://example.com/article",
			);
			assert(secondFound, "article must still exist after re-save");

			expect(secondFound.savedAt.getTime()).toBeGreaterThan(
				firstFound.savedAt.getTime(),
			);
		});

		it("moves the user row to the newer savedAt when a later save lands", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(makeArticleParams({ savedAt: new Date("2026-08-01T10:00:00.000Z") }));

			const { saved } = await store.saveArticle(makeArticleParams({ savedAt: new Date("2026-08-01T10:00:01.000Z") }));

			expect(saved.savedAt).toEqual(new Date("2026-08-01T10:00:01.000Z"));
		});

		it("keeps the user row's newer savedAt when a slower, older-stamped save lands after it", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(makeArticleParams({ savedAt: new Date("2026-08-01T10:00:01.000Z") }));

			const { saved, createdUserArticle, wroteUserArticle } = await store.saveArticle(
				makeArticleParams({ savedAt: new Date("2026-08-01T10:00:00.000Z") }),
			);

			expect(saved.savedAt).toEqual(new Date("2026-08-01T10:00:01.000Z"));
			expect(createdUserArticle).toBe(false);
			expect(wroteUserArticle).toBe(false);
		});

		it("rejects a same-instant re-save exactly as the store's strict savedAt < :savedAt condition does", async () => {
			const store = initInMemoryArticleStore();
			const instant = new Date("2026-08-01T10:00:00.000Z");
			await store.saveArticle(makeArticleParams({ savedAt: instant, provenance: { kind: "web" } }));

			const { saved, wroteUserArticle } = await store.saveArticle(
				makeArticleParams({ savedAt: instant, provenance: { kind: "import" } }),
			);

			expect(wroteUserArticle).toBe(false);
			expect(saved.savedAt).toEqual(instant);
			expect(saved.provenance).toEqual({ kind: "web" });
		});

		it("saveArticleKeepingPosition leaves an existing row's savedAt, status, and provenance untouched", async () => {
			const store = initInMemoryArticleStore();
			const urlSaveInstant = new Date("2026-08-01T10:00:00.000Z");
			const { saved: first } = await store.saveArticle(makeArticleParams({ savedAt: urlSaveInstant }));
			await store.updateArticleStatus(first.id, USER_A, "read");

			const { saved, createdUserArticle, wroteUserArticle } = await store.saveArticleKeepingPosition(
				makeArticleParams({ savedAt: new Date("2026-08-01T11:00:00.000Z"), provenance: { kind: "import" } }),
			);

			expect(createdUserArticle).toBe(false);
			expect(wroteUserArticle).toBe(false);
			expect(saved.savedAt).toEqual(urlSaveInstant);
			expect(saved.status).toBe("read");
			expect(saved.provenance).toEqual({ kind: "web" });
		});

		it("saveArticleKeepingPosition creates the row when the link was never saved, exactly like a first save", async () => {
			const store = initInMemoryArticleStore();
			const instant = new Date("2026-08-01T10:00:00.000Z");

			const { saved, createdUserArticle, wroteUserArticle } = await store.saveArticleKeepingPosition(
				makeArticleParams({ savedAt: instant }),
			);

			expect(createdUserArticle).toBe(true);
			expect(wroteUserArticle).toBe(true);
			expect(saved.savedAt).toEqual(instant);
			expect(saved.status).toBe("unread");
		});

		it("allocateSavedAt hands out strictly increasing instants per user, even within one millisecond", async () => {
			const store = initInMemoryArticleStore();

			const first = await store.allocateSavedAt({ userId: USER_A });
			const second = await store.allocateSavedAt({ userId: USER_A });
			const third = await store.allocateSavedAt({ userId: USER_A });

			expect(second.getTime()).toBeGreaterThan(first.getTime());
			expect(third.getTime()).toBeGreaterThan(second.getTime());
		});

		it("allocateSavedAt returns to tracking wall clock once it moves past the cursor", async () => {
			const store = initInMemoryArticleStore();
			const first = await store.allocateSavedAt({ userId: USER_A });
			await new Promise((resolve) => setTimeout(resolve, 10));

			const second = await store.allocateSavedAt({ userId: USER_A });

			expect(second.getTime()).toBeGreaterThan(first.getTime() + 1);
		});

		it("allocateSavedAt restarts from wall clock after account deletion clears the cursor", async () => {
			const store = initInMemoryArticleStore();
			let cursorPushedAheadOfClock = new Date(0);
			for (let i = 0; i < 50; i += 1) {
				cursorPushedAheadOfClock = await store.allocateSavedAt({ userId: USER_A });
			}

			await store.deleteAllUserArticles(USER_A);
			const after = await store.allocateSavedAt({ userId: USER_A });

			expect(after.getTime()).toBeLessThan(cursorPushedAheadOfClock.getTime());
		});

		it("allocateSavedAtSequence hands out ascending contiguous instants, each strictly newer than every prior allocation", async () => {
			const store = initInMemoryArticleStore();
			const before = await store.allocateSavedAt({ userId: USER_A });

			const sequence = await store.allocateSavedAtSequence({ userId: USER_A, count: 3 });

			expect(sequence).toHaveLength(3);
			expect(sequence[0].getTime()).toBeGreaterThan(before.getTime());
			expect(sequence[1].getTime()).toBe(sequence[0].getTime() + 1);
			expect(sequence[2].getTime()).toBe(sequence[1].getTime() + 1);
		});

		it("allocateSavedAtSequence advances the cursor past its own span, so the next single save lands strictly after the batch", async () => {
			const store = initInMemoryArticleStore();

			const sequence = await store.allocateSavedAtSequence({ userId: USER_A, count: 4 });
			const next = await store.allocateSavedAt({ userId: USER_A });

			expect(next.getTime()).toBeGreaterThan(sequence[3].getTime());
		});

		it("findSavedUrls answers with the subset the user already has, so a batch can tell a re-save from a first save", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(
				makeArticleParams({ url: "https://example.com/already-saved" }),
			);

			const saved = await store.findSavedUrls({
				userId: USER_A,
				urls: ["https://example.com/already-saved", "https://example.com/never-saved"],
			});

			expect(saved).toEqual(["https://example.com/already-saved"]);
		});

		it("findSavedUrls scopes the answer to the asking user, so another reader's save never counts as this one's", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(
				makeArticleParams({ userId: USER_B, url: "https://example.com/other-users-save" }),
			);

			const saved = await store.findSavedUrls({
				userId: USER_A,
				urls: ["https://example.com/other-users-save"],
			});

			expect(saved).toEqual([]);
		});
	});

	describe("saves as requested", () => {
		const REQUESTED_AT = new Date("2026-03-01T10:00:00.000Z");
		const BEFORE = new Date("2026-03-01T09:00:00.000Z");
		const AFTER = new Date("2026-03-01T11:00:00.000Z");

		it("writes a user row for an absent article", async () => {
			const store = initInMemoryArticleStore();

			const result = await store.saveArticleAsRequested({ ...makeArticleParams({ savedAt: REQUESTED_AT }), requestedAt: REQUESTED_AT });

			expect(result.wroteUserArticle).toBe(true);
			expect((await store.findArticleById(ReaderArticleHashId.from(URL), USER_A))?.savedAt).toEqual(REQUESTED_AT);
		});

		it("refuses an article purged at or after the request", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(makeArticleParams({ userId: USER_B, savedAt: BEFORE }));
			await store.setPurgedAt({ url: URL, at: REQUESTED_AT });

			await expect(
				store.saveArticleAsRequested({ ...makeArticleParams({ savedAt: REQUESTED_AT }), requestedAt: REQUESTED_AT }),
			).rejects.toBeInstanceOf(ArticlePurgedAfterRequest);
			expect((await store.findArticleByUrl(URL))?.purgedAt).toEqual(REQUESTED_AT);
			expect(await store.findArticleById(ReaderArticleHashId.from(URL), USER_A)).toBeNull();
		});

		it("revives an article purged before the request", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(makeArticleParams({ userId: USER_B, savedAt: BEFORE }));
			await store.setPurgedAt({ url: URL, at: BEFORE });

			await store.saveArticleAsRequested({ ...makeArticleParams({ savedAt: REQUESTED_AT }), requestedAt: REQUESTED_AT });

			expect((await store.findArticleByUrl(URL))?.purgedAt).toBeUndefined();
		});

		it("bumps a live article and keeps a later save's position", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(makeArticleParams({ savedAt: AFTER }));

			const result = await store.saveArticleAsRequested({ ...makeArticleParams({ savedAt: REQUESTED_AT }), requestedAt: REQUESTED_AT });

			expect(result.wroteUserArticle).toBe(false);
			expect(result.saved.savedAt).toEqual(AFTER);
		});

		it("keeps a row read after the request read", async () => {
			const store = initInMemoryArticleStore();
			const { saved } = await store.saveArticle(makeArticleParams({ savedAt: BEFORE }));
			await store.updateArticleStatus(saved.id, USER_A, "read");
			const readAfter = new Date(Date.now() - 1000);

			const result = await store.saveArticleAsRequested({ ...makeArticleParams({ savedAt: readAfter }), requestedAt: readAfter });

			expect(result.wroteUserArticle).toBe(false);
			expect(result.saved.status).toBe("read");
			expect(result.saved.savedAt).toEqual(BEFORE);
		});

		it("writes the readlist partition and leaves All alone", async () => {
			const store = await openReadlistsIn(initInMemoryArticleStore());

			const result = await store.saveReadlistArticleAsRequested({
				...makeArticleParams({ savedAt: REQUESTED_AT }),
				readlist: WORK,
				requestedAt: REQUESTED_AT,
			});
			assert(result.outcome === "saved");
			const { saved } = result;

			expect((await store.findReadlistArticleById({ id: saved.id, userId: USER_A, readlist: WORK }))?.savedAt).toEqual(REQUESTED_AT);
			expect(await store.findArticleById(ReaderArticleHashId.from(URL), USER_A)).toBeNull();
		});
	});

	describe("findArticleUrlById", () => {
		it("should return null for an unknown hash", async () => {
			const store = initInMemoryArticleStore();
			const unknown = ReaderArticleHashId.from("https://nobody-saved.com/this");

			const url = await store.findArticleUrlById(unknown);

			expect(url).toBeNull();
		});

		it("should return the original URL even when no user owns the article", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticleGlobally({
				url: "https://example.com/global-only",
				metadata: {
					title: "Global Only",
					siteName: "example.com",
					excerpt: "",
					wordCount: 0,
				},
				estimatedReadTime: 0 as Minutes,
				savedAt: new Date(),
			});
			const id = ReaderArticleHashId.from("https://example.com/global-only");

			const url = await store.findArticleUrlById(id);

			expect(url).toBe("https://example.com/global-only");
		});
	});

	describe("article deduplication", () => {
		it("should reuse the same global article when two users save the same URL", async () => {
			const store = initInMemoryArticleStore();
			const { saved: savedA } = await store.saveArticle(makeArticleParams({ userId: USER_A }));
			const { saved: savedB } = await store.saveArticle(makeArticleParams({ userId: USER_B }));

			expect(savedA.id.value).toBe(savedB.id.value);
		});

		it("should produce the same routeId regardless of scheme or fragment", async () => {
			const store = initInMemoryArticleStore();
			const { saved: https } = await store.saveArticle(
				makeArticleParams({ url: "https://example.com/article" }),
			);
			const { saved: http } = await store.saveArticle(
				makeArticleParams({ userId: USER_B, url: "http://example.com/article" }),
			);
			const { saved: withFragment } = await store.saveArticle(
				makeArticleParams({ url: "https://example.com/article#heading" }),
			);

			expect(https.id.value).toBe(http.id.value);
			expect(https.id.value).toBe(withFragment.id.value);
		});

		it("should create separate user-article relationships for each user", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(makeArticleParams({ userId: USER_A }));
			await store.saveArticle(makeArticleParams({ userId: USER_B }));

			const resultA = await store.findArticlesByUser({ userId: USER_A });
			const resultB = await store.findArticlesByUser({ userId: USER_B });

			expect(resultA.articles.length).toBe(1);
			expect(resultB.articles.length).toBe(1);
		});

		it("should not create a duplicate user-article when the same user saves the same URL twice", async () => {
			const store = initInMemoryArticleStore();
			const first = await store.saveArticle(makeArticleParams({ userId: USER_A }));
			const second = await store.saveArticle(makeArticleParams({ userId: USER_A }));

			const result = await store.findArticlesByUser({
				userId: USER_A,
				includeTotal: true,
			});

			expect(result.articles.length).toBe(1);
			expect(result.total).toBe(1);
			expect(first.createdUserArticle).toBe(true);
			expect(second.createdUserArticle).toBe(false);
		});

		it("should report a readlist entry as created for each user saving an already-known URL", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(makeArticleParams({ userId: USER_A }));
			const other = await store.saveArticle(makeArticleParams({ userId: USER_B }));

			expect(other.createdUserArticle).toBe(true);
		});

		it("should bump savedAt to top on re-save so the article moves to the head of the readlist", async () => {
			const store = initInMemoryArticleStore();
			const { saved: first } = await store.saveArticle(
				makeArticleParams({ url: "https://example.com/first" }),
			);
			await new Promise((resolve) => setTimeout(resolve, 10));
			await store.saveArticle(
				makeArticleParams({ url: "https://example.com/second" }),
			);
			await new Promise((resolve) => setTimeout(resolve, 10));
			await store.saveArticle(
				makeArticleParams({ url: "https://example.com/first" }),
			);

			const result = await store.findArticlesByUser({ userId: USER_A });

			expect(result.articles[0].id.value).toBe(first.id.value);
		});

		it("should preserve status and readAt on re-save", async () => {
			const store = initInMemoryArticleStore();
			const { saved } = await store.saveArticle(makeArticleParams());
			await store.updateArticleStatus(saved.id, USER_A, "read");

			await store.saveArticle(makeArticleParams());
			const found = await store.findArticleById(saved.id, USER_A);

			expect(found?.status).toBe("read");
			expect(found?.readAt).toBeInstanceOf(Date);
		});
	});

	describe("findArticlesByUser", () => {
		it("should return only articles belonging to the user", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(makeArticleParams({ userId: USER_A }));
			await store.saveArticle(
				makeArticleParams({ userId: USER_B, url: "https://other.com/page" }),
			);

			const result = await store.findArticlesByUser({
				userId: USER_A,
				includeTotal: true,
			});

			expect(result.articles.length).toBe(1);
			expect(result.total).toBe(1);
		});

		it("should filter by status", async () => {
			const store = initInMemoryArticleStore();
			const { saved: a1 } = await store.saveArticle(
				makeArticleParams({ url: "https://example.com/1" }),
			);
			await store.saveArticle(
				makeArticleParams({ url: "https://example.com/2" }),
			);
			await store.updateArticleStatus(a1.id, USER_A, "read");

			const result = await store.findArticlesByUser({
				userId: USER_A,
				status: "read",
			});

			expect(result.articles.length).toBe(1);
			expect(result.articles[0].id.value).toBe(a1.id.value);
		});

		it("should sort by savedAt descending by default", async () => {
			const store = initInMemoryArticleStore();
			const { saved: a1 } = await store.saveArticle(
				makeArticleParams({ url: "https://example.com/first" }),
			);
			await new Promise((resolve) => setTimeout(resolve, 10));
			const { saved: a2 } = await store.saveArticle(
				makeArticleParams({ url: "https://example.com/second" }),
			);

			const result = await store.findArticlesByUser({ userId: USER_A });

			expect(result.articles[0].id.value).toBe(a2.id.value);
			expect(result.articles[1].id.value).toBe(a1.id.value);
		});

		it("should sort ascending when specified", async () => {
			const store = initInMemoryArticleStore();
			const { saved: a1 } = await store.saveArticle(
				makeArticleParams({ url: "https://example.com/first" }),
			);
			await new Promise((resolve) => setTimeout(resolve, 10));
			const { saved: a2 } = await store.saveArticle(
				makeArticleParams({ url: "https://example.com/second" }),
			);

			const result = await store.findArticlesByUser({
				userId: USER_A,
				order: "asc",
			});

			expect(result.articles[0].id.value).toBe(a1.id.value);
			expect(result.articles[1].id.value).toBe(a2.id.value);
		});

		it("should sort by readAt descending when sort=readAt", async () => {
			const store = initInMemoryArticleStore();
			const { saved: a1 } = await store.saveArticle(
				makeArticleParams({ url: "https://example.com/first" }),
			);
			await new Promise((resolve) => setTimeout(resolve, 10));
			const { saved: a2 } = await store.saveArticle(
				makeArticleParams({ url: "https://example.com/second" }),
			);
			await new Promise((resolve) => setTimeout(resolve, 10));
			const { saved: a3 } = await store.saveArticle(
				makeArticleParams({ url: "https://example.com/third" }),
			);

			await store.updateArticleStatus(a2.id, USER_A, "read");
			await new Promise((resolve) => setTimeout(resolve, 10));
			await store.updateArticleStatus(a1.id, USER_A, "read");
			await new Promise((resolve) => setTimeout(resolve, 10));
			await store.updateArticleStatus(a3.id, USER_A, "read");

			const result = await store.findArticlesByUser({
				userId: USER_A,
				status: "read",
				sort: "readAt",
			});

			expect(result.articles.map((a) => a.id.value)).toEqual([
				a3.id.value,
				a1.id.value,
				a2.id.value,
			]);
		});

		it("should sort by readAt ascending when sort=readAt and order=asc", async () => {
			const store = initInMemoryArticleStore();
			const { saved: a1 } = await store.saveArticle(
				makeArticleParams({ url: "https://example.com/first" }),
			);
			const { saved: a2 } = await store.saveArticle(
				makeArticleParams({ url: "https://example.com/second" }),
			);
			const { saved: a3 } = await store.saveArticle(
				makeArticleParams({ url: "https://example.com/third" }),
			);

			await store.updateArticleStatus(a2.id, USER_A, "read");
			await new Promise((resolve) => setTimeout(resolve, 10));
			await store.updateArticleStatus(a1.id, USER_A, "read");
			await new Promise((resolve) => setTimeout(resolve, 10));
			await store.updateArticleStatus(a3.id, USER_A, "read");

			const result = await store.findArticlesByUser({
				userId: USER_A,
				status: "read",
				sort: "readAt",
				order: "asc",
			});

			expect(result.articles.map((a) => a.id.value)).toEqual([
				a2.id.value,
				a1.id.value,
				a3.id.value,
			]);
		});

		it("should paginate results", async () => {
			const store = initInMemoryArticleStore();
			for (let i = 0; i < 5; i++) {
				await store.saveArticle(
					makeArticleParams({ url: `https://example.com/${i}` }),
				);
			}

			const page1 = await store.findArticlesByUser({
				userId: USER_A,
				page: 1,
				pageSize: 2,
				includeTotal: true,
			});
			const page2 = await store.findArticlesByUser({
				userId: USER_A,
				page: 2,
				pageSize: 2,
			});

			expect(page1.articles.length).toBe(2);
			expect(page2.articles.length).toBe(2);
			expect(page1.total).toBe(5);
		});

		it("should omit total unless the query asks for it", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(
				makeArticleParams({ url: "https://example.com/1" }),
			);
			await store.saveArticle(
				makeArticleParams({ url: "https://example.com/2" }),
			);

			const withoutTotal = await store.findArticlesByUser({ userId: USER_A });
			const withTotal = await store.findArticlesByUser({
				userId: USER_A,
				includeTotal: true,
			});

			expect(withoutTotal.total).toBeUndefined();
			expect(withTotal.total).toBe(2);
		});

		it("should report the whole matching set as the total, uncapped", async () => {
			const store = initInMemoryArticleStore();
			for (let i = 0; i < 5; i++) {
				await store.saveArticle(
					makeArticleParams({ url: `https://example.com/${i}` }),
				);
			}

			const result = await store.findArticlesByUser({
				userId: USER_A,
				pageSize: 2,
				includeTotal: true,
			});

			expect(result.total).toBe(5);
			expect(result.articles.length).toBe(2);
		});

		it("should report hasMore until the last page", async () => {
			const store = initInMemoryArticleStore();
			for (let i = 0; i < 3; i++) {
				await store.saveArticle(
					makeArticleParams({ url: `https://example.com/${i}` }),
				);
			}

			const page1 = await store.findArticlesByUser({
				userId: USER_A,
				page: 1,
				pageSize: 2,
			});
			const page2 = await store.findArticlesByUser({
				userId: USER_A,
				page: 2,
				pageSize: 2,
			});

			expect(page1.hasMore).toBe(true);
			expect(page2.hasMore).toBe(false);
		});
	});

	describe("countArticlesByUser", () => {
		it("counts all of a user's articles when no status filter is given", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(makeArticleParams({ url: "https://example.com/1" }));
			await store.saveArticle(makeArticleParams({ url: "https://example.com/2" }));

			expect(await store.countArticlesByUser({ userId: USER_A })).toBe(2);
		});

		it("counts only articles matching the status filter", async () => {
			const store = initInMemoryArticleStore();
			const { saved: a1 } = await store.saveArticle(
				makeArticleParams({ url: "https://example.com/1" }),
			);
			await store.saveArticle(makeArticleParams({ url: "https://example.com/2" }));
			await store.updateArticleStatus(a1.id, USER_A, "read");

			expect(await store.countArticlesByUser({ userId: USER_A, status: "unread" })).toBe(1);
			expect(await store.countArticlesByUser({ userId: USER_A, status: "read" })).toBe(1);
		});

		it("counts only the requesting user's articles", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(makeArticleParams({ userId: USER_A }));
			await store.saveArticle(
				makeArticleParams({ userId: USER_B, url: "https://other.com/page" }),
			);

			expect(await store.countArticlesByUser({ userId: USER_A })).toBe(1);
		});

		it("stops counting at countLimit", async () => {
			const store = initInMemoryArticleStore();
			for (let i = 0; i < 5; i++) {
				await store.saveArticle(
					makeArticleParams({ url: `https://example.com/${i}` }),
				);
			}

			expect(await store.countArticlesByUser({ userId: USER_A, countLimit: 3 })).toBe(3);
		});

		it("reports the exact count when it sits under countLimit", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(makeArticleParams({ url: "https://example.com/1" }));
			await store.saveArticle(makeArticleParams({ url: "https://example.com/2" }));

			expect(await store.countArticlesByUser({ userId: USER_A, countLimit: 5 })).toBe(2);
		});
	});

	describe("deleteArticle", () => {
		it("should remove user's relationship to the article", async () => {
			const store = initInMemoryArticleStore();
			const { saved } = await store.saveArticle(makeArticleParams());

			const deleted = await store.deleteArticle(saved.id, USER_A);

			expect(deleted).toBe(true);
			expect(await store.findArticleById(saved.id, USER_A)).toBeNull();
		});

		it("should not affect another user's relationship to the same article", async () => {
			const store = initInMemoryArticleStore();
			const { saved } = await store.saveArticle(makeArticleParams({ userId: USER_A }));
			await store.saveArticle(makeArticleParams({ userId: USER_B }));

			await store.deleteArticle(saved.id, USER_A);

			const foundByB = await store.findArticleById(saved.id, USER_B);
			expect(foundByB?.url).toBe("https://example.com/article");
		});

		it("should not delete another user's article", async () => {
			const store = initInMemoryArticleStore();
			const { saved } = await store.saveArticle(makeArticleParams({ userId: USER_A }));

			const deleted = await store.deleteArticle(saved.id, USER_B);

			expect(deleted).toBe(false);
		});

		it("should return false when deleting a non-existent article", async () => {
			const store = initInMemoryArticleStore();
			const fakeId = ReaderArticleHashId.fromHash("0".repeat(32));

			const deleted = await store.deleteArticle(fakeId, USER_A);

			expect(deleted).toBe(false);
		});
	});

	describe("deleteAllUserArticles", () => {
		it("removes every row for the user while leaving the global article and other users' rows intact", async () => {
			const store = initInMemoryArticleStore();
			const { saved: a1 } = await store.saveArticle(makeArticleParams({ userId: USER_A, url: "https://example.com/1" }));
			await store.saveArticle(makeArticleParams({ userId: USER_A, url: "https://example.com/2" }));
			const { saved: shared } = await store.saveArticle(makeArticleParams({ userId: USER_A }));
			await store.saveArticle(makeArticleParams({ userId: USER_B }));

			await store.deleteAllUserArticles(USER_A);

			expect(await store.countArticlesByUser({ userId: USER_A })).toBe(0);
			expect(await store.findArticleById(a1.id, USER_A)).toBeNull();
			// Another user's relationship to the shared article survives.
			expect((await store.findArticleById(shared.id, USER_B))?.url).toBe("https://example.com/article");
			// The global article cache is untouched (still resolvable by URL).
			expect((await store.findArticleByUrl("https://example.com/1"))?.url).toBe("https://example.com/1");
		});

		it("is a no-op when the user has no saved articles", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(makeArticleParams({ userId: USER_B }));

			await store.deleteAllUserArticles(USER_A);

			expect(await store.countArticlesByUser({ userId: USER_B })).toBe(1);
		});
	});

	describe("listUserArticleUrls", () => {
		it("returns the user's original URLs and excludes other users' saves", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(makeArticleParams({ userId: USER_A, url: "https://example.com/one" }));
			await store.saveArticle(makeArticleParams({ userId: USER_A, url: "https://example.com/two" }));
			await store.saveArticle(makeArticleParams({ userId: USER_B, url: "https://example.com/three" }));

			const urls = await store.listUserArticleUrls(USER_A);

			expect(urls.sort()).toEqual(["https://example.com/one", "https://example.com/two"]);
		});

		it("returns an empty list for a user with no saves", async () => {
			const store = initInMemoryArticleStore();

			expect(await store.listUserArticleUrls(USER_A)).toEqual([]);
		});
	});

	describe("freshness operations", () => {
		it("findArticleFreshness returns null for unknown URL", async () => {
			const store = initInMemoryArticleStore();

			const result = await store.findArticleFreshness("https://unknown.com/page");

			expect(result).toBeNull();
		});
	});

	describe("canonical snapshot", () => {
		it("replaceCanonicalContent then readCanonicalSnapshot gives the new hash and candidate id", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticleGlobally({
				url: "https://example.com/snapshot",
				metadata: { title: "T", siteName: "S", excerpt: "", wordCount: 0 },
				estimatedReadTime: MinutesSchema.parse(1),
				savedAt: new Date("2026-11-01T00:00:00.000Z"),
			});
			await store.setCanonicalContentHash({ url: "https://example.com/snapshot", canonicalContentHash: "hash-1" });
			const before = await store.readCanonicalSnapshot("https://example.com/snapshot");

			await store.replaceCanonicalContent({
				url: "https://example.com/snapshot",
				content: "<p>new body</p>",
				canonicalContentHash: "hash-2",
				canonicalCandidateId: CandidateIdSchema.parse("candidate-2"),
			});

			expect(before).toEqual({ canonicalContentHash: "hash-1" });
			expect(await store.readCanonicalSnapshot("https://EXAMPLE.com/snapshot")).toEqual({
				canonicalContentHash: "hash-2",
				canonicalCandidateId: "candidate-2",
			});
			expect(await store.readContent(ArticleResourceUniqueId.parse("https://example.com/snapshot"))).toBe("<p>new body</p>");
		});

		it("readCanonicalSnapshot is undefined for an article with no hash or an unknown url", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticleGlobally({
				url: "https://example.com/unhashed",
				metadata: { title: "T", siteName: "S", excerpt: "", wordCount: 0 },
				estimatedReadTime: MinutesSchema.parse(1),
				savedAt: new Date("2026-11-01T00:00:00.000Z"),
			});

			expect(await store.readCanonicalSnapshot("https://example.com/unhashed")).toBeUndefined();
			expect(await store.readCanonicalSnapshot("https://unknown.com/page")).toBeUndefined();
		});
	});

	describe("crawl versions", () => {
		it("findArticleCrawlVersions returns an empty list before any versions are recorded", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(makeArticleParams());

			const versions = await store.findArticleCrawlVersions("https://example.com/article");

			expect(versions).toEqual([]);
		});

		it("setCrawlVersions seeds the newest-first log surfaced by findArticleCrawlVersions", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(makeArticleParams());

			await store.setCrawlVersions({
				url: "https://example.com/article",
				versions: [
					{ crawledAtMinute: "2026-07-10T09:41Z", authorUserId: USER_A },
					{ crawledAtMinute: "2026-06-28T22:01Z" },
				],
			});
			const versions = await store.findArticleCrawlVersions("https://example.com/article");

			expect(versions).toEqual([
				{ crawledAtMinute: "2026-07-10T09:41Z", authorUserId: USER_A },
				{ crawledAtMinute: "2026-06-28T22:01Z" },
			]);
		});
	});

	describe("updateArticleStatus", () => {
		it("should update status and set readAt for read, answering with the written row", async () => {
			const store = initInMemoryArticleStore();
			const { saved } = await store.saveArticle(makeArticleParams());

			const updated = await store.updateArticleStatus(saved.id, USER_A, "read");
			const found = await store.findArticleById(saved.id, USER_A);

			expect(found?.status).toBe("read");
			expect(found?.readAt).toBeInstanceOf(Date);
			expect(updated).toEqual(found);
		});

		it("should clear readAt when marking unread", async () => {
			const store = initInMemoryArticleStore();
			const { saved } = await store.saveArticle(makeArticleParams());
			await store.updateArticleStatus(saved.id, USER_A, "read");
			const updated = await store.updateArticleStatus(saved.id, USER_A, "unread");

			const found = await store.findArticleById(saved.id, USER_A);

			expect(found?.status).toBe("unread");
			expect(found?.readAt).toBeUndefined();
			expect(updated).toEqual(found);
		});

		it("should not update another user's article", async () => {
			const store = initInMemoryArticleStore();
			const { saved } = await store.saveArticle(makeArticleParams({ userId: USER_A }));

			const updated = await store.updateArticleStatus(saved.id, USER_B, "read");

			expect(updated).toBeNull();
			const found = await store.findArticleById(saved.id, USER_A);
			expect(found?.status).toBe("unread");
		});

		it("should return null when updating status of a non-existent article", async () => {
			const store = initInMemoryArticleStore();
			const fakeId = ReaderArticleHashId.fromHash("0".repeat(32));

			const updated = await store.updateArticleStatus(fakeId, USER_A, "read");

			expect(updated).toBeNull();
		});
	});

	describe("reader-ready notification columns", () => {
		const URL = "https://example.com/article";

		it("markArticleViewed stamps viewedAt on the user's row", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(makeArticleParams());
			const at = new Date("2026-05-30T10:00:00.000Z");

			await store.markArticleViewed({ userId: USER_A, url: URL, at });

			expect((await store.findArticleById(ReaderArticleHashId.from(URL), USER_A))?.viewedAt).toEqual(at);
		});

		it("mark stamps on a missing row are no-ops so a delete race cannot resurrect the row", async () => {
			const store = initInMemoryArticleStore();

			await store.markArticleViewed({ userId: USER_A, url: URL, at: new Date("2026-05-30T10:00:00.000Z") });
			await store.markSummaryToggled({ userId: USER_A, url: URL, state: "open", at: new Date("2026-05-30T10:00:00.000Z") });
			await store.markReaderReadyEmailSent({ userId: USER_A, url: URL, at: new Date("2026-05-30T10:00:00.000Z") });

			expect(await store.findArticleById(ReaderArticleHashId.from(URL), USER_A)).toBeNull();
		});

		it("markReaderReadyEmailSent is set-once: a later call does not overwrite the first send", async () => {
			const store = initInMemoryArticleStore();
			const savedAt = new Date("2026-05-30T09:00:00.000Z");
			await store.saveArticle(makeArticleParams({ savedAt }));
			const first = new Date("2026-05-30T10:05:00.000Z");
			const later = new Date("2026-05-30T11:05:00.000Z");

			await store.markReaderReadyEmailSent({ userId: USER_A, url: URL, at: first });
			await store.markReaderReadyEmailSent({ userId: USER_A, url: URL, at: later });

			const page = await store.findUnreadSavesForDigest({
				userId: USER_A,
				savedAtOrBefore: savedAt,
				emailFilter: { kind: "any" },
				limit: 1,
				cursor: undefined,
			});
			expect(page.candidates.map((candidate) => candidate.emailSentAt)).toEqual([first]);
		});
	});

	describe("findUnreadSavesForDigest", () => {
		const SEND_INSTANT = new Date("2026-05-30T12:00:00.000Z");

		it("lists the reader's own unread saves newest first up to the cutoff, leaving out read saves, later saves, readlist copies and other readers' saves", async () => {
			const store = await openReadlistsIn(initInMemoryArticleStore());
			await store.saveArticle(makeArticleParams({ url: "https://example.com/older", savedAt: new Date("2026-05-30T09:00:00.000Z") }));
			await store.saveArticle(makeArticleParams({ url: "https://example.com/at-cutoff", savedAt: SEND_INSTANT }));
			await store.saveArticle(makeArticleParams({ url: "https://example.com/newer", savedAt: new Date("2026-05-30T10:00:00.000Z") }));
			const { saved: read } = await store.saveArticle(
				makeArticleParams({ url: "https://example.com/read", savedAt: new Date("2026-05-30T11:00:00.000Z") }),
			);
			await store.updateArticleStatus(read.id, USER_A, "read");
			await store.saveArticle(makeArticleParams({ url: "https://example.com/after-cutoff", savedAt: new Date("2026-05-30T12:00:00.001Z") }));
			await store.saveReadlistArticle({
				...makeArticleParams({ url: "https://example.com/readlist-only", savedAt: new Date("2026-05-30T11:30:00.000Z") }),
				readlist: WORK,
			});
			await store.saveArticle(
				makeArticleParams({ userId: USER_B, url: "https://example.com/other-reader", savedAt: new Date("2026-05-30T11:45:00.000Z") }),
			);

			const page = await store.findUnreadSavesForDigest({
				userId: USER_A,
				savedAtOrBefore: SEND_INSTANT,
				emailFilter: { kind: "any" },
				limit: 10,
				cursor: undefined,
			});

			expect(page.candidates.map((candidate) => candidate.article.url)).toEqual([
				"https://example.com/at-cutoff",
				"https://example.com/newer",
				"https://example.com/older",
			]);
			expect(page.nextCursor).toBeUndefined();
		});

		it("keeps saves never emailed and saves this same send emailed, and drops saves an earlier send emailed unless the filter is any", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(makeArticleParams({ url: "https://example.com/never-emailed", savedAt: new Date("2026-05-30T11:00:00.000Z") }));
			await store.saveArticle(makeArticleParams({ url: "https://example.com/this-send", savedAt: new Date("2026-05-30T10:00:00.000Z") }));
			await store.saveArticle(makeArticleParams({ url: "https://example.com/earlier-send", savedAt: new Date("2026-05-30T09:00:00.000Z") }));
			await store.markReaderReadyEmailSent({ userId: USER_A, url: "https://example.com/this-send", at: SEND_INSTANT });
			await store.markReaderReadyEmailSent({
				userId: USER_A,
				url: "https://example.com/earlier-send",
				at: new Date("2026-05-28T12:00:00.000Z"),
			});
			const query = { userId: USER_A, savedAtOrBefore: SEND_INSTANT, limit: 10, cursor: undefined };

			const notEmailedBefore = await store.findUnreadSavesForDigest({
				...query,
				emailFilter: { kind: "not-emailed-before", sendInstant: SEND_INSTANT },
			});
			const any = await store.findUnreadSavesForDigest({ ...query, emailFilter: { kind: "any" } });

			expect(notEmailedBefore.candidates.map((candidate) => candidate.article.url)).toEqual([
				"https://example.com/never-emailed",
				"https://example.com/this-send",
			]);
			expect(any.candidates.map((candidate) => candidate.article.url)).toEqual([
				"https://example.com/never-emailed",
				"https://example.com/this-send",
				"https://example.com/earlier-send",
			]);
		});

		it("leaves out saves already in a weekly book", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(makeArticleParams({ url: "https://example.com/new", savedAt: new Date("2026-05-30T11:00:00.000Z") }));
			await store.saveArticle(makeArticleParams({ url: "https://example.com/in-a-book", savedAt: new Date("2026-05-30T10:00:00.000Z") }));
			await store.markSavesInWeeklyBook({
				userId: USER_A,
				urls: ["https://example.com/in-a-book", "https://example.com/never-saved"],
				at: SEND_INSTANT,
			});
			const query = { userId: USER_A, savedAtOrBefore: SEND_INSTANT, limit: 10, cursor: undefined };

			const notInWeeklyBook = await store.findUnreadSavesForDigest({ ...query, emailFilter: { kind: "not-in-weekly-book" } });
			const any = await store.findUnreadSavesForDigest({ ...query, emailFilter: { kind: "any" } });

			expect(notInWeeklyBook.candidates.map((candidate) => candidate.article.url)).toEqual(["https://example.com/new"]);
			expect(any.candidates.map((candidate) => candidate.article.url)).toEqual([
				"https://example.com/new",
				"https://example.com/in-a-book",
			]);
		});

		it("pages through the matches with an opaque cursor, and reports no cursor after the last page", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(makeArticleParams({ url: "https://example.com/first", savedAt: new Date("2026-05-30T11:00:00.000Z") }));
			await store.saveArticle(makeArticleParams({ url: "https://example.com/second", savedAt: new Date("2026-05-30T10:00:00.000Z") }));
			await store.saveArticle(makeArticleParams({ url: "https://example.com/third", savedAt: new Date("2026-05-30T09:00:00.000Z") }));
			const query = { userId: USER_A, savedAtOrBefore: SEND_INSTANT, emailFilter: { kind: "any" }, limit: 2 } as const;

			const first = await store.findUnreadSavesForDigest({ ...query, cursor: undefined });
			const second = await store.findUnreadSavesForDigest({ ...query, cursor: first.nextCursor });

			expect(first.candidates.map((candidate) => candidate.article.url)).toEqual([
				"https://example.com/first",
				"https://example.com/second",
			]);
			expect(second.candidates.map((candidate) => candidate.article.url)).toEqual(["https://example.com/third"]);
			expect(second.nextCursor).toBeUndefined();
		});

		it("carries the global row's readerAvailableAt and purgedAt so the reader-ready gate can judge each candidate", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(makeArticleParams({ url: "https://example.com/ready", savedAt: new Date("2026-05-30T11:00:00.000Z") }));
			await store.saveArticle(makeArticleParams({ url: "https://example.com/purged", savedAt: new Date("2026-05-30T10:00:00.000Z") }));
			await store.saveArticle(makeArticleParams({ url: "https://example.com/loading", savedAt: new Date("2026-05-30T09:00:00.000Z") }));
			await store.setReaderAvailableAt({ url: "https://example.com/ready", at: new Date("2026-05-30T11:01:00.000Z") });
			await store.setReaderAvailableAt({ url: "https://example.com/purged", at: new Date("2026-05-30T10:01:00.000Z") });
			await store.setPurgedAt({ url: "https://example.com/purged", at: new Date("2026-05-30T11:30:00.000Z") });

			const page = await store.findUnreadSavesForDigest({
				userId: USER_A,
				savedAtOrBefore: SEND_INSTANT,
				emailFilter: { kind: "any" },
				limit: 10,
				cursor: undefined,
			});

			expect(
				page.candidates.map((candidate) => ({
					url: candidate.article.url,
					readerAvailableAt: candidate.readerAvailableAt,
					purgedAt: candidate.purgedAt,
				})),
			).toEqual([
				{ url: "https://example.com/ready", readerAvailableAt: new Date("2026-05-30T11:01:00.000Z"), purgedAt: undefined },
				{
					url: "https://example.com/purged",
					readerAvailableAt: new Date("2026-05-30T10:01:00.000Z"),
					purgedAt: new Date("2026-05-30T11:30:00.000Z"),
				},
				{ url: "https://example.com/loading", readerAvailableAt: undefined, purgedAt: undefined },
			]);
			expect(page.candidates[0]?.article.id.value).toBe(ReaderArticleHashId.from("https://example.com/ready").value);
		});
	});

	describe("readContent", () => {
		it("should return undefined when article does not exist", async () => {
			const store = initInMemoryArticleStore();

			const content = await store.readContent(ArticleResourceUniqueId.parse("https://example.com/nonexistent"));
			expect(content).toBeUndefined();
		});

		it("should return undefined for newly saved article since content is stored in S3", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(makeArticleParams());

			const content = await store.readContent(ArticleResourceUniqueId.parse("https://example.com/article"));
			expect(content).toBeUndefined();
		});
	});

	describe("writeImage + readArticleImage", () => {
		const url = "https://example.com/article";
		const filename = "abcdef0123456789.jpg";

		it("reads back an image written under its article and filename", async () => {
			const store = initInMemoryArticleStore();
			await store.writeImage({ url, filename, body: Buffer.from([1, 2, 3]), contentType: "image/jpeg" });

			expect(await store.readArticleImage({ url, filename })).toEqual(Buffer.from([1, 2, 3]));
		});

		it("returns undefined for an image that was never written", async () => {
			const store = initInMemoryArticleStore();
			expect(await store.readArticleImage({ url, filename })).toBeUndefined();
		});
	});

	describe("markSummaryToggled + getSummaryToggleState", () => {
		const URL = "https://example.com/article";

		it("stamps lastSummaryOpenedAt on state=open and lastSummaryClosedAt on state=closed (last-write-wins)", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(makeArticleParams());

			await store.markSummaryToggled({ userId: USER_A, url: URL, state: "open", at: new Date("2026-06-01T10:00:00.000Z") });
			await store.markSummaryToggled({ userId: USER_A, url: URL, state: "closed", at: new Date("2026-06-01T10:01:00.000Z") });
			// Overwrite the open stamp to prove last-write-wins (not set-once).
			await store.markSummaryToggled({ userId: USER_A, url: URL, state: "open", at: new Date("2026-06-01T10:02:00.000Z") });

			const state = await store.getSummaryToggleState({ userId: USER_A, url: URL });
			assert(state);
			assert.deepEqual(state.lastSummaryOpenedAt, new Date("2026-06-01T10:02:00.000Z"));
			assert.deepEqual(state.lastSummaryClosedAt, new Date("2026-06-01T10:01:00.000Z"));
		});

		it("getSummaryToggleState returns null when no user-article row exists", async () => {
			const store = initInMemoryArticleStore();
			expect(await store.getSummaryToggleState({ userId: USER_A, url: URL })).toBeNull();
		});
	});

	describe("findArticlesAcrossReadlists", () => {
		const D1 = new Date("2026-01-01T00:00:00.000Z");
		const D2 = new Date("2026-02-01T00:00:00.000Z");
		const D3 = new Date("2026-03-01T00:00:00.000Z");

		const defineWork = (store: ReturnType<typeof initInMemoryArticleStore>, createdAt = D1) =>
			store.createReadlistDefinition({ userId: USER_A, slug: WORK, label: "Work", createdAt });

		it("returns a page the reader saved only to a named readlist", async () => {
			const store = await openReadlistsIn(initInMemoryArticleStore());
			await defineWork(store);
			await store.saveReadlistArticle({ ...makeArticleParams({ savedAt: D1 }), readlist: WORK });

			const result = await store.findArticlesAcrossReadlists({ userId: USER_A, includeTotal: true });

			expect(result.total).toBe(1);
			expect(result.articles.map((a) => a.url)).toEqual([URL]);
			expect(result.articles[0].status).toBe("unread");
		});

		it("reports a page saved to All and a named readlist once, at its latest date", async () => {
			const store = await openReadlistsIn(initInMemoryArticleStore());
			await defineWork(store);
			await store.saveArticle(makeArticleParams({ savedAt: D1 }));
			await store.saveReadlistArticle({ ...makeArticleParams({ savedAt: D3 }), readlist: WORK });

			const result = await store.findArticlesAcrossReadlists({ userId: USER_A, includeTotal: true });

			expect(result.total).toBe(1);
			expect(result.articles).toHaveLength(1);
			expect(result.articles[0].savedAt.toISOString()).toBe(D3.toISOString());
		});

		it("orders unique articles by the latest save or filing date across copies", async () => {
			const store = await openReadlistsIn(initInMemoryArticleStore());
			await defineWork(store);
			await store.saveArticle(makeArticleParams({ url: "https://example.com/x", savedAt: D1 }));
			await store.assignSavedArticleToReadlist({
				userId: USER_A,
				readlist: WORK,
				from: DEFAULT_READLIST_SLUG,
				url: "https://example.com/x",
				savedAt: D3,
			});
			await store.saveArticle(makeArticleParams({ url: "https://example.com/y", savedAt: D2 }));

			const result = await store.findArticlesAcrossReadlists({ userId: USER_A });

			expect(result.articles.map((a) => a.url)).toEqual([
				"https://example.com/x",
				"https://example.com/y",
			]);
		});

		it("orders ascending when asked", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(makeArticleParams({ url: "https://example.com/x", savedAt: D1 }));
			await store.saveArticle(makeArticleParams({ url: "https://example.com/y", savedAt: D2 }));

			const result = await store.findArticlesAcrossReadlists({ userId: USER_A, order: "asc" });

			expect(result.articles.map((a) => a.url)).toEqual([
				"https://example.com/x",
				"https://example.com/y",
			]);
		});

		it("breaks equal-date ties by article id", async () => {
			const store = initInMemoryArticleStore();
			const urlA = "https://example.com/aaa";
			const urlB = "https://example.com/bbb";
			await store.saveArticle(makeArticleParams({ url: urlA, savedAt: D1 }));
			await store.saveArticle(makeArticleParams({ url: urlB, savedAt: D1 }));
			const expected = [ReaderArticleHashId.from(urlA).value, ReaderArticleHashId.from(urlB).value].sort(
				(a, b) => a.localeCompare(b),
			);

			const result = await store.findArticlesAcrossReadlists({ userId: USER_A });

			expect(result.articles.map((a) => a.id.value)).toEqual(expected);
		});

		it("excludes another reader's saves", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(makeArticleParams({ userId: USER_B, url: "https://other.com/p", savedAt: D1 }));

			const result = await store.findArticlesAcrossReadlists({ userId: USER_A, includeTotal: true });

			expect(result.total).toBe(0);
			expect(result.articles).toEqual([]);
		});

		it("takes status and read date from the All copy, before filtering", async () => {
			const store = await openReadlistsIn(initInMemoryArticleStore());
			await defineWork(store);
			const { saved } = await store.saveArticle(makeArticleParams({ savedAt: D1 }));
			await store.saveReadlistArticle({ ...makeArticleParams({ savedAt: D1 }), readlist: WORK });
			await store.updateArticleStatus(saved.id, USER_A, "read");

			const readOnly = await store.findArticlesAcrossReadlists({ userId: USER_A, status: "read", includeTotal: true });
			expect(readOnly.total).toBe(1);
			expect(readOnly.articles[0].status).toBe("read");

			const unreadOnly = await store.findArticlesAcrossReadlists({ userId: USER_A, status: "unread", includeTotal: true });
			expect(unreadOnly.total).toBe(0);
		});

		it("prefers the All copy as representative whatever order the copies were saved", async () => {
			const store = await openReadlistsIn(initInMemoryArticleStore());
			await defineWork(store);
			await store.saveReadlistArticle({ ...makeArticleParams({ savedAt: D1 }), readlist: WORK });
			const { saved } = await store.saveArticle(makeArticleParams({ savedAt: D1 }));
			await store.updateArticleStatus(saved.id, USER_A, "read");

			const result = await store.findArticlesAcrossReadlists({ userId: USER_A });

			expect(result.articles[0].status).toBe("read");
		});

		it("uses the first named readlist as representative when the page is not in All", async () => {
			const store = initInMemoryArticleStore();
			await defineWork(store, D1);
			await store.createReadlistDefinition({ userId: USER_A, slug: LATER, label: "Later", createdAt: D2 });
			await store.saveReadlistArticle({ ...makeArticleParams({ savedAt: D2 }), readlist: LATER });
			await store.saveReadlistArticle({ ...makeArticleParams({ savedAt: D1 }), readlist: WORK });

			const result = await store.findArticlesAcrossReadlists({ userId: USER_A, includeTotal: true });

			expect(result.total).toBe(1);
			expect(result.articles[0].savedAt.toISOString()).toBe(D2.toISOString());
		});

		it("skips a save in a readlist the reader no longer owns", async () => {
			const store = await openReadlistsIn(initInMemoryArticleStore());
			await store.saveReadlistArticle({ ...makeArticleParams({ savedAt: D1 }), readlist: WORK });
			await store.deleteReadlistDefinition({ userId: USER_A, slug: WORK });

			const result = await store.findArticlesAcrossReadlists({ userId: USER_A, includeTotal: true });

			expect(result.total).toBe(0);
		});

		it("paginates the combined listing over duplicates that span pages", async () => {
			const store = await openReadlistsIn(initInMemoryArticleStore());
			await defineWork(store);
			await store.saveArticle(makeArticleParams({ url: "https://example.com/x", savedAt: D3 }));
			await store.saveReadlistArticle({ ...makeArticleParams({ url: "https://example.com/x", savedAt: D3 }), readlist: WORK });
			await store.saveArticle(makeArticleParams({ url: "https://example.com/y", savedAt: D2 }));
			await store.saveReadlistArticle({ ...makeArticleParams({ url: "https://example.com/z", savedAt: D1 }), readlist: WORK });

			const page1 = await store.findArticlesAcrossReadlists({ userId: USER_A, page: 1, pageSize: 2, includeTotal: true });
			expect(page1.total).toBe(3);
			expect(page1.articles.map((a) => a.url)).toEqual(["https://example.com/x", "https://example.com/y"]);
			expect(page1.hasMore).toBe(true);

			const page2 = await store.findArticlesAcrossReadlists({ userId: USER_A, page: 2, pageSize: 2, includeTotal: true });
			expect(page2.articles.map((a) => a.url)).toEqual(["https://example.com/z"]);
			expect(page2.hasMore).toBe(false);
		});

		it("sorts by read date when sort=readAt", async () => {
			const store = initInMemoryArticleStore();
			const { saved: x } = await store.saveArticle(makeArticleParams({ url: "https://example.com/x", savedAt: D1 }));
			const { saved: y } = await store.saveArticle(makeArticleParams({ url: "https://example.com/y", savedAt: D2 }));
			await store.updateArticleStatus(x.id, USER_A, "read");
			await new Promise((resolve) => setTimeout(resolve, 10));
			await store.updateArticleStatus(y.id, USER_A, "read");

			const result = await store.findArticlesAcrossReadlists({ userId: USER_A, status: "read", sort: "readAt" });

			expect(result.articles.map((a) => a.url)).toEqual(["https://example.com/y", "https://example.com/x"]);
		});

		it("omits the total when includeTotal is not set", async () => {
			const store = initInMemoryArticleStore();
			await store.saveArticle(makeArticleParams({ savedAt: D1 }));

			const result = await store.findArticlesAcrossReadlists({ userId: USER_A });

			expect(result.total).toBeUndefined();
			expect(result.articles).toHaveLength(1);
		});
	});

	describe("multiple readlists", () => {
		it("keeps the same URL as an independent copy in each readlist the reader saved it into", async () => {
			const store = await openReadlistsIn(initInMemoryArticleStore());
			const { saved } = await store.saveArticle(makeArticleParams());
			await store.saveReadlistArticle({ ...makeArticleParams(), readlist: WORK });

			await store.deleteReadlistArticle({ id: saved.id, userId: USER_A, readlist: WORK });

			expect(await store.findArticleById(saved.id, USER_A)).not.toBeNull();
			expect(
				await store.findReadlistArticleById({ id: saved.id, userId: USER_A, readlist: WORK }),
			).toBeNull();
		});

		it("marks a status change in every readlist the reader holds the article in", async () => {
			const store = await openReadlistsIn(initInMemoryArticleStore());
			const { saved } = await store.saveArticle(makeArticleParams());
			await store.saveReadlistArticle({ ...makeArticleParams(), readlist: WORK });

			const updated = await store.updateArticleStatusAcrossReadlists({
				id: saved.id,
				userId: USER_A,
				addressed: WORK,
				status: "read",
			});

			expect(updated?.status).toBe("read");
			expect((await store.findArticleById(saved.id, USER_A))?.status).toBe("read");
			expect(
				(await store.findReadlistArticleById({ id: saved.id, userId: USER_A, readlist: WORK }))?.status,
			).toBe("read");
		});

		it("reverses the status in every readlist when the reader marks it unread again", async () => {
			const store = await openReadlistsIn(initInMemoryArticleStore());
			const { saved } = await store.saveArticle(makeArticleParams());
			await store.saveReadlistArticle({ ...makeArticleParams(), readlist: WORK });
			await store.updateArticleStatusAcrossReadlists({
				id: saved.id,
				userId: USER_A,
				addressed: DEFAULT_READLIST_SLUG,
				status: "read",
			});

			await store.updateArticleStatusAcrossReadlists({
				id: saved.id,
				userId: USER_A,
				addressed: DEFAULT_READLIST_SLUG,
				status: "unread",
			});

			expect((await store.findArticleById(saved.id, USER_A))?.status).toBe("unread");
			expect(
				(await store.findReadlistArticleById({ id: saved.id, userId: USER_A, readlist: WORK }))?.status,
			).toBe("unread");
		});

		it("keeps the read date already earned when a copy is marked read again", async () => {
			const store = await openReadlistsIn(initInMemoryArticleStore());
			const { saved } = await store.saveArticle(makeArticleParams());
			await store.saveReadlistArticle({ ...makeArticleParams(), readlist: WORK });
			const first = await store.updateArticleStatusAcrossReadlists({
				id: saved.id,
				userId: USER_A,
				addressed: DEFAULT_READLIST_SLUG,
				status: "read",
			});
			const originalReadAt = first?.readAt?.toISOString();

			await new Promise((resolve) => setTimeout(resolve, 10));
			const again = await store.updateArticleStatusAcrossReadlists({
				id: saved.id,
				userId: USER_A,
				addressed: DEFAULT_READLIST_SLUG,
				status: "read",
			});

			expect(again?.readAt?.toISOString()).toBe(originalReadAt);
			expect(
				(await store.findReadlistArticleById({ id: saved.id, userId: USER_A, readlist: WORK }))?.readAt?.toISOString(),
			).toBe(originalReadAt);
		});

		it("reports every URL's memberships from one batched membership read", async () => {
			const store = await openReadlistsIn(initInMemoryArticleStore());
			await store.saveArticle(makeArticleParams());
			await store.saveReadlistArticle({ ...makeArticleParams(), readlist: WORK });

			const saves = await store.listUserSavesForUrls({
				userId: USER_A,
				urls: [URL, "https://example.com/never-saved"],
			});

			expect(saves.get(URL)).toEqual([{}, { readlist: WORK }]);
			expect(saves.get("https://example.com/never-saved")).toEqual([]);
		});

		it("marks the All save of a picked URL as picked in batched membership", async () => {
			const store = await openReadlistsIn(initInMemoryArticleStore());
			await store.saveArticle(makeArticleParams());
			await store.saveReadlistArticle({ ...makeArticleParams(), readlist: WORK });
			await store.changePersonalPick({
				userId: USER_A,
				url: URL,
				picked: true,
				request: { requestedAt: "2026-11-20T00:00:00.000Z", attemptId: SaveAttemptIdSchema.parse("pick-1") },
			});

			const saves = await store.listUserSavesForUrls({ userId: USER_A, urls: [URL] });

			expect(saves.get(URL)).toEqual([{ picked: true, personalDecision: "2026-11-20T00:00:00.000Z#pick-1" }, { readlist: WORK }]);
		});

		it("restricts batched membership to the supplied readlists, including All only when requested", async () => {
			const store = await openReadlistsIn(initInMemoryArticleStore());
			await store.saveArticle(makeArticleParams());
			await store.saveReadlistArticle({ ...makeArticleParams(), readlist: WORK });
			expect((await store.listUserSavesForUrls({ userId: USER_A, urls: [URL], readlists: [WORK] })).get(URL))
				.toEqual([{ readlist: WORK }]);
			expect((await store.listUserSavesForUrls({ userId: USER_A, urls: [URL], readlists: [DEFAULT_READLIST_SLUG] })).get(URL))
				.toEqual([{}]);
			expect((await store.listUserSavesForUrls({ userId: USER_A, urls: [URL], readlists: [] })).get(URL))
				.toEqual([]);
		});

		it("deletes only the copy in the readlist the reader deleted it from", async () => {
			const store = await openReadlistsIn(initInMemoryArticleStore());
			const { saved } = await store.saveArticle(makeArticleParams());
			await store.saveReadlistArticle({ ...makeArticleParams(), readlist: WORK });

			expect(
				await store.deleteReadlistArticle({ id: saved.id, userId: USER_A, readlist: WORK }),
			).toBe(true);
			expect(
				await store.findReadlistArticleById({ id: saved.id, userId: USER_A, readlist: WORK }),
			).toBeNull();
			expect(await store.findArticleById(saved.id, USER_A)).not.toBeNull();
		});

		it("answers false when the readlist never held the article", async () => {
			const store = initInMemoryArticleStore();
			const { saved } = await store.saveArticle(makeArticleParams());

			expect(
				await store.deleteReadlistArticle({ id: saved.id, userId: USER_A, readlist: WORK }),
			).toBe(false);
			expect(
				await store.updateArticleStatusAcrossReadlists({
					id: saved.id,
					userId: USER_A,
					addressed: WORK,
					status: "read",
				}),
			).toBeNull();
			expect((await store.findArticleById(saved.id, USER_A))?.status).toBe("unread");
		});

		it("keeps readlist copies out of the default listing and counts", async () => {
			const store = await openReadlistsIn(initInMemoryArticleStore());
			await store.saveReadlistArticle({ ...makeArticleParams(), readlist: WORK });

			const listing = await store.findArticlesByUser({ userId: USER_A });
			expect(listing.articles).toEqual([]);
			expect(await store.countArticlesByUser({ userId: USER_A })).toBe(0);
			expect(await store.countReadlistArticles({ userId: USER_A, readlist: WORK })).toBe(1);
		});

		it("lists only the addressed readlist's copies", async () => {
			const store = await openReadlistsIn(initInMemoryArticleStore());
			await store.saveArticle(makeArticleParams());
			await store.saveReadlistArticle({
				...makeArticleParams({ url: "https://example.com/second" }),
				readlist: WORK,
			});

			const work = await store.findReadlistArticles({ userId: USER_A, readlist: WORK });
			expect(work.articles.map((a) => a.url)).toEqual(["https://example.com/second"]);
		});

		it("reports every readlist holding a URL so a delete can tell the last copy from one of many", async () => {
			const store = await openReadlistsIn(initInMemoryArticleStore());
			await store.saveArticle(makeArticleParams());
			await store.saveReadlistArticle({ ...makeArticleParams(), readlist: WORK });

			expect(
				await store.listUserSavesForUrl({
					userId: USER_A,
					url: "https://example.com/article",
				}),
			).toEqual([{}, { readlist: "work" }]);
		});

		it("assigns the default copy into a readlist keeping its read state", async () => {
			const store = await openReadlistsIn(initInMemoryArticleStore());
			const { saved } = await store.saveArticle(makeArticleParams());
			await store.updateArticleStatus(saved.id, USER_A, "read");

			const result = await store.assignSavedArticleToReadlist({
				userId: USER_A,
				readlist: WORK,
				from: DEFAULT_READLIST_SLUG,
				url: "https://example.com/article",
				savedAt: new Date("2026-08-24T10:00:00.000Z"),
			});

			expect(result).toEqual({ outcome: "assigned" });
			const copy = await store.findReadlistArticleById({ id: saved.id, userId: USER_A, readlist: WORK });
			assert(copy, "the readlist must hold the assigned copy");
			expect(copy.status).toBe("read");
			expect(copy.savedAt).toEqual(new Date("2026-08-24T10:00:00.000Z"));
			expect(
				await store.listUserSavesForUrl({ userId: USER_A, url: "https://example.com/article" }),
			).toEqual([{}, { readlist: "work" }]);
		});

		it("does not assign what the default readlist does not hold", async () => {
			const store = await openReadlistsIn(initInMemoryArticleStore());

			const result = await store.assignSavedArticleToReadlist({
				userId: USER_A,
				readlist: WORK,
				from: DEFAULT_READLIST_SLUG,
				url: "https://example.com/article",
				savedAt: new Date("2026-08-24T10:00:00.000Z"),
			});

			expect(result).toEqual({ outcome: "not-in-source" });
		});

		it("keeps the first copy when the same readlist is assigned twice", async () => {
			const store = await openReadlistsIn(initInMemoryArticleStore());
			const { saved } = await store.saveArticle(makeArticleParams());
			await store.assignSavedArticleToReadlist({
				userId: USER_A,
				readlist: WORK,
				from: DEFAULT_READLIST_SLUG,
				url: "https://example.com/article",
				savedAt: new Date("2026-08-24T10:00:00.000Z"),
			});

			const again = await store.assignSavedArticleToReadlist({
				userId: USER_A,
				readlist: WORK,
				from: DEFAULT_READLIST_SLUG,
				url: "https://example.com/article",
				savedAt: new Date("2026-08-24T11:00:00.000Z"),
			});

			expect(again).toEqual({ outcome: "already-there" });
			const copy = await store.findReadlistArticleById({ id: saved.id, userId: USER_A, readlist: WORK });
			assert(copy, "the readlist must hold the assigned copy");
			expect(copy.savedAt).toEqual(new Date("2026-08-24T10:00:00.000Z"));
		});

		it("files an article back into the default readlist, reading it from the readlist it still lives in", async () => {
			const store = await openReadlistsIn(initInMemoryArticleStore());
			const { saved } = await store.saveArticle(makeArticleParams());
			await store.assignSavedArticleToReadlist({
				userId: USER_A,
				readlist: WORK,
				from: DEFAULT_READLIST_SLUG,
				url: "https://example.com/article",
				savedAt: new Date("2026-08-24T10:00:00.000Z"),
			});
			await store.deleteArticle(saved.id, USER_A);
			expect(await store.findArticleById(saved.id, USER_A)).toBeNull();

			const result = await store.assignSavedArticleToReadlist({
				userId: USER_A,
				readlist: DEFAULT_READLIST_SLUG,
				from: WORK,
				url: "https://example.com/article",
				savedAt: new Date("2026-08-25T10:00:00.000Z"),
			});

			expect(result).toEqual({ outcome: "assigned" });
			const backInDefault = await store.findArticleById(saved.id, USER_A);
			assert(backInDefault, "the default readlist must hold the re-filed article");
			expect(backInDefault.savedAt).toEqual(new Date("2026-08-25T10:00:00.000Z"));
		});

		it("stamps viewedAt on the addressed readlist's copy only", async () => {
			const store = await openReadlistsIn(initInMemoryArticleStore());
			const { saved } = await store.saveArticle(makeArticleParams());
			await store.saveReadlistArticle({ ...makeArticleParams(), readlist: WORK });
			const at = new Date("2026-08-19T10:00:00.000Z");

			await store.markReadlistArticleViewed({
				userId: USER_A,
				readlist: WORK,
				url: "https://example.com/article",
				at,
			});
			await store.markReadlistArticleViewed({
				userId: USER_A,
				readlist: LATER,
				url: "https://example.com/article",
				at,
			});

			assert.ok(saved.id);
			expect((await store.findArticleById(saved.id, USER_A))?.viewedAt).toBeUndefined();
		});

		it("covers a readlist-only URL when listing everything the reader saved", async () => {
			const store = await openReadlistsIn(initInMemoryArticleStore());
			await store.saveReadlistArticle({ ...makeArticleParams(), readlist: WORK });

			expect(await store.listUserArticleUrls(USER_A)).toEqual([
				"https://example.com/article",
			]);
		});

		it("reports a URL held in two readlists once", async () => {
			const store = await openReadlistsIn(initInMemoryArticleStore());
			await store.saveArticle(makeArticleParams());
			await store.saveReadlistArticle({ ...makeArticleParams(), readlist: WORK });

			expect(await store.listUserArticleUrls(USER_A)).toEqual([
				"https://example.com/article",
			]);
		});

		it("drops every readlist copy and definition when the account is deleted", async () => {
			const store = initInMemoryArticleStore();
			await store.saveReadlistArticle({ ...makeArticleParams(), readlist: WORK });
			await store.createReadlistDefinition({
				userId: USER_A,
				slug: WORK,
				label: "Work Reading",
				createdAt: new Date("2026-08-19T10:00:00.000Z"),
			});

			await store.deleteAllUserArticles(USER_A);

			expect(await store.findReadlistArticles({ userId: USER_A, readlist: WORK })).toMatchObject({
				articles: [],
			});
			expect(await store.listReadlistDefinitions(USER_A)).toEqual([]);
		});
	});

	describe("moveReadlistArticles", () => {
		it("hands every copy to the destination carrying the read state it had in the readlist it left", async () => {
			const store = await openReadlistsIn(initInMemoryArticleStore());
			const { saved } = await store.saveArticle(makeArticleParams());
			await store.saveReadlistArticle({ ...makeArticleParams(), readlist: WORK });
			await store.setReadlistArticleStatus({
				id: saved.id,
				userId: USER_A,
				readlist: WORK,
				status: "read",
			});

			expect(await store.moveReadlistArticles({ userId: USER_A, from: WORK, to: LATER })).toEqual({
				outcome: "moved",
				moved: 1,
			});
			const inLater = await store.findReadlistArticleById({
				id: saved.id,
				userId: USER_A,
				readlist: LATER,
			});
			expect(inLater?.status).toBe("read");
			expect(await store.countReadlistArticles({ userId: USER_A, readlist: WORK })).toBe(0);
			expect((await store.findArticleById(saved.id, USER_A))?.status).toBe("unread");
		});

		it("drains the source even for a copy the destination already holds, and does not count it", async () => {
			const store = await openReadlistsIn(initInMemoryArticleStore());
			await store.saveReadlistArticle({ ...makeArticleParams(), readlist: WORK });
			await store.saveReadlistArticle({ ...makeArticleParams(), readlist: LATER });

			expect(await store.moveReadlistArticles({ userId: USER_A, from: WORK, to: LATER })).toEqual({
				outcome: "moved",
				moved: 0,
			});
			expect(await store.countReadlistArticles({ userId: USER_A, readlist: WORK })).toBe(0);
			expect(await store.countReadlistArticles({ userId: USER_A, readlist: LATER })).toBe(1);
		});

		it("leaves another reader's readlist of the same name alone", async () => {
			const store = await openReadlistsIn(initInMemoryArticleStore());
			await store.saveReadlistArticle({ ...makeArticleParams(), readlist: WORK });
			await store.saveReadlistArticle({ ...makeArticleParams({ userId: USER_B }), readlist: WORK });

			expect(await store.moveReadlistArticles({ userId: USER_A, from: WORK, to: LATER })).toEqual({
				outcome: "moved",
				moved: 1,
			});
			expect(await store.countReadlistArticles({ userId: USER_B, readlist: WORK })).toBe(1);
		});
	});

	describe("readlist definitions", () => {
		it("lists a reader's own readlists oldest first", async () => {
			const store = initInMemoryArticleStore();
			await store.createReadlistDefinition({
				userId: USER_A,
				slug: LATER,
				label: "Later",
				createdAt: new Date("2026-08-19T11:00:00.000Z"),
			});
			await store.createReadlistDefinition({
				userId: USER_A,
				slug: WORK,
				label: "Work Reading",
				createdAt: new Date("2026-08-19T10:00:00.000Z"),
			});
			await store.createReadlistDefinition({
				userId: USER_B,
				slug: WORK,
				label: "Someone else",
				createdAt: new Date("2026-08-19T09:00:00.000Z"),
			});

			expect((await store.listReadlistDefinitions(USER_A)).map((d) => d.slug)).toEqual([
				"work",
				"later",
			]);
		});

		it("orders readlists created in the same instant by slug", async () => {
			const store = initInMemoryArticleStore();
			const createdAt = new Date("2026-08-19T10:00:00.000Z");
			await store.createReadlistDefinition({ userId: USER_A, slug: WORK, label: "Work", createdAt });
			await store.createReadlistDefinition({ userId: USER_A, slug: LATER, label: "Later", createdAt });

			expect((await store.listReadlistDefinitions(USER_A)).map((d) => d.slug)).toEqual([
				"later",
				"work",
			]);
		});

		it("renames a readlist in place, leaving its address and position alone", async () => {
			const store = initInMemoryArticleStore();
			const createdAt = new Date("2026-08-19T10:00:00.000Z");
			await store.createReadlistDefinition({ userId: USER_A, slug: WORK, label: "Work", createdAt });
			await store.createReadlistDefinition({ userId: USER_A, slug: LATER, label: "Later", createdAt });

			expect(
				await store.renameReadlistDefinition({ userId: USER_A, slug: WORK, label: "Deep Work" }),
			).toEqual({ renamed: true });
			expect(
				(await store.listReadlistDefinitions(USER_A)).map((d) => [d.slug, d.label]),
			).toEqual([
				["later", "Later"],
				["work", "Deep Work"],
			]);
		});

		it("reports a readlist the reader does not hold as unrenamed", async () => {
			const store = initInMemoryArticleStore();

			expect(
				await store.renameReadlistDefinition({ userId: USER_A, slug: WORK, label: "Deep Work" }),
			).toEqual({ renamed: false });
		});

		it("keeps a readlist's first pin time and forgets it on unpin", async () => {
			const store = initInMemoryArticleStore();
			const createdAt = new Date("2026-08-19T10:00:00.000Z");
			const firstPin = new Date("2026-11-01T09:00:00.000Z");
			await store.createReadlistDefinition({ userId: USER_A, slug: WORK, label: "Work", createdAt });

			expect(await store.pinReadlistDefinition({ userId: USER_A, slug: WORK, pinnedAt: firstPin })).toEqual({
				pinned: true,
			});
			await store.pinReadlistDefinition({ userId: USER_A, slug: WORK, pinnedAt: new Date("2026-11-02T09:00:00.000Z") });
			expect((await store.listReadlistDefinitions(USER_A)).map((d) => d.pinnedAt)).toEqual([firstPin]);

			expect(await store.unpinReadlistDefinition({ userId: USER_A, slug: WORK })).toEqual({ unpinned: true });
			expect(await store.listReadlistDefinitions(USER_A)).toEqual([
				expect.not.objectContaining({ pinnedAt: expect.anything() }),
			]);
		});

		it("reports a readlist the reader does not hold as neither pinned nor unpinned", async () => {
			const store = initInMemoryArticleStore();

			expect(await store.pinReadlistDefinition({ userId: USER_A, slug: WORK, pinnedAt: new Date() })).toEqual({
				pinned: false,
			});
			expect(await store.unpinReadlistDefinition({ userId: USER_A, slug: WORK })).toEqual({ unpinned: false });
		});

		it("drops the definition it deletes and leaves the reader's others", async () => {
			const store = initInMemoryArticleStore();
			const createdAt = new Date("2026-08-19T10:00:00.000Z");
			await store.createReadlistDefinition({ userId: USER_A, slug: WORK, label: "Work", createdAt });
			await store.createReadlistDefinition({ userId: USER_A, slug: LATER, label: "Later", createdAt });

			expect(await store.deleteReadlistDefinition({ userId: USER_A, slug: WORK })).toEqual({
				deleted: true,
			});
			expect((await store.listReadlistDefinitions(USER_A)).map((d) => d.slug)).toEqual(["later"]);
		});

		it("reports a readlist the reader does not hold as undeleted", async () => {
			const store = initInMemoryArticleStore();

			expect(await store.deleteReadlistDefinition({ userId: USER_A, slug: WORK })).toEqual({
				deleted: false,
			});
		});

		it("never deletes another reader's readlist of the same name", async () => {
			const store = initInMemoryArticleStore();
			const createdAt = new Date("2026-08-19T10:00:00.000Z");
			await store.createReadlistDefinition({ userId: USER_B, slug: WORK, label: "Theirs", createdAt });

			expect(await store.deleteReadlistDefinition({ userId: USER_A, slug: WORK })).toEqual({
				deleted: false,
			});
			expect((await store.listReadlistDefinitions(USER_B)).map((d) => d.label)).toEqual(["Theirs"]);
		});

		it("never renames another reader's readlist of the same name", async () => {
			const store = initInMemoryArticleStore();
			const createdAt = new Date("2026-08-19T10:00:00.000Z");
			await store.createReadlistDefinition({ userId: USER_B, slug: WORK, label: "Theirs", createdAt });

			expect(
				await store.renameReadlistDefinition({ userId: USER_A, slug: WORK, label: "Mine" }),
			).toEqual({ renamed: false });
			expect((await store.listReadlistDefinitions(USER_B)).map((d) => d.label)).toEqual(["Theirs"]);
		});

		it("reports the reader's readlist count after each create", async () => {
			const store = initInMemoryArticleStore();
			const createdAt = new Date("2026-08-19T10:00:00.000Z");

			expect(
				await store.createReadlistDefinition({ userId: USER_A, slug: WORK, label: "Work", createdAt }),
			).toEqual({ created: true, ownedCount: 1 });
			expect(
				await store.createReadlistDefinition({ userId: USER_A, slug: LATER, label: "Later", createdAt }),
			).toEqual({ created: true, ownedCount: 2 });
		});

		it("refuses a slug the reader already holds", async () => {
			const store = initInMemoryArticleStore();
			const createdAt = new Date("2026-08-19T10:00:00.000Z");
			await store.createReadlistDefinition({ userId: USER_A, slug: WORK, label: "Work", createdAt });

			expect(
				await store.createReadlistDefinition({
					userId: USER_A,
					slug: WORK,
					label: "Work again",
					createdAt,
				}),
			).toEqual({ created: false, ownedCount: 1 });
		});

		it("raises the limit error at the per-reader cap", async () => {
			const store = initInMemoryArticleStore();
			const createdAt = new Date("2026-08-19T10:00:00.000Z");
			for (let index = 0; index < READLIST_MAX_PER_USER; index += 1) {
				await store.createReadlistDefinition({
					userId: USER_A,
					slug: ReadlistSlugSchema.parse(`readlist${index}`),
					label: `Readlist ${index}`,
					createdAt,
				});
			}

			await expect(
				store.createReadlistDefinition({ userId: USER_A, slug: WORK, label: "Work", createdAt }),
			).rejects.toThrow(ReadlistLimitReachedError);
		});
	});

	describe("markOcrPagesHeld", () => {
		it("surfaces the hold on the saver's article", async () => {
			const store = initInMemoryArticleStore();
			const { saved } = await store.saveArticle(makeArticleParams());
			const hold = { pages: 40, pagesLeft: 12, retryAt: new Date("2026-11-16T03:00:00.000Z") };

			await store.markOcrPagesHeld({ userId: USER_A, url: "https://example.com/article", hold });

			const article = await store.findArticleById(saved.id, USER_A);
			assert(article);
			assert.deepEqual(article.ocrPagesHold, hold);
		});

		it("writes nothing for a url the reader has not saved", async () => {
			const store = initInMemoryArticleStore();
			const { saved } = await store.saveArticle(makeArticleParams());

			await store.markOcrPagesHeld({ userId: USER_B, url: "https://example.com/article", hold: { pages: 1, pagesLeft: 0, retryAt: new Date(0) } });

			const article = await store.findArticleById(saved.id, USER_A);
			assert(article);
			assert.equal(article.ocrPagesHold, undefined);
		});
	});

	describe("markRelatedDismissed", () => {
		const URL = "https://example.com/article";

		const SUGGESTION_ID = ReaderArticleHashId.fromHash("0123456789abcdef0123456789abcdef");

		it("surfaces the dismissal and the suggestion it named, so the reader can tell a snooze from a permanent dismissal", async () => {
			const store = initInMemoryArticleStore();
			const { saved } = await store.saveArticle(makeArticleParams());

			await store.markRelatedDismissed({ userId: USER_A, url: URL, at: new Date("2026-06-01T10:00:00.000Z"), suggestionId: SUGGESTION_ID });

			const article = await store.findArticleById(saved.id, USER_A);
			assert(article);
			assert.deepEqual(article.relatedDismissedAt, new Date("2026-06-01T10:00:00.000Z"));
			assert.equal(article.relatedDismissedSuggestionId, SUGGESTION_ID);
		});

		it("clears a previously recorded suggestion when the dismissal names none", async () => {
			const store = initInMemoryArticleStore();
			const { saved } = await store.saveArticle(makeArticleParams());
			await store.markRelatedDismissed({ userId: USER_A, url: URL, at: new Date("2026-06-01T10:00:00.000Z"), suggestionId: SUGGESTION_ID });

			await store.markRelatedDismissed({ userId: USER_A, url: URL, at: new Date("2026-06-02T10:00:00.000Z"), suggestionId: undefined });

			const article = await store.findArticleById(saved.id, USER_A);
			assert(article);
			assert.equal(article.relatedDismissedSuggestionId, undefined);
		});

		it("leaves relatedDismissedAt unset until the owner dismisses", async () => {
			const store = initInMemoryArticleStore();
			const { saved } = await store.saveArticle(makeArticleParams());

			const article = await store.findArticleById(saved.id, USER_A);
			assert(article);
			assert.equal(article.relatedDismissedAt, undefined);
		});

		it("is a no-op for a url the user never saved", async () => {
			const store = initInMemoryArticleStore();
			await store.markRelatedDismissed({ userId: USER_A, url: URL, at: new Date("2026-06-01T10:00:00.000Z"), suggestionId: undefined });

			expect(await store.findArticleByUrl(URL)).toBeNull();
		});
	});

	describe("starter packs", () => {
		type Store = ReturnType<typeof initInMemoryArticleStore>;
		const HN_PICKS = ReadlistSlugSchema.parse("hn-picks");
		const SELECTED_AT = "2026-10-01T09:00:00.000Z";
		const PICK_URLS = Array.from(
			{ length: 10 },
			(_, index) => `https://news.example.com/story-${index + 1}`,
		);
		const PICK_SAVED_AT = PICK_URLS.map(
			(_, index) => new Date(Date.parse("2026-10-01T09:00:10.000Z") - index * 1000),
		);

		const saveStarterPack = (store: Store) =>
			store.saveStarterPack({
				userId: USER_A,
				activityRevision: 4,
				pack: {
					campaignId: "hn-starter-v1",
					picks: PICK_URLS.map((url, index) => ({
						url,
						hnItemId: 41_000_001 + index,
						rank: index + 1,
						snapshotAt: "2026-10-01T08:00:00.000Z",
					})),
					readlist: HN_PICKS,
					readlistLabel: "Hacker News picks",
					selectedAt: SELECTED_AT,
					emailStatus: "pending",
				},
				savedAt: PICK_SAVED_AT,
				at: new Date(SELECTED_AT),
			});

		async function crawl(store: Store, url: string) {
			await store.saveArticleGlobally({
				url,
				metadata: {
					title: "A Hacker News story",
					siteName: "news.example.com",
					excerpt: "",
					wordCount: 900,
				},
				estimatedReadTime: 4 as Minutes,
				savedAt: new Date("2026-10-01T08:30:00.000Z"),
			});
		}

		async function crawlReadable(store: Store, url: string) {
			await crawl(store, url);
			await store.setReaderAvailableAt({ url, at: new Date("2026-10-01T08:31:00.000Z") });
		}

		async function storeWithReadablePicks() {
			const store = initInMemoryArticleStore();
			for (const url of PICK_URLS) {
				await crawlReadable(store, url);
			}
			return store;
		}

		it("files ten readable picks into All and the starter readlist, attributed to Hacker News", async () => {
			const store = await storeWithReadablePicks();

			const outcome = await saveStarterPack(store);

			const firstPickAttribution = {
				campaignId: "hn-starter-v1",
				snapshotAt: "2026-10-01T08:00:00.000Z",
				hnItemId: 41_000_001,
				rank: 1,
			};
			const firstPick = {
				url: PICK_URLS[0],
				status: "unread",
				savedAt: PICK_SAVED_AT[0],
				provenance: { kind: "hn-suggestion", ...firstPickAttribution },
				suggestionAttribution: firstPickAttribution,
			};
			const all = await store.findArticlesByUser({ userId: USER_A });
			const starterReadlist = await store.findReadlistArticles({ userId: USER_A, readlist: HN_PICKS });
			expect(outcome).toBe("inserted");
			expect(await store.listReadlistDefinitions(USER_A)).toEqual([
				{
					slug: HN_PICKS,
					label: "Hacker News picks",
					createdAt: new Date(SELECTED_AT),
					starterCampaignId: "hn-starter-v1",
				},
			]);
			expect(all.articles).toHaveLength(10);
			expect(all.articles[0]).toMatchObject(firstPick);
			expect(starterReadlist.articles).toHaveLength(10);
			expect(starterReadlist.articles[0]).toMatchObject(firstPick);
		});

		it("counts only the reader's own saves toward their personal library", async () => {
			const store = await storeWithReadablePicks();
			await store.saveArticle(makeArticleParams({ url: "https://example.com/personal" }));
			await store.saveReadlistArticle({
				...makeArticleParams({ url: "https://example.com/personal" }),
				readlist: WORK,
			});
			await store.saveArticle(
				makeArticleParams({ url: "https://example.com/seed", provenance: { kind: "founder-seed" } }),
			);
			await store.saveArticle(
				makeArticleParams({ userId: USER_B, url: "https://example.com/someone-else" }),
			);
			await saveStarterPack(store);

			expect(await store.findPersonalLibrary(USER_A)).toEqual({
				personalCount: 1,
				urls: [
					ArticleResourceUniqueId.parse("https://example.com/personal").value,
					ArticleResourceUniqueId.parse("https://example.com/seed").value,
					...PICK_URLS.map((url) => ArticleResourceUniqueId.parse(url).value),
				],
			});
		});

		it.each<{ conflict: string; prepare: (store: Store) => Promise<unknown> }>([
			{
				conflict: "a pick is already in the reader's library",
				prepare: (store) => store.saveArticle(makeArticleParams({ url: PICK_URLS[3] })),
			},
			{
				conflict: "the reader already has a readlist at the starter slug",
				prepare: (store) =>
					store.createReadlistDefinition({
						userId: USER_A,
						slug: HN_PICKS,
						label: "Reading",
						createdAt: new Date("2026-09-01T09:00:00.000Z"),
					}),
			},
		])("refuses the whole pack when $conflict", async ({ prepare }) => {
			const store = await storeWithReadablePicks();
			await prepare(store);

			const outcome = await saveStarterPack(store);

			expect(outcome).toBe("conflict");
			expect(await store.listUserSavesForUrl({ userId: USER_A, url: PICK_URLS[0] })).toEqual([]);
		});
	});
});

describe("initInMemoryArticleStore discovery", () => {
	const NOW = new Date("2026-10-10T12:00:00.000Z");
	const discovery = (input: Partial<Parameters<typeof resolveArticleDiscovery>[0]>) =>
		resolveArticleDiscovery({ time: [], saved: [], now: NOW, generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, ...input });

	const savedTitled = (title: string, minutesAgo: number) =>
		makeArticleParams({
			url: `https://example.com/${title.toLowerCase().replaceAll(" ", "-")}`,
			metadata: { title, siteName: "example.com", excerpt: "", wordCount: 500 },
			savedAt: new Date(NOW.getTime() - minutesAgo * 60_000),
		});

	it("searches the open status and pages the matches in sort order with their total", async () => {
		const store = initInMemoryArticleStore();
		await store.saveArticle(savedTitled("Deep work one", 3));
		await store.saveArticle(savedTitled("Cooking", 2));
		await store.saveArticle(savedTitled("Deep work two", 1));
		const { saved: read } = await store.saveArticle(savedTitled("Deep work read", 4));
		await store.updateArticleStatus(read.id, USER_A, "read");

		const result = await store.findArticlesByUser({
			userId: USER_A,
			status: "unread",
			page: 2,
			pageSize: 1,
			discovery: discovery({ q: "deep" }),
		});

		expect(result.articles.map((article) => article.metadata.title)).toEqual(["Deep work one"]);
		expect(result).toMatchObject({ total: 2, hasMore: false, page: 2, pageSize: 1 });
	});

	it("filters by each saved article's reading time and saved date", async () => {
		const store = initInMemoryArticleStore();
		await store.saveArticle({ ...savedTitled("Short recent", 60), estimatedReadTime: MinutesSchema.parse(3) });
		await store.saveArticle({ ...savedTitled("Long recent", 60), estimatedReadTime: MinutesSchema.parse(7) });
		await store.saveArticle({ ...savedTitled("Long old", 60 * 24 * 40), estimatedReadTime: MinutesSchema.parse(7) });

		const result = await store.findArticlesByUser({
			userId: USER_A,
			discovery: discovery({ time: ["5-10"], saved: ["week"] }),
		});

		expect(result.articles.map((article) => article.metadata.title)).toEqual(["Long recent"]);
	});

	it("counts the matches, capped at the count limit when one is given", async () => {
		const store = initInMemoryArticleStore();
		await store.saveArticle(savedTitled("Deep work one", 3));
		await store.saveArticle(savedTitled("Deep work two", 2));
		await store.saveArticle(savedTitled("Cooking", 1));

		const counted = await store.countArticlesByUser({ userId: USER_A, discovery: discovery({ q: "deep" }) });
		const capped = await store.countArticlesByUser({
			userId: USER_A,
			countLimit: 1,
			discovery: discovery({ q: "deep" }),
		});

		expect([counted, capped]).toEqual([2, 1]);
	});

	it("searches and counts only the readlist's own partition", async () => {
		const store = await openReadlistsIn(initInMemoryArticleStore());
		await store.saveArticle(savedTitled("Deep work at home", 2));
		await store.saveReadlistArticle({ ...savedTitled("Deep work at the office", 1), readlist: WORK });

		const found = await store.findReadlistArticles({
			userId: USER_A,
			readlist: WORK,
			discovery: discovery({ q: "deep" }),
		});
		const counted = await store.countReadlistArticles({
			userId: USER_A,
			readlist: WORK,
			discovery: discovery({ q: "deep" }),
		});

		expect(found.articles.map((article) => article.metadata.title)).toEqual(["Deep work at the office"]);
		expect(counted).toBe(1);
	});

	it("finds an article by the reader's own note, and says where each row on the page matched", async () => {
		const highlights = initInMemoryHighlights();
		const store = initInMemoryArticleStore({ highlights });
		const { saved: titled } = await store.saveArticle(savedTitled("The harbour", 1));
		const { saved: noted } = await store.saveArticle(savedTitled("The old town", 2));
		await store.saveArticle(savedTitled("Cooking", 3));
		for (const userId of [USER_A, USER_B]) {
			await highlights.createHighlight({
				userId,
				highlights: [
					{
						highlightId: HighlightIdSchema.parse(crypto.randomUUID()),
						highlightOf: ArticleResourceUniqueId.parse(noted.url).value,
						exact: "the lamps",
						prefix: "",
						suffix: "",
						start: 0,
						end: 9,
						anchoredContentHash: "hash",
						anchorState: "anchored",
						orderKey: 0,
						note: `Ask Dad about the harbour (${userId})`,
						createdAt: NOW,
						updatedAt: NOW,
						anchorRevision: 0,
					},
				],
				replacedIds: [],
			});
		}

		const found = await store.findArticlesByUser({ userId: USER_A, discovery: discovery({ q: "harbour" }) });

		expect(found.articles.map((article) => article.id)).toEqual([titled.id, noted.id]);
		expect([titled, noted].map((article) => found.searchMatches?.get(article.id.value)?.place)).toEqual([undefined, "note"]);
		const text = await store.findSearchableText({
			userId: USER_A,
			article: noted,
			generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
		});
		expect(text.highlights).toEqual([{ exact: "the lamps", note: `Ask Dad about the harbour (${USER_A})` }]);
		expect(await store.countArticlesByUser({ userId: USER_A, discovery: discovery({ q: "lamps" }) })).toBe(1);
	});

	it("finds an article by its summary once it knows where summaries are kept, and reads none for a filter or a pending bookmark", async () => {
		const store = initInMemoryArticleStore();
		const { saved } = await store.saveArticle(savedTitled("The old town", 1));
		const { saved: bookmark } = await store.saveArticle({
			...savedTitled("Pending", 2),
			bookmark: { submittedUrl: "https://example.com/pending", attemptId: SaveAttemptIdSchema.parse("attempt"), status: "pending" },
		});
		const summariesRead: string[] = [];
		const search = async (input: Parameters<typeof discovery>[0]) =>
			(await store.findArticlesByUser({ userId: USER_A, discovery: discovery(input) })).articles.map((article) => article.url);

		expect(await search({ q: "harbour" })).toEqual([]);
		store.readSummariesFrom(async ({ url, viewer, generatedContent }) => {
			summariesRead.push(url);
			return shownSummary({
				url,
				viewer,
				generatedContent,
				ownerUserId: undefined,
				summary: { status: "ready", summary: "The town moved its harbour." },
			});
		});

		expect(await search({ time: ["under-5"] })).toEqual([saved.url, bookmark.url]);
		expect(await search({ q: "harbour" })).toEqual([saved.url]);
		const text = await store.findSearchableText({
			userId: USER_A,
			article: bookmark,
			generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST,
		});
		expect([text.summary, summariesRead]).toEqual([undefined, [saved.url]]);
	});
});


describe("readlist fit overrides", () => {
	const CREATED_AT = new Date("2026-11-03T08:00:00.000Z");
	const choice = (index: number) => ({
		url: "https://example.com/article",
		anchorText: "An article",
		host: "example.com",
		readerVerdict: "keep" as const,
		receivedAtMessageId: "2026-11-02T21:15:00.000Z#msg-1",
		ordinal: formatEmailLinkOrdinal(index),
		createdAt: new Date(CREATED_AT.getTime() + index),
	});

	it("lists a readlist's choices newest first and keeps 20 of them", async () => {
		const store = initInMemoryArticleStore();
		for (let index = 0; index < 21; index += 1) {
			await store.recordReadlistFitOverride({ userId: USER_A, readlist: WORK, override: choice(index) });
		}

		const overrides = await store.listReadlistFitOverrides({ userId: USER_A, readlist: WORK });

		expect(overrides.map((override) => override.ordinal)).toEqual(
			Array.from({ length: 20 }, (_, offset) => formatEmailLinkOrdinal(20 - offset)),
		);
	});

	it("deletes one choice by its id", async () => {
		const store = initInMemoryArticleStore();
		const id = await store.recordReadlistFitOverride({ userId: USER_A, readlist: WORK, override: choice(1) });

		await store.deleteReadlistFitOverride({ userId: USER_A, readlist: WORK, id });

		expect(await store.listReadlistFitOverrides({ userId: USER_A, readlist: WORK })).toEqual([]);
	});

	it("purges one readlist's choices and keeps another's", async () => {
		const store = initInMemoryArticleStore();
		await store.recordReadlistFitOverride({ userId: USER_A, readlist: WORK, override: choice(1) });
		await store.recordReadlistFitOverride({ userId: USER_A, readlist: LATER, override: choice(2) });

		await store.purgeReadlistFitOverrides({ userId: USER_A, readlist: WORK });

		expect(await store.listReadlistFitOverrides({ userId: USER_A, readlist: WORK })).toEqual([]);
		expect(await store.listReadlistFitOverrides({ userId: USER_A, readlist: LATER })).toHaveLength(1);
	});

	it("forgets a user's choices when the account goes and keeps another user's", async () => {
		const store = initInMemoryArticleStore();
		await store.recordReadlistFitOverride({ userId: USER_A, readlist: WORK, override: choice(1) });
		await store.recordReadlistFitOverride({ userId: USER_B, readlist: WORK, override: choice(1) });

		await store.deleteAllUserArticles(USER_A);

		expect(await store.listReadlistFitOverrides({ userId: USER_A, readlist: WORK })).toEqual([]);
		expect(await store.listReadlistFitOverrides({ userId: USER_B, readlist: WORK })).toHaveLength(1);
	});

	it("removes an article from a readlist by its URL, and answers false once it is gone", async () => {
		const store = await openReadlistsIn(initInMemoryArticleStore());
		await store.saveReadlistArticle({ ...makeArticleParams(), readlist: WORK });

		expect(await store.deleteReadlistArticleByUrl({ userId: USER_A, readlist: WORK, url: URL })).toBe(true);
		expect(await store.deleteReadlistArticleByUrl({ userId: USER_A, readlist: WORK, url: URL })).toBe(false);
	});
});

describe("initInMemoryArticleStore private items", () => {
	const PRIVATE_URL = "https://uploads.readplace.invalid/0123456789abcdef0123456789abcdef";
	const SAVE = {
		url: PRIVATE_URL,
		ownerUserId: USER_A,
		media: { kind: "book" as const, fileName: "dune.epub" },
		savedAt: new Date("2026-11-05T10:00:00.000Z"),
	};

	it("marks an uploaded item hand-picked at its save time", async () => {
		const store = initInMemoryArticleStore();

		await store.savePrivateItem(SAVE);

		assert.deepEqual(store.readHandPickedAt({ userId: USER_A, url: PRIVATE_URL }), SAVE.savedAt);
	});

	it("saves a private item the owner reads back by its route id", async () => {
		const store = initInMemoryArticleStore();

		assert.equal(await store.savePrivateItem(SAVE), "saved");

		const routeId = ReaderArticleHashId.from(PRIVATE_URL);
		const found = await store.findArticleById(routeId, USER_A);
		assert.equal(found?.url, PRIVATE_URL);
		assert.equal(found?.media?.routeId.value, routeId.value);
		assert.equal(found?.media?.fileName, "dune.epub");
		assert.deepEqual(found?.provenance, { kind: "upload" });
		assert.equal(await store.findItemOwner(PRIVATE_URL), USER_A);
	});

	it("returns the item's media when read by its URL", async () => {
		const store = initInMemoryArticleStore();
		await store.savePrivateItem({ ...SAVE, media: { kind: "audio", fileName: "talk.mp3" } });

		const found = await store.findArticleByUrl(PRIVATE_URL, viewerFor(USER_A));

		assert.equal(found?.media?.kind, "audio");
		assert.equal(found?.media?.fileName, "talk.mp3");
		assert.equal(found?.media?.routeId.value, ReaderArticleHashId.from(PRIVATE_URL).value);
	});

	it("answers already-saved on the owner's retry and keeps the first save", async () => {
		const store = initInMemoryArticleStore();
		await store.savePrivateItem(SAVE);

		assert.equal(await store.savePrivateItem({ ...SAVE, media: { kind: "book", fileName: "other.epub" } }), "already-saved");

		const found = await store.findArticleById(ReaderArticleHashId.from(PRIVATE_URL), USER_A);
		assert.equal(found?.media?.fileName, "dune.epub");
	});

	it("refuses another user's save of the same identity", async () => {
		const store = initInMemoryArticleStore();
		await store.savePrivateItem(SAVE);

		await assert.rejects(store.savePrivateItem({ ...SAVE, ownerUserId: USER_B }));
	});

	it("records the processing notice on an owned row", async () => {
		const store = initInMemoryArticleStore();
		await store.savePrivateItem(SAVE);

		assert.equal(await store.recordPrivateItemFailure({ url: PRIVATE_URL, notice: "This book could not be opened." }), "recorded");

		const found = await store.findArticleById(ReaderArticleHashId.from(PRIVATE_URL), USER_A);
		assert.equal(found?.processingNotice, "This book could not be opened.");
	});

	it("answers not-found when recording a failure on a missing or unowned row", async () => {
		const store = initInMemoryArticleStore();
		await store.saveArticle(makeArticleParams());

		assert.equal(await store.recordPrivateItemFailure({ url: PRIVATE_URL, notice: "gone" }), "not-found");
		assert.equal(await store.recordPrivateItemFailure({ url: URL, notice: "gone" }), "not-found");
	});

	it("records the section count on an owned row", async () => {
		const store = initInMemoryArticleStore();
		await store.savePrivateItem(SAVE);

		assert.equal(await store.recordPrivateItemSections({ url: PRIVATE_URL, sectionCount: 23 }), "recorded");

		const found = await store.findArticleById(ReaderArticleHashId.from(PRIVATE_URL), USER_A);
		assert.equal(found?.media?.sectionCount, 23);
	});

	it("answers not-found when recording sections on a missing, unowned or purged row", async () => {
		const store = initInMemoryArticleStore();
		await store.saveArticle(makeArticleParams());
		assert.equal(await store.recordPrivateItemSections({ url: PRIVATE_URL, sectionCount: 3 }), "not-found");
		assert.equal(await store.recordPrivateItemSections({ url: URL, sectionCount: 3 }), "not-found");

		await store.savePrivateItem(SAVE);
		await store.setPurgedAt({ url: PRIVATE_URL, at: new Date("2026-11-05T11:00:00.000Z") });

		assert.equal(await store.recordPrivateItemSections({ url: PRIVATE_URL, sectionCount: 3 }), "not-found");
	});

	it("records the transcript outcome on an owned row", async () => {
		const store = initInMemoryArticleStore();
		await store.savePrivateItem(SAVE);

		assert.equal(await store.recordTranscriptOutcome({ url: PRIVATE_URL, transcript: "no-speech" }), "recorded");

		const found = await store.findArticleById(ReaderArticleHashId.from(PRIVATE_URL), USER_A);
		assert.equal(found?.media?.transcript, "no-speech");
	});

	it("answers not-found when recording a transcript outcome on a missing, unowned or purged row", async () => {
		const store = initInMemoryArticleStore();
		await store.saveArticle(makeArticleParams());
		assert.equal(await store.recordTranscriptOutcome({ url: PRIVATE_URL, transcript: "no-speech" }), "not-found");
		assert.equal(await store.recordTranscriptOutcome({ url: URL, transcript: "no-speech" }), "not-found");

		await store.savePrivateItem(SAVE);
		await store.setPurgedAt({ url: PRIVATE_URL, at: new Date("2026-11-05T11:00:00.000Z") });

		assert.equal(await store.recordTranscriptOutcome({ url: PRIVATE_URL, transcript: "transcript-failed" }), "not-found");
	});

	it("records an enclosure that findArticleById then returns on the owned row", async () => {
		const store = initInMemoryArticleStore();
		await store.savePrivateItem(SAVE);
		const enclosure = EnclosureSchema.parse({
			object: `objects/sha256/${"b".repeat(64)}/1`,
			mediaType: "audio/mp4",
			durationSeconds: 2820,
		});

		assert.equal(await store.setArticleEnclosure({ url: PRIVATE_URL, enclosure }), "recorded");

		const found = await store.findArticleById(ReaderArticleHashId.from(PRIVATE_URL), USER_A);
		assert.deepEqual(found?.enclosure, enclosure);
		assert.equal(found?.ownerUserId, USER_A);
	});

	it("answers not-found when recording an enclosure on an unknown, unowned or purged row", async () => {
		const store = initInMemoryArticleStore();
		const enclosure = EnclosureSchema.parse({
			object: `objects/sha256/${"b".repeat(64)}/1`,
			mediaType: "audio/mpeg",
			durationSeconds: 60,
		});
		await store.saveArticle(makeArticleParams());
		assert.equal(await store.setArticleEnclosure({ url: PRIVATE_URL, enclosure }), "not-found");
		assert.equal(await store.setArticleEnclosure({ url: URL, enclosure }), "not-found");

		await store.savePrivateItem(SAVE);
		await store.setPurgedAt({ url: PRIVATE_URL, at: new Date("2026-11-05T11:00:00.000Z") });

		assert.equal(await store.setArticleEnclosure({ url: PRIVATE_URL, enclosure }), "not-found");
	});
});

describe("queue row keys", () => {
	it("finds a default and a readlist queue row under the normalised key of a raw candidate", async () => {
		const store = await openReadlistsIn(initInMemoryArticleStore());
		await store.saveArticle(makeArticleParams());
		await store.saveReadlistArticle({ ...makeArticleParams(), readlist: WORK });

		const keys = await store.findQueueRowKeys({ userId: USER_A, urls: ["https://example.com/article#top"] });

		expect(keys).toEqual([
			{ userId: USER_A, url: "example.com/article" },
			{ userId: `${USER_A}#queue/work`, url: "example.com/article" },
		]);
	});

	it("finds no queue row of another reader", async () => {
		const store = initInMemoryArticleStore();
		await store.saveArticle(makeArticleParams());

		expect(await store.findQueueRowKeys({ userId: USER_B, urls: [URL] })).toEqual([]);
	});

	it("answers whether a queue row is still there", async () => {
		const store = await openReadlistsIn(initInMemoryArticleStore());
		await store.saveReadlistArticle({ ...makeArticleParams(), readlist: WORK });

		expect(store.hasQueueRow({ userId: `${USER_A}#queue/work`, url: "example.com/article" })).toBe(true);
		expect(store.hasQueueRow({ userId: USER_A, url: "example.com/article" })).toBe(false);
		expect(store.hasQueueRow({ userId: `${USER_A}#queue/work`, url: "example.com/other" })).toBe(false);
	});
});

describe("initInMemoryArticleStore readlist filing", () => {
	const ID = ReaderArticleHashId.from(URL);
	const past = () => new Date(Date.now() - 60_000);
	const future = () => new Date(Date.now() + 60_000);
	const filing = (overrides: Partial<Parameters<ReturnType<typeof initInMemoryArticleStore>["fileIntoLiveReadlist"]>[0]> = {}) => ({
		userId: USER_A,
		readlist: WORK,
		url: URL,
		savedAt: new Date(),
		provenance: { kind: "web" as const },
		requestedAt: future(),
		landsAs: { status: "unread" as const },
		...overrides,
	});
	const liveStore = async () => {
		const store = initInMemoryArticleStore();
		await store.createReadlistDefinition({ userId: USER_A, slug: WORK, label: "Work", createdAt: new Date() });
		await store.saveArticle(makeArticleParams());
		return store;
	};

	it("files an article held in All into a live readlist, unread", async () => {
		const store = await liveStore();

		expect(await store.fileIntoLiveReadlist(filing())).toEqual({ outcome: "filed" });

		expect(await store.findReadlistFiling({ userId: USER_A, readlist: WORK, url: URL })).toEqual(
			expect.objectContaining({ status: "unread" }),
		);
	});

	it("counts an automatic filing already marked read once its purpose is set", async () => {
		const store = await liveStore();
		await store.fileIntoLiveReadlist(filing({ landsAs: { status: "read", readAt: new Date() } }));
		await store.setSmartReadlistRule({ userId: USER_A, slug: WORK, purpose: "Read at work", effectiveAt: new Date() });
		expect(await store.countSmartReadlistArticles({ userId: USER_A, readlists: [WORK] })).toBe(1);
	});

	it("answers readlist-gone without a definition, and not-in-all without an All row", async () => {
		const noDefinition = initInMemoryArticleStore();
		await noDefinition.saveArticle(makeArticleParams());
		const noAllRow = initInMemoryArticleStore();
		await noAllRow.createReadlistDefinition({ userId: USER_A, slug: WORK, label: "Work", createdAt: new Date() });

		expect(await noDefinition.fileIntoLiveReadlist(filing())).toEqual({ outcome: "readlist-gone" });
		expect(await noAllRow.fileIntoLiveReadlist(filing())).toEqual({ outcome: "not-in-all" });
	});

	it("refuses a filing requested before the reader's removal, and allows one requested after it", async () => {
		const store = await liveStore();
		await store.saveReadlistArticle({ ...makeArticleParams(), readlist: WORK });
		await store.deleteReadlistArticle({ id: ID, userId: USER_A, readlist: WORK });

		expect(await store.fileIntoLiveReadlist(filing({ requestedAt: past() }))).toEqual({ outcome: "removed-after-request" });
		expect(await store.fileIntoLiveReadlist(filing({ requestedAt: future() }))).toEqual({ outcome: "filed" });
	});

	it("records a removal by URL as a marker too", async () => {
		const store = await liveStore();
		await store.saveReadlistArticle({ ...makeArticleParams(), readlist: WORK });

		expect(await store.deleteReadlistArticleByUrl({ userId: USER_A, readlist: WORK, url: URL })).toBe(true);

		expect(await store.fileIntoLiveReadlist(filing({ requestedAt: past() }))).toEqual({ outcome: "removed-after-request" });
	});

	it("answers a removal's whole-second marker under the URL as given, tracking parameters and all, and undefined before one", async () => {
		const store = await liveStore();
		const tracked = `${URL}?utm_source=newsletter`;
		expect(await store.findReadlistRemoval({ userId: USER_A, readlist: WORK, url: tracked })).toBeUndefined();
		await store.saveReadlistArticle({ ...makeArticleParams(), readlist: WORK });
		const before = toEventInstant(new Date());

		await store.deleteReadlistArticleByUrl({ userId: USER_A, readlist: WORK, url: URL });

		const removedAt = await store.findReadlistRemoval({ userId: USER_A, readlist: WORK, url: tracked });
		assert(removedAt !== undefined);
		expect(removedAt >= before).toBe(true);
		expect(removedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
	});

	it("records no marker for a purge, nor for an article absent from All", async () => {
		const store = await liveStore();
		await store.saveReadlistArticle({ ...makeArticleParams(), readlist: WORK });
		await store.purgeReadlistArticle({ id: ID, userId: USER_A, readlist: WORK });
		const other = "https://example.com/other";
		await store.saveReadlistArticle({ ...makeArticleParams({ url: other }), readlist: WORK });
		await store.deleteArticle(ReaderArticleHashId.from(other), USER_A);
		await store.deleteReadlistArticle({ id: ReaderArticleHashId.from(other), userId: USER_A, readlist: WORK });
		await store.saveArticle(makeArticleParams({ url: other }));

		expect(await store.fileIntoLiveReadlist(filing({ requestedAt: past() }))).toEqual({ outcome: "filed" });
		expect(await store.fileIntoLiveReadlist(filing({ url: other, requestedAt: past() }))).toEqual({ outcome: "filed" });
	});

	it("drops the markers with the All row, and with the account", async () => {
		const store = await liveStore();
		await store.saveReadlistArticle({ ...makeArticleParams(), readlist: WORK });
		await store.deleteReadlistArticle({ id: ID, userId: USER_A, readlist: WORK });
		await store.deleteArticle(ID, USER_A);
		await store.saveArticle(makeArticleParams());
		expect(await store.fileIntoLiveReadlist(filing({ requestedAt: past() }))).toEqual({ outcome: "filed" });

		await store.deleteReadlistArticle({ id: ID, userId: USER_A, readlist: WORK });
		await store.saveArticle(makeArticleParams({ userId: USER_B }));
		await store.saveReadlistArticle({ ...makeArticleParams({ userId: USER_B }), readlist: WORK });
		await store.deleteReadlistArticle({ id: ID, userId: USER_B, readlist: WORK });
		await store.deleteAllUserArticles(USER_A);
		await store.createReadlistDefinition({ userId: USER_A, slug: WORK, label: "Work", createdAt: new Date() });
		await store.saveArticle(makeArticleParams());
		expect(await store.fileIntoLiveReadlist(filing({ requestedAt: past() }))).toEqual({ outcome: "filed" });
	});

	it("answers newer-row-won when the readlist row holds a later save", async () => {
		const store = await liveStore();
		await store.saveReadlistArticle({ ...makeArticleParams({ savedAt: future() }), readlist: WORK });

		expect(await store.fileIntoLiveReadlist(filing({ savedAt: new Date() }))).toEqual({ outcome: "newer-row-won" });
	});

	it("lands a new row read under the read variant, and leaves an existing row alone", async () => {
		const store = await liveStore();
		const readAt = new Date("2026-11-03T10:02:00.000Z");

		expect(await store.fileIntoLiveReadlist(filing({ landsAs: { status: "read", readAt } }))).toEqual({ outcome: "filed" });
		expect(await store.findReadlistFiling({ userId: USER_A, readlist: WORK, url: URL })).toEqual(
			expect.objectContaining({ status: "read", readAt }),
		);
		expect(await store.fileIntoLiveReadlist(filing({ landsAs: { status: "read", readAt } }))).toEqual({
			outcome: "newer-row-won",
		});
	});

	it("answers no filing for a readlist that does not hold the article", async () => {
		const store = await liveStore();

		expect(
			await store.deleteReadlistArticle({ id: ReaderArticleHashId.from("https://example.com/unknown"), userId: USER_A, readlist: WORK }),
		).toBe(false);

		expect(await store.findReadlistFiling({ userId: USER_A, readlist: WORK, url: URL })).toBeUndefined();
	});
});

describe("initInMemoryArticleStore hand-picked marker", () => {
	const FIRST = new Date("2026-11-13T09:00:00.000Z");
	const SECOND = new Date("2026-11-13T10:00:00.000Z");
	const email = { kind: "email", senderEmail: "news@example.com" } as const;

	it("stamps handPickedAt on the first manual save and keeps it on a later one", async () => {
		const store = initInMemoryArticleStore();

		await store.saveArticle(makeArticleParams({ url: URL, savedAt: FIRST }));
		await store.saveArticle(makeArticleParams({ url: URL, savedAt: SECOND }));

		expect(store.readHandPickedAt({ userId: USER_A, url: URL })).toEqual(FIRST);
	});

	it("marks an existing unmarked row on a manual save", async () => {
		const store = initInMemoryArticleStore();

		await store.saveArticle(makeArticleParams({ url: URL, savedAt: FIRST, provenance: email, saveTrigger: "automatic" }));
		await store.saveArticle(makeArticleParams({ url: URL, savedAt: SECOND }));

		expect(store.readHandPickedAt({ userId: USER_A, url: URL })).toEqual(SECOND);
	});

	it("leaves a row an automatic save created unmarked", async () => {
		const store = initInMemoryArticleStore();

		await store.saveArticle(makeArticleParams({ url: URL, savedAt: FIRST, provenance: email, saveTrigger: "automatic" }));

		expect(store.readHandPickedAt({ userId: USER_A, url: URL })).toBeUndefined();
	});

	it("keeps a protected row's provenance on an automatic save while moving it up", async () => {
		const store = initInMemoryArticleStore();
		await store.saveArticle(makeArticleParams({ url: URL, savedAt: FIRST, provenance: { kind: "web" }, saveTrigger: "automatic" }));

		const { saved, createdUserArticle, wroteUserArticle } = await store.saveArticle(
			makeArticleParams({ url: URL, savedAt: SECOND, provenance: email, saveTrigger: "automatic" }),
		);

		expect(saved.provenance).toEqual({ kind: "web" });
		expect(saved.savedAt).toEqual(SECOND);
		expect({ createdUserArticle, wroteUserArticle }).toEqual({ createdUserArticle: false, wroteUserArticle: true });
	});

	it("keeps a hand-picked email row's provenance on an automatic save", async () => {
		const store = initInMemoryArticleStore();
		await store.saveArticle(makeArticleParams({ url: URL, savedAt: FIRST, provenance: email }));

		const { saved } = await store.saveArticle(
			makeArticleParams({ url: URL, savedAt: SECOND, provenance: { kind: "founder-seed" }, saveTrigger: "automatic" }),
		);

		expect(saved.provenance).toEqual(email);
	});

	it("restamps an unmarked email row's provenance on an automatic save", async () => {
		const store = initInMemoryArticleStore();
		await store.saveArticle(makeArticleParams({ url: URL, savedAt: FIRST, provenance: email, saveTrigger: "automatic" }));
		const other = { kind: "email", senderEmail: "other@example.com" } as const;

		const { saved } = await store.saveArticle(
			makeArticleParams({ url: URL, savedAt: SECOND, provenance: other, saveTrigger: "automatic" }),
		);

		expect(saved.provenance).toEqual(other);
	});

	it("never marks a readlist row", async () => {
		const store = await openReadlistsIn(initInMemoryArticleStore());
		const { saveTrigger: _saveTrigger, ...params } = makeArticleParams({ url: URL, savedAt: FIRST });

		await store.saveReadlistArticle({ ...params, readlist: WORK });

		expect(store.readHandPickedAt({ userId: USER_A, url: URL })).toBeUndefined();
	});

	it("carries the trigger through a save as requested", async () => {
		const store = initInMemoryArticleStore();

		await store.saveArticleAsRequested({ ...makeArticleParams({ url: URL, savedAt: FIRST }), requestedAt: FIRST });

		expect(store.readHandPickedAt({ userId: USER_A, url: URL })).toEqual(FIRST);
	});

	it("marks an automatic email row on a manual keeping-position save without moving or restamping it", async () => {
		const store = initInMemoryArticleStore();
		await store.saveArticle(makeArticleParams({ url: URL, savedAt: FIRST, provenance: email, saveTrigger: "automatic" }));

		const { saved, createdUserArticle, wroteUserArticle } = await store.saveArticleKeepingPosition(
			makeArticleParams({ url: URL, savedAt: SECOND, provenance: { kind: "upload" } }),
		);

		expect(saved.savedAt).toEqual(FIRST);
		expect(saved.status).toBe("unread");
		expect(saved.provenance).toEqual(email);
		expect({ createdUserArticle, wroteUserArticle }).toEqual({ createdUserArticle: false, wroteUserArticle: false });
		expect(store.readHandPickedAt({ userId: USER_A, url: URL })).toEqual(SECOND);
	});

	it("keeps the first stamp on a second manual keeping-position save", async () => {
		const store = initInMemoryArticleStore();
		const THIRD = new Date("2026-11-13T11:00:00.000Z");
		await store.saveArticle(makeArticleParams({ url: URL, savedAt: FIRST, provenance: email, saveTrigger: "automatic" }));

		await store.saveArticleKeepingPosition(makeArticleParams({ url: URL, savedAt: SECOND }));
		await store.saveArticleKeepingPosition(makeArticleParams({ url: URL, savedAt: THIRD }));

		expect(store.readHandPickedAt({ userId: USER_A, url: URL })).toEqual(SECOND);
	});

	it("leaves the row unmarked on an automatic keeping-position save", async () => {
		const store = initInMemoryArticleStore();
		await store.saveArticle(makeArticleParams({ url: URL, savedAt: FIRST, provenance: email, saveTrigger: "automatic" }));

		await store.saveArticleKeepingPosition(makeArticleParams({ url: URL, savedAt: SECOND, saveTrigger: "automatic" }));

		expect(store.readHandPickedAt({ userId: USER_A, url: URL })).toBeUndefined();
	});

	it("marks the row on a manual save that loses to a newer save", async () => {
		const store = initInMemoryArticleStore();
		await store.saveArticle(makeArticleParams({ url: URL, savedAt: SECOND, provenance: email, saveTrigger: "automatic" }));

		const { wroteUserArticle } = await store.saveArticle(makeArticleParams({ url: URL, savedAt: FIRST }));

		expect(wroteUserArticle).toBe(false);
		expect(store.readHandPickedAt({ userId: USER_A, url: URL })).toEqual(FIRST);
	});

	it("keeps the first stamp when a later manual save loses to a newer save", async () => {
		const store = initInMemoryArticleStore();
		await store.saveArticle(makeArticleParams({ url: URL, savedAt: SECOND }));

		await store.saveArticle(makeArticleParams({ url: URL, savedAt: FIRST }));

		expect(store.readHandPickedAt({ userId: USER_A, url: URL })).toEqual(SECOND);
	});

});

describe("initInMemoryArticleStore held newsletter links", () => {
	const SAVED = new Date("2026-11-20T00:00:00.000Z");
	const CUTOFF = new Date("2026-12-01T00:00:00.000Z");
	const NOW = new Date("2026-12-02T00:00:00.000Z");
	const JOB = SavedLinksJobIdSchema.parse("2026-12-02T00:00:00.000Z-job");
	const KEY = ArticleResourceUniqueId.parse(URL).value;
	const email = { kind: "email", senderEmail: "news@example.com" } as const;
	const hold = { userId: USER_A, jobId: JOB, storedKey: KEY, cutoff: CUTOFF, senders: { kind: "all" } as const, readlists: [], kind: "link" as const, now: NOW };

	async function storeWithEmailLink() {
		const store = initInMemoryArticleStore();
		await store.saveArticle(makeArticleParams({ savedAt: SAVED, provenance: email, saveTrigger: "automatic" }));
		return store;
	}

	it("moves a link to the hold and restores it with every attribute and a restore time", async () => {
		const store = await storeWithEmailLink();
		const before = await store.findArticleByUrl(URL, viewerFor(USER_A));

		expect(await store.moveNewsletterLinkToHold(hold)).toEqual({ outcome: "held" });
		expect(await store.moveNewsletterLinkToHold(hold)).toEqual({ outcome: "not-selected" });
		const link = await store.findHeldLink({ userId: USER_A, storedKey: KEY, now: NOW });
		assert(link);
		expect(link).toMatchObject({ storedKey: KEY, jobId: JOB, removedAt: NOW, senderEmail: "news@example.com" });
		expect(await store.hasHeldLinks({ userId: USER_A, now: NOW })).toBe(true);
		expect(await store.hasHeldLinks({ userId: USER_A, now: link.expiresAt })).toBe(false);
		const pages: unknown[] = [];
		await store.forEachHeldLinkPage({ userId: USER_A, now: NOW, onPage: async (links) => void pages.push(links) });
		expect(pages).toEqual([[link]]);

		expect(await store.restoreHeldLink({ userId: USER_A, heldKey: link.heldKey, now: NOW })).toEqual({ outcome: "restored", storedKey: link.storedKey });
		expect(await store.findArticleByUrl(URL, viewerFor(USER_A))).toEqual(before);
		expect(await store.moveNewsletterLinkToHold(hold)).toEqual({ outcome: "skipped", reason: "changed" });
		expect(await store.restoreHeldLink({ userId: USER_A, heldKey: link.heldKey, now: NOW })).toEqual({ outcome: "gone" });
	});

	it("keeps the newsletter senders through a hold and its restore", async () => {
		const store = await storeWithEmailLink();
		await store.recordEmailSender({ userId: USER_A, url: URL, readlist: DEFAULT_READLIST_SLUG, senderEmail: "another@example.com" });

		expect(await store.moveNewsletterLinkToHold(hold)).toEqual({ outcome: "held" });
		const link = await store.findHeldLink({ userId: USER_A, storedKey: KEY, now: NOW });
		assert(link);
		expect(await store.restoreHeldLink({ userId: USER_A, heldKey: link.heldKey, now: NOW })).toEqual({ outcome: "restored", storedKey: link.storedKey });

		expect((await store.findArticleById(ReaderArticleHashId.from(URL), USER_A))?.emailSenders).toEqual(["another@example.com", "news@example.com"]);
	});

	it("skips a read link and leaves a link held when its article is purged or the reader saved it again", async () => {
		const store = await storeWithEmailLink();
		const saved = await store.findArticleByUrl(URL, viewerFor(USER_A));
		assert(saved);
		await store.updateArticleStatus(saved.id, USER_A, "read");
		expect(await store.moveNewsletterLinkToHold(hold)).toEqual({ outcome: "skipped", reason: "read" });
		await store.updateArticleStatus(saved.id, USER_A, "unread");
		await store.moveNewsletterLinkToHold(hold);
		const link = await store.findHeldLink({ userId: USER_A, storedKey: KEY, now: NOW });
		assert(link);

		await store.saveArticle(makeArticleParams({ savedAt: NOW }));
		expect(await store.restoreHeldLink({ userId: USER_A, heldKey: link.heldKey, now: NOW })).toEqual({ outcome: "already-in-all" });
		await store.setPurgedAt({ url: URL, at: NOW });
		expect(await store.restoreHeldLink({ userId: USER_A, heldKey: link.heldKey, now: NOW })).toEqual({ outcome: "unrestorable" });
	});

	it("holds the link's readlist copies and restores each to a readlist that still exists", async () => {
		const store = await storeWithEmailLink();
		const kept = ReadlistSlugSchema.parse("kept");
		const deleted = ReadlistSlugSchema.parse("deleted");
		for (const readlist of [kept, deleted]) {
			await store.createReadlistDefinition({ userId: USER_A, slug: readlist, label: readlist, createdAt: SAVED });
			await store.saveReadlistArticle({ ...makeArticleParams({ savedAt: SAVED, provenance: email }), readlist });
		}
		const inReadlist = async (readlist: ReadlistSlug) =>
			(await store.listUserSavesForUrls({ userId: USER_A, urls: [URL], readlists: [readlist] })).get(URL)?.length;

		expect(await store.moveNewsletterLinkToHold({ ...hold, readlists: [kept, deleted] })).toEqual({ outcome: "held" });
		expect(await inReadlist(kept)).toBe(0);
		expect(await inReadlist(deleted)).toBe(0);

		await store.deleteReadlistDefinition({ userId: USER_A, slug: deleted });
		const link = await store.findHeldLink({ userId: USER_A, storedKey: KEY, now: NOW });
		assert(link);
		expect(await store.restoreHeldLink({ userId: USER_A, heldKey: link.heldKey, now: NOW })).toEqual({ outcome: "restored", storedKey: link.storedKey });
		expect(await inReadlist(kept)).toBe(1);
		expect(await inReadlist(deleted)).toBe(0);
	});

	it("lets a failed saved-links job be finished again as completed", async () => {
		const store = initInMemoryArticleStore();
		await store.requestSavedLinksJob({ userId: USER_A, jobId: JOB, action: "remove", requestedAt: NOW });
		const finish = { userId: USER_A, jobId: JOB, counts: { held: 1 }, finishedAt: NOW } as const;

		expect(await store.finishSavedLinksJob({ ...finish, state: "failed" })).toEqual({ outcome: "recorded" });
		expect(await store.finishSavedLinksJob({ ...finish, state: "completed" })).toEqual({ outcome: "recorded" });
		expect(await store.findSavedLinksJob({ userId: USER_A })).toMatchObject({ state: "completed" });
	});

	it("leaves in All a newsletter link from a sender the reader did not choose", async () => {
		const store = await storeWithEmailLink();
		const senders = { kind: "chosen", senderEmails: ["other@example.com"] } as const;

		expect(await store.moveNewsletterLinkToHold({ ...hold, senders })).toEqual({ outcome: "not-selected" });
		expect(await store.findArticleByUrl(URL, viewerFor(USER_A))).toBeDefined();
	});

	it("lists a held link's URL and leaves nothing behind when the account is deleted", async () => {
		const store = await storeWithEmailLink();
		await store.moveNewsletterLinkToHold(hold);
		await store.requestSavedLinksJob({ userId: USER_A, jobId: JOB, action: "remove", requestedAt: NOW });

		expect(await store.listUserArticleUrls(USER_A)).toEqual([URL]);
		await store.deleteAllUserArticles(USER_A);
		expect(await store.listUserArticleUrls(USER_A)).toEqual([]);
		expect(await store.hasHeldLinks({ userId: USER_A, now: NOW })).toBe(false);
		expect(await store.findSavedLinksJob({ userId: USER_A })).toBeUndefined();
	});

	it("runs one saved-links job at a time and refuses writes from a job that no longer holds the row", async () => {
		const store = initInMemoryArticleStore();
		const other = SavedLinksJobIdSchema.parse("other-job");
		const job = { userId: USER_A, jobId: JOB, action: "remove", requestedAt: NOW } as const;

		expect(await store.recordSavedLinksJobProgress({ userId: USER_A, jobId: JOB, counts: {} })).toEqual({ outcome: "stale" });
		expect(await store.requestSavedLinksJob(job)).toEqual({ outcome: "claimed" });
		expect(await store.withdrawSavedLinksJob({ userId: USER_A, jobId: other })).toEqual({ outcome: "stale" });
		expect(await store.recordSavedLinksJobProgress({ userId: USER_A, jobId: JOB, counts: { held: 1 } })).toEqual({
			outcome: "recorded",
		});
		expect(await store.requestSavedLinksJob({ ...job, jobId: other })).toMatchObject({ outcome: "busy", job: { jobId: JOB } });
		expect(await store.withdrawSavedLinksJob({ userId: USER_A, jobId: JOB })).toEqual({ outcome: "stale" });
		const finish = { userId: USER_A, state: "completed", counts: { held: 2 }, finishedAt: NOW } as const;
		expect(await store.finishSavedLinksJob({ ...finish, jobId: other })).toEqual({ outcome: "stale" });
		expect(await store.finishSavedLinksJob({ ...finish, jobId: JOB })).toEqual({ outcome: "recorded" });
		expect(await store.finishSavedLinksJob({ ...finish, jobId: JOB, state: "failed", counts: {} })).toEqual({ outcome: "stale" });
		expect(await store.recordSavedLinksJobProgress({ userId: USER_A, jobId: JOB, counts: {} })).toEqual({ outcome: "stale" });
		expect(await store.findSavedLinksJob({ userId: USER_A })).toEqual({
			jobId: JOB,
			action: "remove",
			state: "completed",
			requestedAt: NOW,
			counts: { held: 2 },
			finishedAt: NOW,
		});

		expect(await store.requestSavedLinksJob({ ...job, jobId: other })).toEqual({ outcome: "claimed" });
		expect(await store.withdrawSavedLinksJob({ userId: USER_A, jobId: other })).toEqual({ outcome: "withdrawn" });
		expect(await store.findSavedLinksJob({ userId: USER_A })).toBeUndefined();
	});

	it("lets any saved-links job replace an open count, and keeps a count out while a removal runs", async () => {
		const store = initInMemoryArticleStore();
		const count = SavedLinksJobIdSchema.parse("job-count");
		const counted = {
			cutoff: NOW,
			issues: { selected: 1, bySender: [{ senderEmail: "dan@tldr.tech", count: 1 }], skipped: { read: 0, highlighted: 0 } },
			summary: {
				selected: 2,
				bySender: [{ senderEmail: "dan@tldr.tech", count: 2 }],
				skipped: { read: 0, highlighted: 0, changed: 0, unreadable: 0 },
				earliestEmailSave: undefined,
			},
			held: { bySender: [], unrestorable: [] },
		};
		expect(await store.requestSavedLinksJob({ userId: USER_A, jobId: count, action: "count", requestedAt: NOW })).toEqual({
			outcome: "claimed",
		});
		expect(await store.recordCountedNewsletterLinks({ userId: USER_A, jobId: count, counted })).toEqual({ outcome: "recorded" });
		expect((await store.findSavedLinksJob({ userId: USER_A }))?.counted).toEqual(counted);

		expect(await store.requestSavedLinksJob({ userId: USER_A, jobId: JOB, action: "remove", requestedAt: NOW })).toEqual({
			outcome: "claimed",
		});
		expect((await store.findSavedLinksJob({ userId: USER_A }))?.counted).toBeUndefined();
		expect(await store.recordCountedNewsletterLinks({ userId: USER_A, jobId: count, counted })).toEqual({ outcome: "stale" });
		expect(await store.requestSavedLinksJob({ userId: USER_A, jobId: count, action: "count", requestedAt: NOW })).toMatchObject({
			outcome: "busy",
		});

		await store.finishSavedLinksJob({ userId: USER_A, jobId: JOB, state: "completed", counts: {}, finishedAt: NOW });
		expect(await store.recordCountedNewsletterLinks({ userId: USER_A, jobId: JOB, counted })).toEqual({ outcome: "stale" });
	});

	it("resumes a failed saved-links job that still holds the row", async () => {
		const store = initInMemoryArticleStore();
		await store.requestSavedLinksJob({ userId: USER_A, jobId: JOB, action: "remove", requestedAt: NOW });
		await store.finishSavedLinksJob({ userId: USER_A, jobId: JOB, state: "failed", counts: { held: 1 }, finishedAt: NOW });

		expect(await store.recordSavedLinksJobProgress({ userId: USER_A, jobId: JOB, counts: { held: 2 } })).toEqual({
			outcome: "recorded",
		});
		expect(await store.findSavedLinksJob({ userId: USER_A })).toEqual({
			jobId: JOB,
			action: "remove",
			state: "running",
			requestedAt: NOW,
			counts: { held: 2 },
		});
	});
});

describe("findUnrestorableArticles", () => {
	it("finds the stored keys whose article is gone or purged", async () => {
		const store = initInMemoryArticleStore();
		const params = makeArticleParams();
		for (const url of ["https://a.com/kept", "https://a.com/purged"]) {
			await store.saveArticleGlobally({ url, metadata: params.metadata, estimatedReadTime: params.estimatedReadTime, savedAt: new Date("2026-07-17T10:00:00.000Z") });
		}
		await store.setPurgedAt({ url: "https://a.com/purged", at: new Date("2026-07-18T10:00:00.000Z") });

		const found = await store.findUnrestorableArticles({ storedKeys: ["a.com/kept", "a.com/purged", "a.com/missing"] });

		expect([...found].sort()).toEqual(["a.com/missing", "a.com/purged"]);
	});
});

describe("findKeysInAll", () => {
	it("finds the stored keys the reader has in All", async () => {
		const store = initInMemoryArticleStore();
		await store.saveArticle(makeArticleParams({ url: "https://a.com/saved" }));

		const found = await store.findKeysInAll({ userId: USER_A, storedKeys: ["a.com/saved", "a.com/other"] });

		expect([...found]).toEqual(["a.com/saved"]);
	});
});

describe("findOriginalUrls", () => {
	it("maps each stored key to its article's original URL and leaves out a key with no article", async () => {
		const store = initInMemoryArticleStore();
		await store.saveArticleGlobally({
			url: "https://Example.com/Post?ref=1",
			metadata: makeArticleParams().metadata,
			estimatedReadTime: makeArticleParams().estimatedReadTime,
			savedAt: new Date("2026-07-17T10:00:00.000Z"),
		});
		const storedKey = ArticleResourceUniqueId.parse("https://Example.com/Post?ref=1").value;

		const found = await store.findOriginalUrls({ storedKeys: [storedKey, "missing.com/x"] });

		expect([...found.entries()]).toEqual([[storedKey, "https://Example.com/Post?ref=1"]]);
	});
});

describe("findHeldLinkIdentities", () => {
	it("answers each stored key with its article's recorded original URL, or missing when no article is stored", async () => {
		const store = initInMemoryArticleStore();
		await store.saveArticleGlobally({
			url: "https://Example.com/Post?ref=1",
			metadata: makeArticleParams().metadata,
			estimatedReadTime: makeArticleParams().estimatedReadTime,
			savedAt: new Date("2026-07-17T10:00:00.000Z"),
		});
		const storedKey = ArticleResourceUniqueId.parse("https://Example.com/Post?ref=1").value;

		const found = await store.findHeldLinkIdentities({ userId: USER_A, storedKeys: [storedKey, "missing.com/x"] });

		expect([...found.entries()]).toEqual([
			[storedKey, { kind: "recorded", originalUrl: "https://Example.com/Post?ref=1" }],
			["missing.com/x", { kind: "unresolved", gap: "missing" }],
		]);
	});
});

describe("initInMemoryArticleStore smart readlists", () => {
	const KEY = ArticleResourceUniqueId.parse(URL).value;
	const HOME = ReadlistSlugSchema.parse("home");
	const EFFECTIVE_AT = new Date("2026-11-20T08:00:00.000Z");
	const rule = { userId: USER_A, slug: WORK, purpose: "Essays on shipping.", effectiveAt: EFFECTIVE_AT };
	const ROW_SAVED_AT = new Date("2026-11-20T09:00:00.000Z");
	const accepted = (overrides: Partial<AcceptedSmartFiling> = {}): AcceptedSmartFiling => ({
		revision: 1,
		requestedAt: new Date(Date.now() + 60_000),
		rowSavedAt: ROW_SAVED_AT,
		sharedSavedAt: new Date("2100-01-01T00:00:00.000Z"),
		...overrides,
	});
	const filing = (overrides: Partial<AcceptedSmartFiling> = {}) => ({
		userId: USER_A,
		readlist: WORK,
		url: URL,
		provenance: { kind: "web" as const },
		landsAs: { status: "unread" as const },
		filing: accepted(overrides),
	});
	const storeWithWork = async () => {
		const store = initInMemoryArticleStore();
		await store.createReadlistDefinition({ userId: USER_A, slug: WORK, label: "Work", createdAt: new Date() });
		return store;
	};

	it("creates a readlist with manual filing", async () => {
		const store = await storeWithWork();

		const [definition] = await store.listReadlistDefinitions(USER_A);

		expect(definition?.filing).toEqual({ mode: "manual" });
	});

	it("bumps the rule revision on every set, storing the purpose and effective instant", async () => {
		const store = await storeWithWork();

		expect(await store.setSmartReadlistRule(rule)).toEqual({ kind: "set", revision: 1 });
		expect(await store.setSmartReadlistRule({ ...rule, purpose: "Essays on teams." })).toEqual({ kind: "set", revision: 2 });

		const [definition] = await store.listReadlistDefinitions(USER_A);
		expect(definition?.filing).toEqual({ mode: "smart", purpose: "Essays on teams.", revision: 2, effectiveAt: EFFECTIVE_AT });
	});

	it("answers readlist-gone when setting a rule on a readlist with no definition", async () => {
		expect(await initInMemoryArticleStore().setSmartReadlistRule(rule)).toEqual({ kind: "readlist-gone" });
	});

	it("turns a smart readlist back to a regular one, bumping the revision and keeping its purpose aside", async () => {
		const store = await storeWithWork();
		await store.setSmartReadlistRule(rule);

		expect(await store.turnOffSmartReadlistMatching({ userId: USER_A, slug: WORK })).toEqual({ turnedOff: true });
		expect(await store.turnOffSmartReadlistMatching({ userId: USER_A, slug: WORK })).toEqual({ turnedOff: false });

		const [definition] = await store.listReadlistDefinitions(USER_A);
		expect(definition?.filing).toEqual({ mode: "manual", keptPurpose: rule.purpose });
		expect(Object.keys(definition ?? {}).sort()).toEqual(["createdAt", "filing", "label", "slug"]);
	});

	it("continues the revision past a turn-off when the readlist becomes smart again, and drops the purpose it kept aside", async () => {
		const store = await storeWithWork();
		expect(await store.setSmartReadlistRule(rule)).toEqual({ kind: "set", revision: 1 });
		await store.turnOffSmartReadlistMatching({ userId: USER_A, slug: WORK });

		expect(await store.setSmartReadlistRule({ ...rule, purpose: "Essays on teams." })).toEqual({ kind: "set", revision: 3 });

		const [definition] = await store.listReadlistDefinitions(USER_A);
		expect(definition?.filing).toEqual({ mode: "smart", purpose: "Essays on teams.", revision: 3, effectiveAt: EFFECTIVE_AT });
		await store.turnOffSmartReadlistMatching({ userId: USER_A, slug: WORK });
		expect((await store.listReadlistDefinitions(USER_A))[0]?.filing).toEqual({ mode: "manual", keptPurpose: "Essays on teams." });
	});

	it("files a smart match only under the readlist's current rule revision, recording the accepted filing", async () => {
		const store = await storeWithWork();
		await store.saveArticle(makeArticleParams());

		expect(await store.fileSmartReadlistMatch(filing({ revision: 1 }))).toEqual({ outcome: "smart-rule-changed" });
		await store.setSmartReadlistRule(rule);
		await store.setSmartReadlistRule(rule);
		expect(await store.fileSmartReadlistMatch(filing({ revision: 1 }))).toEqual({ outcome: "smart-rule-changed" });
		const kept = filing({ revision: 2 });
		expect(await store.fileSmartReadlistMatch(kept)).toEqual({ outcome: "filed", filing: kept.filing });
		expect(await initInMemoryArticleStore().fileSmartReadlistMatch(kept)).toEqual({ outcome: "smart-rule-changed" });

		expect(await store.findReadlistFiling({ userId: USER_A, readlist: WORK, url: URL })).toEqual(
			expect.objectContaining({ savedAt: ROW_SAVED_AT, status: "unread" }),
		);
		expect(await store.findSmartMatchRevisions({ userId: USER_A, storedKey: KEY })).toEqual(
			expect.objectContaining({ filings: new Map([[WORK, kept.filing]]) }),
		);
	});

	it("answers not-in-all and removed-after-request for a smart filing", async () => {
		const store = await storeWithWork();
		await store.setSmartReadlistRule(rule);

		expect(await store.fileSmartReadlistMatch(filing())).toEqual({ outcome: "not-in-all" });
		await store.saveArticle(makeArticleParams());
		await store.deleteReadlistArticleByUrl({ userId: USER_A, readlist: WORK, url: URL });
		expect(await store.fileSmartReadlistMatch(filing({ requestedAt: new Date(Date.now() - 60_000) }))).toEqual({
			outcome: "removed-after-request",
		});
	});

	it("refuses a smart filing only when a bulk removal from the readlist is later than its request, and writes nothing then", async () => {
		const store = await storeWithWork();
		await store.setSmartReadlistRule(rule);
		await store.saveArticle(makeArticleParams());
		const removedAt = new Date("2026-11-20T10:00:00.500Z");
		await store.fileSmartReadlistMatch(filing({ requestedAt: ROW_SAVED_AT }));
		assert(store.holdBulkArticle(USER_A, URL, removedAt, WORK));
		const before = await store.findSmartMatchRevisions({ userId: USER_A, storedKey: KEY });

		const overtaken = filing({ requestedAt: new Date(removedAt.getTime() - 1) });
		expect(await store.fileSmartReadlistMatch(overtaken)).toEqual({ outcome: "removed-after-request" });
		expect(await store.findReadlistFiling({ userId: USER_A, readlist: WORK, url: URL })).toBeUndefined();
		expect(await store.findSmartMatchRevisions({ userId: USER_A, storedKey: KEY })).toEqual(before);

		const asked = filing({ requestedAt: removedAt });
		expect(await store.fileSmartReadlistMatch(asked)).toEqual({ outcome: "filed", filing: asked.filing });
	});

	it("answers from a copy a bulk removal gave back before it looks at the removal, unless the filing would move that copy", async () => {
		const store = await storeWithWork();
		await store.setSmartReadlistRule(rule);
		await store.saveArticle(makeArticleParams());
		const first = filing({ requestedAt: ROW_SAVED_AT });
		await store.fileSmartReadlistMatch(first);
		const undo = store.holdBulkArticle(USER_A, URL, new Date("2026-11-20T10:00:00.000Z"), WORK);
		assert(undo?.());

		expect(await store.fileSmartReadlistMatch(first)).toEqual({ outcome: "filed", filing: first.filing });
		const later = filing({ requestedAt: ROW_SAVED_AT, rowSavedAt: new Date("2026-11-20T09:30:00.000Z") });
		expect(await store.fileSmartReadlistMatch({ ...later, landsAs: { status: "read", readAt: ROW_SAVED_AT } })).toEqual({
			outcome: "newer-row-won",
		});
		expect(await store.fileSmartReadlistMatch(later)).toEqual({ outcome: "removed-after-request" });
		expect(await store.findReadlistFiling({ userId: USER_A, readlist: WORK, url: URL })).toEqual(
			expect.objectContaining({ savedAt: ROW_SAVED_AT }),
		);
	});

	it("answers a lost readlist-row race with the accepted filing of the same membership, and newer-row-won otherwise", async () => {
		const store = await storeWithWork();
		await store.setSmartReadlistRule(rule);
		await store.saveArticle(makeArticleParams());
		const first = filing();
		await store.fileSmartReadlistMatch(first);

		expect(
			await store.fileSmartReadlistMatch(
				filing({ requestedAt: first.filing.requestedAt, sharedSavedAt: new Date("2100-02-01T00:00:00.000Z") }),
			),
		).toEqual({
			outcome: "filed",
			filing: first.filing,
		});
		expect(await store.fileSmartReadlistMatch(filing({ requestedAt: new Date(Date.now() + 120_000) }))).toEqual({
			outcome: "newer-row-won",
		});
	});

	it("completes an accepted filing's shared timestamp once, keeping a later one and a missing row", async () => {
		const store = await storeWithWork();
		await store.setSmartReadlistRule(rule);
		await store.saveArticle(makeArticleParams());
		const kept = filing();
		await store.fileSmartReadlistMatch(kept);
		const completion = { userId: USER_A, readlist: WORK, url: URL, filing: kept.filing };

		expect(await store.completeSmartReadlistFiling(completion)).toEqual({ outcome: "filed", shared: "updated" });
		expect((await store.findArticleByUrl(URL))?.savedAt).toEqual(kept.filing.sharedSavedAt);
		expect(await store.completeSmartReadlistFiling(completion)).toEqual({ outcome: "filed", shared: "already-later" });
		await store.deleteArticleRow(URL);
		expect(await store.completeSmartReadlistFiling(completion)).toEqual({ outcome: "filed", shared: "article-missing" });
	});

	it("refuses to complete a filing whose rule, save, removal, accepted filing or membership changed", async () => {
		const store = await storeWithWork();
		await store.setSmartReadlistRule(rule);
		await store.saveArticle(makeArticleParams());
		const kept = filing();
		await store.fileSmartReadlistMatch(kept);
		const completion = { userId: USER_A, readlist: WORK, url: URL, filing: kept.filing };

		expect(await store.completeSmartReadlistFiling({ ...completion, filing: accepted({ rowSavedAt: new Date(0) }) })).toEqual({
			outcome: "newer-row-won",
		});
		await store.fileIntoLiveReadlist({
			userId: USER_A,
			readlist: WORK,
			url: URL,
			savedAt: new Date(ROW_SAVED_AT.getTime() + 1),
			provenance: { kind: "web" },
			requestedAt: new Date(),
			landsAs: { status: "unread" },
		});
		expect(await store.completeSmartReadlistFiling(completion)).toEqual({ outcome: "newer-row-won" });
		await store.deleteReadlistArticleByUrl({ userId: USER_A, readlist: WORK, url: URL });
		expect(
			await store.completeSmartReadlistFiling({ ...completion, filing: accepted({ requestedAt: new Date(Date.now() - 60_000) }) }),
		).toEqual({ outcome: "removed-after-request" });
		await store.deleteAllUserArticles(USER_A);
		await store.createReadlistDefinition({ userId: USER_A, slug: WORK, label: "Work", createdAt: new Date() });
		expect(await store.setSmartReadlistRule(rule)).toEqual({ kind: "set", revision: 1 });
		expect(await store.completeSmartReadlistFiling(completion)).toEqual({ outcome: "not-in-all" });
		expect(
			await store.completeSmartReadlistFiling({ ...completion, filing: accepted({ revision: 2 }) }),
		).toEqual({ outcome: "smart-rule-changed" });
		await store.saveArticle(makeArticleParams());
		expect(await store.completeSmartReadlistFiling(completion)).toEqual({ outcome: "newer-row-won" });
	});

	it("records a readlist's match revision only upward, and only on a row in All", async () => {
		const store = initInMemoryArticleStore();
		const marker = { userId: USER_A, storedKey: KEY, readlist: WORK, revision: 2 };
		expect(await store.recordSmartMatchRevision(marker)).toEqual({ recorded: false });
		expect(await store.findSmartMatchRevisions({ userId: USER_A, storedKey: KEY })).toEqual({ kind: "not-in-all" });
		const savedAt = new Date("2026-11-20T00:00:00.000Z");
		await store.saveArticle(makeArticleParams({ savedAt }));

		expect(await store.recordSmartMatchRevision(marker)).toEqual({ recorded: true });
		expect(await store.recordSmartMatchRevision(marker)).toEqual({ recorded: false });
		expect(await store.recordSmartMatchRevision({ ...marker, revision: 1 })).toEqual({ recorded: false });
		expect(await store.recordSmartMatchRevision({ ...marker, readlist: HOME, revision: 1 })).toEqual({ recorded: true });

		expect(await store.findSmartMatchRevisions({ userId: USER_A, storedKey: KEY })).toEqual({
			kind: "in-all",
			savedAt,
			revisions: new Map([
				[WORK, 2],
				[HOME, 1],
			]),
			filings: new Map(),
		});
	});

	it("forgets the markers when the All row is deleted, held, or the account's articles are deleted", async () => {
		const store = initInMemoryArticleStore();
		const other = "https://example.com/other";
		const otherKey = ArticleResourceUniqueId.parse(other).value;
		const saved = await store.saveArticle(makeArticleParams());
		await store.saveArticle(makeArticleParams({ url: other }));
		await store.saveArticle(makeArticleParams({ userId: USER_B }));
		await store.recordSmartMatchRevision({ userId: USER_A, storedKey: KEY, readlist: WORK, revision: 2 });
		await store.recordSmartMatchRevision({ userId: USER_A, storedKey: otherKey, readlist: WORK, revision: 2 });
		await store.recordSmartMatchRevision({ userId: USER_B, storedKey: KEY, readlist: WORK, revision: 2 });

		await store.deleteArticle(saved.saved.id, USER_A);
		await store.saveArticle(makeArticleParams());
		expect(await store.findSmartMatchRevisions({ userId: USER_A, storedKey: KEY })).toEqual(
			expect.objectContaining({ revisions: new Map() }),
		);

		await store.deleteAllUserArticles(USER_A);
		await store.saveArticle(makeArticleParams({ url: other }));
		expect(await store.findSmartMatchRevisions({ userId: USER_A, storedKey: otherKey })).toEqual(
			expect.objectContaining({ revisions: new Map() }),
		);
		expect(await store.findSmartMatchRevisions({ userId: USER_B, storedKey: KEY })).toEqual(
			expect.objectContaining({ revisions: new Map([[WORK, 2]]) }),
		);
	});

	it("forgets the markers when a newsletter link moves to the hold", async () => {
		const store = initInMemoryArticleStore();
		const savedAt = new Date("2026-11-20T00:00:00.000Z");
		const email = { kind: "email", senderEmail: "news@example.com" } as const;
		await store.saveArticle(makeArticleParams({ savedAt, provenance: email, saveTrigger: "automatic" }));
		await store.recordSmartMatchRevision({ userId: USER_A, storedKey: KEY, readlist: WORK, revision: 2 });

		await store.moveNewsletterLinkToHold({
			userId: USER_A,
			jobId: SavedLinksJobIdSchema.parse("2026-12-02T00:00:00.000Z-job"),
			storedKey: KEY,
			cutoff: new Date("2026-12-01T00:00:00.000Z"),
			senders: { kind: "all" },
			readlists: [],
			kind: "link",
			now: new Date("2026-12-02T00:00:00.000Z"),
		});
		await store.saveArticle(makeArticleParams());

		expect(await store.findSmartMatchRevisions({ userId: USER_A, storedKey: KEY })).toEqual(
			expect.objectContaining({ revisions: new Map() }),
		);
	});
});

describe("source-qualified canonical saves", () => {
	const savedAt = new Date("2026-06-01");
	const admission = new Date("2026-12-01");
	const personal = { userId: USER_A, status: "unread" as const, personalScope: "picked" as const };
	it("orders a source change and a bulk save by their original save times", async () => {
		let enabled = false;
		const store = await openReadlistsIn(initInMemoryArticleStore({ handPickedRevision: () => enabled ? "via-v1" : undefined, now: () => admission }));
		await store.saveArticle(makeArticleParams({ savedAt }));
		await store.saveReadlistArticle({ ...makeArticleParams(), readlist: WORK });
		enabled = true;
		const later = await store.saveArticle(makeArticleParams({ savedAt: new Date("2026-08-01"), url: `${URL}2`, bulkSave: true, saveTrigger: "automatic" }));
		await store.saveArticle(makeArticleParams({ savedAt: new Date("2026-10-01"), provenance: { kind: "import" } }));
		expect(later.saved.personalPickedAt).toEqual(admission);
		expect((await store.findArticlesByUser(personal)).articles.map(item => item.url)).toEqual([`${URL}2`, URL]);
		await store.updateArticleStatus(later.saved.id, USER_A, "read");
		await store.updateArticleStatus(later.saved.id, USER_A, "unread");
		expect((await store.findArticlesByUser(personal)).articles.map(item => item.url)).toEqual([`${URL}2`, URL]);
		expect(await store.readPersonalDecision({ userId: USER_A, url: URL })).toBeNull();
		await store.saveArticle(makeArticleParams({ userId: USER_B, savedAt, provenance: { kind: "email", senderEmail: "sender@example.invalid" } }));
		expect(await store.countArticlesByUser({ ...personal, userId: USER_B })).toBe(0);
	});
	it("recreates the row with its latest explicit decision and honors a matching fresh Add", async () => {
		const store = initInMemoryArticleStore({ handPickedRevision: () => "rev", now: () => admission });
		const { saved } = await store.saveArticle(makeArticleParams({ savedAt }));
		const request = { requestedAt: admission.toISOString(), attemptId: SaveAttemptIdSchema.parse("off"), observedDecision: null };
		await store.changePersonalPick({ userId: USER_A, url: URL, picked: false, request });
		const input = { userId: USER_A, url: URL };
		const observedDecision = await store.readPersonalDecision(input);
		await store.deleteArticle(saved.id, USER_A);
		const recreated = await store.saveArticle(makeArticleParams({ savedAt }));
		expect(recreated.saved.personalPickedAt).toBeUndefined();
		const fresh = { requestedAt: "2099-01-01", attemptId: SaveAttemptIdSchema.parse("fresh"), observedDecision };
		expect(await store.changePersonalPick({ ...input, request: fresh, picked: true })).toBe("updated");
		await store.deleteArticle(saved.id, USER_A);
		expect((await store.saveArticle(makeArticleParams({ savedAt }))).saved.personalPickedAt).toEqual(admission);
	});
	it("restores a queued bulk removal without resurrecting a retired inference", async () => {
		let revision: string | undefined = "rev";
		const store = initInMemoryArticleStore({ handPickedRevision: () => revision, now: () => admission });
		const { saved } = await store.saveArticle(makeArticleParams({ savedAt }));
		const hold = store.holdBulkArticle(USER_A, URL, admission);
		revision = undefined;
		expect(hold?.()).toBe(true);
		expect((await store.findArticleById(saved.id, USER_A))?.personalPickedAt).toBeUndefined();
		revision = "new";
		await store.saveArticle(makeArticleParams({ savedAt: admission }));
		const undo = store.holdBulkArticle(USER_A, URL, admission, HAND_PICKED_SCOPE);
		revision = undefined;
		expect(undo?.()).toBe(false);
	});
});

describe("initInMemoryArticleStore newsletter senders", () => {
	const ID = ReaderArticleHashId.from(URL);
	const FIRST = new Date("2026-12-01T09:00:00.000Z");
	const SECOND = new Date("2026-12-01T10:00:00.000Z");
	const fromSender = (senderEmail: string) => ({ kind: "email", senderEmail }) as const;
	const sendersInAll = async (store: ReturnType<typeof initInMemoryArticleStore>) =>
		(await store.findArticleById(ID, USER_A))?.emailSenders;
	const sendersIn = async (store: ReturnType<typeof initInMemoryArticleStore>, readlist: ReadlistSlug) =>
		(await store.findReadlistArticleById({ id: ID, userId: USER_A, readlist }))?.emailSenders;

	it("leaves emailSenders absent on a row no email save reached", async () => {
		const store = initInMemoryArticleStore();
		await store.saveArticle(makeArticleParams({ savedAt: FIRST }));

		expect(await store.findArticleById(ID, USER_A)).not.toHaveProperty("emailSenders");
	});

	it("records the sender of an email save that creates the row", async () => {
		const store = initInMemoryArticleStore();
		await store.saveArticle(makeArticleParams({ savedAt: FIRST, provenance: fromSender("a@example.com"), saveTrigger: "automatic" }));

		expect(await sendersInAll(store)).toEqual(["a@example.com"]);
	});

	it("records the sender on an existing row even when the save as requested loses to the newer row", async () => {
		const store = initInMemoryArticleStore();
		await store.saveArticle(makeArticleParams({ savedAt: SECOND }));

		const result = await store.saveArticleAsRequested({
			...makeArticleParams({ savedAt: FIRST, provenance: fromSender("z@example.com"), saveTrigger: "automatic" }),
			requestedAt: FIRST,
		});

		expect(result.wroteUserArticle).toBe(false);
		expect((await store.findArticleById(ID, USER_A))?.provenance).toEqual({ kind: "web" });
		expect(await sendersInAll(store)).toEqual(["z@example.com"]);
	});

	it("keeps every sender, sorted, across saves from different senders", async () => {
		const store = initInMemoryArticleStore();
		await store.saveArticle(makeArticleParams({ savedAt: FIRST, provenance: fromSender("z@example.com"), saveTrigger: "automatic" }));
		await store.saveArticle(makeArticleParams({ savedAt: SECOND, provenance: fromSender("a@example.com"), saveTrigger: "automatic" }));
		await store.saveArticle(makeArticleParams({ savedAt: new Date(SECOND.getTime() + 1), provenance: fromSender("z@example.com"), saveTrigger: "automatic" }));

		expect(await sendersInAll(store)).toEqual(["a@example.com", "z@example.com"]);
	});

	it("records the sender on a read row that a save keeping its position leaves in place", async () => {
		const store = initInMemoryArticleStore();
		await store.saveArticle(makeArticleParams({ savedAt: FIRST }));
		await store.updateArticleStatus(ID, USER_A, "read");

		const result = await store.saveArticleKeepingPosition(makeArticleParams({
			savedAt: SECOND, provenance: fromSender("a@example.com"), saveTrigger: "automatic",
		}));

		expect(result.saved.status).toBe("read");
		expect(result.saved.emailSenders).toEqual(["a@example.com"]);
	});

	it("records the sender of a save keeping its position that creates the row", async () => {
		const store = initInMemoryArticleStore();
		await store.saveArticleKeepingPosition(makeArticleParams({ savedAt: FIRST, provenance: fromSender("a@example.com"), saveTrigger: "automatic" }));

		expect(await sendersInAll(store)).toEqual(["a@example.com"]);
	});

	it("records no sender for an email save with an empty sender address", async () => {
		const store = initInMemoryArticleStore();
		await store.saveArticle(makeArticleParams({ savedAt: FIRST, provenance: fromSender(""), saveTrigger: "automatic" }));

		expect(await store.findArticleById(ID, USER_A)).not.toHaveProperty("emailSenders");
	});

	it("records the sender on the readlist copy a filing lands, and on one a read filing finds already there", async () => {
		const store = initInMemoryArticleStore();
		await store.createReadlistDefinition({ userId: USER_A, slug: WORK, label: "Work", createdAt: FIRST });
		await store.saveArticle(makeArticleParams({ savedAt: FIRST }));
		const filing = {
			userId: USER_A, readlist: WORK, url: URL, requestedAt: new Date(Date.now() + 60_000),
		};

		expect(await store.fileIntoLiveReadlist({ ...filing, savedAt: FIRST, provenance: fromSender("z@example.com"), landsAs: { status: "unread" } })).toEqual({ outcome: "filed" });
		expect(await store.fileIntoLiveReadlist({ ...filing, savedAt: SECOND, provenance: fromSender("a@example.com"), landsAs: { status: "read", readAt: SECOND } })).toEqual({ outcome: "newer-row-won" });

		expect(await sendersIn(store, WORK)).toEqual(["a@example.com", "z@example.com"]);
		expect(await store.findArticleById(ID, USER_A)).not.toHaveProperty("emailSenders");
	});

	it("records the sender on a read filing that lands a new copy", async () => {
		const store = initInMemoryArticleStore();
		await store.createReadlistDefinition({ userId: USER_A, slug: WORK, label: "Work", createdAt: FIRST });
		await store.saveArticle(makeArticleParams({ savedAt: FIRST }));

		await store.fileIntoLiveReadlist({
			userId: USER_A, readlist: WORK, url: URL, requestedAt: new Date(Date.now() + 60_000),
			savedAt: SECOND, provenance: fromSender("a@example.com"), landsAs: { status: "read", readAt: SECOND },
		});

		expect(await sendersIn(store, WORK)).toEqual(["a@example.com"]);
	});

	it("recordEmailSender stamps the All row and the named readlist's copy", async () => {
		const store = await openReadlistsIn(initInMemoryArticleStore());
		await store.saveArticle(makeArticleParams({ savedAt: FIRST }));
		await store.saveReadlistArticle({ ...makeArticleParams({ savedAt: FIRST }), readlist: WORK });

		await store.recordEmailSender({ userId: USER_A, url: URL, readlist: WORK, senderEmail: "a@example.com" });

		expect(await sendersInAll(store)).toEqual(["a@example.com"]);
		expect(await sendersIn(store, WORK)).toEqual(["a@example.com"]);
	});

	it("recordEmailSender into the default readlist stamps only the All row", async () => {
		const store = await openReadlistsIn(initInMemoryArticleStore());
		await store.saveArticle(makeArticleParams({ savedAt: FIRST }));
		await store.saveReadlistArticle({ ...makeArticleParams({ savedAt: FIRST }), readlist: WORK });

		await store.recordEmailSender({ userId: USER_A, url: URL, readlist: DEFAULT_READLIST_SLUG, senderEmail: "a@example.com" });

		expect(await sendersInAll(store)).toEqual(["a@example.com"]);
		expect(await store.findReadlistArticleById({ id: ID, userId: USER_A, readlist: WORK })).not.toHaveProperty("emailSenders");
	});

	it("recordEmailSender creates no row and records no empty sender", async () => {
		const store = initInMemoryArticleStore();

		await store.recordEmailSender({ userId: USER_A, url: URL, readlist: WORK, senderEmail: "a@example.com" });
		expect(await store.findArticleById(ID, USER_A)).toBeNull();
		expect(await store.findReadlistArticleById({ id: ID, userId: USER_A, readlist: WORK })).toBeNull();

		await store.saveArticle(makeArticleParams({ savedAt: FIRST }));
		await store.recordEmailSender({ userId: USER_A, url: URL, readlist: DEFAULT_READLIST_SLUG, senderEmail: "" });
		expect(await store.findArticleById(ID, USER_A)).not.toHaveProperty("emailSenders");
	});

	it("carries the senders onto a readlist copy that assignment creates", async () => {
		const store = await openReadlistsIn(initInMemoryArticleStore());
		await store.saveArticle(makeArticleParams({ savedAt: FIRST, provenance: fromSender("a@example.com"), saveTrigger: "automatic" }));

		expect(await store.assignSavedArticleToReadlist({ userId: USER_A, readlist: WORK, from: DEFAULT_READLIST_SLUG, url: URL, savedAt: SECOND })).toEqual({ outcome: "assigned" });

		expect(await sendersIn(store, WORK)).toEqual(["a@example.com"]);
	});

	it("merges the senders into a readlist copy that assignment finds already there", async () => {
		const store = await openReadlistsIn(initInMemoryArticleStore());
		await store.saveArticle(makeArticleParams({ savedAt: FIRST, provenance: fromSender("z@example.com"), saveTrigger: "automatic" }));
		await store.saveReadlistArticle({ ...makeArticleParams({ savedAt: FIRST, provenance: fromSender("a@example.com") }), readlist: WORK });
		await store.saveReadlistArticle({ ...makeArticleParams({ savedAt: FIRST }), readlist: LATER });

		expect(await store.assignSavedArticleToReadlist({ userId: USER_A, readlist: WORK, from: DEFAULT_READLIST_SLUG, url: URL, savedAt: SECOND })).toEqual({ outcome: "already-there" });
		expect(await store.assignSavedArticleToReadlist({ userId: USER_A, readlist: WORK, from: LATER, url: URL, savedAt: SECOND })).toEqual({ outcome: "already-there" });

		expect(await sendersIn(store, WORK)).toEqual(["a@example.com", "z@example.com"]);
	});
});

describe("initInMemoryArticleStore sender selection", () => {
	const fromSender = (senderEmail: string) => ({ kind: "email", senderEmail }) as const;
	const urlsOf = (result: { articles: { url: string }[] }) => result.articles.map((article) => article.url).sort();
	const BY_PROVENANCE = `${URL}/provenance`;
	const BY_RECORDED = `${URL}/recorded`;
	const EMPTY_SENDER = `${URL}/empty-sender`;
	const WEB_ONLY = `${URL}/web`;
	const pick = (store: ReturnType<typeof initInMemoryArticleStore>, url: string) =>
		store.changePersonalPick({ userId: USER_A, url, picked: true, request: { requestedAt: new Date().toISOString(), attemptId: SaveAttemptIdSchema.parse(`pick-${url}`) } });

	const seed = async () => {
		const store = initInMemoryArticleStore();
		await store.saveArticle(makeArticleParams({ url: BY_PROVENANCE, savedAt: new Date("2026-12-01T09:00:00.000Z"), provenance: fromSender("a@example.com"), saveTrigger: "automatic" }));
		await store.saveArticle(makeArticleParams({ url: BY_RECORDED, savedAt: new Date("2026-12-01T10:00:00.000Z") }));
		await store.recordEmailSender({ userId: USER_A, url: BY_RECORDED, readlist: DEFAULT_READLIST_SLUG, senderEmail: "b@example.com" });
		await store.saveArticle(makeArticleParams({ url: EMPTY_SENDER, savedAt: new Date("2026-12-01T11:00:00.000Z"), provenance: fromSender(""), saveTrigger: "automatic" }));
		await store.saveArticle(makeArticleParams({ url: WEB_ONLY, savedAt: new Date("2026-12-01T12:00:00.000Z") }));
		return store;
	};

	it("lists and counts every row saved from any sender, skipping a row whose only sender is empty", async () => {
		const store = await seed();
		const query = { userId: USER_A, senders: "all" } as const;

		const result = await store.findArticlesByUser({ ...query, pageSize: 1 });

		expect(result.total).toBe(2);
		expect(result.hasMore).toBe(true);
		expect(urlsOf(await store.findArticlesByUser(query))).toEqual([BY_PROVENANCE, BY_RECORDED].sort());
		expect(await store.countArticlesByUser(query)).toBe(2);
		expect(await store.countArticlesByUser({ ...query, countLimit: 1 })).toBe(1);
	});

	it("matches a named sender by the save's provenance or by a recorded sender", async () => {
		const store = await seed();

		expect(urlsOf(await store.findArticlesByUser({ userId: USER_A, senders: ["a@example.com"] }))).toEqual([BY_PROVENANCE]);
		expect(urlsOf(await store.findArticlesByUser({ userId: USER_A, senders: ["b@example.com"] }))).toEqual([BY_RECORDED]);
		expect(await store.countArticlesByUser({ userId: USER_A, senders: ["b@example.com", "c@example.com"] })).toBe(1);
		expect(await store.countArticlesByUser({ userId: USER_A, senders: ["c@example.com"] })).toBe(0);
	});

	it("applies the sender selection together with the status", async () => {
		const store = await seed();
		await store.updateArticleStatus(ReaderArticleHashId.from(BY_PROVENANCE), USER_A, "read");
		const query = { userId: USER_A, senders: "all", status: "unread" } as const;

		expect(urlsOf(await store.findArticlesByUser(query))).toEqual([BY_RECORDED]);
		expect(await store.countArticlesByUser(query)).toBe(1);
	});

	it("applies the sender selection in a named readlist", async () => {
		const store = await openReadlistsIn(initInMemoryArticleStore());
		await store.saveReadlistArticle({ ...makeArticleParams({ url: BY_PROVENANCE, provenance: fromSender("a@example.com") }), readlist: WORK });
		await store.saveReadlistArticle({ ...makeArticleParams({ url: WEB_ONLY }), readlist: WORK });
		await store.saveArticle(makeArticleParams({ url: BY_RECORDED, provenance: fromSender("a@example.com"), saveTrigger: "automatic" }));
		const query = { userId: USER_A, readlist: WORK, senders: ["a@example.com"] };

		const result = await store.findReadlistArticles(query);

		expect(urlsOf(result)).toEqual([BY_PROVENANCE]);
		expect(result.total).toBe(1);
		expect(await store.countReadlistArticles(query)).toBe(1);
	});

	it("applies the sender selection inside Hand Picked", async () => {
		const store = await seed();
		await pick(store, BY_PROVENANCE);
		await pick(store, WEB_ONLY);
		const query = { userId: USER_A, personalScope: "picked", senders: "all" } as const;

		expect(urlsOf(await store.findArticlesByUser(query))).toEqual([BY_PROVENANCE]);
		expect(await store.countArticlesByUser(query)).toBe(1);
	});

	it("applies the managed origin inside Hand Picked", async () => {
		const store = initInMemoryArticleStore();
		const IMPORTED_UNPICKED = `${URL}/imported-unpicked`;
		await store.saveArticle(makeArticleParams({ url: BY_PROVENANCE, provenance: { kind: "import" } }));
		await store.saveArticle(makeArticleParams({ url: IMPORTED_UNPICKED, provenance: { kind: "import" } }));
		await store.saveArticle(makeArticleParams({ url: WEB_ONLY }));
		await pick(store, BY_PROVENANCE);
		await pick(store, WEB_ONLY);
		const query = { userId: USER_A, personalScope: "picked", managedOrigin: "bulk" } as const;

		const result = await store.findArticlesByUser(query);

		expect(urlsOf(result)).toEqual([BY_PROVENANCE]);
		expect(result.total).toBe(1);
		expect(await store.countArticlesByUser(query)).toBe(1);
	});
});

describe("initInMemoryArticleStore — unread check", () => {
	it("deletes the unread check with the account", async () => {
		const store = initInMemoryArticleStore();
		const press = {
			runId: UnreadCheckRunIdSchema.parse("run-1"),
			readlist: ReadlistSlugSchema.parse("work"),
			revision: 1,
			pressedAt: new Date("2026-12-26T09:00:00.000Z"),
		};
		await store.startUnreadCheck({ ...press, userId: USER_A });
		await store.startUnreadCheck({ ...press, userId: USER_B });

		await store.deleteAllUserArticles(USER_A);

		expect(await store.findUnreadCheck({ userId: USER_A })).toBeUndefined();
		expect(await store.findUnreadCheck({ userId: USER_B })).toMatchObject(press);
	});
});

describe("initInMemoryArticleStore unread saves", () => {
	const at = (time: string) => new Date(`2026-12-20T${time}.000Z`);
	const page = { userId: USER_A, readlist: WORK, savedAtOrBefore: at("12:00:00"), limit: 1 };

	it("resumes unread saves after any row's cursor", async () => {
		const store = initInMemoryArticleStore();
		await store.saveArticle(makeArticleParams({ url: "https://example.com/old", savedAt: at("08:00:00") }));
		await store.saveArticle(makeArticleParams({ url: "https://example.com/a", savedAt: at("09:00:00") }));
		await store.saveArticle(makeArticleParams({ url: "https://example.com/b", savedAt: at("09:00:00") }));

		const first = await store.findUnreadSaves({ ...page, cursor: undefined });
		const second = await store.findUnreadSaves({ ...page, cursor: first.nextCursor });
		const third = await store.findUnreadSaves({ ...page, cursor: second.nextCursor });
		const whole = await store.findUnreadSaves({ ...page, limit: 3, cursor: undefined });

		assert.deepEqual(
			[first, second, third].map(({ saves }) => saves.map(({ storedKey }) => storedKey)),
			[["example.com/b"], ["example.com/a"], ["example.com/old"]],
		);
		assert.equal(third.nextCursor, undefined);
		assert.equal(whole.nextCursor, undefined);
		for (const [index, save] of whole.saves.entries()) {
			const rest = await store.findUnreadSaves({ ...page, limit: 3, cursor: save.cursor });
			assert.deepEqual(rest.saves, whole.saves.slice(index + 1));
		}
	});

	it("lists only this reader's unread saves in All up to the cut-off, with their marks", async () => {
		const store = await openReadlistsIn(initInMemoryArticleStore());
		const { saved } = await store.saveArticle(makeArticleParams({ savedAt: at("09:00:00") }));
		await store.saveArticle(makeArticleParams({ url: "https://example.com/late", savedAt: at("13:00:00") }));
		await store.saveArticle(makeArticleParams({ userId: USER_B, savedAt: at("09:00:00") }));
		const { saved: read } = await store.saveArticle(makeArticleParams({ url: "https://example.com/read", savedAt: at("09:00:00") }));
		await store.updateArticleStatus(read.id, USER_A, "read");
		const filing = {
			revision: 2,
			requestedAt: at("09:00:00"),
			rowSavedAt: at("09:00:00"),
			sharedSavedAt: at("09:00:00"),
		};
		await store.setSmartReadlistRule({ userId: USER_A, slug: WORK, purpose: "Work", effectiveAt: at("08:00:00") });
		await store.setSmartReadlistRule({ userId: USER_A, slug: WORK, purpose: "Work now", effectiveAt: at("08:00:00") });
		const filed = await store.fileSmartReadlistMatch({
			userId: USER_A,
			readlist: WORK,
			url: URL,
			provenance: { kind: "web" },
			landsAs: { status: "unread" },
			filing,
		});
		assert.equal(filed.outcome, "filed");
		await store.recordSmartMatchRevision({ userId: USER_A, storedKey: "example.com/article", readlist: WORK, revision: 2 });
		await store.deleteReadlistArticle({ id: saved.id, userId: USER_A, readlist: WORK });

		const { saves } = await store.findUnreadSaves({ ...page, limit: 10, cursor: undefined });

		assert.equal(saves.length, 1);
		const [save] = saves;
		assert(save?.removedAt);
		assert.deepEqual(save, {
			storedKey: "example.com/article",
			savedAt: at("09:00:00"),
			provenance: { kind: "web" },
			revisions: new Map([[WORK, 2]]),
			filings: new Map([[WORK, filing]]),
			removedAt: save.removedAt,
			cursor: { savedAt: "2026-12-20T09:00:00.000Z", url: "example.com/article" },
		});
		assert(save.removedAt > at("09:00:00"));
	});

	it("reads whether a readlist holds each save and when it was last taken out", async () => {
		const store = await openReadlistsIn(initInMemoryArticleStore());
		const held = "https://example.com/held";
		const removed = "https://example.com/removed";
		for (const url of [held, removed]) {
			await store.saveArticle(makeArticleParams({ url, savedAt: at("09:00:00") }));
			await store.assignSavedArticleToReadlist({ userId: USER_A, url, from: DEFAULT_READLIST_SLUG, readlist: WORK, savedAt: at("09:00:00") });
		}
		assert(store.holdBulkArticle(USER_A, removed, at("10:00:00"), WORK));

		assert.deepEqual(
			await store.findReadlistStandings({
				userId: USER_A,
				readlist: WORK,
				storedKeys: ["example.com/held", "example.com/removed", "example.com/other"],
			}),
			new Map([
				["example.com/held", { held: true, removedAt: undefined }],
				["example.com/removed", { held: false, removedAt: at("10:00:00") }],
				["example.com/other", { held: false, removedAt: undefined }],
			]),
		);
	});

	it("forgets a deleted readlist's removals, and keeps those of the reader's other readlists and of other readers", async () => {
		const store = initInMemoryArticleStore();
		const url = "https://example.com/held";
		const storedKey = "example.com/held";
		const removals = [
			{ userId: USER_A, readlist: WORK },
			{ userId: USER_A, readlist: LATER },
			{ userId: USER_B, readlist: WORK },
		];
		for (const { userId, readlist } of removals) {
			await store.createReadlistDefinition({ userId, slug: readlist, label: readlist, createdAt: at("08:00:00") });
			await store.saveArticle(makeArticleParams({ userId, url, savedAt: at("09:00:00") }));
			await store.assignSavedArticleToReadlist({ userId, url, from: DEFAULT_READLIST_SLUG, readlist, savedAt: at("09:00:00") });
			assert(store.holdBulkArticle(userId, url, at("10:00:00"), readlist));
		}

		await store.deleteReadlistDefinition({ userId: USER_A, slug: WORK });

		const removedAts = await Promise.all(removals.map(async (removal) =>
			(await store.findReadlistStandings({ ...removal, storedKeys: [storedKey] })).get(storedKey)?.removedAt));
		expect(removedAts).toEqual([undefined, at("10:00:00"), at("10:00:00")]);
	});

	it("records every one-article removal under the readlist, with or without the All row, and an older undo gives way to it", async () => {
		const store = await openReadlistsIn(initInMemoryArticleStore());
		const url = "https://example.com/held";
		const storedKey = "example.com/held";
		const id = ReaderArticleHashId.from(url);
		const fileIt = () =>
			store.assignSavedArticleToReadlist({ userId: USER_A, url, from: DEFAULT_READLIST_SLUG, readlist: WORK, savedAt: at("09:00:00") });
		const removedAt = async () =>
			(await store.findReadlistStandings({ userId: USER_A, readlist: WORK, storedKeys: [storedKey] })).get(storedKey)?.removedAt;
		await store.saveArticle(makeArticleParams({ url, savedAt: at("09:00:00") }));
		await fileIt();
		const undoReadlist = store.holdBulkArticle(USER_A, url, at("10:00:00"), WORK);
		await fileIt();

		await store.deleteReadlistArticle({ id, userId: USER_A, readlist: WORK });

		const first = await removedAt();
		assert(first && first > at("10:00:00"));
		expect(undoReadlist?.()).toBe(false);

		await fileIt();
		const undoAll = store.holdBulkArticle(USER_A, url, at("11:00:00"));
		const beforeSecond = new Date();
		await store.deleteReadlistArticleByUrl({ userId: USER_A, readlist: WORK, url });

		const second = await removedAt();
		assert(second && second >= beforeSecond);
		expect(await store.findReadlistRemoval({ userId: USER_A, readlist: WORK, url })).toBeUndefined();
		expect(undoAll?.()).toBe(true);

		await fileIt();
		const later = new Date(Date.now() + 60_000);
		store.holdBulkArticle(USER_A, url, later, WORK);
		await fileIt();
		await store.deleteReadlistArticle({ id, userId: USER_A, readlist: WORK });

		expect(await removedAt()).toEqual(later);
	});
});
