import type {
	ArticleStatus,
	Minutes,
	SavedArticle,
} from "@packages/domain/article";
import { ABSENT_ENCLOSURE, type EnclosureRead, ReaderArticleHashId } from "@packages/domain/article";
import { DEFAULT_READLIST_SLUG, ReadlistSlugSchema } from "@packages/domain/readlist";
import type { UserId } from "@packages/domain/user";
import type { ArticleCrawl } from "@packages/provider-contracts/article-crawl";
import type { GeneratedSummary } from "@packages/provider-contracts/article-summary";
import { destinationUrl, siteLabel } from "../test-helpers/article-fixtures";
import type { ReaderProvenance } from "../shared/article-body/article-header/provenance-label";
import { computeArticleContentVersion } from "../shared/article-content-version";
import { toArticleSubEntity, toArticleEntity, toSavedArticleEntity } from "./article-siren";
import { HAND_PICKED_SCOPE } from "../pages/readlist/built-in-readlists";
import { READLIST_MAX_PER_USER } from "@packages/domain/readlist";
import { MAX_POLLS } from "@packages/web-shell";
import { type CollectionQueryParams, buildQueryString } from "./collection-query";

const NOW = new Date("2026-11-05T10:03:20.000Z");
const ARTICLE_URL = "https://example.com/article";
const ARTICLE_ID = ReaderArticleHashId.from(ARTICLE_URL).value;

function makeArticle(overrides: Partial<SavedArticle> = {}): SavedArticle {
	return {
		id: ReaderArticleHashId.from(ARTICLE_URL),
		userId: "test-user-id" as UserId,
		url: ARTICLE_URL,
		destinationUrl: destinationUrl(ARTICLE_URL),
		metadata: {
			title: "Test Article",
			siteName: siteLabel("Example"),
			excerpt: "First paragraph...",
			wordCount: 1200,
			imageUrl: "https://example.com/image.jpg",
		},
		content: "<p>Full article content</p>",
		servedBody: { kind: "legacy" },
		estimatedReadTime: 5 as Minutes,
		status: "unread" as ArticleStatus,
		savedAt: new Date("2026-03-04T10:00:00.000Z"),
		readAt: undefined,
		...overrides,
	};
}

