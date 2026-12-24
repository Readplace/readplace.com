import assert from "node:assert/strict";
import {
	ANONYMOUS_VIEWER,
	articleDestinationUrl,
	articleDisplayMetadata,
	type Highlight,
	HighlightIdSchema,
	MinutesSchema,
	ReaderArticleHashIdSchema,
	type SavedArticle,
	validateSaveableUrl,
	withPrivateItemRefusal,
} from "@packages/domain/article";
import { saveableUrlFixture } from "@packages/test-fixtures";
import { UserIdSchema } from "@packages/domain/user";
import { initInMemoryRateLimit } from "@packages/test-fixtures/providers/rate-limit";
import type { CreateHighlightByQuoteOutcome } from "../../shared/article-body/highlights/create-highlight-by-quote";
import { DailySaveLimitExceeded } from "@packages/provider-contracts/rate-limit";
import { initClaimViewHighlights } from "./claim-view-highlights";
import { type ClaimDailySaves, initClaimDailySaves } from "../readlist/daily-save-allowance";

const READER = UserIdSchema.parse("reader-1");
const ARTICLE_URL = "https://example.com/post";
const PRIVATE_URL =
	"https://uploads.readplace.invalid/0123456789abcdef0123456789abcdef";
const OTHER_URL = "https://example.com/other";

const grantAll: ClaimDailySaves = async ({ urls }) => ({
	granted: [...urls],
	refused: [],
	retryAfterSeconds: undefined,
});

function freeAccountAllowance(limit: number): ClaimDailySaves {
	const limiter = initInMemoryRateLimit({ now: () => new Date("2026-11-18T00:00:00.000Z") });
	return initClaimDailySaves({
		getEffectiveAccess: async () => ({ tier: "free", banner: "free", reason: "trial-expired" }),
		isDailyLimited: () => true,
		findSavedUrls: async () => [],
		claimRateLimitUnits: limiter.claimRateLimitUnits,
		rule: { limit, windowSeconds: 86_400 },
	});
}

type Picks = { requestedAt: string | undefined; personalPickAt: string | undefined }[];

function claimAnswering(
	outcome: CreateHighlightByQuoteOutcome,
	allowance: { claimDailySaves: ClaimDailySaves; savedUrls: string[]; picks: Picks; unresolved?: boolean; rejectedUrl?: string } = { claimDailySaves: grantAll, savedUrls: [], picks: [] },
) {
	const url = saveableUrlFixture(ARTICLE_URL);
	const destinationUrl = articleDestinationUrl({ url, displayUrl: undefined });
	const saved: SavedArticle = {
		id: ReaderArticleHashIdSchema.parse("0123456789abcdef0123456789abcdef"),
		userId: READER,
		url,
		destinationUrl,
		metadata: articleDisplayMetadata({
			url,
			destinationUrl,
			title: "Post",
			siteName: "Example",
			excerpt: "",
			wordCount: 0,
			imageUrl: undefined,
			publishedOn: undefined,
			viewer: ANONYMOUS_VIEWER,
			ownerUserId: undefined,
		}),
		servedBody: { kind: "legacy" },
		estimatedReadTime: MinutesSchema.parse(0),
		status: "unread",
		savedAt: new Date("2026-11-18T00:00:00.000Z"),
	};
	return initClaimViewHighlights({
		now: () => new Date("2026-11-18T00:00:00.000Z"),
		validateNewSaveUrl: withPrivateItemRefusal(validateSaveableUrl),
		claimDailySaves: allowance.claimDailySaves,
		refreshArticleIfStale: async () => allowance.unresolved ? { action: "unresolved", identity: { status: "unresolved", cause: "missing-original-evidence" } } : ({
			action: "skip",
			identity: { status: "resolved", url, originalUrl: url },
		}),
		saveArticleAtReadlistTop: async (input) => {
			if (input.url === allowance.rejectedUrl) {
				assert(input.dailySaveCharge);
				throw new DailySaveLimitExceeded(120);
			}
			allowance.savedUrls.push(input.url);
			allowance.picks.push({ requestedAt: input.requestedAt, personalPickAt: input.personalPickAt });
			return {
			saved,
			canonicalUrl: ARTICLE_URL,
			createdUserArticle: true,
			wroteUserArticle: true,
			notFiledInto: [],
			resurfacedFromRead: false,
			meteredLegs: "run",
			crawlPending: { kind: "not-attempted" },
			};
		},
		createHighlightByQuote: async () => outcome,
	});
}

const EXISTING: Highlight = {
	highlightId: HighlightIdSchema.parse("0b8f6c1e-2d3a-4b5c-8d9e-0f1a2b3c4d5e"),
	highlightOf: "0123456789abcdef0123456789abcdef",
	exact: "A longer passage that holds the quote",
	prefix: "",
	suffix: "",
	start: 0,
	end: 37,
	anchoredContentHash: "hash",
	anchorState: "anchored",
	orderKey: 0,
	createdAt: new Date("2026-11-17T00:00:00.000Z"),
	updatedAt: new Date("2026-11-17T00:00:00.000Z"),
	anchorRevision: 0,
};

