import assert from "node:assert/strict";
import {
	MinutesSchema,
	ReaderArticleHashIdSchema,
	type SavedArticle,
	articleDestinationUrl,
	articleDisplayMetadata,
	validateSaveableUrl,
	viewerFor,
	withNewSavePreparation,
} from "@packages/domain/article";
import { saveableUrlFixture } from "@packages/test-fixtures";
import { DEFAULT_READLIST_SLUG, ReadlistSlugSchema } from "@packages/domain/readlist";
import { authenticatedUserIdFrom } from "@packages/domain/user";
import { initInMemoryRateLimit } from "@packages/test-fixtures/providers/rate-limit";
import { DailySaveLimitExceeded } from "@packages/provider-contracts/rate-limit";
import { initClaimDailySaves } from "../pages/readlist/daily-save-allowance";
import { initMcpSaveLink } from "./mcp-save-link";

const userId = authenticatedUserIdFrom("00000000000000000000000000000001");
const exampleUrl = saveableUrlFixture("https://example.com/post");
const destination = articleDestinationUrl({ url: exampleUrl, displayUrl: undefined });
const work = { id: ReadlistSlugSchema.parse("work"), name: "Work" };
const all = { id: DEFAULT_READLIST_SLUG, name: "All" };
const provenance = { kind: "mcp" as const, registeredName: "Example client" };

const saved: SavedArticle = {
	id: ReaderArticleHashIdSchema.parse("0123456789abcdef0123456789abcdef"),
	userId,
	url: exampleUrl,
	destinationUrl: destination,
	metadata: articleDisplayMetadata({ url: exampleUrl, destinationUrl: destination, title: "Post", siteName: "Example", excerpt: "", wordCount: 0, imageUrl: undefined, publishedOn: undefined, viewer: viewerFor(userId), ownerUserId: userId }),
	servedBody: { kind: "legacy" },
	estimatedReadTime: MinutesSchema.parse(0),
	status: "unread",
	savedAt: new Date("2026-08-04T00:00:00.000Z"),
};

type SaveLinkDeps = Parameters<typeof initMcpSaveLink>[0];

function fakeDeps(overrides: Partial<SaveLinkDeps> = {}): SaveLinkDeps {
	return {
		now: () => saved.savedAt,
		resolveSaveAccess: async () => ({ allowed: true }),
		claimDailySaves: async ({ urls }) => ({ granted: [...urls], refused: [], retryAfterSeconds: undefined }),
		validateNewSaveUrl: withNewSavePreparation(validateSaveableUrl),
		refreshArticleIfStale: async () => ({ action: "skip", identity: { status: "resolved", url: exampleUrl, originalUrl: exampleUrl } }),
		resolveMcpSaveProvenance: async () => provenance,
		saveArticleAtReadlistTop: async () => ({ saved, canonicalUrl: exampleUrl, createdUserArticle: true, wroteUserArticle: true, notFiledInto: [], resurfacedFromRead: false, meteredLegs: "run", crawlPending: { kind: "not-attempted" } }),
		fileArticleIntoReadlist: async () => ({ outcome: "saved", createdUserArticle: true, wroteUserArticle: true, resurfacedFromRead: false }),
		resolveReadlistMembership: async () => new Map([[exampleUrl, [all, work]]]),
		logError: () => {},
		baseUrl: "https://readplace.test",
		...overrides,
	};
}

const request = { userId, url: "https://example.com/post", readlists: [], oauthClientId: "client" };

