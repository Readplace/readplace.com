import assert from "node:assert/strict";
import {
	MinutesSchema,
	ReaderArticleHashId,
	type SavedArticle,
	articleDestinationUrl,
	articleDisplayMetadata,
	validateSaveableUrl,
	viewerFor,
	withNewSavePreparation,
} from "@packages/domain/article";
import { authenticatedUserIdFrom } from "@packages/domain/user";
import { DailySaveLimitExceeded } from "@packages/provider-contracts/rate-limit";
import { saveableUrlFixture } from "@packages/test-fixtures";
import { initInMemoryRateLimit } from "@packages/test-fixtures/providers/rate-limit";
import { initClaimDailySaves } from "../pages/readlist/daily-save-allowance";
import { initMcpSaveLinks } from "./mcp-save-links";

const userId = authenticatedUserIdFrom("00000000000000000000000000000001");
const now = new Date("2026-08-04T00:00:00.000Z");
const provenance = { kind: "mcp" as const, registeredName: "Example client" };
const lastSaveUsed = { remaining: 0, resetsAt: "2026-08-05T00:00:00.000Z" };

type SaveLinksDeps = Parameters<typeof initMcpSaveLinks>[0];
type Write = Parameters<SaveLinksDeps["saveArticleFromUrlWithoutActivity"]>[0];
type Freshness = Awaited<ReturnType<SaveLinksDeps["refreshArticleIfStale"]>>;

function savedArticle(url: string): SavedArticle {
	const destinationUrl = articleDestinationUrl({ url, displayUrl: undefined });
	return {
		id: ReaderArticleHashId.from(url),
		userId,
		url,
		destinationUrl,
		metadata: articleDisplayMetadata({ url, destinationUrl, title: `Title of ${url}`, siteName: "Example", excerpt: "", wordCount: 0, imageUrl: undefined, publishedOn: undefined, viewer: viewerFor(userId), ownerUserId: userId }),
		servedBody: { kind: "legacy" },
		estimatedReadTime: MinutesSchema.parse(0),
		status: "unread",
		savedAt: now,
	};
}

function resolvedTo(url: string): Freshness {
	return { action: "skip", identity: { status: "resolved", url, originalUrl: url } };
}

const unresolved: Freshness = { action: "unresolved", identity: { status: "unresolved", cause: "missing-original-evidence" } };

function freeReader({ savesLeft, held = [] }: { savesLeft: number; held?: readonly string[] }) {
	const limiter = initInMemoryRateLimit({ now: () => now });
	const rows = new Set(held);
	const writes: Write[] = [];
	const findSavedUrls: SaveLinksDeps["findSavedUrls"] = async ({ urls }) => urls.filter((url) => rows.has(url));
	const saveArticleFromUrlWithoutActivity: SaveLinksDeps["saveArticleFromUrlWithoutActivity"] = async (params) => {
		writes.push(params);
		if (params.dailySaveCharge) limiter.commitDailySave(params.userId, params.dailySaveCharge);
		const url = params.freshness.action === "unresolved" ? params.url : params.freshness.identity.url;
		const createdUserArticle = !rows.has(url);
		rows.add(url);
		return { saved: savedArticle(url), canonicalUrl: url, createdUserArticle, wroteUserArticle: true, notFiledInto: [], resurfacedFromRead: false, meteredLegs: "run", crawlPending: { kind: "not-attempted" } };
	};
	const claimDailySaves = initClaimDailySaves({
		getEffectiveAccess: async () => ({ tier: "free", banner: "free", reason: "trial-expired" }),
		isDailyLimited: () => true,
		findSavedUrls,
		claimRateLimitUnits: limiter.claimRateLimitUnits,
		rule: { limit: savesLeft, windowSeconds: 86_400 },
	});
	return { writes, store: { findSavedUrls, saveArticleFromUrlWithoutActivity, claimDailySaves } };
}

function build(reader: ReturnType<typeof freeReader>, overrides: Partial<SaveLinksDeps> = {}) {
	const logError = jest.fn<void, Parameters<SaveLinksDeps["logError"]>>();
	const recordEngagementActivity = jest.fn<Promise<void>, Parameters<SaveLinksDeps["recordEngagementActivity"]>>(async () => {});
	const saveLinks = initMcpSaveLinks({
		now: () => now,
		resolveSaveAccess: async () => ({ allowed: true }),
		validateNewSaveUrl: withNewSavePreparation(validateSaveableUrl),
		refreshArticleIfStale: async ({ url }) => resolvedTo(url),
		allocateSavedAtSequence: async ({ count }) => {
			assert(count > 0, "a savedAt sequence allocates at least one instant");
			return Array.from({ length: count }, (_, index) => new Date(now.getTime() + index));
		},
		resolveMcpSaveProvenance: async () => provenance,
		recordEngagementActivity,
		logError,
		...reader.store,
		...overrides,
	});
	const save = async (...urls: string[]) => {
		const result = await saveLinks({ userId, urls, oauthClientId: "client" });
		assert(result.ok, "the account may save");
		return result;
	};
	return { saveLinks, save, logError, recordEngagementActivity };
}

