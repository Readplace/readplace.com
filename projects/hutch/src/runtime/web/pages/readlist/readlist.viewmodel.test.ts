import assert from "node:assert/strict";
import type {
	Minutes,
	SavedArticle,
} from "@packages/domain/article";
import { ABSENT_ENCLOSURE, type EnclosureRead, ReaderArticleHashId } from "@packages/domain/article";
import { DEFAULT_READLIST, DEFAULT_READLIST_SLUG, READLIST_MAX_PER_USER, ReadlistSlugSchema } from "@packages/domain/readlist";
import type { UserId } from "@packages/domain/user";
import { iconSvg } from "@packages/ui-icons";
import { destinationUrl, siteLabel } from "../../test-helpers/article-fixtures";
import type { FindArticlesResult } from "@packages/test-fixtures/providers/article-store";
import type { GeneratedSummary } from "@packages/test-fixtures/providers/article-summary";
import { MAX_POLLS } from "@packages/web-shell";
import {
	toReadlistArticleViewModel as buildArticleViewModel,
	toReadlistViewModel as buildReadlistViewModel,
	toSubscriptionBannerState,
} from "./readlist.viewmodel";
import { handPicked, HAND_PICKED_SCOPE } from "./built-in-readlists";


type ReadlistViewModelOptions = Parameters<typeof buildReadlistViewModel>[2];
type ArticleViewModelParams = Parameters<typeof buildArticleViewModel>[0];

const LISTING_DEFAULTS = {
	effectiveAccess: { tier: "founding", banner: "none" },
	deleteAcknowledged: false,
	readlists: [],
} satisfies Pick<ReadlistViewModelOptions, "effectiveAccess" | "deleteAcknowledged" | "readlists">;

function toReadlistViewModel(
	result: FindArticlesResult,
	filters: Parameters<typeof buildReadlistViewModel>[1],
	options: Omit<ReadlistViewModelOptions, keyof typeof LISTING_DEFAULTS> & Partial<ReadlistViewModelOptions>,
) {
	return buildReadlistViewModel(result, filters, { ...LISTING_DEFAULTS, ...options });
}

const CARD_DEFAULTS = {
	deleteAcknowledged: false,
	filing: { readlists: [], saves: undefined },
	searchMatch: undefined,
} satisfies Pick<ArticleViewModelParams, "deleteAcknowledged" | "filing" | "searchMatch">;

function toReadlistArticleViewModel(
	params: Omit<ArticleViewModelParams, keyof typeof CARD_DEFAULTS> & Partial<ArticleViewModelParams>,
) {
	return buildArticleViewModel({ ...CARD_DEFAULTS, ...params });
}

const ARTICLE_URL = "https://example.com/post";
const ARTICLE_ID = ReaderArticleHashId.from(ARTICLE_URL).value;

function makeArticle(overrides?: Partial<SavedArticle>): SavedArticle {
	return {
		id: ReaderArticleHashId.from(ARTICLE_URL),
		userId: "user-1" as UserId,
		url: ARTICLE_URL,
		destinationUrl: destinationUrl(ARTICLE_URL),
		metadata: {
			title: "Test Article",
			siteName: siteLabel("example.com"),
			excerpt: "An excerpt",
			wordCount: 500,
		},
		servedBody: { kind: "legacy" },
		estimatedReadTime: 3 as Minutes,
		status: "unread",
		savedAt: new Date("2025-06-01T12:00:00Z"),
		personalPickedAt: new Date("2025-06-01T12:00:00Z"),
		...overrides,
	};
}

function makeUnpickedArticle(): SavedArticle {
	const { personalPickedAt: _personalPickedAt, ...unpicked } = makeArticle();
	return unpicked;
}

function makeResult(articles: SavedArticle[]): FindArticlesResult {
	return {
		articles,
		hasMore: false,
		page: 1,
		pageSize: 20,
	};
}

const NOW = new Date("2025-06-01T13:00:00Z");
const DEFAULT_FILTERS = { readlist: DEFAULT_READLIST_SLUG, tab: "queue" as const, order: "desc" as const, page: 1 };

describe("toSubscriptionBannerState — trial lead", () => {
	const ONE_DAY_MS = 86_400_000;
	const ONE_HOUR_MS = 3_600_000;

	function bannerWithRemaining(remainingMs: number) {
		return toSubscriptionBannerState(
			{
				tier: "trial",
				banner: "trial-countdown",
				trialEndsAt: new Date(NOW.getTime() + remainingMs).toISOString(),
			},
			NOW,
			{ upgradeOffer: undefined, freePlanBannerDismissed: false },
		);
	}

	it.each([14, 5, 4])("shows the quiet status line with %i days left", (days) => {
		expect(bannerWithRemaining(days * ONE_DAY_MS)).toEqual({
			state: "trial-status",
			daysLeft: days,
			daysLeftWord: "days",
		});
	});

	it.each([
		["exactly 3 days", 3 * ONE_DAY_MS],
		["2 days 1 hour", 2 * ONE_DAY_MS + ONE_HOUR_MS],
		["30 minutes", ONE_HOUR_MS / 2],
	])("counts down with %s left", (_label, remainingMs) => {
		expect(bannerWithRemaining(remainingMs).state).toBe("trial-countdown");
	});

	it("keeps the status line until the third day is all that remains", () => {
		expect(bannerWithRemaining(3 * ONE_DAY_MS + 1)).toEqual({
			state: "trial-status",
			daysLeft: 4,
			daysLeftWord: "days",
		});
	});

	it("starts the countdown one millisecond inside the last three days", () => {
		expect(bannerWithRemaining(3 * ONE_DAY_MS - 1).state).toBe("trial-countdown");
	});
});