describe("initMcpSaveLink", () => {
	it("refuses the save with the access message when the account may not save", async () => {
		const saveLink = initMcpSaveLink(fakeDeps({ resolveSaveAccess: async () => ({ allowed: false, message: "Verify your email first." }) }));

		const result = await saveLink(request);

		assert.deepEqual(result, { ok: false, message: "Verify your email first." });
	});

	it("refuses a URL that cannot be saved with the validation message", async () => {
		const saveLink = initMcpSaveLink(fakeDeps());

		const result = await saveLink({ ...request, url: "not a url" });

		assert.equal(result.ok, false);
		assert.ok("message" in result && result.message.length > 0);
	});

	describe("on a metered account", () => {
		function meteredClaim(params: { limit: number; savedUrls: readonly string[] }) {
			const limiter = initInMemoryRateLimit({ now: () => new Date("2026-08-04T00:00:00.000Z") });
			return initClaimDailySaves({
				getEffectiveAccess: async () => ({ tier: "free", banner: "free", reason: "trial-expired" }),
				isDailyLimited: () => true,
				findSavedUrls: async ({ urls }) => urls.filter((url) => params.savedUrls.includes(url)),
				claimRateLimitUnits: limiter.claimRateLimitUnits,
				rule: { limit: params.limit, windowSeconds: 86_400 },
			});
		}

		it("refuses a new link once today's saves are spent and saves nothing", async () => {
			const saveArticleAtReadlistTop = jest.fn<ReturnType<SaveLinkDeps["saveArticleAtReadlistTop"]>, Parameters<SaveLinkDeps["saveArticleAtReadlistTop"]>>();
			const refreshArticleIfStale = jest.fn<ReturnType<SaveLinkDeps["refreshArticleIfStale"]>, Parameters<SaveLinkDeps["refreshArticleIfStale"]>>();
			const saveLink = initMcpSaveLink(fakeDeps({
				claimDailySaves: meteredClaim({ limit: 0, savedUrls: [] }),
				saveArticleAtReadlistTop,
				refreshArticleIfStale,
			}));

			const result = await saveLink(request);

			assert.deepEqual(result, {
				ok: false,
				refused: "daily-save-limit",
				notice: { remaining: 0, resetsAt: "2026-08-05T00:00:00.000Z" },
				message: "You've reached today's limit for new saves. Links you already saved are still in your readlist.",
			});
			expect(saveArticleAtReadlistTop).not.toHaveBeenCalled();
			expect(refreshArticleIfStale).not.toHaveBeenCalled();
		});

		it("only reports the last slot as consumed for the request that creates the membership", async () => {
			const claimDailySaves = meteredClaim({ limit: 1, savedUrls: [] });
			const saveLink = initMcpSaveLink(fakeDeps({ claimDailySaves }));
			expect(await saveLink(request)).toMatchObject({ ok: true, notice: { remaining: 0 } });
			const retry = initMcpSaveLink(fakeDeps({
				claimDailySaves,
				saveArticleAtReadlistTop: async (input) => ({ ...await fakeDeps().saveArticleAtReadlistTop(input), createdUserArticle: false }),
			}));
			expect(await retry(request)).not.toHaveProperty("notice");
		});

		it("reports the daily limit if another request commits the last slot first", async () => {
			const saveLink = initMcpSaveLink(fakeDeps({
				claimDailySaves: meteredClaim({ limit: 1, savedUrls: [] }),
				saveArticleAtReadlistTop: async ({ dailySaveCharge }) => {
					assert(dailySaveCharge);
					throw new DailySaveLimitExceeded(dailySaveCharge.retryAfterSeconds);
				},
			}));
			expect(await saveLink(request)).toMatchObject({ ok: false, refused: "daily-save-limit" });
		});

		it("saves a link the reader already holds without charging today's saves", async () => {
			const saveLink = initMcpSaveLink(fakeDeps({ claimDailySaves: meteredClaim({ limit: 0, savedUrls: [exampleUrl] }) }));

			const result = await saveLink(request);

			assert.deepEqual(result, { ok: true, id: saved.id.value, title: "Post", filedInto: [all, work] });
		});
	});

	it("commits an unresolved link and its readlists together and returns its saved id", async () => {
		const saveArticleAtReadlistTop = jest.fn(fakeDeps().saveArticleAtReadlistTop);
		const fileArticleIntoReadlist = jest.fn(fakeDeps().fileArticleIntoReadlist);
		const saveLink = initMcpSaveLink(fakeDeps({
			refreshArticleIfStale: async () => ({ action: "unresolved", identity: { status: "unresolved", cause: "missing-original-evidence" } }),
			saveArticleAtReadlistTop,
			fileArticleIntoReadlist,
		}));

		const result = await saveLink({ ...request, readlists: [work.id] });

		assert.deepEqual(result, { ok: true, id: saved.id.value, title: "Post", filedInto: [all, work] });
		expect(saveArticleAtReadlistTop).toHaveBeenCalledWith(expect.objectContaining({ readlists: [work.id], userId, url: exampleUrl, provenance }));
		expect(fileArticleIntoReadlist).not.toHaveBeenCalled();
	});

	it("saves the article, files it into each named readlist other than All, and answers with its readlists", async () => {
		const fileArticleIntoReadlist = jest.fn<ReturnType<SaveLinkDeps["fileArticleIntoReadlist"]>, Parameters<SaveLinkDeps["fileArticleIntoReadlist"]>>(
			async () => ({ outcome: "saved", createdUserArticle: true, wroteUserArticle: true, resurfacedFromRead: false }),
		);
		const saveLink = initMcpSaveLink(fakeDeps({ fileArticleIntoReadlist }));

		const result = await saveLink({ ...request, readlists: [DEFAULT_READLIST_SLUG, work.id] });

		assert.deepEqual(result, { ok: true, id: saved.id.value, title: "Post", filedInto: [all, work] });
		expect(fileArticleIntoReadlist.mock.calls).toEqual([[{ userId, readlist: work.id, article: saved, provenance }]]);
	});

	it("logs a failure on Readplace's side and points the reader at their readlist", async () => {
		const failure = new Error("store unavailable");
		const logError = jest.fn();
		const saveLink = initMcpSaveLink(fakeDeps({
			refreshArticleIfStale: async () => {
				throw failure;
			},
			logError,
		}));

		const result = await saveLink(request);

		assert.deepEqual(result, {
			ok: false,
			message: "Could not save the link — something went wrong on Readplace's side. Try again in a moment, or save it from your readlist at https://readplace.test/queue.",
		});
		expect(logError.mock.calls).toEqual([["MCP save_link failed", failure]]);
	});

	it("logs a thrown value that is not an Error without attaching it", async () => {
		const logError = jest.fn();
		const saveLink = initMcpSaveLink(fakeDeps({
			refreshArticleIfStale: async () => {
				throw "store unavailable";
			},
			logError,
		}));

		await saveLink(request);

		expect(logError.mock.calls).toEqual([["MCP save_link failed", undefined]]);
	});
});