describe("toArticleSubEntity", () => {
	it("advertises the content version the web reader link carries, from the article, its crawl and its summary", () => {
		const article = makeArticle({ contentFetchedAt: new Date("2026-03-05T10:00:00.000Z") });
		const crawl: ArticleCrawl = { status: "ready" };
		const summary = { status: "ready" as const, summary: "A summary." };

		expect(toArticleSubEntity(article, { addToReadlist: "advertised", now: NOW, crawl, summary }).properties?.contentVersion).toBe(
			computeArticleContentVersion({ article, crawl, summary }),
		);
	});

	it("changes the content version when the article is crawled again, so a client's stored copy stops counting as current", () => {
		const before = toArticleSubEntity(makeArticle({ contentFetchedAt: new Date("2026-03-05T10:00:00.000Z") }), { addToReadlist: "advertised", now: NOW });
		const after = toArticleSubEntity(makeArticle({ contentFetchedAt: new Date("2026-03-06T10:00:00.000Z") }), { addToReadlist: "advertised", now: NOW });

		expect(after.properties?.contentVersion).not.toBe(before.properties?.contentVersion);
	});

	it("maps sub-entity with exact properties (no content) and structure", () => {
		const article = makeArticle({ content: "<p>Full text</p>" });
		const subEntity = toArticleSubEntity(article, { addToReadlist: "advertised", now: NOW });

		expect(subEntity).toEqual({
			class: ["article"],
			rel: ["item"],
			properties: {
				id: ARTICLE_ID,
				url: ARTICLE_URL,
				title: "Test Article",
				siteName: "Example",
				excerpt: "First paragraph...",
				imageUrl: "https://example.com/image.jpg",
				readTime: { value: "5", label: "5 min read" },
				status: "unread",
				savedAt: "2026-03-04T10:00:00.000Z",
				publishedOn: null,
				readAt: null,
				isRead: false,
				needsBrowserCapture: false,
				contentState: "processing",
				contentVersion: computeArticleContentVersion({ article, crawl: undefined, summary: undefined }),
				mediaKind: null,
				durationSeconds: null,
				processing: {
					label: "Processing",
					refresh: { href: `/queue/${ARTICLE_ID}/card?poll=1`, afterSeconds: 3 },
				},
			},
			links: [
				{ rel: ["read"], title: "Read", href: `/queue/${ARTICLE_ID}/view` },
				{ rel: ["self"], href: `/queue/${ARTICLE_ID}/card` },
				{ rel: ["original"], href: ARTICLE_URL, type: "text/html" },
			],
			actions: [
				{
					name: "update-status",
					title: "Mark as read",
					href: `/queue/${ARTICLE_ID}/status`,
					method: "POST",
					type: "application/x-www-form-urlencoded",
					fields: [{ name: "status", type: "hidden", value: "read" }],
				},
				{
					name: "add-to-readlist",
					href: `/queue/${ARTICLE_ID}/assign`,
					method: "POST",
					type: "application/json",
					fields: [{ name: "readlists", type: "text", maxItems: READLIST_MAX_PER_USER }],
				},
			],
		});
	});

	it("carries the article's publish date as a calendar date", () => {
		const subEntity = toArticleSubEntity(
			makeArticle({
				metadata: {
					title: "Test Article",
					siteName: siteLabel("Example"),
					excerpt: "First paragraph...",
					wordCount: 1200,
					publishedOn: "2025-10-08",
				},
			}),
			{ addToReadlist: "advertised", now: NOW },
		);

		expect(subEntity.properties?.publishedOn).toBe("2025-10-08");
	});

	it("withholds the read time while the crawl has not landed — a stub's minutes are synthetic", () => {
		const subEntity = toArticleSubEntity(
			makeArticle({
				metadata: {
					title: "Test Article",
					siteName: siteLabel("Example"),
					excerpt: "",
					wordCount: 0,
				},
				estimatedReadTime: 1 as Minutes,
			}),
			{ addToReadlist: "advertised", now: NOW },
		);

		expect(subEntity.properties?.readTime).toBeNull();
	});

	it("emits the server-authored read time once words are counted", () => {
		const subEntity = toArticleSubEntity(
			makeArticle({
				metadata: {
					title: "Test Article",
					siteName: siteLabel("Example"),
					excerpt: "",
					wordCount: 500,
				},
				estimatedReadTime: 3 as Minutes,
			}),
			{ addToReadlist: "advertised", now: NOW },
		);

		expect(subEntity.properties?.readTime).toEqual({ value: "3", label: "3 min read" });
	});

	it("exposes a book's chapter count beside its read time", () => {
		const book = makeArticle({
			media: { kind: "book", fileName: "dune.epub", routeId: ReaderArticleHashId.from(ARTICLE_URL), sectionCount: 23 },
		});

		expect(toArticleSubEntity(book, { addToReadlist: "advertised", now: NOW }).properties?.sectionCount).toBe(23);
	});

	it("carries no chapter count for an ordinary article", () => {
		expect(toArticleSubEntity(makeArticle(), { addToReadlist: "advertised", now: NOW }).properties).not.toHaveProperty("sectionCount");
	});

	it("exposes an owned enclosure's duration and listen time beside an unset media kind", () => {
		const enclosure: EnclosureRead = {
			kind: "owned",
			enclosure: { object: `objects/sha256/${"d".repeat(64)}/1`, mediaType: "audio/mpeg", durationSeconds: 2820 },
		};

		const { properties } = toArticleSubEntity(makeArticle(), { addToReadlist: "advertised", now: NOW, enclosure });

		expect([properties?.mediaKind, properties?.durationSeconds, properties?.readTime]).toEqual([
			null,
			2820,
			{ value: "47", label: "47 min listen" },
		]);
	});

	it("names a book's media kind with no duration", () => {
		const book = makeArticle({
			media: { kind: "book", fileName: "dune.epub", routeId: ReaderArticleHashId.from(ARTICLE_URL), sectionCount: 23 },
		});

		const { properties } = toArticleSubEntity(book, { addToReadlist: "advertised", now: NOW });

		expect([properties?.mediaKind, properties?.durationSeconds]).toEqual(["book", null]);
	});

	it("names no media kind and no duration for a link", () => {
		const { properties } = toArticleSubEntity(makeArticle(), { addToReadlist: "advertised", now: NOW, enclosure: ABSENT_ENCLOSURE });

		expect([properties?.mediaKind, properties?.durationSeconds, properties?.readTime]).toEqual([
			null,
			null,
			{ value: "5", label: "5 min read" },
		]);
	});

	it("does not advertise a delete action — deletion is website-only", () => {
		const subEntity = toArticleSubEntity(makeArticle(), { addToReadlist: "advertised", now: NOW });
		const deleteAction = subEntity.actions?.find((a) => a.name === "delete");
		expect(deleteAction).toBeUndefined();
	});

	it("emits isRead as an explicit boolean reflecting the read status", () => {
		expect(toArticleSubEntity(makeArticle({ status: "unread" }), { addToReadlist: "advertised", now: NOW }).properties?.isRead).toBe(false);
		expect(
			toArticleSubEntity(
				makeArticle({ status: "read", readAt: new Date("2026-03-04T12:00:00.000Z") }),
				{ addToReadlist: "advertised", now: NOW },
			).properties?.isRead,
		).toBe(true);
	});

	it("toggles an unread item to a server-driven Mark as read with the target value", () => {
		const subEntity = toArticleSubEntity(makeArticle({ status: "unread" }), { addToReadlist: "advertised", now: NOW });
		const updateStatus = subEntity.actions?.find((a) => a.name === "update-status");
		expect(updateStatus).toEqual({
			name: "update-status",
			title: "Mark as read",
			href: `/queue/${ARTICLE_ID}/status`,
			method: "POST",
			type: "application/x-www-form-urlencoded",
			fields: [{ name: "status", type: "hidden", value: "read" }],
		});
	});

	it("toggles a read item to a server-driven Mark as unread with the target value", () => {
		const subEntity = toArticleSubEntity(
			makeArticle({ status: "read", readAt: new Date("2026-03-04T12:00:00.000Z") }),
			{ addToReadlist: "advertised", now: NOW },
		);
		const updateStatus = subEntity.actions?.find((a) => a.name === "update-status");
		expect(updateStatus).toEqual({
			name: "update-status",
			title: "Mark as unread",
			href: `/queue/${ARTICLE_ID}/status`,
			method: "POST",
			type: "application/x-www-form-urlencoded",
			fields: [{ name: "status", type: "hidden", value: "unread" }],
		});
	});

	it("bakes the collection query into the update-status href so the mutation's redirect returns to the tab it was invoked from", () => {
		const subEntity = toArticleSubEntity(makeArticle(), {
			addToReadlist: "advertised",
			now: NOW,
			collectionQuery: { readlistKey: "readlist", status: "unread", order: "asc" },
		});
		const updateStatus = subEntity.actions?.find((a) => a.name === "update-status");
		expect(updateStatus?.href).toBe(`/queue/${ARTICLE_ID}/status?status=unread&order=asc`);
	});

	it("keeps a bare update-status href when the entity is emitted outside any collection", () => {
		const subEntity = toArticleSubEntity(makeArticle(), { addToReadlist: "advertised", now: NOW });
		const updateStatus = subEntity.actions?.find((a) => a.name === "update-status");
		expect(updateStatus?.href).toBe(`/queue/${ARTICLE_ID}/status`);
	});

	describe("readlist actions", () => {
		const NAMED_READLIST = ReadlistSlugSchema.parse("work");

		it("bakes the collection query into the add-to-readlist href the way update-status carries it", () => {
			const collectionQuery: CollectionQueryParams = { readlistKey: "readlist", readlist: NAMED_READLIST, status: "unread", order: "asc" };

			const addToReadlist = toArticleSubEntity(makeArticle(), { addToReadlist: "advertised", now: NOW, collectionQuery }).actions?.find(
				(action) => action.name === "add-to-readlist",
			);

			expect(addToReadlist).toEqual({
				name: "add-to-readlist",
				href: `/queue/${ARTICLE_ID}/assign${buildQueryString(collectionQuery)}`,
				method: "POST",
				type: "application/json",
				fields: [{ name: "readlists", type: "text", maxItems: READLIST_MAX_PER_USER }],
			});
		});

		it("offers remove-from-readlist inside one of the reader's own readlists, with the collection query baked in", () => {
			const collectionQuery: CollectionQueryParams = { readlistKey: "readlist", readlist: NAMED_READLIST, status: "read" };

			const removeFromReadlist = toArticleSubEntity(makeArticle(), { addToReadlist: "advertised", now: NOW, collectionQuery }).actions?.find(
				(action) => action.name === "remove-from-readlist",
			);

			expect(removeFromReadlist).toEqual({
				name: "remove-from-readlist",
				href: `/queue/${ARTICLE_ID}/unassign${buildQueryString(collectionQuery)}`,
				method: "POST",
				type: "application/x-www-form-urlencoded",
			});
		});

		it("keys the readlist as queue on add-to-readlist and remove-from-readlist hrefs when the collection query is keyed for an iPhone before 134", () => {
			const collectionQuery: CollectionQueryParams = { readlistKey: "queue", readlist: NAMED_READLIST, status: "unread" };

			const hrefs = Object.fromEntries(
				(toArticleSubEntity(makeArticle(), { addToReadlist: "advertised", now: NOW, collectionQuery }).actions ?? []).map((action) => [
					action.name,
					action.href,
				]),
			);

			expect(hrefs).toEqual({
				"update-status": `/queue/${ARTICLE_ID}/status?queue=work&status=unread`,
				"add-to-readlist": `/queue/${ARTICLE_ID}/assign?queue=work&status=unread`,
				"remove-from-readlist": `/queue/${ARTICLE_ID}/unassign?queue=work&status=unread`,
			});
		});

		it.each([
			{
				where: "outside any collection",
				options: { addToReadlist: "advertised", now: NOW },
				names: ["update-status", "add-to-readlist"],
			},
			{
				where: "in a collection that names no readlist",
				options: { addToReadlist: "advertised", now: NOW, collectionQuery: { readlistKey: "readlist", status: "unread" } },
				names: ["update-status", "add-to-readlist"],
			},
			{
				where: "in the default readlist",
				options: { addToReadlist: "advertised", now: NOW, collectionQuery: { readlistKey: "readlist", readlist: DEFAULT_READLIST_SLUG, status: "unread" } },
				names: ["update-status", "add-to-readlist"],
			},
			{
				where: "in one of the reader's own readlists",
				options: { addToReadlist: "advertised", now: NOW, collectionQuery: { readlistKey: "readlist", readlist: NAMED_READLIST, status: "unread" } },
				names: ["update-status", "add-to-readlist", "remove-from-readlist"],
			},
			{
				where: "outside any collection when add-to-readlist is withheld",
				options: { addToReadlist: "withheld", now: NOW },
				names: ["update-status"],
			},
			{
				where: "in a collection that names no readlist when add-to-readlist is withheld",
				options: { addToReadlist: "withheld", now: NOW, collectionQuery: { readlistKey: "readlist", status: "unread" } },
				names: ["update-status"],
			},
			{
				where: "in the default readlist when add-to-readlist is withheld",
				options: { addToReadlist: "withheld", now: NOW, collectionQuery: { readlistKey: "readlist", readlist: DEFAULT_READLIST_SLUG, status: "unread" } },
				names: ["update-status"],
			},
			{
				where: "in one of the reader's own readlists when add-to-readlist is withheld",
				options: { addToReadlist: "withheld", now: NOW, collectionQuery: { readlistKey: "readlist", readlist: NAMED_READLIST, status: "unread" } },
				names: ["update-status", "remove-from-readlist"],
			},
		] as const)("advertises exactly these item actions $where", ({ options, names }) => {
			expect(toArticleSubEntity(makeArticle(), options).actions?.map((action) => action.name)).toEqual(names);
		});

		it.each([
			{ where: "All", readlist: DEFAULT_READLIST_SLUG, names: ["update-status"] },
			{ where: "Hand Picked", readlist: HAND_PICKED_SCOPE, names: ["update-status", "remove-from-hand-picked"] },
		])("offers the scoped titled actions in $where", ({ readlist, names }) => {
			const actions = toArticleSubEntity(makeArticle(), {
				addToReadlist: "advertised",
				now: NOW,
				collectionQuery: { readlistKey: "readlist", readlist, status: "unread" },
			}).actions ?? [];

			expect(actions.filter((action) => action.title !== undefined).map((action) => action.name)).toEqual(names);
		});
	});

	it("includes read link when article has no content", () => {
		const article = makeArticle({ content: undefined });
		const subEntity = toArticleSubEntity(article, { addToReadlist: "advertised", now: NOW });

		expect(subEntity.links).toEqual([
			{ rel: ["read"], title: "Read", href: `/queue/${ARTICLE_ID}/view` },
			{ rel: ["self"], href: `/queue/${ARTICLE_ID}/card` },
			{ rel: ["original"], href: ARTICLE_URL, type: "text/html" },
		]);
	});

	it("links itself to its card with no title and no poll or collection query, even inside a collection", () => {
		const collectionQuery: CollectionQueryParams = { readlistKey: "readlist", readlist: ReadlistSlugSchema.parse("work"), status: "unread", order: "asc" };
		const subEntity = toArticleSubEntity(makeArticle(), { addToReadlist: "advertised", collectionQuery, now: NOW, pollCount: 2 });

		expect(subEntity.links?.filter((link) => link.rel.includes("self"))).toEqual([
			{ rel: ["self"], href: `/queue/${ARTICLE_ID}/card` },
		]);
	});

	it("titles the read link so looping clients use a server-authored label", () => {
		const subEntity = toArticleSubEntity(makeArticle(), { addToReadlist: "advertised", now: NOW });
		const readLink = subEntity.links?.find((l) => l.rel.includes("read"));
		expect(readLink).toEqual({
			rel: ["read"],
			title: "Read",
			href: `/queue/${ARTICLE_ID}/view`,
		});
	});

	it("advertises the redirect destination as the url for a merged article", () => {
		const subEntity = toArticleSubEntity(
			makeArticle({ url: "https://example.com/article.html", destinationUrl: destinationUrl("https://example.com/article") }),
			{ addToReadlist: "advertised", now: NOW },
		);
		expect(subEntity.properties?.url).toBe("https://example.com/article");
	});

	it("asks for a browser capture when the crawl failed because an origin edge refused our servers", () => {
		const subEntity = toArticleSubEntity(makeArticle(), {
			addToReadlist: "advertised",
			now: NOW,
			crawl: { status: "failed", outcomeRevision: 1, reason: JSON.stringify({ kind: "blocked", cause: "edge-block" }) },
		});

		expect(subEntity.properties?.needsBrowserCapture).toBe(true);
	});

	it("asks for a browser capture on a rate-limited row too — the user's own connection is not the one the origin throttled", () => {
		const subEntity = toArticleSubEntity(makeArticle(), {
			addToReadlist: "advertised",
			now: NOW,
			crawl: { status: "failed", outcomeRevision: 1, reason: JSON.stringify({ kind: "blocked", cause: "rate-limited" }) },
		});

		expect(subEntity.properties?.needsBrowserCapture).toBe(true);
	});

	it("asks for no browser capture when robots.txt is the blocker — the site asked us not to crawl it, and a capture would route around that", () => {
		const subEntity = toArticleSubEntity(makeArticle(), {
			addToReadlist: "advertised",
			now: NOW,
			crawl: { status: "failed", outcomeRevision: 1, reason: JSON.stringify({ kind: "blocked", cause: "robots" }) },
		});

		expect(subEntity.properties?.needsBrowserCapture).toBe(false);
	});

	it("asks for no browser capture in any other crawl state — the flag invites a user action, so only an edge block may raise it", () => {
		const cases: Array<[string, ArticleCrawl | undefined]> = [
			["no crawl row loaded", undefined],
			["crawl ready", { status: "ready" }],
			["crawl pending", { status: "pending", startedAt: "2026-11-05T10:00:00.000Z" }],
			[
				"failed on our own parser, which a second fetch would not fix",
				{ status: "failed", outcomeRevision: 1, reason: JSON.stringify({ kind: "parse-error", detail: "Readability null" }) },
			],
			[
				"failed on robots.txt, which the user's browser does not exempt us from",
				{ status: "failed", outcomeRevision: 1, reason: JSON.stringify({ kind: "blocked", cause: "robots" }) },
			],
			[
				"failed with a legacy bare-string reason",
				{ status: "failed", outcomeRevision: 1, reason: "crawl-failed" },
			],
			[
				"failed with the retired cloudflare cause",
				{ status: "failed", outcomeRevision: 1, reason: JSON.stringify({ kind: "blocked", cause: "cloudflare" }) },
			],
			[
				"unsupported",
				{ status: "unsupported", reason: JSON.stringify({ kind: "paywall" }) },
			],
		];

		for (const [label, crawl] of cases) {
			const subEntity = toArticleSubEntity(makeArticle(), { addToReadlist: "advertised", now: NOW, crawl });
			expect([label, subEntity.properties?.needsBrowserCapture]).toEqual([label, false]);
		}
	});

	it("states whether the article has content beside whether it is still processing, from the one classification of its crawl and summary", () => {
		const cases: Array<[string, ArticleCrawl | undefined, GeneratedSummary | undefined, string, boolean]> = [
			["crawl ready, summary ready", { status: "ready" }, { status: "ready", summary: "S." }, "available", false],
			["crawl ready, summary pending", { status: "ready" }, { status: "pending" }, "available", true],
			["crawl pending", { status: "pending", startedAt: "2026-11-05T10:00:00.000Z" }, undefined, "processing", true],
			["neither pipeline started", undefined, undefined, "processing", true],
			["no crawl row, summary ready", undefined, { status: "ready", summary: "S." }, "available", false],
			["crawl failed", { status: "failed", outcomeRevision: 1, reason: "crawl-failed" }, undefined, "unavailable", false],
			["crawl unsupported", { status: "unsupported", reason: "{}" }, { status: "skipped" }, "unavailable", false],
		];

		for (const [label, crawl, summary, contentState, processing] of cases) {
			const properties = toArticleSubEntity(makeArticle(), { addToReadlist: "advertised", now: NOW, crawl, summary }).properties;
			expect([label, properties?.contentState, properties?.processing !== undefined]).toEqual([label, contentState, processing]);
		}
	});

	it("answers unavailable for a webmail page, which is never processing", () => {
		const properties = toArticleSubEntity(makeArticle({ url: "https://mail.google.com/mail/u/0/" }), {
			addToReadlist: "advertised",
			now: NOW,
			crawl: { status: "ready" },
		}).properties;

		expect([properties?.contentState, properties?.processing]).toEqual(["unavailable", undefined]);
	});

	it("maps readAt when present", () => {
		const article = makeArticle({
			status: "read",
			readAt: new Date("2026-03-04T12:00:00.000Z"),
		});
		const subEntity = toArticleSubEntity(article, { addToReadlist: "advertised", now: NOW });

		expect(subEntity.properties?.readAt).toBe("2026-03-04T12:00:00.000Z");
	});
});