describe("toSubscriptionBannerState — cancellation warning window", () => {
	const ONE_DAY_MS = 86_400_000;

	function bannerWithRemaining(remainingMs: number) {
		return toSubscriptionBannerState(
			{
				tier: "paid",
				banner: "cancellation-scheduled",
				cancellationEffectiveAt: new Date(NOW.getTime() + remainingMs).toISOString(),
			},
			NOW,
			{ upgradeOffer: undefined, freePlanBannerDismissed: false },
		);
	}

	it("hides the warning at 30 days plus one millisecond", () => {
		expect(bannerWithRemaining(30 * ONE_DAY_MS + 1)).toEqual({ state: "none" });
	});

	it("hides the warning for an annual subscription cancelled just after paying", () => {
		expect(bannerWithRemaining(364 * ONE_DAY_MS)).toEqual({ state: "none" });
	});

	it("shows the end date at exactly 30 days", () => {
		const effectiveAt = new Date(NOW.getTime() + 30 * ONE_DAY_MS).toISOString();
		const banner = bannerWithRemaining(30 * ONE_DAY_MS);
		assert(banner.state === "cancellation-scheduled", "the warning must show at exactly 30 days");
		assert.equal(banner.cancellationEffectiveAt.iso, effectiveAt);
	});

	it("shows the warning five days before the end", () => {
		expect(bannerWithRemaining(5 * ONE_DAY_MS).state).toBe("cancellation-scheduled");
	});
});