describe("initClaimViewHighlights", () => {
	it.each([
		{ outcome: { status: "unchanged", highlight: EXISTING } },
		{
			outcome: {
				status: "noted",
				highlight: { ...EXISTING, note: "Kept note" },
			},
		},
	] satisfies {
		outcome: CreateHighlightByQuoteOutcome;
	}[])("keeps a passage already inside a highlight on the account ($outcome.status)", async ({
		outcome,
	}) => {
		const claim = claimAnswering(outcome);

		const claimed = await claim({
			userId: READER,
			provenance: { kind: "web" },
			pending: {
				articleUrl: ARTICLE_URL,
				returnTo: undefined,
				items: [
					{
						url: ARTICLE_URL,
						exact: "the quote",
						note: "Kept note",
						prefix: "",
						suffix: "",
					},
				],
			},
		});

		assert.deepEqual(claimed, {
			status: "claimed",
			articleId: "0123456789abcdef0123456789abcdef",
			created: 1,
			dropped: 0,
		});
	});

	it("drops the highlights of a link a reader may not save", async () => {
		const savedUrls: string[] = [];
		const claim = claimAnswering({ status: "pending" }, { claimDailySaves: grantAll, savedUrls, picks: [] });

		const claimed = await claim({
			userId: READER,
			provenance: { kind: "web" },
			pending: {
				articleUrl: PRIVATE_URL,
				items: [{ url: PRIVATE_URL, exact: "Quote", prefix: "", suffix: "" }],
				returnTo: undefined,
			},
		});

		assert.deepEqual(claimed, { status: "claimed", articleId: undefined, created: 0, dropped: 1 });
		assert.deepEqual(savedUrls, []);
	});

	it("saves the link once and returns its id while quotes cannot yet be anchored", async () => {
		const savedUrls: string[] = [];
		const claim = claimAnswering({ status: "pending" }, { claimDailySaves: grantAll, savedUrls, picks: [], unresolved: true });

		const claimed = await claim({
			userId: READER,
			provenance: { kind: "web" },
			pending: {
				articleUrl: ARTICLE_URL,
				returnTo: undefined,
				items: [
					{ url: ARTICLE_URL, exact: "First", prefix: "", suffix: "" },
					{ url: ARTICLE_URL, exact: "Second", prefix: "", suffix: "" },
				],
			},
		});

		assert.deepEqual(claimed, { status: "claimed", articleId: "0123456789abcdef0123456789abcdef", created: 0, dropped: 2 });
		assert.deepEqual(savedUrls, [ARTICLE_URL]);
	});

	it("refuses the claim and saves nothing once a free account's new saves are spent", async () => {
		const savedUrls: string[] = [];
		const claim = claimAnswering(
			{ status: "unchanged", highlight: EXISTING },
			{ claimDailySaves: freeAccountAllowance(0), savedUrls, picks: [] },
		);

		const claimed = await claim({
			userId: READER,
			provenance: { kind: "web" },
			pending: {
				articleUrl: ARTICLE_URL,
				returnTo: undefined,
				items: [{ url: ARTICLE_URL, exact: "Quote", prefix: "", suffix: "" }],
			},
		});

		assert.equal(claimed.status, "daily-save-limit");
		assert.deepEqual(savedUrls, []);
	});

	it("reports the daily limit when a competing save consumes the final slot before a highlight commits", async () => {
		const claim = claimAnswering(
			{ status: "pending" },
			{ claimDailySaves: freeAccountAllowance(1), savedUrls: [], picks: [], rejectedUrl: ARTICLE_URL },
		);
		const claimed = await claim({
			userId: READER,
			provenance: { kind: "web" },
			pending: {
				articleUrl: ARTICLE_URL,
				returnTo: undefined,
				items: [{ url: ARTICLE_URL, exact: "Quote", prefix: "", suffix: "" }],
			},
		});
		assert.deepEqual(claimed, { status: "daily-save-limit", retryAfterSeconds: 120 });
	});

	it("saves the links the day's allowance grants and drops the highlights of the rest", async () => {
		const savedUrls: string[] = [];
		const claim = claimAnswering(
			{ status: "unchanged", highlight: EXISTING },
			{ claimDailySaves: freeAccountAllowance(1), savedUrls, picks: [] },
		);

		const claimed = await claim({
			userId: READER,
			provenance: { kind: "web" },
			pending: {
				articleUrl: ARTICLE_URL,
				returnTo: undefined,
				items: [
					{ url: ARTICLE_URL, exact: "First", prefix: "", suffix: "" },
					{ url: OTHER_URL, exact: "Second", prefix: "", suffix: "" },
				],
			},
		});

		assert.deepEqual(claimed, {
			status: "claimed",
			articleId: "0123456789abcdef0123456789abcdef",
			created: 1,
			dropped: 1,
			notice: { remaining: 0, resetsAt: "2026-11-19T00:00:00.000Z" },
		});
		assert.deepEqual(savedUrls, [ARTICLE_URL]);
	});

	it("saves a claimed highlight's article into Hand Picked", async () => {
		const picks: Picks = [];
		const claim = claimAnswering(
			{ status: "unchanged", highlight: EXISTING },
			{ claimDailySaves: grantAll, savedUrls: [], picks },
		);

		await claim({
			userId: READER,
			provenance: { kind: "web" },
			pending: {
				articleUrl: ARTICLE_URL,
				returnTo: undefined,
				items: [{ url: ARTICLE_URL, exact: "the quote", prefix: "", suffix: "" }],
			},
		});

		assert.deepEqual(picks, [{ requestedAt: "2026-11-18T00:00:00.000Z", personalPickAt: "2026-11-18T00:00:00.000Z" }]);
	});
});