describe("card display and source links", () => {
	const PRIVATE_URL = "https://uploads.readplace.invalid/0123456789abcdef0123456789abcdef";
	const linkOf = (entity: ReturnType<typeof toArticleSubEntity>, rel: string) =>
		entity.links?.filter((link) => link.rel.includes(rel));

	it("opens a redirected article's original at its destination, the page the web card links to", () => {
		const entity = toArticleSubEntity(
			makeArticle({ url: "https://example.com/article.html", destinationUrl: destinationUrl("https://example.com/article") }),
			{ addToReadlist: "advertised", now: NOW },
		);

		expect(linkOf(entity, "original")).toEqual([
			{ rel: ["original"], href: "https://example.com/article", type: "text/html" },
		]);
	});

	it("leaves both links untitled, so a shipped app that renders titled links as row controls keeps its row as it was", () => {
		const entity = toArticleSubEntity(makeArticle({ processingNotice: "Couldn't read this upload" }), { addToReadlist: "advertised", now: NOW });

		expect(entity.links?.filter((link) => link.title !== undefined).map((link) => link.rel)).toEqual([["read"]]);
	});

	it("offers no original for a private item even though its url is set", () => {
		const entity = toArticleSubEntity(
			makeArticle({ url: PRIVATE_URL, destinationUrl: destinationUrl(PRIVATE_URL), media: { kind: "book", fileName: "dune.epub", routeId: ReaderArticleHashId.from(PRIVATE_URL) } }),
			{ addToReadlist: "advertised", now: NOW },
		);

		expect(linkOf(entity, "original")).toEqual([]);
	});

	it("offers the web upload page beside a failed upload's notice, and drops it once the notice is gone", () => {
		const failed = toArticleSubEntity(
			makeArticle({ url: PRIVATE_URL, destinationUrl: destinationUrl(PRIVATE_URL), processingNotice: "Couldn't read this upload" }),
			{ addToReadlist: "advertised", now: NOW },
		);
		const recovered = toArticleSubEntity(makeArticle({ url: PRIVATE_URL, destinationUrl: destinationUrl(PRIVATE_URL) }), {
			addToReadlist: "advertised",
			now: NOW,
		});

		expect({ failed: linkOf(failed, "upload-again"), recovered: linkOf(recovered, "upload-again") }).toEqual({
			failed: [
				{ rel: ["upload-again"], href: "/upload?utm_source=app-card&utm_medium=internal&utm_content=failed-card", type: "text/html" },
			],
			recovered: [],
		});
	});

	it("names a book's kind, chapters and read time in one label, as the web card does", () => {
		const entity = toArticleSubEntity(
			makeArticle({ url: PRIVATE_URL, destinationUrl: destinationUrl(PRIVATE_URL), media: { kind: "book", fileName: "dune.epub", routeId: ReaderArticleHashId.from(PRIVATE_URL), sectionCount: 12 }, estimatedReadTime: 185 as Minutes }),
			{ addToReadlist: "advertised", now: NOW },
		);

		expect(entity.properties?.kindLabel).toBe("Book · 12 chapters · 3h 5m read");
	});

	it("carries no kind label, suggestion or via for an ordinary link with no provenance", () => {
		const { properties } = toArticleSubEntity(makeArticle(), { addToReadlist: "advertised", now: NOW });

		expect([properties?.kindLabel, properties?.suggestion, properties?.via]).toEqual([undefined, undefined, undefined]);
	});

	it("labels a Hacker News suggestion as Readplace's", () => {
		const { properties } = toArticleSubEntity(
			makeArticle({ provenance: { kind: "hn-suggestion", campaignId: "c", snapshotAt: "s", hnItemId: 1, rank: 1 } }),
			{ addToReadlist: "advertised", now: NOW },
		);

		expect(properties?.suggestion).toBe("Added by Readplace from Hacker News");
	});

	it("shows an unrecognised email sender in the plain label, with no sender disclosure", () => {
		const provenance = { kind: "email" as const, senderEmail: "someone@example.com" };
		const { properties } = toArticleSubEntity(makeArticle({ provenance }), {
			addToReadlist: "advertised",
			now: NOW,
			readerProvenance: provenance,
		});

		expect(properties?.via).toEqual({ label: "via someone@example.com" });
	});

	it("names a recognised newsletter and discloses its sender address", () => {
		const { properties } = toArticleSubEntity(makeArticle({ provenance: { kind: "email", senderEmail: "dan@tldr.tech" } }), {
			addToReadlist: "advertised",
			now: NOW,
			readerProvenance: { kind: "newsletter", name: "TLDR", senderEmail: "dan@tldr.tech" },
		});

		expect(properties?.via).toEqual({ label: "via TLDR", sender: { name: "TLDR", address: "dan@tldr.tech" } });
	});

	it("shows no via for a save that did not arrive by email, as the web card shows none", () => {
		const { properties } = toArticleSubEntity(makeArticle({ provenance: { kind: "web" } }), {
			addToReadlist: "advertised",
			now: NOW,
			readerProvenance: { kind: "web" },
		});

		expect(properties?.via).toBeUndefined();
	});

	const EMAIL_ID = "2026-11-05T09:00:00.000Z#<issue-1@example.com>";
	const SOURCE_EMAIL_LINK = {
		rel: ["source-email"],
		href: "/inbox/2026-11-05T09%3A00%3A00.000Z%23%3Cissue-1%40example.com%3E?utm_source=app-card&utm_medium=internal&utm_content=open-source-email",
		type: "text/html",
	};

	it.each<{ arrival: string; readerProvenance: ReaderProvenance; via: { label: string; sender?: { name: string; address: string } } }>([
		{
			arrival: "a connected Gmail mailbox",
			readerProvenance: { kind: "email", senderEmail: "news@example.com", delivery: { channel: "gmail", receivedAtMessageId: EMAIL_ID } },
			via: { label: "From news@example.com via Gmail Integration" },
		},
		{
			arrival: "a Readplace inbox address",
			readerProvenance: {
				kind: "newsletter",
				name: "The Example Weekly",
				senderEmail: "weekly@example.com",
				delivery: { channel: "inbox", receivedAtMessageId: EMAIL_ID, inboxAddress: "inbox-abc123@read.place" },
			},
			via: {
				label: "From The Example Weekly via Inbox Email inbox-abc123@read.place",
				sender: { name: "The Example Weekly", address: "weekly@example.com" },
			},
		},
	])("links a save delivered to $arrival to its email, untitled, beside an unchanged via", ({ readerProvenance, via }) => {
		const entity = toArticleSubEntity(makeArticle(), { addToReadlist: "advertised", now: NOW, readerProvenance });

		expect({ links: linkOf(entity, "source-email"), via: entity.properties?.via }).toEqual({ links: [SOURCE_EMAIL_LINK], via });
	});

	it.each<{ save: string; readerProvenance: ReaderProvenance | undefined }>([
		{ save: "an email save older than recorded deliveries", readerProvenance: { kind: "email", senderEmail: "news@example.com" } },
		{ save: "a save from the web", readerProvenance: { kind: "web" } },
		{ save: "a save with no provenance", readerProvenance: undefined },
	])("offers no source email for $save", ({ readerProvenance }) => {
		const entity = toArticleSubEntity(makeArticle(), { addToReadlist: "advertised", now: NOW, readerProvenance });

		expect(linkOf(entity, "source-email")).toEqual([]);
	});
});