describe("toReadlistViewModel", () => {
	it("passes readlist identities through to the status confirmation", () => {
		const readlists = [DEFAULT_READLIST, { slug: ReadlistSlugSchema.parse("work"), label: "Work" }];
		const vm = toReadlistViewModel(makeResult([makeArticle()]), DEFAULT_FILTERS, {
			now: NOW,
			confirmReadlistsByUrl: new Map([[ARTICLE_URL, readlists]]),
		});

		expect(vm.articles[0].markStatusConfirm?.readlists).toEqual(readlists);
	});

	it("should map article fields to view model", () => {
		const vm = toReadlistViewModel(makeResult([makeArticle()]), DEFAULT_FILTERS, {
			now: NOW,
		});

		expect(vm.articles[0].title).toBe("Test Article");
		expect(vm.articles[0].siteName).toBe("example.com");
		expect(vm.articles[0].url).toBe("https://example.com/post");
	});

	it("shows the redirect destination as the card url for a merged article", () => {
		const vm = toReadlistViewModel(
			makeResult([makeArticle({ url: "https://example.com/post.html", destinationUrl: destinationUrl("https://example.com/post") })]),
			DEFAULT_FILTERS,
			{ now: NOW },
		);

		expect(vm.articles[0].url).toBe("https://example.com/post");
	});

	it("should format relative date as hours ago", () => {
		const vm = toReadlistViewModel(makeResult([makeArticle()]), DEFAULT_FILTERS, {
			now: NOW,
		});

		expect(vm.articles[0].saved.label).toBe("1h ago");
		expect(vm.articles[0].saved.mode).toBe("relative");
	});

	it("should format recent date as minutes ago", () => {
		const article = makeArticle({
			savedAt: new Date("2025-06-01T12:50:00Z"),
		});
		const vm = toReadlistViewModel(makeResult([article]), DEFAULT_FILTERS, {
			now: NOW,
		});

		expect(vm.articles[0].saved.label).toBe("10m ago");
	});

	it("should offer a next page and no prev page on the first page when more rows exist", () => {
		const result: FindArticlesResult = {
			articles: [],
			hasMore: true,
			page: 1,
			pageSize: 20,
		};
		const vm = toReadlistViewModel(result, DEFAULT_FILTERS, { now: NOW });

		expect(vm.paginationUrls.next).toBe("/queue?page=2");
		expect(vm.paginationUrls.prev).toBeUndefined();
	});

	it("should set isEmpty when no articles", () => {
		const vm = toReadlistViewModel(makeResult([]), DEFAULT_FILTERS, { now: NOW });

		expect(vm.isEmpty).toBe(true);
	});

	it("should set isEmpty for an empty page even when the query counted a non-zero total", () => {
		const result: FindArticlesResult = {
			articles: [],
			total: 45,
			hasMore: false,
			page: 3,
			pageSize: 20,
		};
		const vm = toReadlistViewModel(result, { ...DEFAULT_FILTERS, page: 3 }, { now: NOW });

		expect(vm.isEmpty).toBe(true);
	});

	it("should leave statusFlash undefined when not provided", () => {
		const vm = toReadlistViewModel(makeResult([makeArticle()]), DEFAULT_FILTERS, { now: NOW });

		expect(vm.statusFlash).toBeUndefined();
	});

	it("should build a statusFlash undo URL that posts back to the article status route", () => {
		const vm = toReadlistViewModel(makeResult([makeArticle()]), DEFAULT_FILTERS, {
			now: NOW,
			statusFlash: { message: "Marked as read", undoArticleId: ARTICLE_ID, undoStatus: "unread" },
		});

		expect(vm.statusFlash).toEqual({
			message: "Marked as read",
			undoUrl: `/queue/${ARTICLE_ID}/status`,
			undoStatus: "unread",
		});
	});

	it("should preserve the filter context in the statusFlash undo URL", () => {
		const filters = { readlist: DEFAULT_READLIST_SLUG, tab: "done" as const, order: "asc" as const, page: 1 };
		const vm = toReadlistViewModel(makeResult([makeArticle({ status: "read" })]), filters, {
			now: NOW,
			statusFlash: { message: "Marked as unread", undoArticleId: ARTICLE_ID, undoStatus: "read" },
		});

		expect(vm.statusFlash?.undoUrl).toBe(`/queue/${ARTICLE_ID}/status?tab=done&order=asc`);
	});

	it("should format relative date as days ago", () => {
		const article = makeArticle({
			savedAt: new Date("2025-05-29T12:00:00Z"),
		});
		const vm = toReadlistViewModel(makeResult([article]), DEFAULT_FILTERS, {
			now: NOW,
		});

		expect(vm.articles[0].saved.label).toBe("3d ago");
	});

	it("should format date older than 30 days as full date", () => {
		const article = makeArticle({
			savedAt: new Date("2025-04-01T12:00:00Z"),
		});
		const vm = toReadlistViewModel(makeResult([article]), DEFAULT_FILTERS, {
			now: NOW,
		});

		expect(vm.articles[0].saved).toEqual({
			iso: "2025-04-01T12:00:00.000Z",
			label: "Apr 1, 2025",
			mode: "date",
		});
	});

	it("should format very recent date as just now", () => {
		const article = makeArticle({
			savedAt: new Date("2025-06-01T12:59:50Z"),
		});
		const vm = toReadlistViewModel(makeResult([article]), DEFAULT_FILTERS, {
			now: NOW,
		});

		expect(vm.articles[0].saved.label).toBe("just now");
	});

	it("should generate next pagination URL when more pages exist", () => {
		const result: FindArticlesResult = {
			articles: [],
			hasMore: true,
			page: 1,
			pageSize: 20,
		};
		const vm = toReadlistViewModel(result, DEFAULT_FILTERS, { now: NOW });

		expect(vm.paginationUrls.next).toBe("/queue?page=2");
	});

	it("should generate prev pagination URL on page 2", () => {
		const result: FindArticlesResult = {
			articles: [],
			hasMore: true,
			page: 2,
			pageSize: 20,
		};
		const vm = toReadlistViewModel(result, { ...DEFAULT_FILTERS, page: 2 }, { now: NOW });

		expect(vm.paginationUrls.prev).toBe("/queue?queue=default");
	});

	it("should not generate next pagination URL when no more rows exist", () => {
		const result: FindArticlesResult = {
			articles: [],
			hasMore: false,
			page: 3,
			pageSize: 20,
		};
		const vm = toReadlistViewModel(result, { ...DEFAULT_FILTERS, page: 3 }, { now: NOW });

		expect(vm.paginationUrls.next).toBeUndefined();
	});

	it("should pass errors through to view model", () => {
		const vm = toReadlistViewModel(makeResult([]), DEFAULT_FILTERS, {
			now: NOW,
			errors: [{ message: "Could not parse article: Invalid URL" }],
		});

		expect(vm.errors?.[0]?.message).toBe("Could not parse article: Invalid URL");
	});

	it("should generate a mark-read action and a deletion for unread article", () => {
		const article = makeArticle({ status: "unread" });
		const vm = toReadlistViewModel(makeResult([article]), DEFAULT_FILTERS, { now: NOW });

		expect(vm.articles[0].actions.map(a => a.testAction)).toEqual(["mark-read"]);
		expect(vm.articles[0].deletion.url).toBe(`/queue/${ARTICLE_ID}/delete`);
	});

	it("should generate a mark-unread action and a deletion for read article", () => {
		const article = makeArticle({ status: "read" });
		const vm = toReadlistViewModel(makeResult([article]), DEFAULT_FILTERS, { now: NOW });

		expect(vm.articles[0].actions.map(a => a.testAction)).toEqual(["mark-unread"]);
		expect(vm.articles[0].deletion.url).toBe(`/queue/${ARTICLE_ID}/delete`);
	});

	it("should include return query in action URLs for non-default view", () => {
		const article = makeArticle({ status: "read" });
		const filters = { readlist: DEFAULT_READLIST_SLUG, order: "asc" as const, page: 1, tab: "done" as const };
		const vm = toReadlistViewModel(makeResult([article]), filters, { now: NOW });

		expect(vm.articles[0].deletion.url).toBe(`/queue/${ARTICLE_ID}/delete?tab=done&order=asc`);
	});

	it("should not include query string in action URLs for default view", () => {
		const article = makeArticle({ status: "unread" });
		const vm = toReadlistViewModel(makeResult([article]), DEFAULT_FILTERS, { now: NOW });

		expect(vm.articles[0].deletion.url).toBe(`/queue/${ARTICLE_ID}/delete`);
	});

	it("should use POST method and /status URL for mark-unread action", () => {
		const article = makeArticle({ status: "read" });
		const vm = toReadlistViewModel(makeResult([article]), DEFAULT_FILTERS, { now: NOW });

		const markUnreadAction = vm.articles[0].actions.find(a => a.testAction === "mark-unread");
		expect(markUnreadAction?.method).toBe("POST");
		expect(markUnreadAction?.url).toBe(`/queue/${ARTICLE_ID}/status?swap=card`);
		expect(markUnreadAction?.fields).toEqual([{ name: "status", value: "unread" }]);
	});

	it("should use POST method and /status URL for mark-read action", () => {
		const article = makeArticle({ status: "unread" });
		const vm = toReadlistViewModel(makeResult([article]), DEFAULT_FILTERS, { now: NOW });

		const markReadAction = vm.articles[0].actions.find(a => a.testAction === "mark-read");
		expect(markReadAction?.method).toBe("POST");
		expect(markReadAction?.url).toBe(`/queue/${ARTICLE_ID}/status?swap=card`);
		expect(markReadAction?.fields).toEqual([{ name: "status", value: "read" }]);
	});

	it("should include return query in mark-read URL for non-default view", () => {
		const article = makeArticle({ status: "unread" });
		const filters = { readlist: DEFAULT_READLIST_SLUG, order: "asc" as const, page: 1, tab: "queue" as const };
		const vm = toReadlistViewModel(makeResult([article]), filters, { now: NOW });

		const markReadAction = vm.articles[0].actions.find(a => a.testAction === "mark-read");
		expect(markReadAction?.url).toBe(`/queue/${ARTICLE_ID}/status?order=asc&swap=card`);
	});

	it("should use POST for all actions", () => {
		const article = makeArticle({ status: "unread" });
		const vm = toReadlistViewModel(makeResult([article]), DEFAULT_FILTERS, { now: NOW });

		const methods = vm.articles[0].actions.map(a => a.method);
		expect(methods).toEqual(["POST"]);
	});

	it("should expose the counts URL for the active filters", () => {
		const vm = toReadlistViewModel(makeResult([]), { readlist: DEFAULT_READLIST_SLUG, tab: "done", order: "asc", page: 2 }, { now: NOW });

		expect(vm.countsUrl).toBe("/queue/counts?tab=done&order=asc&page=2");
	});

	it("should prefer the AI-generated excerpt over the summary when status is ready", () => {
		const article = makeArticle();
		const summaryByUrl = new Map<string, GeneratedSummary | undefined>([
			[
				ARTICLE_URL,
				{
					status: "ready",
					summary: "AI-generated summary.",
					excerpt: "Decision-helper blurb.",
				},
			],
		]);
		const vm = toReadlistViewModel(makeResult([article]), DEFAULT_FILTERS, {
			now: NOW,
			summaryByUrl,
		});

		expect(vm.articles[0].excerpt).toBe("Decision-helper blurb.");
	});

	it("should fall back to the metadata excerpt (not the AI summary) when the AI excerpt is absent (legacy ready row)", () => {
		const article = makeArticle();
		const summaryByUrl = new Map<string, GeneratedSummary | undefined>([
			[ARTICLE_URL, { status: "ready", summary: "Long AI summary." }],
		]);
		const vm = toReadlistViewModel(makeResult([article]), DEFAULT_FILTERS, {
			now: NOW,
			summaryByUrl,
		});

		expect(vm.articles[0].excerpt).toBe("An excerpt");
	});

	it("should fall back to the metadata excerpt when the summary is pending", () => {
		const article = makeArticle();
		const summaryByUrl = new Map<string, GeneratedSummary | undefined>([
			[ARTICLE_URL, { status: "pending" }],
		]);
		const vm = toReadlistViewModel(makeResult([article]), DEFAULT_FILTERS, {
			now: NOW,
			summaryByUrl,
		});

		expect(vm.articles[0].excerpt).toBe("An excerpt");
	});

	it("should fall back to the metadata excerpt when no summary record exists", () => {
		const article = makeArticle();
		const vm = toReadlistViewModel(makeResult([article]), DEFAULT_FILTERS, {
			now: NOW,
			summaryByUrl: new Map(),
		});

		expect(vm.articles[0].excerpt).toBe("An excerpt");
	});
});