function answers(result: Awaited<ReturnType<ReturnType<typeof build>["save"]>>): string[] {
	return result.links.map(({ outcome }) => (outcome.status === "not_saved" ? outcome.reason : outcome.status));
}

describe("initMcpSaveLinks", () => {
	it("charges two forms of one page once", async () => {
		const reader = freeReader({ savesLeft: 1 });
		const tagged = "https://example.com/a?utm_source=x";
		const anchored = "https://example.com/a#part-2";

		const result = await build(reader).save(tagged, anchored);

		const page = { id: ReaderArticleHashId.from(tagged).value, title: `Title of ${tagged}` };
		expect(result).toEqual({
			ok: true,
			links: [
				{ url: tagged, repeat: false, outcome: { status: "saved", ...page } },
				{ url: anchored, repeat: true, outcome: { status: "already_saved", ...page } },
			],
			notice: lastSaveUsed,
		});
		expect(reader.writes.map(({ url, dailySaveCharge }) => ({ url, charged: dailySaveCharge !== undefined }))).toEqual([{ url: tagged, charged: true }]);
	});

	it("charges a short link and the page it leads to once", async () => {
		const reader = freeReader({ savesLeft: 1 });
		const shortLink = "https://archive.ph/abc";
		const page = "https://example.com/story";

		const result = await build(reader, { refreshArticleIfStale: async () => resolvedTo(page) }).save(shortLink, page);

		expect(answers(result)).toEqual(["saved", "already_saved"]);
		expect(result.links.map(({ repeat }) => repeat)).toEqual([false, true]);
		expect(reader.writes.map(({ url }) => url)).toEqual([shortLink]);
	});

	it("answers already_saved, at no charge, for a short link whose page the reader held before, even when the write creates a row", async () => {
		const page = "https://example.com/story";
		const reader = freeReader({ savesLeft: 0, held: [page] });

		const result = await build(reader, {
			refreshArticleIfStale: async () => resolvedTo(page),
			saveArticleFromUrlWithoutActivity: async (params) => ({ ...await reader.store.saveArticleFromUrlWithoutActivity(params), createdUserArticle: true }),
		}).save("https://archive.ph/abc");

		expect(answers(result)).toEqual(["already_saved"]);
		expect(reader.writes.map(({ dailySaveCharge }) => dailySaveCharge)).toEqual([undefined]);
	});

	it("checks and saves an address sent twice once", async () => {
		const reader = freeReader({ savesLeft: 2 });
		const refreshArticleIfStale = jest.fn(async ({ url }: { url: string }) => resolvedTo(url));

		const result = await build(reader, { refreshArticleIfStale }).save("https://example.com/a", "https://example.com/a");

		expect(answers(result)).toEqual(["saved", "already_saved"]);
		expect(result.links.map(({ repeat }) => repeat)).toEqual([false, true]);
		expect(refreshArticleIfStale).toHaveBeenCalledTimes(1);
		expect(reader.writes).toHaveLength(1);
	});

	it("refuses only the links past the limit", async () => {
		const reader = freeReader({ savesLeft: 2, held: ["https://example.com/held"] });

		const result = await build(reader).save("https://example.com/a", "https://example.com/b", "https://example.com/c", "https://example.com/held");

		expect(answers(result)).toEqual(["saved", "saved", "daily_limit", "already_saved"]);
		expect(result.notice).toEqual(lastSaveUsed);
		expect(reader.writes.map(({ url }) => url)).toEqual(["https://example.com/a", "https://example.com/b", "https://example.com/held"]);
	});

	it.each([
		{ link: "an ordinary link", url: "https://example.com/a", first: resolvedTo("https://example.com/a"), second: resolvedTo("https://example.com/a") },
		{ link: "a short link whose page was not known the first time", url: "https://archive.ph/abc", first: unresolved, second: resolvedTo("https://example.com/story") },
	])("answers a resend at the limit with already_saved for $link", async ({ url, first, second }) => {
		const reader = freeReader({ savesLeft: 1 });

		const sent = await build(reader, { refreshArticleIfStale: async () => first }).save(url);
		const resent = await build(reader, { refreshArticleIfStale: async () => second }).save(url);

		expect(answers(sent)).toEqual(["saved"]);
		expect(answers(resent)).toEqual(["already_saved"]);
		expect(reader.writes.map(({ dailySaveCharge }) => dailySaveCharge !== undefined)).toEqual([true, false]);
	});

	it("reports the last save as used when a held short link gets its page's row in the same call", async () => {
		const shortLink = "https://archive.ph/abc";
		const reader = freeReader({ savesLeft: 1, held: [shortLink] });

		const result = await build(reader, {
			refreshArticleIfStale: async ({ url }) => resolvedTo(url === shortLink ? "https://example.com/story" : url),
		}).save(shortLink, "https://example.com/new");

		expect(answers(result)).toEqual(["already_saved", "saved"]);
		expect(result.notice).toEqual(lastSaveUsed);
	});

	it("gives a repeat of a refused link the same result", async () => {
		const reader = freeReader({ savesLeft: 0 });

		const result = await build(reader).save("https://example.com/a?utm_source=x", "https://example.com/a#part-2");

		expect(answers(result)).toEqual(["daily_limit", "daily_limit"]);
		expect(result.notice).toEqual(lastSaveUsed);
		expect(reader.writes).toEqual([]);
	});

	it.each([
		{ held: false, created: true, status: "saved" },
		{ held: false, created: false, status: "already_saved" },
		{ held: true, created: false, status: "already_saved" },
		{ held: true, created: true, status: "already_saved" },
	])("answers $status when held before the call is $held and the write creating a row is $created", async ({ held, created, status }) => {
		const url = "https://example.com/a";
		const reader = freeReader({ savesLeft: 1, held: held ? [url] : [] });
		const { save } = build(reader, {
			saveArticleFromUrlWithoutActivity: async (params) => ({ ...await reader.store.saveArticleFromUrlWithoutActivity(params), createdUserArticle: created }),
		});

		expect(answers(await save(url))).toEqual([status]);
	});

	it("answers invalid_link for an address Readplace cannot save, an empty one included", async () => {
		const reader = freeReader({ savesLeft: 5 });

		const result = await build(reader).save("", "chrome://settings", "example.com/a", "http://localhost/a", "https://example.com/a");

		expect(answers(result)).toEqual(["invalid_link", "invalid_link", "invalid_link", "invalid_link", "saved"]);
		expect(reader.writes.map(({ url }) => url)).toEqual(["https://example.com/a"]);
	});

	it.each([{ step: "the freshness check" }, { step: "the write" }])("keeps the other links when $step throws", async ({ step }) => {
		const failure = new Error("store unavailable");
		const broken = "https://example.com/b";
		const reader = freeReader({ savesLeft: 5 });
		const { save, logError } = build(reader, {
			refreshArticleIfStale: async ({ url }) => {
				if (step === "the freshness check" && url === broken) throw failure;
				return resolvedTo(url);
			},
			saveArticleFromUrlWithoutActivity: async (params) => {
				if (step === "the write" && params.url === broken) throw failure;
				return reader.store.saveArticleFromUrlWithoutActivity(params);
			},
		});

		expect(answers(await save("https://example.com/a", broken, "https://example.com/c"))).toEqual(["saved", "failed", "saved"]);
		expect(logError.mock.calls).toEqual([["MCP save_links failed", failure]]);
	});

	it("answers failed for a link the reader already holds when its write throws, and records no personal save", async () => {
		const url = "https://example.com/a";
		const { save, logError, recordEngagementActivity } = build(freeReader({ savesLeft: 1, held: [url] }), {
			saveArticleFromUrlWithoutActivity: async () => {
				throw "store unavailable";
			},
		});

		expect(answers(await save(url, url))).toEqual(["failed", "failed"]);
		expect(logError.mock.calls).toEqual([["MCP save_links failed", undefined]]);
		expect(recordEngagementActivity).not.toHaveBeenCalled();
	});

	it("answers daily_limit when another request takes the last save", async () => {
		const { save, logError } = build(freeReader({ savesLeft: 1 }), {
			saveArticleFromUrlWithoutActivity: async ({ dailySaveCharge }) => {
				assert(dailySaveCharge);
				throw new DailySaveLimitExceeded(dailySaveCharge.retryAfterSeconds);
			},
		});

		expect(answers(await save("https://example.com/a"))).toEqual(["daily_limit"]);
		expect(logError).not.toHaveBeenCalled();
	});

	it("puts the first link on top", async () => {
		const reader = freeReader({ savesLeft: 5, held: ["https://example.com/b"] });

		await build(reader).save("https://example.com/a", "https://example.com/b", "https://example.com/c");

		const newestFirst = [...reader.writes].sort((one, other) => other.savedAt.getTime() - one.savedAt.getTime());
		expect(newestFirst.map(({ url }) => url)).toEqual(["https://example.com/a", "https://example.com/b", "https://example.com/c"]);
	});

	it("writes a link as save_link does, without readlists or a bulk mark", async () => {
		const reader = freeReader({ savesLeft: 0, held: ["https://example.com/a"] });

		await build(reader).save("https://example.com/a");

		expect(reader.writes).toEqual([
			{
				saveAttemptId: expect.any(String),
				userId,
				url: saveableUrlFixture("https://example.com/a"),
				freshness: resolvedTo("https://example.com/a"),
				provenance,
				personalPickAt: now.toISOString(),
				saveTrigger: "manual",
				savedAt: now,
			},
		]);
	});

	it("writes nothing for a locked account", async () => {
		const reader = freeReader({ savesLeft: 5 });
		const refreshArticleIfStale = jest.fn(async ({ url }: { url: string }) => resolvedTo(url));
		const { saveLinks } = build(reader, {
			resolveSaveAccess: async () => ({ allowed: false, message: "Verify your email first." }),
			refreshArticleIfStale,
		});

		expect(await saveLinks({ userId, urls: ["https://example.com/a"], oauthClientId: "client" })).toEqual({ ok: false, message: "Verify your email first." });
		expect(refreshArticleIfStale).not.toHaveBeenCalled();
		expect(reader.writes).toEqual([]);
	});
});