describe("toArticleEntity", () => {
	it("returns same structure as sub-entity without rel", () => {
		const article = makeArticle();
		const entity = toArticleEntity(article, { now: NOW });
		const subEntity = toArticleSubEntity(article, { addToReadlist: "advertised", now: NOW });

		expect(entity).not.toHaveProperty("rel");
		expect(entity.class).toEqual(subEntity.class);
		expect(entity.properties).toEqual(subEntity.properties);
		expect(entity.links).toEqual(subEntity.links);
		expect(entity.actions).toEqual(subEntity.actions);
	});
});

const ALL = { slug: DEFAULT_READLIST_SLUG, label: "All" };
const WORK = { slug: ReadlistSlugSchema.parse("work"), label: "Work" };
const RECIPES = { slug: ReadlistSlugSchema.parse("recipes"), label: "Recipes" };
const WEEKEND = { slug: ReadlistSlugSchema.parse("weekend"), label: "Weekend" };

function messageBodies(entity: ReturnType<typeof toSavedArticleEntity>): unknown {
	return entity.properties?.messages;
}

describe("properties.processing", () => {
	const NAMED_READLIST = ReadlistSlugSchema.parse("work");

	function secondsBeforeNow(seconds: number): string {
		return new Date(NOW.getTime() - seconds * 1000).toISOString();
	}

	function processingOf(entity: { properties?: Record<string, unknown> }): unknown {
		return entity.properties?.processing;
	}

	it("carries the estimate object the web card computes, for each kind", () => {
		const estimateAt = (seconds: number) =>
			processingOf(
				toArticleSubEntity(makeArticle(), {
					addToReadlist: "advertised",
					now: NOW,
					crawl: { status: "pending", startedAt: secondsBeforeNow(seconds), stage: "crawl-fetching" },
				}),
			);

		expect(estimateAt(2)).toMatchObject({ estimate: { kind: "quiet", revealInSeconds: 3, seconds: 148 } });
		expect(estimateAt(40)).toMatchObject({ estimate: { kind: "counting", seconds: 120 } });
		expect(estimateAt(200)).toMatchObject({ estimate: { kind: "almost-there" } });
	});

	it("points the refresh at the item's card with the first poll and the poll cadence when no collection addresses it", () => {
		expect(processingOf(toArticleSubEntity(makeArticle(), { addToReadlist: "advertised", now: NOW }))).toEqual({
			label: "Processing",
			refresh: { href: `/queue/${ARTICLE_ID}/card?poll=1`, afterSeconds: 3 },
		});
	});

	it("carries the collection's readlist, status and order in the refresh href so the next representation's actions land back on it", () => {
		const entity = toArticleSubEntity(makeArticle(), {
			addToReadlist: "advertised",
			now: NOW,
			collectionQuery: { readlistKey: "readlist", readlist: NAMED_READLIST, status: "read", order: "asc" },
			pollCount: 7,
		});

		expect(processingOf(entity)).toMatchObject({
			refresh: { href: `/queue/${ARTICLE_ID}/card?readlist=${NAMED_READLIST}&status=read&order=asc&poll=7` },
		});
	});

	it("names the readlist with the key the client reads", () => {
		const entity = toArticleSubEntity(makeArticle(), {
			addToReadlist: "advertised",
			now: NOW,
			collectionQuery: { readlistKey: "queue", readlist: NAMED_READLIST },
		});

		expect(processingOf(entity)).toMatchObject({
			refresh: { href: `/queue/${ARTICLE_ID}/card?queue=${NAMED_READLIST}&poll=1` },
		});
	});

	it("names a book's work in its label", () => {
		const entity = toArticleSubEntity(
			makeArticle({ media: { kind: "book", fileName: "dune.epub", routeId: ReaderArticleHashId.from(ARTICLE_URL) } }),
			{ addToReadlist: "advertised", now: NOW },
		);

		expect(processingOf(entity)).toMatchObject({ label: "Preparing your book…" });
	});

	it("carries no processing and no messages once the work settled", () => {
		const { properties } = toArticleSubEntity(makeArticle(), {
			addToReadlist: "advertised",
			now: NOW,
			crawl: { status: "ready" },
			summary: { status: "ready", summary: "A summary." },
		});

		expect(properties).not.toHaveProperty("processing");
		expect(properties).not.toHaveProperty("messages");
	});

	it("replaces processing with an escaped warning past the poll budget", () => {
		const { properties } = toArticleSubEntity(
			makeArticle({ metadata: { title: "T", siteName: siteLabel("<Site>"), excerpt: "", wordCount: 0 } }),
			{ addToReadlist: "advertised", now: NOW, pollCount: MAX_POLLS + 1 },
		);

		expect(properties).not.toHaveProperty("processing");
		expect(properties?.messages).toEqual([
			{
				type: "warning",
				content: {
					type: "text/html",
					body: `Taking a while — <a href="${ARTICLE_URL}" target="_blank" rel="noopener">open on &lt;Site&gt;</a>`,
				},
			},
		]);
	});

	it("carries an upload's failure notice escaped, as a warning", () => {
		const { properties } = toArticleSubEntity(makeArticle({ processingNotice: "Couldn't read <dune>" }), {
			addToReadlist: "advertised",
			now: NOW,
			crawl: { status: "ready" },
			summary: { status: "ready", summary: "A summary." },
		});

		expect(properties?.messages).toEqual([
			{ type: "warning", content: { type: "text/html", body: "Couldn&#x27;t read &lt;dune&gt;" } },
		]);
	});

	it("warns the saver that a PDF is held for the daily OCR page allowance while its crawl is pending", () => {
		const { properties } = toArticleSubEntity(makeArticle({ ocrPagesHold: { pages: 40, pagesLeft: 12, retryAt: new Date("2026-11-16T03:00:00.000Z") } }), {
			addToReadlist: "advertised",
			now: NOW,
			crawl: { status: "pending", startedAt: NOW.toISOString() },
		});

		expect(properties?.messages).toContainEqual({
			type: "warning",
			content: { type: "text/html", body: "This PDF has 40 pages, more than are left in today&#x27;s allowance." },
		});
	});

	it("drops a stale OCR page hold once the crawl is ready", () => {
		const { properties } = toArticleSubEntity(makeArticle({ ocrPagesHold: { pages: 40, pagesLeft: 12, retryAt: new Date("2026-11-16T03:00:00.000Z") } }), {
			addToReadlist: "advertised",
			now: NOW,
			crawl: { status: "ready" },
			summary: { status: "ready", summary: "A summary." },
		});

		expect(properties?.messages).toBeUndefined();
	});

	it("marks a just-saved article as processing with no estimate, and tells the reader only about the save", () => {
		const { properties } = toSavedArticleEntity({
			article: makeArticle({ processingNotice: "Couldn't read this upload" }),
			createdUserArticle: true,
			wroteUserArticle: true,
			resurfacedFromRead: false,
			destination: { filedInto: [ALL], readlists: [ALL] },
			readlistKey: "readlist",
			now: NOW,
		});

		expect(properties?.processing).toEqual({
			label: "Processing",
			refresh: { href: `/queue/${ARTICLE_ID}/card?poll=1`, afterSeconds: 3 },
		});
		expect(properties?.messages).toEqual([
			{ type: "success", content: { type: "text/html", body: "Article saved" } },
			{ type: "success", content: { type: "text/html", body: "Saved to your reading list" } },
		]);
	});
});