describe("toReadlistViewModel — listen time", () => {
	it("labels a card holding an owned enclosure with its listen time, and a card absent from the map with its read time", () => {
		const audioUrl = "https://uploads.readplace.invalid/0123456789abcdef0123456789abcdef";
		const audio = makeArticle({ id: ReaderArticleHashId.from(audioUrl), url: audioUrl, destinationUrl: destinationUrl(audioUrl) });
		const link = makeArticle();
		const owned: EnclosureRead = {
			kind: "owned",
			enclosure: { object: `objects/sha256/${"e".repeat(64)}/1`, mediaType: "audio/mp4", durationSeconds: 2820 },
		};

		const vm = toReadlistViewModel(makeResult([audio, link]), DEFAULT_FILTERS, {
			now: NOW,
			enclosureByUrl: new Map([[audioUrl, owned]]),
		});

		expect(vm.articles.map((card) => card.readTime?.label)).toEqual(["47 min listen", "3 min read"]);
	});

	it("labels an owned audio card's kind with its listen time", () => {
		const audioUrl =
			"https://uploads.readplace.invalid/0123456789abcdef0123456789abcdef";
		const audio = makeArticle({
			id: ReaderArticleHashId.from(audioUrl),
			url: audioUrl,
			destinationUrl: destinationUrl(audioUrl),
			media: {
				kind: "audio",
				fileName: "talk.mp3",
				routeId: ReaderArticleHashId.from(audioUrl),
			},
		});
		const owned: EnclosureRead = {
			kind: "owned",
			enclosure: {
				object: `objects/sha256/${"e".repeat(64)}/1`,
				mediaType: "audio/mpeg",
				durationSeconds: 2820,
			},
		};

		const vm = toReadlistViewModel(makeResult([audio]), DEFAULT_FILTERS, {
			now: NOW,
			enclosureByUrl: new Map([[audioUrl, owned]]),
		});

		expect(vm.articles[0].kind?.icon).toBe("headphones");
		expect(vm.articles[0].kindLabel).toBe("Audio · 47 min listen");
	});

	it("labels an audio card without an enclosure or words by its kind alone", () => {
		const audioUrl =
			"https://uploads.readplace.invalid/0123456789abcdef0123456789abcdef";
		const audio = makeArticle({
			id: ReaderArticleHashId.from(audioUrl),
			url: audioUrl,
			destinationUrl: destinationUrl(audioUrl),
			metadata: { ...makeArticle().metadata, wordCount: 0 },
			media: {
				kind: "audio",
				fileName: "talk.mp3",
				routeId: ReaderArticleHashId.from(audioUrl),
			},
		});

		const vm = toReadlistViewModel(makeResult([audio]), DEFAULT_FILTERS, {
			now: NOW,
			enclosureByUrl: new Map(),
		});

		expect(vm.articles[0].kindLabel).toBe("Audio");
	});
});

