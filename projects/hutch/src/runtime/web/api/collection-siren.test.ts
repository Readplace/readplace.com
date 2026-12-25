import { z } from "zod";
import type {
	Minutes,
	SavedArticle,
} from "@packages/domain/article";
import { ReaderArticleHashId, MAX_UPLOAD_REQUEST_BYTES } from "@packages/domain/article";
import { DEFAULT_READLIST_SLUG, ReadlistSlugSchema } from "@packages/domain/readlist";
import type { UserId } from "@packages/domain/user";
import type { ArticleCrawl } from "@packages/provider-contracts/article-crawl";
import type { FindArticlesResult } from "@packages/test-fixtures/providers/article-store";
import { destinationUrl, siteLabel } from "../test-helpers/article-fixtures";
import { toArticleCollectionEntity } from "./collection-siren";
import { HAND_PICKED_SCOPE } from "../pages/readlist/built-in-readlists";

const tabs = [
	{ label: "To Read", status: "unread" },
	{ label: "Read", status: "read" },
] as const;

const sortOptions = [
	{ label: "Newest first", order: "desc" },
	{ label: "Oldest first", order: "asc" },
] as const;

const NOW = new Date("2026-11-05T10:03:20.000Z");

const WORK = ReadlistSlugSchema.parse("work");

const readlists = [{ slug: DEFAULT_READLIST_SLUG, label: "All" }];

const twoReadlists = [
	{ slug: DEFAULT_READLIST_SLUG, label: "All" },
	{ slug: WORK, label: "Work" },
];

function makeArticle(idHint: string): SavedArticle {
	const url = `https://example.com/${idHint}`;
	return {
		id: ReaderArticleHashId.from(url),
		userId: "test-user-id" as UserId,
		url,
		destinationUrl: destinationUrl(url),
		metadata: {
			title: `Article ${idHint}`,
			siteName: siteLabel("Example"),
			excerpt: "First paragraph...",
			wordCount: 1200,
		},
		content: "<p>Full content</p>",
		servedBody: { kind: "legacy" },
		estimatedReadTime: 5 as Minutes,
		status: "unread",
		savedAt: new Date("2026-03-04T10:00:00.000Z"),
	};
}