describe("toSavedArticleEntity", () => {
	it("offers the bare add-to-readlist and no remove-from-readlist on a save response, which no collection addresses", () => {
		const entity = toSavedArticleEntity({
			article: makeArticle(),
			createdUserArticle: true,
			wroteUserArticle: true,
			resurfacedFromRead: false,
			destination: { filedInto: [WORK], readlists: [ALL, WORK] },
			readlistKey: "readlist",
			now: NOW,
		});

		expect(entity.actions?.map(({ name, href }) => ({ name, href }))).toEqual([
			{ name: "update-status", href: `/queue/${ARTICLE_ID}/status` },
			{ name: "add-to-readlist", href: `/queue/${ARTICLE_ID}/assign` },
		]);
	});

	it("tells a reader who keeps one readlist that the article went to their reading list, naming no readlist", () => {
		const entity = toSavedArticleEntity({
			article: makeArticle(),
			createdUserArticle: true,
			wroteUserArticle: true,
			resurfacedFromRead: false,
			destination: { filedInto: [ALL], readlists: [ALL] },
			readlistKey: "readlist",
			now: NOW,
		});

		expect(messageBodies(entity)).toEqual([
			{ type: "success", content: { type: "text/html", body: "Article saved" } },
			{ type: "success", content: { type: "text/html", body: "Saved to your reading list" } },
		]);
	});

	it("names the readlist the save was filed into once the reader keeps more than one", () => {
		const entity = toSavedArticleEntity({
			article: makeArticle(),
			createdUserArticle: true,
			wroteUserArticle: true,
			resurfacedFromRead: false,
			destination: { filedInto: [WORK], readlists: [ALL, WORK] },
			readlistKey: "readlist",
			now: NOW,
		});

		expect(messageBodies(entity)).toEqual([
			{ type: "success", content: { type: "text/html", body: "Article saved" } },
			{ type: "success", content: { type: "text/html", body: "Saved to 'Work'" } },
		]);
	});

	it("joins two readlists the save landed in with 'and'", () => {
		const entity = toSavedArticleEntity({
			article: makeArticle(),
			createdUserArticle: true,
			wroteUserArticle: true,
			resurfacedFromRead: false,
			destination: { filedInto: [WORK, RECIPES], readlists: [ALL, WORK, RECIPES] },
			readlistKey: "readlist",
			now: NOW,
		});

		expect(messageBodies(entity)).toEqual([
			{ type: "success", content: { type: "text/html", body: "Article saved" } },
			{ type: "success", content: { type: "text/html", body: "Saved to 'Work' and 'Recipes'" } },
		]);
	});

	it("comma-separates three readlists the save landed in and keeps 'and' before the last", () => {
		const entity = toSavedArticleEntity({
			article: makeArticle(),
			createdUserArticle: true,
			wroteUserArticle: true,
			resurfacedFromRead: false,
			destination: {
				filedInto: [WORK, RECIPES, WEEKEND],
				readlists: [ALL, WORK, RECIPES, WEEKEND],
			},
			readlistKey: "readlist",
			now: NOW,
		});

		expect(messageBodies(entity)).toEqual([
			{ type: "success", content: { type: "text/html", body: "Article saved" } },
			{
				type: "success",
				content: { type: "text/html", body: "Saved to 'Work', 'Recipes' and 'Weekend'" },
			},
		]);
	});

	it("names the default readlist too, so a multi-readlist reader always learns where the save landed", () => {
		const entity = toSavedArticleEntity({
			article: makeArticle(),
			createdUserArticle: true,
			wroteUserArticle: true,
			resurfacedFromRead: false,
			destination: { filedInto: [ALL], readlists: [ALL, WORK] },
			readlistKey: "readlist",
			now: NOW,
		});

		expect(messageBodies(entity)).toEqual([
			{ type: "success", content: { type: "text/html", body: "Article saved" } },
			{ type: "success", content: { type: "text/html", body: "Saved to 'All'" } },
		]);
	});

	it("escapes the reader's own label, because the confirmation is trusted HTML on every client", () => {
		const entity = toSavedArticleEntity({
			article: makeArticle(),
			createdUserArticle: true,
			wroteUserArticle: true,
			resurfacedFromRead: false,
			destination: {
				filedInto: [{ slug: ReadlistSlugSchema.parse("risky"), label: "<b>&'x" }],
				readlists: [ALL, WORK],
			},
			readlistKey: "readlist",
			now: NOW,
		});

		expect(messageBodies(entity)).toEqual([
			{ type: "success", content: { type: "text/html", body: "Article saved" } },
			{
				type: "success",
				content: { type: "text/html", body: "Saved to '&lt;b&gt;&amp;&#x27;x'" },
			},
		]);
	});

	it("escapes every label it names, not only the first", () => {
		const entity = toSavedArticleEntity({
			article: makeArticle(),
			createdUserArticle: true,
			wroteUserArticle: true,
			resurfacedFromRead: false,
			destination: {
				filedInto: [
					{ slug: ReadlistSlugSchema.parse("risky"), label: "<b>" },
					{ slug: ReadlistSlugSchema.parse("riskier"), label: "&'x" },
				],
				readlists: [ALL, WORK],
			},
			readlistKey: "readlist",
			now: NOW,
		});

		expect(messageBodies(entity)).toEqual([
			{ type: "success", content: { type: "text/html", body: "Article saved" } },
			{
				type: "success",
				content: { type: "text/html", body: "Saved to '&lt;b&gt;' and '&amp;&#x27;x'" },
			},
		]);
	});

	it("keeps the re-save copy readlist-agnostic, since nothing new was filed anywhere", () => {
		const entity = toSavedArticleEntity({
			article: makeArticle(),
			createdUserArticle: false,
			wroteUserArticle: true,
			resurfacedFromRead: false,
			destination: { filedInto: [WORK], readlists: [ALL, WORK] },
			readlistKey: "readlist",
			now: NOW,
		});

		expect(messageBodies(entity)).toEqual([
			{ type: "success", content: { type: "text/html", body: "Already saved" } },
			{ type: "success", content: { type: "text/html", body: "Bumped to the top of the list" } },
		]);
	});

	it("says only 'Already saved' when a newer save kept the row where it was", () => {
		const entity = toSavedArticleEntity({
			article: makeArticle(),
			createdUserArticle: false,
			wroteUserArticle: false,
			resurfacedFromRead: false,
			destination: { filedInto: [ALL], readlists: [ALL] },
			readlistKey: "readlist",
			now: NOW,
		});

		expect(messageBodies(entity)).toEqual([
			{ type: "success", content: { type: "text/html", body: "Already saved" } },
		]);
	});

	it("confirms a re-save of a read article as a fresh save, because it is back in the unread list", () => {
		const entity = toSavedArticleEntity({
			article: makeArticle(),
			createdUserArticle: false,
			wroteUserArticle: true,
			resurfacedFromRead: true,
			destination: { filedInto: [ALL], readlists: [ALL] },
			readlistKey: "readlist",
			now: NOW,
		});

		expect(messageBodies(entity)).toEqual([
			{ type: "success", content: { type: "text/html", body: "Article saved" } },
			{ type: "success", content: { type: "text/html", body: "Saved to your reading list" } },
		]);
	});

	it("names the onward collection link's readlist under the retired queue key for an old iPhone build", () => {
		const entity = toSavedArticleEntity({
			article: makeArticle(),
			createdUserArticle: true,
			wroteUserArticle: true,
			resurfacedFromRead: false,
			destination: { filedInto: [WORK], readlists: [ALL, WORK] },
			readlistKey: "queue",
			now: NOW,
		});

		expect(entity.links?.find((link) => link.rel.includes("collection"))).toEqual({
			rel: ["collection"],
			title: "View Readlist",
			href: "/queue?queue=work",
		});
	});

	it("links the saved article to its card beside the onward collection link", () => {
		const entity = toSavedArticleEntity({
			article: makeArticle(),
			createdUserArticle: true,
			wroteUserArticle: true,
			resurfacedFromRead: false,
			destination: { filedInto: [ALL], readlists: [ALL] },
			readlistKey: "readlist",
			now: NOW,
		});

		expect(entity.links?.find((link) => link.rel.includes("self"))).toEqual({ rel: ["self"], href: `/queue/${ARTICLE_ID}/card` });
	});

	it("points the onward collection link at the readlist the save was filed into", () => {
		const intoWork = toSavedArticleEntity({
			article: makeArticle(),
			createdUserArticle: true,
			wroteUserArticle: true,
			resurfacedFromRead: false,
			destination: { filedInto: [WORK, RECIPES], readlists: [ALL, WORK, RECIPES] },
			readlistKey: "readlist",
			now: NOW,
		});
		const intoAll = toSavedArticleEntity({
			article: makeArticle(),
			createdUserArticle: true,
			wroteUserArticle: true,
			resurfacedFromRead: false,
			destination: { filedInto: [ALL], readlists: [ALL, WORK] },
			readlistKey: "readlist",
			now: NOW,
		});
		const collectionHref = (entity: ReturnType<typeof toSavedArticleEntity>) =>
			entity.links?.find((link) => link.rel.includes("collection"));

		expect([collectionHref(intoWork), collectionHref(intoAll)]).toEqual([
			{ rel: ["collection"], title: "View Readlist", href: "/queue?readlist=work" },
			{ rel: ["collection"], title: "View Readlist", href: "/queue" },
		]);
	});
});