describe("toReadlistArticleViewModel — isStalePending", () => {
	const baseParams = {
		article: makeArticle(),
		now: NOW,
		returnQuery: "",
		summary: undefined,
		filters: DEFAULT_FILTERS,
		readerProvenance: undefined,
	};

	it("is false on the first tick of a normal pending row (polling continues)", () => {
		const vm = toReadlistArticleViewModel({ enclosure: ABSENT_ENCLOSURE,
			...baseParams,
			crawl: { status: "pending", startedAt: "2026-11-05T10:00:00.000Z" },
			pollCount: 1,
		});
		expect(vm.isStalePending).toBe(false);
		expect(vm.cardPollUrl).toBeDefined();
	});

	it("is true once the pending row has exhausted the poll cap (cardPollUrl drops)", () => {
		const vm = toReadlistArticleViewModel({ enclosure: ABSENT_ENCLOSURE,
			...baseParams,
			crawl: { status: "pending", startedAt: "2026-11-05T10:00:00.000Z" },
			pollCount: MAX_POLLS + 1,
		});
		expect(vm.isStalePending).toBe(true);
		expect(vm.cardPollUrl).toBeUndefined();
	});

	it("is false for terminal failed rows (the reader-failure page handles the click-through)", () => {
		const vm = toReadlistArticleViewModel({ enclosure: ABSENT_ENCLOSURE,
			...baseParams,
			crawl: { status: "failed", outcomeRevision: 1, reason: "x" },
			pollCount: MAX_POLLS + 1,
		});
		expect(vm.isStalePending).toBe(false);
		expect(vm.cardPollUrl).toBeUndefined();
	});

	it("is false for terminal unsupported rows", () => {
		const vm = toReadlistArticleViewModel({ enclosure: ABSENT_ENCLOSURE,
			...baseParams,
			crawl: { status: "unsupported", reason: "x" },
			pollCount: MAX_POLLS + 1,
		});
		expect(vm.isStalePending).toBe(false);
		expect(vm.cardPollUrl).toBeUndefined();
	});

	it("is false for ready rows whose summary has also settled", () => {
		const vm = toReadlistArticleViewModel({ enclosure: ABSENT_ENCLOSURE,
			...baseParams,
			crawl: { status: "ready" },
			summary: { status: "ready", summary: "ok" },
			pollCount: MAX_POLLS + 1,
		});
		expect(vm.isStalePending).toBe(false);
	});
});

describe("toReadlistArticleViewModel — via", () => {
	const base = {
		article: makeArticle(),
		now: NOW,
		returnQuery: "",
		summary: undefined,
		crawl: undefined,
		filters: DEFAULT_FILTERS,
	};

	it("names the sender an emailed save arrived from", () => {
		const vm = toReadlistArticleViewModel({ enclosure: ABSENT_ENCLOSURE,
			...base,
			readerProvenance: { kind: "email", senderEmail: "news@example.com" },
		});
		expect(vm.via).toEqual({ label: "via news@example.com", iconSvg: iconSvg("envelope") });
	});

	it("names the newsletter the catalog resolved, keeping its address behind the name", () => {
		const vm = toReadlistArticleViewModel({ enclosure: ABSENT_ENCLOSURE,
			...base,
			readerProvenance: { kind: "newsletter", name: "TLDR", senderEmail: "dan@tldr.tech" },
		});
		expect(vm.via).toEqual({ label: "via TLDR", iconSvg: iconSvg("envelope"), sender: { name: "TLDR", address: "dan@tldr.tech" } });
	});

	it("carries no via for a save that did not arrive by email, and none for a row saved before provenance was kept", () => {
		const web = toReadlistArticleViewModel({ enclosure: ABSENT_ENCLOSURE, ...base, readerProvenance: { kind: "web" } });
		const unknown = toReadlistArticleViewModel({ enclosure: ABSENT_ENCLOSURE, ...base, readerProvenance: undefined });
		expect([web.via, unknown.via]).toEqual([undefined, undefined]);
	});
});