describe("toArticleCollectionEntity", () => {
	it("marks a pending row processing with a refresh on the collection's own view, and a settled row not", () => {
		const pending = makeArticle("pending");
		const settled = makeArticle("settled");
		const result: FindArticlesResult = { articles: [pending, settled], total: 2, page: 1, pageSize: 20, hasMore: false };

		const entity = toArticleCollectionEntity(
			result,
			{ readlistKey: "readlist", readlist: WORK, status: "read", order: "asc" },
			{
				tabs,
				readlists: twoReadlists,
				pinnedReadlists: [],
				addToReadlist: "advertised", hasPaidFeatures: true,
				now: NOW,
				crawlByUrl: new Map<string, ArticleCrawl | undefined>([
					[pending.url, { status: "pending", startedAt: new Date(NOW.getTime() - 40_000).toISOString(), stage: "crawl-fetching" }],
					[settled.url, { status: "failed", outcomeRevision: 1, reason: "boom" }],
				]),
			},
		);

		expect(entity.entities?.map((row) => row.properties?.processing)).toEqual([
			{
				label: "Processing",
				estimate: { kind: "counting", seconds: 120 },
				refresh: {
					href: `/queue/${pending.id.value}/card?readlist=${WORK}&status=read&order=asc&poll=1`,
					afterSeconds: 3,
				},
			},
			undefined,
		]);
	});

	it("includes collection and articles classes", () => {
		const result: FindArticlesResult = {
			articles: [makeArticle("1")],
			total: 1,
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, { readlistKey: "readlist" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		expect(entity.class).toContain("collection");
		expect(entity.class).toContain("articles");
	});

	it("carries the reader's appearance preference in the collection properties, and omits it when none is supplied", () => {
		const result: FindArticlesResult = {
			articles: [makeArticle("1")],
			total: 1,
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		expect(
			toArticleCollectionEntity(result, { readlistKey: "readlist" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW, appearance: "dark" }).properties,
		).toMatchObject({ appearance: "dark" });
		expect(toArticleCollectionEntity(result, { readlistKey: "readlist" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW }).properties?.appearance).toBeUndefined();
	});

	it("includes pagination properties", () => {
		const result: FindArticlesResult = {
			articles: [],
			total: 42,
			hasMore: true,
			page: 2,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, { readlistKey: "readlist", page: 2 }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		expect(entity.properties).toMatchObject({
			pageSize: 20,
		});
	});

	it("advertises every page, carrying the filters and no page size in each href", () => {
		const result: FindArticlesResult = {
			articles: [makeArticle("1")],
			total: 42,
			hasMore: true,
			page: 2,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, {
			readlistKey: "readlist",
			status: "unread",
			order: "desc",
			page: 2,
		}, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		expect(entity.properties?.pages).toEqual([
			{ label: "1", rel: "prev", href: "/queue?status=unread&order=desc&page=1" },
			{ label: "2", rel: "current", href: "/queue?status=unread&order=desc&page=2" },
			{ label: "3", rel: "next", href: "/queue?status=unread&order=desc&page=3" },
		]);
	});

	it("advertises the status tabs with the served one current, each href carrying only the status", () => {
		const result: FindArticlesResult = {
			articles: [makeArticle("1")],
			total: 42,
			hasMore: true,
			page: 2,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(
			result,
			{ readlistKey: "readlist", status: "unread", page: 2, url: "https://example.com/1" },
			{ tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW },
		);

		expect(entity.properties?.tabs).toEqual([
			{ label: "To Read", rel: "current", href: "/queue?status=unread" },
			{ label: "Read", rel: "tab", href: "/queue?status=read" },
		]);
	});

	it("marks the read tab current and carries the requested order into every tab href", () => {
		const result: FindArticlesResult = {
			articles: [],
			total: 0,
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, { readlistKey: "readlist", status: "read", order: "asc" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		expect(entity.properties?.tabs).toEqual([
			{ label: "To Read", rel: "tab", href: "/queue?status=unread&order=asc" },
			{ label: "Read", rel: "current", href: "/queue?status=read&order=asc" },
		]);
	});

	it("marks no tab current on a collection that is not filtered by status", () => {
		const result: FindArticlesResult = {
			articles: [],
			total: 0,
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, { readlistKey: "readlist" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		expect(entity.properties?.tabs).toEqual([
			{ label: "To Read", rel: "tab", href: "/queue?status=unread" },
			{ label: "Read", rel: "tab", href: "/queue?status=read" },
		]);
	});

	it("bakes the collection's status into each embedded update-status href so the redirect lands back on the same tab", () => {
		const read: SavedArticle = { ...makeArticle("1"), status: "read", readAt: new Date("2026-03-04T12:00:00.000Z") };
		const unread = makeArticle("2");
		const readList: FindArticlesResult = { articles: [read], total: 1, hasMore: false, page: 1, pageSize: 20 };
		const unreadList: FindArticlesResult = { articles: [unread], total: 1, hasMore: false, page: 1, pageSize: 20 };

		const onReadTab = toArticleCollectionEntity(readList, { readlistKey: "readlist", status: "read", order: "asc" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });
		const onUnreadTab = toArticleCollectionEntity(unreadList, { readlistKey: "readlist", status: "unread" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		const updateStatusHref = (entity: ReturnType<typeof toArticleCollectionEntity>) =>
			entity.entities?.[0].actions?.find((a) => a.name === "update-status")?.href;
		expect([updateStatusHref(onReadTab), updateStatusHref(onUnreadTab)]).toEqual([
			`/queue/${read.id.value}/status?status=read&order=asc`,
			`/queue/${unread.id.value}/status?status=unread`,
		]);
	});

	it("advertises a lone current page when everything fits on one", () => {
		const result: FindArticlesResult = {
			articles: [makeArticle("1")],
			total: 1,
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, { readlistKey: "readlist" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		expect(entity.properties?.pages).toEqual([
			{ label: "1", rel: "current", href: "/queue?page=1" },
		]);
	});

	it("embeds articles as sub-entities with rel: item", () => {
		const result: FindArticlesResult = {
			articles: [makeArticle("1"), makeArticle("2")],
			total: 2,
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, { readlistKey: "readlist" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		expect(entity.entities).toHaveLength(2);
		expect(entity.entities?.[0].rel).toContain("item");
		expect(entity.entities?.[1].rel).toContain("item");
	});

	it.each([
		{ addToReadlist: "advertised", hasPaidFeatures: true, now: NOW, names: ["update-status", "add-to-readlist"] },
		{ addToReadlist: "withheld", now: NOW, names: ["update-status"] },
	] as const)("gives every embedded article the item actions an add-to-readlist offer of $addToReadlist allows", ({ addToReadlist, names }) => {
		const result: FindArticlesResult = {
			articles: [makeArticle("1"), makeArticle("2")],
			total: 2,
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, { readlistKey: "readlist" }, { tabs, readlists, pinnedReadlists: [], addToReadlist, hasPaidFeatures: true, now: NOW });

		expect((entity.entities ?? []).map((row) => row.actions?.map((action) => action.name))).toEqual([names, names]);
	});

	it("embedded articles have exact property keys without content", () => {
		const result: FindArticlesResult = {
			articles: [makeArticle("1")],
			total: 1,
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, { readlistKey: "readlist" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		expect(Object.keys(entity.entities?.[0].properties ?? {})).toEqual([
			"id",
			"url",
			"title",
			"siteName",
			"excerpt",
			"imageUrl",
			"readTime",
			"status",
			"savedAt",
			"publishedOn",
			"readAt",
			"isRead",
			"needsBrowserCapture",
			"contentState",
			"contentVersion",
			"mediaKind",
			"durationSeconds",
			"processing",
		]);
	});

	it("resolves each row's crawl state by that row's own url, so only the edge-blocked article asks for a browser capture", () => {
		const blocked = makeArticle("blocked");
		const ready = makeArticle("ready");
		const result: FindArticlesResult = {
			articles: [blocked, ready],
			total: 2,
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(
			result,
			{ readlistKey: "readlist" },
			{
				tabs,
				readlists,
				pinnedReadlists: [],
				addToReadlist: "advertised", hasPaidFeatures: true,
				now: NOW,
				crawlByUrl: new Map<string, ArticleCrawl | undefined>([
					[
						blocked.url,
						{ status: "failed", outcomeRevision: 1, reason: JSON.stringify({ kind: "blocked", cause: "edge-block" }) },
					],
					[ready.url, { status: "ready" }],
				]),
			},
		);

		expect(
			(entity.entities ?? []).map((sub) => [
				sub.properties?.url,
				sub.properties?.needsBrowserCapture,
			]),
		).toEqual([
			[blocked.url, true],
			[ready.url, false],
		]);
	});

	it("reports no browser capture on any row when the crawl states were never loaded — an absent read must not fabricate an affordance", () => {
		const result: FindArticlesResult = {
			articles: [makeArticle("1"), makeArticle("2")],
			total: 2,
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, { readlistKey: "readlist" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		expect(
			(entity.entities ?? []).map((sub) => sub.properties?.needsBrowserCapture),
		).toEqual([false, false]);
	});

	it("includes self and root links", () => {
		const result: FindArticlesResult = {
			articles: [],
			total: 0,
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, { readlistKey: "readlist" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		expect(entity.links).toContainEqual({ rel: ["self"], href: "/queue" });
		expect(entity.links).toContainEqual({ rel: ["root"], href: "/queue" });
		expect(entity.links).toContainEqual({ rel: ["account"], title: "Account", href: "/account" });
	});

	it("tags the account link with ?platform=ios for the iOS app surface so its WKWebView renders no in-app purchase paths (Guideline 3.1.1)", () => {
		const result: FindArticlesResult = {
			articles: [],
			total: 0,
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, { readlistKey: "readlist" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW, surfacePlatform: "ios" });

		expect(entity.links).toContainEqual({
			rel: ["account"],
			title: "Account",
			href: "/account?platform=ios",
		});
	});

	describe("current readlist destinations", () => {
		const empty: FindArticlesResult = { articles: [], total: 0, hasMore: false, page: 1, pageSize: 20 };

		it("gives a native app's named current readlist a Preferences destination tagged with its platform", () => {
			const entity = toArticleCollectionEntity(
				empty,
				{ readlistKey: "readlist", readlist: WORK },
				{
					tabs,
					readlists: twoReadlists,
					pinnedReadlists: [WORK],
					addToReadlist: "advertised", hasPaidFeatures: true,
					now: NOW,
					surfacePlatform: "ios",
				},
			);

			expect(entity.properties?.readlists).toEqual([
				{ label: "All", rel: "readlist", href: "/queue", pinned: false },
				{
					label: "Work",
					rel: "current",
					href: "/queue?readlist=work",
					pinned: true,
					preferences: { label: "Preferences", href: "/queue/queues/work/preferences?platform=ios" },
				},
			]);
		});

		it.each([
			{ where: "names no readlist", queryParams: { readlistKey: "readlist" } },
			{ where: "names the default readlist", queryParams: { readlistKey: "readlist", readlist: DEFAULT_READLIST_SLUG } },
		] as const)("gives the \"All\" readlist an Integrations destination when the collection $where", ({ queryParams }) => {
			const entity = toArticleCollectionEntity(
				empty,
				queryParams,
				{ tabs, readlists: twoReadlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW, surfacePlatform: "android" },
			);

			expect(entity.properties?.readlists).toEqual([
				{
					label: "All",
					rel: "current",
					href: "/queue",
					pinned: false,
					integrations: { label: "Connectors", href: "/newsletters?platform=android" },
				},
				{ label: "Work", rel: "readlist", href: "/queue?readlist=work", pinned: false },
			]);
		});

		it.each([
			{ where: "a named readlist", queryParams: { readlistKey: "readlist", readlist: WORK } },
			{ where: "the default readlist", queryParams: { readlistKey: "readlist" } },
		] as const)("advertises no destination on $where outside a native app", ({ queryParams }) => {
			const entity = toArticleCollectionEntity(empty, queryParams, {
				tabs,
				readlists: twoReadlists,
				pinnedReadlists: [],
				addToReadlist: "advertised", hasPaidFeatures: true,
				now: NOW,
			});

			const entries = z.array(z.record(z.string(), z.unknown())).parse(entity.properties?.readlists);
			expect(entries.map((entry) => Object.keys(entry).sort())).toEqual([
				["href", "label", "pinned", "rel"],
				["href", "label", "pinned", "rel"],
			]);
		});
	});

	it("advertises a titled add-links-help link so already-installed clients resolve the help URL", () => {
		const result: FindArticlesResult = {
			articles: [],
			total: 0,
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, { readlistKey: "readlist" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		expect(entity.links).toContainEqual({
			rel: ["add-links-help"],
			title: "How to add links",
			href: "/help/add-links",
		});
	});

	it("includes next link when more pages exist", () => {
		const result: FindArticlesResult = {
			articles: Array.from({ length: 20 }, (_, i) => makeArticle(`${i}`)),
			total: 42,
			hasMore: true,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, { readlistKey: "readlist" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		const nextLink = entity.links?.find((l) => l.rel.includes("next"));
		expect(nextLink?.href).toContain("page=2");
	});

	it("leaves the next link unmarked when the page it leads to is still resolved during an offline download", () => {
		const result: FindArticlesResult = {
			articles: Array.from({ length: 20 }, (_, i) => makeArticle(`${i}`)),
			total: 60,
			hasMore: true,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, { readlistKey: "readlist" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		expect(entity.links?.find((l) => l.rel.includes("next"))).toEqual({ rel: ["next"], href: "/queue?page=2" });
	});

	it("marks the next link offline-prefetch when the page it leads to is past the offline download's resolving pages", () => {
		const result: FindArticlesResult = {
			articles: Array.from({ length: 20 }, (_, i) => makeArticle(`${i}`)),
			total: 60,
			hasMore: true,
			page: 2,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, { readlistKey: "readlist", page: 2 }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		expect(entity.links?.find((l) => l.rel.includes("next"))).toEqual({
			rel: ["next"],
			class: ["offline-prefetch"],
			href: "/queue?page=3",
		});
	});

	it("includes prev link when not on first page", () => {
		const result: FindArticlesResult = {
			articles: Array.from({ length: 20 }, (_, i) => makeArticle(`${i}`)),
			total: 42,
			hasMore: true,
			page: 2,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, { readlistKey: "readlist", page: 2 }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		const prevLink = entity.links?.find((l) => l.rel.includes("prev"));
		expect(prevLink?.href).toContain("page=1");
	});

	it("last page omits the next link", () => {
		const result: FindArticlesResult = {
			articles: [makeArticle("1"), makeArticle("2")],
			total: 22,
			hasMore: false,
			page: 2,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, { readlistKey: "readlist", page: 2 }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		const linkRels = entity.links?.map((l) => l.rel[0]);
		expect(linkRels).toEqual(["self", "root", "home", "account", "add-links-help", "upload", "prev"]);
	});

	it("single page omits both pagination links", () => {
		const result: FindArticlesResult = {
			articles: [makeArticle("1")],
			total: 1,
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, { readlistKey: "readlist" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		const linkRels = entity.links?.map((l) => l.rel[0]);
		expect(linkRels).toEqual(["self", "root", "home", "account", "add-links-help", "upload"]);
	});

	it("preserves query params in pagination links", () => {
		const result: FindArticlesResult = {
			articles: Array.from({ length: 20 }, (_, i) => makeArticle(`${i}`)),
			total: 42,
			hasMore: true,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, {
			readlistKey: "readlist",
			status: "unread",
			order: "desc",
		}, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		const nextLink = entity.links?.find((l) => l.rel.includes("next"));
		expect(nextLink?.href).toContain("status=unread");
		expect(nextLink?.href).toContain("order=desc");
	});

	it("includes save-article action", () => {
		const result: FindArticlesResult = {
			articles: [],
			total: 0,
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, { readlistKey: "readlist" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		const saveAction = entity.actions?.find((a) => a.name === "save-article");
		expect(saveAction?.method).toBe("POST");
		expect(saveAction?.fields?.some((f) => f.name === "url")).toBe(true);
		expect(saveAction?.title).toBe("Save a link");
	});

	it("gives every advertised action a human title", () => {
		const result: FindArticlesResult = {
			articles: [],
			total: 0,
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, { readlistKey: "readlist" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		const titles = Object.fromEntries(
			(entity.actions ?? []).map((a) => [a.name, a.title]),
		);
		expect(titles).toEqual({
			"save-article": "Save a link",
			"save-content": "Save a file",
			search: "Search",
		});
	});

	it("includes save-articles bulk action", () => {
		const result: FindArticlesResult = {
			articles: [],
			total: 0,
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, { readlistKey: "readlist" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		const saveArticlesAction = entity.actions?.find((a) => a.name === "save-articles");
		expect(saveArticlesAction?.href).toBe("/queue/save-articles");
		expect(saveArticlesAction?.method).toBe("POST");
		expect(saveArticlesAction?.type).toBe("multipart/form-data");
		expect(saveArticlesAction?.fields?.map((f) => f.name)).toEqual(["manifest", "content"]);
		const contentField = saveArticlesAction?.fields?.find((f) => f.name === "content");
		expect(contentField?.maxRequestBytes).toBe(MAX_UPLOAD_REQUEST_BYTES);
	});

	it("advertises a title-less stage-upload action for a native app's file upload", () => {
		const result: FindArticlesResult = {
			articles: [],
			total: 0,
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, { readlistKey: "readlist" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		const stageUpload = entity.actions?.find((a) => a.name === "stage-upload");
		expect(stageUpload?.href).toBe("/upload");
		expect(stageUpload?.method).toBe("POST");
		expect(stageUpload?.type).toBe("application/x-www-form-urlencoded");
		expect(stageUpload?.fields).toEqual([
			{ name: "fileName", type: "text" },
			{ name: "byteLength", type: "number" },
			{ name: "readlists", type: "hidden", value: "" },
		]);
		expect(stageUpload?.title).toBe(undefined);
	});

	it("advertises a create-session action so a client discovers the reader session mint", () => {
		const result: FindArticlesResult = {
			articles: [],
			total: 0,
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, { readlistKey: "readlist" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		const sessionAction = entity.actions?.find((a) => a.name === "create-session");
		expect(sessionAction?.href).toBe("/auth/session");
		expect(sessionAction?.method).toBe("POST");
	});

	it("advertises a create-browser-handoff action so the app can hand its sign-in to the external browser", () => {
		const result: FindArticlesResult = {
			articles: [],
			total: 0,
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, { readlistKey: "readlist" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		const handoffAction = entity.actions?.find((a) => a.name === "create-browser-handoff");
		expect(handoffAction?.href).toBe("/auth/handoff");
		expect(handoffAction?.method).toBe("POST");
		expect(handoffAction?.title).toBeUndefined();
	});

	it("advertises a title-less report-age-range action so the apps can report the store's age signal", () => {
		const empty: FindArticlesResult = { articles: [], total: 0, hasMore: false, page: 1, pageSize: 20 };

		const entity = toArticleCollectionEntity(empty, { readlistKey: "readlist" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		expect(entity.actions?.find((a) => a.name === "report-age-range")).toEqual({
			name: "report-age-range",
			href: "/queue/age-range",
			method: "POST",
			type: "application/x-www-form-urlencoded",
			fields: [
				{ name: "ageRange", type: "text" },
				{ name: "parentalApproval", type: "text" },
			],
		});
	});

	describe("readlist management actions", () => {
		const empty: FindArticlesResult = { articles: [], total: 0, hasMore: false, page: 1, pageSize: 20 };

		it.each([
			{ where: "a collection that names no readlist", queryParams: { readlistKey: "readlist" }, owned: readlists },
			{
				where: "the default readlist",
				queryParams: { readlistKey: "readlist", readlist: DEFAULT_READLIST_SLUG, status: "unread" },
				owned: readlists,
			},
			{ where: "one of the reader's own readlists", queryParams: { readlistKey: "readlist", readlist: WORK, status: "unread" }, owned: twoReadlists },
		] as const)("advertises a title-less create-readlist on $where", ({ queryParams, owned }) => {
			const entity = toArticleCollectionEntity(empty, queryParams, { tabs, readlists: owned, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

			expect(entity.actions?.find((action) => action.name === "create-readlist")).toEqual({
				name: "create-readlist",
				href: "/queue/queues",
				method: "POST",
				type: "application/x-www-form-urlencoded",
				fields: [{ name: "label", type: "text" }],
			});
		});

		const everyCollectionAction = [
			"save-article",
			"save-articles",
			"save-content",
			"stage-upload",
			"search",
			"lookup-article",
			"find-articles",
			"create-session",
			"create-browser-handoff",
			"report-age-range",
			"create-readlist",
		];

		it.each([
			{ where: "unnamed collection", queryParams: { readlistKey: "readlist" }, owned: readlists, names: everyCollectionAction },
			{
				where: "default readlist",
				queryParams: { readlistKey: "readlist", readlist: DEFAULT_READLIST_SLUG, status: "unread" },
				owned: readlists,
				names: everyCollectionAction,
			},
			{
				where: "named readlist",
				queryParams: { readlistKey: "readlist", readlist: WORK, status: "unread" },
				owned: twoReadlists,
				names: [...everyCollectionAction, "rename-readlist", "delete-readlist", "pin-readlist"],
			},
		] as const)("advertises exactly the $where actions", ({ queryParams, owned, names }) => {
			const entity = toArticleCollectionEntity(empty, queryParams, { tabs, readlists: owned, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

			expect(entity.actions?.map((action) => action.name)).toEqual(names);
		});

		it("points rename-readlist and delete-readlist at the addressed readlist", () => {
			const entity = toArticleCollectionEntity(
				empty,
				{ readlistKey: "readlist", readlist: WORK, status: "unread" },
				{ tabs, readlists: twoReadlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW },
			);

			expect(
				entity.actions?.filter((action) => action.name === "rename-readlist" || action.name === "delete-readlist"),
			).toEqual([
				{
					name: "rename-readlist",
					href: "/queue/queues/work/rename",
					method: "POST",
					type: "application/x-www-form-urlencoded",
					fields: [{ name: "label", type: "text" }],
				},
				{
					name: "delete-readlist",
					href: "/queue/queues/work/delete",
					method: "POST",
					type: "application/x-www-form-urlencoded",
				},
			]);
		});

		it.each([
			{ state: "not pinned", pinnedReadlists: [], action: { name: "pin-readlist", href: "/queue/queues/work/pin" } },
			{ state: "pinned", pinnedReadlists: [WORK], action: { name: "unpin-readlist", href: "/queue/queues/work/unpin" } },
		])("offers only the pin toggle that applies to a named readlist that is $state", ({ pinnedReadlists, action }) => {
			const entity = toArticleCollectionEntity(
				empty,
				{ readlistKey: "readlist", readlist: WORK, status: "unread" },
				{ tabs, readlists: twoReadlists, pinnedReadlists, addToReadlist: "advertised", hasPaidFeatures: true, now: NOW },
			);

			expect(entity.actions?.filter((candidate) => candidate.name.endsWith("pin-readlist"))).toEqual([
				{ ...action, method: "POST", type: "application/x-www-form-urlencoded" },
			]);
		});

		it("gives shipped native builds no control to render for the pin toggles: no title, no fields, not named delete", () => {
			const toggles = [[], [WORK]].flatMap((pinnedReadlists) =>
				(
					toArticleCollectionEntity(
						empty,
						{ readlistKey: "readlist", readlist: WORK, status: "unread" },
						{ tabs, readlists: twoReadlists, pinnedReadlists, addToReadlist: "advertised", hasPaidFeatures: true, now: NOW },
					).actions ?? []
				).filter((action) => action.name.endsWith("pin-readlist")),
			);

			expect(toggles.map((action) => action.name)).toEqual(["pin-readlist", "unpin-readlist"]);
			for (const action of toggles) {
				expect(action).not.toHaveProperty("title");
				expect(action).not.toHaveProperty("fields");
			}
		});

		it("points search at All, not at the named readlist it is advertised on", () => {
			const entity = toArticleCollectionEntity(
				empty,
				{ readlistKey: "readlist", readlist: WORK, status: "unread" },
				{ tabs, readlists: twoReadlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW },
			);

			expect(entity.actions?.find((action) => action.name === "search")?.href).toBe("/queue");
		});
	});

	it("includes search action with filter fields", () => {
		const result: FindArticlesResult = {
			articles: [],
			total: 0,
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, { readlistKey: "readlist" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		const filterAction = entity.actions?.find(
			(a) => a.name === "search",
		);
		expect(filterAction?.method).toBe("GET");
		expect(filterAction?.fields?.map((f) => f.name)).toEqual([
			"status",
			"order",
			"page",
			"url",
		]);
	});

	it("attaches a warning to properties when one is provided", () => {
		const result: FindArticlesResult = {
			articles: [],
			total: 0,
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(
			result,
			{ readlistKey: "readlist" },
			{ tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW, warning: { code: "unsupported_scheme", message: "Only http and https URLs can be saved" } },
		);

		expect(entity.properties).toMatchObject({
			warning: {
				code: "unsupported_scheme",
				message: "Only http and https URLs can be saved",
			},
		});
	});

	it("points every embedded article's read link at the /view reader", () => {
		const result: FindArticlesResult = {
			articles: [makeArticle("1"), makeArticle("2")],
			total: 2,
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, { readlistKey: "readlist" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		for (const sub of entity.entities ?? []) {
			const readLink = sub.links?.find((l) => l.rel.includes("read"));
			expect(readLink?.href).toMatch(/\/queue\/.+\/view$/);
		}
	});

	it("omits warning from properties when no option is provided", () => {
		const result: FindArticlesResult = {
			articles: [],
			total: 0,
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, { readlistKey: "readlist" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		expect(entity.properties).not.toHaveProperty("warning");
	});

	describe("Hand Picked hint", () => {
		const emptyResult: FindArticlesResult = { articles: [], total: 0, hasMore: false, page: 1, pageSize: 20 };

		it("sends a native app the Hand Picked hint with its web link", () => {
			const entity = toArticleCollectionEntity(
				emptyResult,
				{ readlistKey: "readlist", readlist: HAND_PICKED_SCOPE },
				{ tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW, surfacePlatform: "ios" },
			);

			expect(entity.properties?.hint).toEqual({
				text: "Saves from the web, browser extensions and mobile apps appear here. To add another article, use “Add to readlist” on the web.",
				link: { label: "Open All on the web", href: "/queue" },
			});
		});

		it("sends no hint for the All readlist", () => {
			const entity = toArticleCollectionEntity(
				emptyResult,
				{ readlistKey: "readlist", readlist: DEFAULT_READLIST_SLUG },
				{ tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW, surfacePlatform: "android" },
			);

			expect(entity.properties?.hint).toBeUndefined();
		});

		it("sends no hint to a client that is not a native app", () => {
			const entity = toArticleCollectionEntity(
				emptyResult,
				{ readlistKey: "readlist", readlist: HAND_PICKED_SCOPE },
				{ tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW },
			);

			expect(entity.properties?.hint).toBeUndefined();
		});

		it("offers to set Hand Picked as home, returning to Hand Picked", () => {
			const entity = toArticleCollectionEntity(
				emptyResult,
				{ readlistKey: "readlist", readlist: HAND_PICKED_SCOPE },
				{ tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW, surfacePlatform: "ios", setHome: { target: { slug: HAND_PICKED_SCOPE }, label: "Hand Picked" } },
			);

			expect(entity.actions).toContainEqual(expect.objectContaining({
				name: "set-home-readlist",
				title: "Set Hand Picked as home",
				method: "POST",
				href: `/queue/queues/~hand-picked/home?returnTo=${encodeURIComponent("/queue?scope=hand-picked")}`,
			}));
		});
	});

	it("attaches the iOS save-in-progress notice to properties for a native-app request", () => {
		const result: FindArticlesResult = {
			articles: [],
			total: 0,
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, { readlistKey: "readlist" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW, showSaveInProgressNotice: true });

		expect(entity.properties).toMatchObject({
			messages: [
				{
					type: "warning",
					content: { type: "text/html", body: "Don't close this — it's still saving." },
				},
			],
		});
	});

	it("omits the save-in-progress notice when the request is not the native iOS app", () => {
		const result: FindArticlesResult = {
			articles: [],
			total: 0,
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, { readlistKey: "readlist" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		expect(entity.properties).not.toHaveProperty("messages");
	});

	it("throws when the result carries no total, since Siren pagination cannot be derived without one", () => {
		const result: FindArticlesResult = {
			articles: [makeArticle("1")],
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		expect(() => toArticleCollectionEntity(result, { readlistKey: "readlist" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW })).toThrow(
			"Siren collection requires a total",
		);
	});


	it("advertises every readlist the reader owns, marking the addressed one current and giving each its default view", () => {
		const result: FindArticlesResult = {
			articles: [],
			total: 0,
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(
			result,
			{ readlistKey: "readlist", readlist: WORK, status: "read", page: 1 },
			{ tabs, readlists: twoReadlists, pinnedReadlists: [WORK], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW },
		);

		expect(entity.properties?.readlists).toEqual([
			{ label: "All", rel: "readlist", href: "/queue", pinned: false },
			{ label: "Work", rel: "current", href: "/queue?readlist=work", pinned: true },
		]);
	});

	it("marks the default readlist current when the collection addressed no readlist", () => {
		const result: FindArticlesResult = {
			articles: [],
			total: 0,
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, { readlistKey: "readlist" }, { tabs, readlists: twoReadlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		expect(entity.properties?.readlists).toEqual([
			{ label: "All", rel: "current", href: "/queue", pinned: false },
			{ label: "Work", rel: "readlist", href: "/queue?readlist=work", pinned: false },
		]);
	});

	it("carries the addressed readlist on every href it builds, so a client keeps one pointer and never assembles a query", () => {
		const article = makeArticle("1");
		const result: FindArticlesResult = {
			articles: [article],
			total: 42,
			hasMore: true,
			page: 2,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(
			result,
			{ readlistKey: "readlist", readlist: WORK, status: "unread", page: 2 },
			{ tabs, readlists: twoReadlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW },
		);
		const hrefFor = (rel: string) => entity.links?.find((link) => link.rel.includes(rel))?.href;
		const sub = entity.entities?.[0];

		expect({
			self: hrefFor("self"),
			prev: hrefFor("prev"),
			next: hrefFor("next"),
			pages: (entity.properties?.pages as { href: string }[]).map((page) => page.href),
			tabs: (entity.properties?.tabs as { href: string }[]).map((tab) => tab.href),
			read: sub?.links?.find((link) => link.rel.includes("read"))?.href,
			updateStatus: sub?.actions?.find((action) => action.name === "update-status")?.href,
			saveArticle: entity.actions?.find((action) => action.name === "save-article")?.href,
		}).toEqual({
			self: "/queue?readlist=work&status=unread&page=2",
			prev: "/queue?readlist=work&status=unread&page=1",
			next: "/queue?readlist=work&status=unread&page=3",
			pages: [
				"/queue?readlist=work&status=unread&page=1",
				"/queue?readlist=work&status=unread&page=2",
				"/queue?readlist=work&status=unread&page=3",
			],
			tabs: ["/queue?readlist=work&status=unread", "/queue?readlist=work&status=read"],
			read: `/queue/${article.id.value}/view?readlist=work`,
			updateStatus: `/queue/${article.id.value}/status?readlist=work&status=unread`,
			saveArticle: "/queue?readlist=work",
		});
	});

	it("names the readlist under the retired queue key on every href for an old iPhone build, which ticks share targets by exact href", () => {
		const article = makeArticle("1");
		const result: FindArticlesResult = {
			articles: [article],
			total: 42,
			hasMore: true,
			page: 2,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(
			result,
			{ readlistKey: "queue", readlist: WORK, status: "unread", page: 2 },
			{ tabs, readlists: twoReadlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW, sort: { options: sortOptions, current: "desc" } },
		);
		const hrefs = z.array(z.object({ href: z.string() }));
		const hrefFor = (rel: string) => entity.links?.find((link) => link.rel.includes(rel))?.href;
		const sub = entity.entities?.[0];

		expect({
			self: hrefFor("self"),
			prev: hrefFor("prev"),
			next: hrefFor("next"),
			pages: hrefs.parse(entity.properties?.pages).map((page) => page.href),
			tabs: hrefs.parse(entity.properties?.tabs).map((tab) => tab.href),
			readlists: hrefs.parse(entity.properties?.readlists).map((readlist) => readlist.href),
			sort: hrefs.parse(entity.properties?.sort).map((order) => order.href),
			read: sub?.links?.find((link) => link.rel.includes("read"))?.href,
			updateStatus: sub?.actions?.find((action) => action.name === "update-status")?.href,
			saveArticle: entity.actions?.find((action) => action.name === "save-article")?.href,
		}).toEqual({
			self: "/queue?queue=work&status=unread&page=2",
			prev: "/queue?queue=work&status=unread&page=1",
			next: "/queue?queue=work&status=unread&page=3",
			pages: [
				"/queue?queue=work&status=unread&page=1",
				"/queue?queue=work&status=unread&page=2",
				"/queue?queue=work&status=unread&page=3",
			],
			tabs: ["/queue?queue=work&status=unread", "/queue?queue=work&status=read"],
			readlists: ["/queue", "/queue?queue=work"],
			sort: ["/queue?queue=work&status=unread&order=desc", "/queue?queue=work&status=unread&order=asc"],
			read: `/queue/${article.id.value}/view?queue=work`,
			updateStatus: `/queue/${article.id.value}/status?queue=work&status=unread`,
			saveArticle: "/queue?queue=work",
		});
	});

	it("labels the collection's total through the caller's formatter, called with the result's total", () => {
		const result: FindArticlesResult = {
			articles: [makeArticle("1")],
			total: 42,
			hasMore: true,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(
			result,
			{ readlistKey: "readlist", status: "unread" },
			{ tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW, totalLabel: ({ total }) => `${total} Saved Articles` },
		);

		expect(entity.properties?.total).toEqual({ label: "42 Saved Articles" });
	});

	it("advertises both sort orders with the served one current", () => {
		const result: FindArticlesResult = {
			articles: [makeArticle("1")],
			total: 1,
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(
			result,
			{ readlistKey: "readlist", status: "unread" },
			{ tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW, sort: { options: sortOptions, current: "asc" } },
		);

		expect(entity.properties?.sort).toEqual([
			{ label: "Newest first", rel: "sort", order: "desc", href: "/queue?status=unread&order=desc" },
			{ label: "Oldest first", rel: "current", order: "asc", href: "/queue?status=unread&order=asc" },
		]);
	});

	it("keeps the readlist and status on every sort href and drops the page and url, so a sort lands on page 1 of the same view", () => {
		const result: FindArticlesResult = {
			articles: [makeArticle("1")],
			total: 42,
			hasMore: true,
			page: 2,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(
			result,
			{ readlistKey: "readlist", readlist: WORK, status: "unread", order: "desc", page: 2, url: "https://example.com/1" },
			{ tabs, readlists: twoReadlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW, sort: { options: sortOptions, current: "desc" } },
		);

		expect(z.array(z.object({ href: z.string() })).parse(entity.properties?.sort).map((entry) => entry.href)).toEqual([
			"/queue?readlist=work&status=unread&order=desc",
			"/queue?readlist=work&status=unread&order=asc",
		]);
	});

	it("carries neither a total nor a sort when the caller passes no formatter and no sort options", () => {
		const result: FindArticlesResult = {
			articles: [makeArticle("1")],
			total: 1,
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(result, { readlistKey: "readlist" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW });

		expect(Object.keys(entity.properties ?? {}).sort()).toEqual(["browseReadlists", "pageSize", "pages", "readlists", "tabs"]);
	});

	it("answers a collection naming the default readlist with the entity a client that names none already reads", () => {
		const result: FindArticlesResult = {
			articles: [makeArticle("1")],
			total: 1,
			hasMore: false,
			page: 1,
			pageSize: 20,
		};

		expect(
			toArticleCollectionEntity(
				result,
				{ readlistKey: "readlist", readlist: DEFAULT_READLIST_SLUG, status: "unread" },
				{ tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW },
			),
		).toEqual(toArticleCollectionEntity(result, { readlistKey: "readlist", status: "unread" }, { tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW }));
	});

	it("keeps the retired queue vocabulary off every name, key and query key a client reads", () => {
		const result: FindArticlesResult = {
			articles: [makeArticle("1"), makeArticle("2")],
			total: 42,
			hasMore: true,
			page: 2,
			pageSize: 20,
		};

		const entity = toArticleCollectionEntity(
			result,
			{ readlistKey: "readlist", readlist: WORK, status: "unread", order: "desc", page: 2, url: "https://example.com/1" },
			{
				tabs,
				readlists: twoReadlists,
				pinnedReadlists: [],
				addToReadlist: "advertised", hasPaidFeatures: true,
				now: NOW,
				sort: { options: sortOptions, current: "desc" },
				totalLabel: ({ total }) => `${total} Saved Articles`,
				surfacePlatform: "ios",
				showSaveInProgressNotice: true,
				appearance: "dark",
				warning: { code: "unsupported_scheme", message: "Only http and https URLs can be saved" },
			},
		);
		const entries = z.array(z.looseObject({ href: z.string() }));
		const listEntries = [
			...entries.parse(entity.properties?.pages),
			...entries.parse(entity.properties?.tabs),
			...entries.parse(entity.properties?.readlists),
			...entries.parse(entity.properties?.sort),
		];
		const subEntities = entity.entities ?? [];
		const actions = [...(entity.actions ?? []), ...subEntities.flatMap((sub) => sub.actions ?? [])];
		const links = [...(entity.links ?? []), ...subEntities.flatMap((sub) => sub.links ?? [])];
		const actionNames = actions.map((action) => action.name);
		const fieldNames = actions.flatMap((action) => (action.fields ?? []).map((field) => field.name));
		const propertyKeys = [
			...Object.keys(entity.properties ?? {}),
			...subEntities.flatMap((sub) => Object.keys(sub.properties ?? {})),
			...listEntries.flatMap((entry) => Object.keys(entry)),
		];
		const queryKeys = [
			...links.map((link) => link.href),
			...actions.map((action) => action.href),
			...listEntries.map((entry) => entry.href),
		].flatMap((href) => [...new URL(href, "https://collection.invalid").searchParams.keys()]);

		for (const token of [...actionNames, ...fieldNames, ...propertyKeys, ...queryKeys]) {
			expect([token, token.includes("queue")]).toEqual([token, false]);
		}
		expect(actionNames).toContain("save-article");
		expect(actionNames).toContain("update-status");
		expect(fieldNames).toContain("readlists");
		expect(propertyKeys).toContain("readlists");
		expect(propertyKeys).toContain("rel");
		expect(queryKeys).toContain("readlist");
	});

});

describe("toArticleCollectionEntity with find-articles", () => {
	const empty: FindArticlesResult = { articles: [], total: 0, hasMore: false, page: 1, pageSize: 20 };

	it.each([
		{ discovery: { q: "rust", time: [], saved: [] }, clear: "Clear search", offers: ["clearSearch"] },
		{ discovery: { time: ["under-5" as const], saved: [] }, clear: "Clear filters", offers: ["clearFilters"] },
		{ discovery: { q: "rust", time: [], saved: ["week" as const] }, clear: "Clear search and filters", offers: ["clearSearch", "clearFilters"] },
	])("names the clear for $clear and offers only the clears that apply", ({ discovery, clear, offers }) => {
		const entity = toArticleCollectionEntity(
			empty,
			{ readlistKey: "readlist", status: "unread", findArticles: { discovery } },
			{ tabs, readlists, pinnedReadlists: [], addToReadlist: "advertised", hasPaidFeatures: true, now: NOW },
		);

		const property = z
			.object({ findArticles: z.looseObject({ clear: z.object({ title: z.string(), href: z.string() }) }) })
			.parse(entity.properties).findArticles;
		expect(property.clear).toEqual({ title: clear, href: "/queue?status=unread" });
		expect(Object.keys(property).filter((key) => key.startsWith("clear") && key !== "clear")).toEqual(offers);
		expect(property.noMatches).toBeUndefined();
	});
});