describe("toReadlistViewModel — via", () => {
	it("hands each card the provenance resolved for its url", () => {
		const vm = toReadlistViewModel(makeResult([makeArticle()]), DEFAULT_FILTERS, {
			now: NOW,
			readerProvenanceByUrl: new Map([[ARTICLE_URL, { kind: "newsletter", name: "TLDR", senderEmail: "dan@tldr.tech" }]]),
		});
		expect(vm.articles[0].via?.label).toBe("via TLDR");
	});

	it("shows no via when the listing resolved no provenance", () => {
		const vm = toReadlistViewModel(makeResult([makeArticle()]), DEFAULT_FILTERS, { now: NOW });
		expect(vm.articles[0].via).toBeUndefined();
	});
});

describe("toReadlistArticleViewModel — versioned reader href", () => {
	function readerVersion(readerHref: string): string | null {
		return new URL(readerHref, "https://internal.invalid").searchParams.get("v");
	}

	it("stamps a content version on the reader link", () => {
		const vm = toReadlistArticleViewModel({ enclosure: ABSENT_ENCLOSURE,
			article: makeArticle(),
			now: NOW,
			returnQuery: "",
			summary: undefined,
			crawl: { status: "ready" },
			filters: DEFAULT_FILTERS,
			readerProvenance: undefined,
		});
		const version = readerVersion(vm.readerHref);
		assert(version, "the reader href must carry a v param");
		expect(version).toMatch(/^[0-9a-f]{16}$/);
		expect(vm.readerHref).toBe(`/queue/${ARTICLE_ID}/view?v=${version}`);
	});

	it("orders the queue slug before the version for a non-default readlist", () => {
		const vm = toReadlistArticleViewModel({ enclosure: ABSENT_ENCLOSURE,
			article: makeArticle(),
			now: NOW,
			returnQuery: "",
			summary: undefined,
			crawl: { status: "ready" },
			filters: { readlist: ReadlistSlugSchema.parse("reading"), tab: "queue", order: "desc", page: 1 },
			readerProvenance: undefined,
		});
		expect(vm.readerHref).toMatch(new RegExp(`^/queue/${ARTICLE_ID}/view\\?queue=reading&v=[0-9a-f]{16}$`));
	});

	it("changes the version when the summary settles", () => {
		const base = {
			article: makeArticle(),
			now: NOW,
			returnQuery: "",
			crawl: { status: "ready" as const },
			filters: DEFAULT_FILTERS,
			readerProvenance: undefined,
		};
		const pending = toReadlistArticleViewModel({ enclosure: ABSENT_ENCLOSURE, ...base, summary: undefined });
		const ready = toReadlistArticleViewModel({ enclosure: ABSENT_ENCLOSURE, ...base, summary: { status: "ready", summary: "TL;DR" } });
		expect(readerVersion(pending.readerHref)).not.toBe(readerVersion(ready.readerHref));
	});

	it("changes the version when contentFetchedAt advances", () => {
		const base = {
			now: NOW,
			returnQuery: "",
			summary: undefined,
			crawl: { status: "ready" as const },
			filters: DEFAULT_FILTERS,
			readerProvenance: undefined,
		};
		const earlier = toReadlistArticleViewModel({ enclosure: ABSENT_ENCLOSURE,
			...base,
			article: makeArticle({ contentFetchedAt: new Date("2026-01-01T00:00:00Z") }),
		});
		const later = toReadlistArticleViewModel({ enclosure: ABSENT_ENCLOSURE,
			...base,
			article: makeArticle({ contentFetchedAt: new Date("2026-02-01T00:00:00Z") }),
		});
		expect(readerVersion(earlier.readerHref)).not.toBe(readerVersion(later.readerHref));
	});
});

describe("toReadlistViewModel — move", () => {
	const work = { slug: ReadlistSlugSchema.parse("work"), label: "Work" };
	const finance = { slug: ReadlistSlugSchema.parse("finance"), label: "Finance & Tax" };
	const weekend = { slug: ReadlistSlugSchema.parse("weekend"), label: "Weekend" };
	const readlists = [DEFAULT_READLIST, work, finance, weekend];
	const onWork = { ...DEFAULT_FILTERS, readlist: work.slug };

	function customReadlists(count: number) {
		return Array.from({ length: count }, (_, index) => ({
			slug: ReadlistSlugSchema.parse(`shelf-${index + 1}`),
			label: `Shelf ${index + 1}`,
		}));
	}

	it("adds an article on All to each custom readlist that does not hold it yet, in rail order", () => {
		const vm = toReadlistViewModel(makeResult([makeArticle()]), DEFAULT_FILTERS, {
			now: NOW,
			readlists,
			savesByUrl: new Map([[ARTICLE_URL, [{}, { readlist: finance.slug }]]]),
		});

		expect(vm.articles[0].move).toEqual({
			articleId: ARTICLE_ID,
			popoverId: `readlist-move-${ARTICLE_ID}`,
			mode: "add",
			from: DEFAULT_READLIST_SLUG,
			url: `/queue/${ARTICLE_ID}/move`,
			destinations: [work, weekend],
			create: { popoverId: `readlist-create-move-${ARTICLE_ID}` },
			opens: `readlist-move-${ARTICLE_ID}`,
		});
	});

	it("moves an article out of a custom readlist to the others that do not hold it, keeping the return query", () => {
		const filters = { readlist: work.slug, tab: "done" as const, order: "asc" as const, page: 2 };
		const vm = toReadlistViewModel(makeResult([makeArticle({ status: "read" })]), filters, {
			now: NOW,
			readlists,
			savesByUrl: new Map([[ARTICLE_URL, [{}, { readlist: work.slug }, { readlist: weekend.slug }]]]),
		});

		expect(vm.articles[0].move).toEqual({
			articleId: ARTICLE_ID,
			popoverId: `readlist-move-${ARTICLE_ID}`,
			mode: "move",
			from: work.slug,
			url: `/queue/${ARTICLE_ID}/move?queue=work&tab=done&order=asc&page=2`,
			destinations: [finance],
			create: { popoverId: `readlist-create-move-${ARTICLE_ID}` },
			opens: `readlist-move-${ARTICLE_ID}`,
		});
	});

	it("leaves out the readlist being viewed even when no membership was fetched for the article", () => {
		const vm = toReadlistViewModel(makeResult([makeArticle()]), onWork, {
			now: NOW,
			readlists,
			savesByUrl: new Map(),
		});

		expect(vm.articles[0].move?.destinations).toEqual([finance, weekend]);
	});

	describe("on the free plan", () => {
		const offer = { popoverId: "subscribe-plans", plansPath: "/account/plans", checkedPlan: "monthly" as const };
		const free = { tier: "free", banner: "free", reason: "trial-expired" } as const;

		it("gives a free-plan reader the real move on a custom readlist, since filing is a core write", () => {
			const vm = toReadlistViewModel(makeResult([makeArticle()]), onWork, {
				now: NOW,
				readlists,
				effectiveAccess: free,
				upgradeOffer: offer,
			});

			expect(vm.articles[0].move?.mode).toBe("move");
		});

		it("gives a free-plan reader the real add on All", () => {
			const vm = toReadlistViewModel(makeResult([makeArticle()]), DEFAULT_FILTERS, {
				now: NOW,
				readlists,
				effectiveAccess: free,
				upgradeOffer: offer,
			});

			expect(vm.articles[0].move?.mode).toBe("add");
		});
	});

	it("opens the create dialog straight from the item for a reader whose only readlist is All", () => {
		const vm = toReadlistViewModel(makeResult([makeArticle()]), DEFAULT_FILTERS, {
			now: NOW,
			readlists: [DEFAULT_READLIST],
		});

		expect(vm.articles[0].move).toEqual({
			articleId: ARTICLE_ID,
			popoverId: `readlist-move-${ARTICLE_ID}`,
			mode: "add",
			from: DEFAULT_READLIST_SLUG,
			url: `/queue/${ARTICLE_ID}/move`,
			destinations: [],
			create: { popoverId: `readlist-create-move-${ARTICLE_ID}` },
			opens: `readlist-create-move-${ARTICLE_ID}`,
		});
	});

	it("opens the create dialog straight from the item once every other custom readlist holds the article", () => {
		const vm = toReadlistViewModel(makeResult([makeArticle()]), onWork, {
			now: NOW,
			readlists,
			savesByUrl: new Map([
				[ARTICLE_URL, [{}, { readlist: work.slug }, { readlist: finance.slug }, { readlist: weekend.slug }]],
			]),
		});

		expect(vm.articles[0].move?.destinations).toEqual([]);
		expect(vm.articles[0].move?.opens).toBe(`readlist-create-move-${ARTICLE_ID}`);
	});

	it("offers to create a readlist while the reader has fewer custom readlists than the cap", () => {
		const vm = toReadlistViewModel(makeResult([makeArticle()]), DEFAULT_FILTERS, {
			now: NOW,
			readlists: [DEFAULT_READLIST, ...customReadlists(READLIST_MAX_PER_USER - 1)],
		});

		expect(vm.articles[0].move?.create).toEqual({ popoverId: `readlist-create-move-${ARTICLE_ID}` });
		expect(vm.articles[0].move?.destinations).toHaveLength(READLIST_MAX_PER_USER - 1);
	});

	it("keeps the chooser but drops the create row once the reader is at the cap", () => {
		const vm = toReadlistViewModel(makeResult([makeArticle()]), DEFAULT_FILTERS, {
			now: NOW,
			readlists: [DEFAULT_READLIST, ...customReadlists(READLIST_MAX_PER_USER)],
		});

		expect(vm.articles[0].move?.create).toBeUndefined();
		expect(vm.articles[0].move?.destinations).toHaveLength(READLIST_MAX_PER_USER);
		expect(vm.articles[0].move?.opens).toBe(`readlist-move-${ARTICLE_ID}`);
	});

	it("lists Hand Picked first among the destinations of an unpicked article in All", () => {
		const vm = toReadlistViewModel(makeResult([makeUnpickedArticle()]), DEFAULT_FILTERS, {
			now: NOW,
			readlists,
			savesByUrl: new Map([[ARTICLE_URL, [{}, { readlist: finance.slug }]]]),
		});

		expect(vm.articles[0].move?.destinations).toEqual([{ slug: handPicked().slug, label: handPicked().label }, work, weekend]);
	});

	it("opens the dialog, not the create popover, when Hand Picked is the only destination", () => {
		const vm = toReadlistViewModel(makeResult([makeUnpickedArticle()]), DEFAULT_FILTERS, {
			now: NOW,
			readlists: [DEFAULT_READLIST],
		});

		expect(vm.articles[0].move?.destinations).toEqual([{ slug: handPicked().slug, label: handPicked().label }]);
		expect(vm.articles[0].move?.opens).toBe(`readlist-move-${ARTICLE_ID}`);
	});

	it("leaves Hand Picked out for a picked article", () => {
		const vm = toReadlistViewModel(makeResult([makeArticle()]), DEFAULT_FILTERS, {
			now: NOW,
			readlists,
		});

		expect(vm.articles[0].move?.destinations).toEqual([work, finance, weekend]);
	});

	it("offers Hand Picked first inside a named readlist for an unpicked article", () => {
		const vm = toReadlistViewModel(makeResult([makeUnpickedArticle()]), onWork, {
			now: NOW,
			readlists,
			savesByUrl: new Map([[ARTICLE_URL, [{}, { readlist: work.slug }]]]),
		});

		expect(vm.articles[0].move?.destinations).toEqual([{ slug: handPicked().slug, label: handPicked().label }, finance, weekend]);
	});

	it("leaves Hand Picked out inside a named readlist when the All save is picked", () => {
		const vm = toReadlistViewModel(makeResult([makeUnpickedArticle()]), onWork, {
			now: NOW,
			readlists,
			savesByUrl: new Map([[ARTICLE_URL, [{ picked: true }, { readlist: work.slug }]]]),
		});

		expect(vm.articles[0].move?.destinations).toEqual([finance, weekend]);
	});

	it("leaves Hand Picked out on the Hand Picked page", () => {
		const vm = toReadlistViewModel(makeResult([makeArticle()]), { ...DEFAULT_FILTERS, readlist: HAND_PICKED_SCOPE }, {
			now: NOW,
			readlists,
		});

		expect(vm.articles[0].move?.destinations).toEqual([work, finance, weekend]);
	});

	it("offers no move at the cap once every other custom readlist holds the article", () => {
		const shelves = customReadlists(READLIST_MAX_PER_USER);
		const vm = toReadlistViewModel(makeResult([makeArticle()]), { ...DEFAULT_FILTERS, readlist: shelves[0].slug }, {
			now: NOW,
			readlists: [DEFAULT_READLIST, ...shelves],
			savesByUrl: new Map([[ARTICLE_URL, [{}, ...shelves.map((shelf) => ({ readlist: shelf.slug }))]]]),
		});

		expect(vm.articles[0].move).toBeUndefined();
	});

	it("locks paid features for a free-plan account", () => {
		const vm = toReadlistViewModel(makeResult([makeArticle()]), DEFAULT_FILTERS, {
			now: NOW,
			readlists,
			savesByUrl: new Map([[ARTICLE_URL, [{}]]]),
			effectiveAccess: { tier: "free", banner: "free", reason: "trial-expired" },
		});

		expect(vm.paidFeaturesLocked).toBe(true);
	});

	it("keeps paid features open for a trial account", () => {
		const vm = toReadlistViewModel(makeResult([makeArticle()]), DEFAULT_FILTERS, {
			now: NOW,
			effectiveAccess: { tier: "trial", banner: "trial-countdown", trialEndsAt: "2026-02-01T00:00:00.000Z" },
		});

		expect(vm.paidFeaturesLocked).toBe(false);
	});

	it("leaves moveFlash undefined when not provided", () => {
		const vm = toReadlistViewModel(makeResult([makeArticle()]), DEFAULT_FILTERS, { now: NOW });

		expect(vm.moveFlash).toBeUndefined();
	});

	it("builds the move toast's Undo against the move route, keeping the page the reader was on", () => {
		const filters = { readlist: work.slug, tab: "done" as const, order: "asc" as const, page: 2 };
		const vm = toReadlistViewModel(makeResult([makeArticle({ status: "read" })]), filters, {
			now: NOW,
			moveFlash: {
				articleId: ARTICLE_ID,
				message: "Moved to Finance & Tax",
				undoFrom: finance.slug,
				undoTo: work.slug,
			},
		});

		expect(vm.moveFlash).toEqual({
			message: "Moved to Finance & Tax",
			undoUrl: `/queue/${ARTICLE_ID}/move?queue=work&tab=done&order=asc&page=2`,
			undoFields: { from: "finance", to: "work" },
		});
	});

	it("builds the Undo for an add into several readlists against the unassign route, returning to the page the reader was on", () => {
		const vm = toReadlistViewModel(makeResult([makeArticle()]), { ...DEFAULT_FILTERS, page: 2 }, {
			now: NOW,
			moveFlash: {
				articleId: ARTICLE_ID,
				message: "Added to 2 readlists",
				undoQueues: [finance.slug, work.slug],
			},
		});

		expect(vm.moveFlash).toEqual({
			message: "Added to 2 readlists",
			undoUrl: `/queue/${ARTICLE_ID}/unassign`,
			undoFields: { queue: ["finance", "work"], returnTo: "/queue?page=2" },
		});
	});
});
