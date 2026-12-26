import assert from "node:assert/strict";
import { ReadingListItemIdSchema } from "../domain/reading-list-item-id";
import { Logger, noopLogger } from "@packages/logger";
import type { LoadPageResult, CollectionPage } from "./reading-list.types";
import { UnauthorizedError } from "../auth/unauthorized-error";
import { type SirenReadingListDeps, initSirenReadingList } from "./siren-reading-list";
import { type ExtensionDeps, initExtension } from "./siren-walker";
import {
	groupOf,
	initSaveArticleUnderstanding,
	initListArticlesUnderstanding,
} from "./siren-understandings";
import { httpCacheable } from "./siren-fetch";

const warning = { type: "warning", content: { type: "text/html", body: "One save left today." } };
const exhausted = { type: "warning", content: { type: "text/html", body: "No saves left today." } };
const related = { title: "View plans", href: "http://localhost:3000/choose" };
const offered = { rel: ["related"], title: related.title, href: "/choose" };

const COLLECTION_ACTIONS = [
	{
		name: "save-article",
		href: "/queue",
		method: "POST",
		type: "application/json",
		fields: [{ name: "url", type: "url" }],
	},
	{
		name: "search",
		href: "/queue",
		method: "GET",
		fields: [
			{ name: "status", type: "text" },
			{ name: "url", type: "url" },
		],
	},
];

function collectionResponse(entities: unknown[] = [], actions = COLLECTION_ACTIONS) {
	return JSON.stringify({
		class: ["collection", "articles"],
		entities,
		links: [{ rel: ["self"], href: "/queue" }],
		actions,
	});
}

function collectionPage(page: LoadPageResult): CollectionPage {
	if (!("items" in page)) {
		throw new Error("expected a loaded page, not a lost page list");
	}
	return page;
}

function pagedCollection(params: {
	self: string;
	entities: unknown[];
	pages: { label: string; rel: string; href: string }[];
}) {
	return JSON.stringify({
		class: ["collection", "articles"],
		properties: { pages: params.pages },
		entities: params.entities,
		links: [{ rel: ["self"], href: params.self }],
		actions: COLLECTION_ACTIONS,
	});
}

function sortedCollection(params: {
	self: string;
	entities: unknown[];
	total?: unknown;
	sort: unknown[];
}) {
	return JSON.stringify({
		class: ["collection", "articles"],
		properties: { pages: [], total: params.total, sort: params.sort },
		entities: params.entities,
		links: [{ rel: ["self"], href: params.self }],
		actions: COLLECTION_ACTIONS,
	});
}

const NEWEST_FIRST_SORT = [
	{ label: "Newest first", rel: "current", order: "desc", href: "/queue?status=unread&order=desc" },
	{ label: "Oldest first", rel: "sort", order: "asc", href: "/queue?status=unread&order=asc" },
];

const OLDEST_FIRST_SORT = [
	{ label: "Newest first", rel: "sort", order: "desc", href: "/queue?status=unread&order=desc" },
	{ label: "Oldest first", rel: "current", order: "asc", href: "/queue?status=unread&order=asc" },
];

const LOCK_MESSAGE_HTML =
	'Your account is locked because your email was never verified. Email <a href="mailto:readplace+verification@readplace.com">readplace+verification@readplace.com</a> to restore access.';

/** The Siren error the server returns when a save is refused with messages for
 * the client to render (e.g. a locked account): server-authored messages, and
 * deliberately no code and no action. */
function messageRefusalBody() {
	return JSON.stringify({
		class: ["error"],
		properties: {
			messages: [
				{ type: "warning", content: { type: "text/html", body: LOCK_MESSAGE_HTML } },
			],
		},
	});
}

function articleEntity(overrides: {
	id: string;
	url: string;
	title: string;
	savedAt: string;
	links?: unknown[];
	actions?: unknown[];
}) {
	return {
		class: ["article"],
		rel: ["item"],
		properties: {
			id: overrides.id,
			url: overrides.url,
			title: overrides.title,
			savedAt: overrides.savedAt,
		},
		links: overrides.links ?? [
			{ rel: ["read"], href: `/queue/${overrides.id}/view` },
		],
		actions: overrides.actions ?? [
			{
				name: "update-status",
				href: `/queue/${overrides.id}/status`,
				method: "POST",
			},
		],
	};
}

type Route = {
	status: number;
	body?: string;
	headers?: Record<string, string>;
};

type RouteHandler = Route | ((init?: RequestInit) => Route);

function requestInfoToUrl(input: Parameters<typeof fetch>[0]): string {
	if (typeof input === "string") return input;
	if (input instanceof URL) return input.href;
	return input.url;
}

function createRoutingFetch(routes: Record<string, RouteHandler>): {
	fetchFn: ExtensionDeps["fetchFn"];
	calls: string[];
} {
	const calls: string[] = [];
	const fetchFn: ExtensionDeps["fetchFn"] = async (input, init) => {
		const url = requestInfoToUrl(input);
		const method = init?.method ?? "GET";
		const key = `${method} ${url}`;
		calls.push(key);
		const handler = routes[key];
		if (!handler) throw new Error(`Unexpected fetch: ${key}`);
		const route = typeof handler === "function" ? handler(init) : handler;
		/** A conformant server replies in the negotiated Siren media type; default
		 * it for any body-bearing route that doesn't override Content-Type so the
		 * client's media-type gate passes. */
		const headers: Record<string, string> = {
			...(route.body !== undefined
				? { "Content-Type": "application/vnd.siren+json" }
				: {}),
			...route.headers,
		};
		return new Response(route.body ?? null, {
			status: route.status,
			headers,
		});
	};
	return { fetchFn, calls };
}

function createDeps(
	fetchFn: ExtensionDeps["fetchFn"],
	onUnauthorized: ExtensionDeps["onUnauthorized"] = async () => {},
): ExtensionDeps {
	return {
		serverUrl: "http://localhost:3000",
		getAccessToken: async () => "test-token",
		fetchFn,
		onUnauthorized,
		refreshTokens: async () => ({ ok: false, reason: "no-refresh-token" }),
	};
}

function createUnderstandings() {
	return groupOf(
		initSaveArticleUnderstanding(),
		httpCacheable(initListArticlesUnderstanding()),
	);
}

describe("initSirenReadingList capability negotiation", () => {
	function createAdapterDeps(
		fetchFn: SirenReadingListDeps["fetchFn"],
		onUnauthorized: SirenReadingListDeps["onUnauthorized"] = async () => {},
	): SirenReadingListDeps {
		return {
			serverUrl: "http://localhost:3000",
			getAccessToken: async () => "test-token",
			fetchFn,
			onUnauthorized,
			refreshTokens: async () => ({ ok: false, reason: "no-refresh-token" }),
			logger: noopLogger,
			onAdvertisedActions: () => {},
		};
	}

	function articleResponseFor(href: string) {
		return JSON.stringify({
			class: ["article"],
			properties: {
				id: "article-1",
				url: "https://example.com/article",
				title: "Captured Article",
				savedAt: "2026-01-15T10:00:00.000Z",
			},
			links: [{ rel: ["self"], href }],
			actions: [
				{
					name: "update-status",
					href: "/queue/article-1/status",
					method: "POST",
				},
			],
		});
	}

	it("carries the original gesture through a captured save, its URL fallback, and its deferred attachment", async () => {
		const url = "https://example.com/article";
		const gesture = "opaque-observation";
		const lookup = { name: "lookup-article", href: "/lookup", method: "GET", type: "application/json", fields: [{ name: "url", type: "url" }, { name: "preparePick", type: "text" }] };
		const upload = { name: "save-content", href: "/upload", method: "POST", type: "multipart/form-data", fields: [] };
		const observed = { ...COLLECTION_ACTIONS[0], fields: [{ name: "pickGesture", type: "hidden", value: gesture }] };
		const { fetchFn, calls } = createRoutingFetch({
			"GET http://localhost:3000/queue": { status: 200, body: collectionResponse([], [...COLLECTION_ACTIONS, lookup, upload]) },
			[`GET http://localhost:3000/lookup?${new URLSearchParams({ url, preparePick: "1" })}`]: { status: 200, body: collectionResponse([], [observed]) },
			"POST http://localhost:3000/upload": (init) => {
				assert(init?.body instanceof FormData);
				expect(init.body.get("pickGesture")).toBe(gesture);
				if (new Headers(init.headers).has("X-Readplace-Attachment")) return { status: 201 };
				return { status: 422, body: JSON.stringify({ properties: { code: "fallback", message: "Save link" }, actions: [COLLECTION_ACTIONS[0]] }) };
			},
			"POST http://localhost:3000/queue": (init) => {
				expect(JSON.parse(String(init?.body))).toMatchObject({ url, pickGesture: gesture });
				return { status: 201, body: articleResponseFor("/queue/article-1") };
			},
		});
		const list = initSirenReadingList(createAdapterDeps(fetchFn));
		const content = { bytes: new ArrayBuffer(8), mediaType: "text/html" };
		const saved = await list.saveUrl({ url, title: "", content });
		assert(saved.ok);
		expect(saved.pickGesture).toBe(gesture);
		await list.uploadContent({ url, content, trigger: "manual", pickGesture: saved.pickGesture });
		expect(calls.filter(call => call.includes("/lookup?"))).toHaveLength(1);
	});

	it("falls back to save-article when the server advertises no save-content", async () => {
		const { fetchFn, calls } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": {
					status: 200,
					body: collectionResponse(),
				},
				"POST http://localhost:3000/queue": {
					status: 201,
					body: articleResponseFor("/queue/article-1"),
				},
			},
		);
		const list = initSirenReadingList(createAdapterDeps(fetchFn));
		const result = await list.saveUrl({
			url: "https://example.com/article",
			title: "Captured Article",
			content: { bytes: new TextEncoder().encode("<html>captured</html>").buffer, mediaType: "text/html" },
		});
		assert.equal(result.ok, true);
		expect(calls).toContain("POST http://localhost:3000/queue");
	});

	it("prefers save-content when save-content is advertised and content is provided (PDF)", async () => {
		const COLLECTION_WITH_CONTENT = [
			COLLECTION_ACTIONS[0],
			{
				name: "save-content",
				href: "/queue/save-content",
				method: "POST",
				type: "multipart/form-data",
				fields: [
					{ name: "url", type: "url" },
					{ name: "content", type: "file" },
					{ name: "mediaType", type: "text" },
					{ name: "title", type: "text" },
				],
			},
			COLLECTION_ACTIONS[1],
		];
		let capturedBody: FormData | undefined;
		const { fetchFn, calls } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": {
					status: 200,
					body: JSON.stringify({
						class: ["collection", "articles"],
						entities: [],
						links: [{ rel: ["self"], href: "/queue" }],
						actions: COLLECTION_WITH_CONTENT,
					}),
				},
				"POST http://localhost:3000/queue/save-content": (init) => {
					capturedBody = init?.body instanceof FormData ? init.body : undefined;
					return { status: 201, body: articleResponseFor("/queue/article-1") };
				},
			},
		);
		const list = initSirenReadingList(createAdapterDeps(fetchFn));
		const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]).buffer;
		const result = await list.saveUrl({
			url: "https://example.com/x.pdf",
			title: "",
			content: { bytes: pdfBytes, mediaType: "application/pdf" },
		});
		assert.equal(result.ok, true);
		expect(calls).toContain("POST http://localhost:3000/queue/save-content");
		assert(capturedBody, "save-content request must carry a FormData body");
		expect(capturedBody.get("mediaType")).toBe("application/pdf");
	});

	it("prefers save-content when save-content is advertised and content is provided (HTML)", async () => {
		const COLLECTION_WITH_CONTENT = [
			COLLECTION_ACTIONS[0],
			{
				name: "save-content",
				href: "/queue/save-content",
				method: "POST",
				type: "multipart/form-data",
				fields: [
					{ name: "url", type: "url" },
					{ name: "content", type: "file" },
					{ name: "mediaType", type: "text" },
					{ name: "title", type: "text" },
				],
			},
			COLLECTION_ACTIONS[1],
			COLLECTION_ACTIONS[1],
		];
		let capturedBody: FormData | undefined;
		const { fetchFn, calls } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": {
					status: 200,
					body: JSON.stringify({
						class: ["collection", "articles"],
						entities: [],
						links: [{ rel: ["self"], href: "/queue" }],
						actions: COLLECTION_WITH_CONTENT,
					}),
				},
				"POST http://localhost:3000/queue/save-content": (init) => {
					capturedBody = init?.body instanceof FormData ? init.body : undefined;
					return { status: 201, body: articleResponseFor("/queue/article-1") };
				},
			},
		);
		const list = initSirenReadingList(createAdapterDeps(fetchFn));
		const result = await list.saveUrl({
			url: "https://example.com/article",
			title: "Test Title",
			content: { bytes: new TextEncoder().encode("<html>captured</html>").buffer, mediaType: "text/html" },
		});
		assert.equal(result.ok, true);
		expect(calls).toContain("POST http://localhost:3000/queue/save-content");
		assert(capturedBody, "save-content request must carry a FormData body");
		expect(capturedBody.get("mediaType")).toBe("text/html");
		expect(capturedBody.get("title")).toBe("Test Title");
	});

	it("falls back to save-article when save-content is advertised but content is not provided", async () => {
		const COLLECTION_WITH_CONTENT = [
			COLLECTION_ACTIONS[0],
			{
				name: "save-content",
				href: "/queue/save-content",
				method: "POST",
				type: "multipart/form-data",
				fields: [
					{ name: "url", type: "url" },
					{ name: "content", type: "file" },
					{ name: "mediaType", type: "text" },
					{ name: "title", type: "text" },
				],
			},
			COLLECTION_ACTIONS[1],
		];
		const { fetchFn, calls } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": {
					status: 200,
					body: JSON.stringify({
						class: ["collection", "articles"],
						entities: [],
						links: [{ rel: ["self"], href: "/queue" }],
						actions: COLLECTION_WITH_CONTENT,
					}),
				},
				"POST http://localhost:3000/queue": {
					status: 201,
					body: articleResponseFor("/queue/article-1"),
				},
			},
		);
		const list = initSirenReadingList(createAdapterDeps(fetchFn));
		const result = await list.saveUrl({
			url: "https://example.com/article",
			title: "Test",
		});
		assert.equal(result.ok, true);
		expect(calls).toContain("POST http://localhost:3000/queue");
		expect(calls).not.toContain("POST http://localhost:3000/queue/save-content");
	});
});

describe("httpCacheable", () => {
	it("should add ETag caching to understanding handler fetches", async () => {
		let filterCallCount = 0;
		const { fetchFn, calls } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": {
					status: 200,
					body: collectionResponse(),
				},
				"GET http://localhost:3000/queue?url=https%3A%2F%2Fexample.com%2Fa":
					() => {
						filterCallCount++;
						if (filterCallCount > 1) return { status: 304 };
						return {
							status: 200,
							body: collectionResponse([
								articleEntity({
									id: "1",
									url: "https://example.com/a",
									title: "A",
									savedAt: "2026-01-15T10:00:00.000Z",
								}),
							]),
							headers: { etag: '"f1"' },
						};
					},
			},
		);
		const start = initExtension(createUnderstandings(), createDeps(fetchFn));
		const collection = await start();
		const first = await collection.actions.search({
			url: "https://example.com/a",
		});
		const second = await collection.actions.search({
			url: "https://example.com/a",
		});
		expect(first.items).toHaveLength(1);
		expect(second.items).toHaveLength(1);
		expect(calls.filter((c) => c.includes("url="))).toHaveLength(2);
	});

	it("should not cache POST requests", async () => {
		const { fetchFn, calls } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": {
					status: 200,
					body: collectionResponse(),
				},
				"POST http://localhost:3000/queue": {
					status: 201,
					body: JSON.stringify({
						class: ["article"],
						properties: {
							id: "article-1",
							url: "https://example.com/a",
							title: "A",
							savedAt: "2026-01-15T10:00:00.000Z",
						},
						actions: [
							{
								name: "update-status",
								href: "/queue/article-1/status",
								method: "POST",
							},
						],
					}),
				},
			},
		);
		const start = initExtension(createUnderstandings(), createDeps(fetchFn));
		const collection = await start();
		await collection.actions["save-article"]({
			url: "https://example.com/a",
		});
		await collection.actions["save-article"]({
			url: "https://example.com/b",
		});
		expect(calls.filter((c) => c.startsWith("POST"))).toHaveLength(2);
	});

	it("should not cache when response has no ETag", async () => {
		const { fetchFn, calls } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": {
					status: 200,
					body: collectionResponse(),
				},
				"GET http://localhost:3000/queue?url=https%3A%2F%2Fexample.com%2Fa":
					{
						status: 200,
						body: collectionResponse(),
					},
			},
		);
		const start = initExtension(createUnderstandings(), createDeps(fetchFn));
		const collection = await start();
		await collection.actions.search({
			url: "https://example.com/a",
		});
		await collection.actions.search({
			url: "https://example.com/a",
		});
		expect(calls.filter((c) => c.includes("url="))).toHaveLength(2);
	});
});

describe("toReadingListItem error handling", () => {
	it("throws when server response entity has no properties", async () => {
		const { fetchFn } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": {
					status: 200,
					body: collectionResponse([{}]),
				},
			},
		);
		const start = initExtension(createUnderstandings(), createDeps(fetchFn));
		await expect(start()).rejects.toThrow(
			"Server response entity missing properties",
		);
	});

	it("degrades an entity missing non-identity fields to a renderable item instead of failing the collection", async () => {
		const { fetchFn } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": {
					status: 200,
					body: collectionResponse([
						{ properties: { id: "1", url: "https://example.com" } },
					]),
				},
			},
		);
		const start = initExtension(createUnderstandings(), createDeps(fetchFn));
		const result = await start();
		expect(result.items).toHaveLength(1);
		expect(result.items[0].id).toBe("1");
		expect(result.items[0].url).toBe("https://example.com");
		expect(result.items[0].title).toBe("");
	});
});

describe("initSirenReadingList", () => {
	function createAdapterDeps(
		fetchFn: SirenReadingListDeps["fetchFn"],
		onUnauthorized: SirenReadingListDeps["onUnauthorized"] = async () => {},
	): SirenReadingListDeps {
		return {
			serverUrl: "http://localhost:3000",
			getAccessToken: async () => "test-token",
			fetchFn,
			onUnauthorized,
			refreshTokens: async () => ({ ok: false, reason: "no-refresh-token" }),
			logger: noopLogger,
			onAdvertisedActions: () => {},
		};
	}

	describe("advertised actions", () => {
		it("reports the collection's advertised action names on every walk", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse(),
					},
				},
			);
			const reported: string[][] = [];
			const list = initSirenReadingList({
				...createAdapterDeps(fetchFn),
				onAdvertisedActions: (names) => reported.push(names),
			});

			await list.getItems();

			expect(reported).toEqual([["save-article", "search"]]);
		});
	});

	describe("saveUrl", () => {
		it("should discover collection via entry point, then POST to save-article action", async () => {
			const savedAt = "2026-01-15T10:00:00.000Z";
			const { fetchFn, calls } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse(),
						headers: { etag: '"v1"' },
					},
					"POST http://localhost:3000/queue": {
						status: 201,
						body: JSON.stringify({
							class: ["article"],
							properties: {
								id: "article-1",
								url: "https://example.com/article",
								title: "Article from example.com",
								savedAt,
							},
							actions: [
								{
									name: "update-status",
									href: "/queue/article-1/status",
									method: "POST",
								},
							],
						}),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			const result = await list.saveUrl({
				url: "https://example.com/article",
				title: "Ignored",
			});
			assert.equal(result.ok, true, "save should succeed");
			const item = (result as Extract<typeof result, { ok: true }>).item;
			expect(item.url).toBe("https://example.com/article");
			expect(item.title).toBe("Article from example.com");
			expect(item.id).toBe("article-1");
			expect(item.savedAt).toEqual(new Date(savedAt));
			expect(calls[0]).toBe("GET http://localhost:3000/queue");
		});

		it("includes the read link descriptor when the server returns a read link", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse(),
					},
					"POST http://localhost:3000/queue": {
						status: 201,
						body: JSON.stringify({
							class: ["article"],
							properties: {
								id: "article-1",
								url: "https://example.com/article",
								title: "Article",
								savedAt: "2026-01-15T10:00:00.000Z",
							},
							links: [
								{ rel: ["read"], href: "/queue/article-1/view" },
							],
							actions: [
								{
									name: "update-status",
									href: "/queue/article-1/status",
									method: "POST",
								},
							],
						}),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			const result = await list.saveUrl({
				url: "https://example.com/article",
				title: "Ignored",
			});
			const item = (result as Extract<typeof result, { ok: true }>).item;
			expect(item.links).toEqual([
				{ rel: "read", href: "http://localhost:3000/queue/article-1/view" },
			]);
		});

		it("should throw when server returns an error on save", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse(),
					},
					"POST http://localhost:3000/queue": { status: 422 },
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			await expect(
				list.saveUrl({ url: "bad-url", title: "Test" }),
			).rejects.toThrow("Save failed: 422");
		});

		it("returns the server's messages when a save is refused", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse(),
					},
					"POST http://localhost:3000/queue": {
						status: 403,
						body: messageRefusalBody(),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			const result = await list.saveUrl({
				url: "https://example.com/article",
				title: "Ignored",
			});
			assert(!result.ok, "save should be refused");
			const messages = "messages" in result ? result.messages : undefined;
			assert(messages, "refusal should carry messages");
			expect(messages).toHaveLength(1);
			expect(messages[0].type).toBe("warning");
			expect(messages[0].content.type).toBe("text/html");
			expect(messages[0].content.body).toContain("readplace+verification@readplace.com");
		});

		it("accepts a refusal whose media type it can't render rather than failing", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse(),
					},
					"POST http://localhost:3000/queue": {
						status: 403,
						body: JSON.stringify({
							class: ["error"],
							properties: {
								messages: [
									{ type: "warning", content: { type: "text/markdown", body: "**locked**" } },
								],
							},
						}),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			/** The envelope still parses (liberal accept) so the refusal surfaces as
			 * messages and the user drops back into the list; the render layer
			 * (`buildMessageView`) is what ignores the unknown media type. The
			 * alternative — rejecting here — would throw a generic "Save failed". */
			const result = await list.saveUrl({ url: "https://example.com/article", title: "Ignored" });
			assert(!result.ok, "save should be refused");
			const messages = "messages" in result ? result.messages : undefined;
			assert(messages, "refusal should still carry the (unrenderable) messages");
			expect(messages[0].content.type).toBe("text/markdown");
		});

		it("returns the server's daily-limit message as escaped HTML when a save is refused with daily_save_limit", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse(),
					},
					"POST http://localhost:3000/queue": {
						status: 429,
						body: JSON.stringify({
							class: ["error"],
							properties: { code: "daily_save_limit", message: "You've reached today's limit for new saves. <b>Links</b> still open." },
						}),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			const result = await list.saveUrl({ url: "https://example.com/article", title: "Ignored" });
			expect(result).toEqual({
				ok: false,
				messages: [
					{
						type: "warning",
						content: { type: "text/html", body: "You&#39;ve reached today&#39;s limit for new saves. &lt;b&gt;Links&lt;/b&gt; still open." },
					},
				],
			});
		});

		it("keeps a queued response and a warning together with a single discoverable link", async () => {
			const messages = [{ ...warning, content: { type: "text/html", body: "Resolving original" } }, exhausted];
			const { fetchFn } = createRoutingFetch({
				"GET http://localhost:3000/queue": { status: 200, body: collectionResponse() },
				"POST http://localhost:3000/queue": {
					status: 409,
					body: JSON.stringify({
						properties: { messages },
						links: [{ ...offered, rel: ["self"] }, { ...offered, href: "javascript:void(0)" }, offered],
					}),
				},
			});
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			expect(await list.saveUrl({ url: "https://archive.ph/xyz", title: "" })).toEqual({ ok: false, messages, related });
		});

		it("still fails generically on a 429 that is not the daily save limit", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse(),
					},
					"POST http://localhost:3000/queue": {
						status: 429,
						body: JSON.stringify({ class: ["error"], properties: { code: "ocr-page-quota", message: "No PDF pages left." } }),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			await expect(list.saveUrl({ url: "https://example.com/article", title: "Ignored" })).rejects.toThrow("Save failed: 429");
		});

		it("shows the daily-limit message without following the fallback when save-content is refused with daily_save_limit", async () => {
			const { fetchFn, calls } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: JSON.stringify({
							class: ["collection", "articles"],
							entities: [],
							links: [{ rel: ["self"], href: "/queue" }],
							actions: [
								COLLECTION_ACTIONS[0],
								{ name: "save-content", href: "/queue/save-content", method: "POST", type: "multipart/form-data", fields: [{ name: "url", type: "url" }, { name: "content", type: "file" }, { name: "mediaType", type: "text" }] },
								COLLECTION_ACTIONS[1],
							],
						}),
					},
					"POST http://localhost:3000/queue/save-content": {
						status: 429,
						body: JSON.stringify({
							class: ["error"],
							properties: { code: "daily_save_limit", message: "You've reached today's limit for new saves." },
							actions: [{ name: "save-article", href: "/queue", method: "POST", type: "application/json", fields: [{ name: "url", type: "url" }] }],
						}),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			const result = await list.saveUrl({
				url: "https://example.com/x.pdf",
				title: "",
				content: { bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46]).buffer, mediaType: "application/pdf" },
			});
			expect(result).toEqual({
				ok: false,
				messages: [{ type: "warning", content: { type: "text/html", body: "You&#39;ve reached today&#39;s limit for new saves." } }],
			});
			expect(calls).not.toContain("POST http://localhost:3000/queue");
		});

		it("returns a not-saveable result with collection items when server rejects with a collection body", async () => {
			const existing = articleEntity({
				id: "article-existing",
				url: "https://example.com/existing",
				title: "Existing",
				savedAt: "2026-01-15T10:00:00.000Z",
			});
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse(),
					},
					"POST http://localhost:3000/queue": {
						status: 422,
						body: collectionResponse([existing]),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			const result = await list.saveUrl({
				url: "chrome://newtab/",
				title: "New Tab",
			});
			assert.equal(result.ok, false);
			const notSaveable = result as Extract<typeof result, { reason: "not-saveable" }>;
			expect(notSaveable.reason).toBe("not-saveable");
			expect(notSaveable.items).toHaveLength(1);
			expect(notSaveable.items[0].url).toBe("https://example.com/existing");
		});

		it("propagates the server warning from properties.warning to the caller", async () => {
			const collectionBody = JSON.stringify({
				class: ["collection", "articles"],
				properties: {
					warning: {
						code: "unsupported_scheme",
						message: "Only http and https URLs can be saved",
					},
				},
				entities: [],
				links: [{ rel: ["self"], href: "/queue" }],
				actions: COLLECTION_ACTIONS,
			});
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse(),
					},
					"POST http://localhost:3000/queue": {
						status: 422,
						body: collectionBody,
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			const result = await list.saveUrl({
				url: "chrome://newtab/",
				title: "New Tab",
			});
			assert.equal(result.ok, false);
			const warning = (
				result as Extract<typeof result, { reason: "not-saveable" }>
			).warning;
			expect(warning).toEqual({
				code: "unsupported_scheme",
				message: "Only http and https URLs can be saved",
			});
		});

		it("omits the warning when the collection body has no warning property", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse(),
					},
					"POST http://localhost:3000/queue": {
						status: 422,
						body: collectionResponse(),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			const result = await list.saveUrl({
				url: "chrome://newtab/",
				title: "New Tab",
			});
			assert.equal(result.ok, false);
			const warning = (
				result as Extract<typeof result, { reason: "not-saveable" }>
			).warning;
			expect(warning).toBeUndefined();
		});

		it("omits the warning when properties.warning is present but malformed", async () => {
			const collectionBody = JSON.stringify({
				class: ["collection", "articles"],
				properties: {
					warning: { code: 123 },
				},
				entities: [],
				links: [{ rel: ["self"], href: "/queue" }],
				actions: COLLECTION_ACTIONS,
			});
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse(),
					},
					"POST http://localhost:3000/queue": {
						status: 422,
						body: collectionBody,
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			const result = await list.saveUrl({
				url: "chrome://newtab/",
				title: "New Tab",
			});
			assert.equal(result.ok, false);
			const warning = (
				result as Extract<typeof result, { reason: "not-saveable" }>
			).warning;
			expect(warning).toBeUndefined();
		});

		it("should throw when collection fetch fails during action discovery", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": { status: 500 },
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			await expect(
				list.saveUrl({ url: "https://example.com", title: "Test" }),
			).rejects.toThrow("Navigation failed: 500");
		});

		it("renders the queued notice a wrapper save is refused with, without inventing an article card", async () => {
			const { fetchFn } = createRoutingFetch({
				"GET http://localhost:3000/queue": { status: 200, body: collectionResponse() },
				"POST http://localhost:3000/queue": { status: 409, body: JSON.stringify({ class: ["error"], properties: { messages: [{ type: "warning", content: { type: "text/html", body: "Resolving original" } }] } }) },
			});
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			expect(await list.saveUrl({ url: "https://archive.ph/abc", title: "Archive" })).toEqual({ ok: false, messages: [{ type: "warning", content: { type: "text/html", body: "Resolving original" } }] });
		});

		it("should track a per-item action from a save response for later invocation", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse(),
					},
					"POST http://localhost:3000/queue": {
						status: 201,
						body: JSON.stringify({
							class: ["article"],
							properties: {
								id: "article-1",
								url: "https://example.com/a",
								title: "A",
								savedAt: "2026-01-15T10:00:00.000Z",
							},
							actions: [
								{
									name: "update-status",
									href: "/queue/article-1/status",
									method: "POST",
								},
							],
						}),
					},
					"POST http://localhost:3000/queue/article-1/status": {
						status: 200,
						body: collectionResponse(),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			await list.saveUrl({ url: "https://example.com/a", title: "A" });
			const result = await list.invokeAction({
				id: ReadingListItemIdSchema.parse("article-1"),
				name: "update-status",
			});
			assert.equal(result.ok, true);
			assert.deepEqual(
				(result as Extract<typeof result, { ok: true }>).items.length,
				0,
			);
		});

		it("should validate cached ETag on second save", async () => {
			const { fetchFn, calls } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": (init) => {
						const ifNoneMatch = new Headers(init?.headers).get(
							"If-None-Match",
						);
						if (ifNoneMatch === '"v1"') return { status: 304 };
						return {
							status: 200,
							body: collectionResponse(),
							headers: { etag: '"v1"' },
						};
					},
					"POST http://localhost:3000/queue": {
						status: 201,
						body: JSON.stringify({
							class: ["article"],
							properties: {
								id: "article-1",
								url: "https://example.com/a",
								title: "A",
								savedAt: "2026-01-15T10:00:00.000Z",
							},
							actions: [
								{
									name: "update-status",
									href: "/queue/article-1/status",
									method: "POST",
								},
							],
						}),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			await list.saveUrl({ url: "https://example.com/a", title: "A" });
			await list.saveUrl({ url: "https://example.com/b", title: "B" });
			expect(
				calls.filter((c) => c === "GET http://localhost:3000/queue"),
			).toHaveLength(2);
		});
	});

	describe("invokeAction per-item action path", () => {
		it("should return fresh items from server after invoking the action", async () => {
			const remaining = articleEntity({
				id: "article-2",
				url: "https://example.com/b",
				title: "B",
				savedAt: "2026-01-15T11:00:00.000Z",
			});
			const { fetchFn, calls } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse([
							articleEntity({
								id: "article-1",
								url: "https://example.com/a",
								title: "A",
								savedAt: "2026-01-15T10:00:00.000Z",
							}),
							remaining,
						]),
					},
					"POST http://localhost:3000/queue/article-1/status": {
						status: 200,
						body: collectionResponse([remaining]),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			await list.getItems();
			const result = await list.invokeAction({
				id: ReadingListItemIdSchema.parse("article-1"),
				name: "update-status",
			});
			assert.equal(result.ok, true);
			const items = (result as Extract<typeof result, { ok: true }>).items;
			expect(items).toHaveLength(1);
			expect(items[0].url).toBe("https://example.com/b");
			expect(calls).toContain(
				"POST http://localhost:3000/queue/article-1/status",
			);
		});

		it("should fall back to fetching collection when the action is not tracked", async () => {
			const { fetchFn, calls } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse([
							articleEntity({
								id: "article-1",
								url: "https://example.com/a",
								title: "A",
								savedAt: "2026-01-15T10:00:00.000Z",
							}),
						]),
					},
					"POST http://localhost:3000/queue/article-1/status": {
						status: 200,
						body: collectionResponse(),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			const result = await list.invokeAction({
				id: ReadingListItemIdSchema.parse("article-1"),
				name: "update-status",
			});
			assert.equal(result.ok, true);
			expect(calls).toContain(
				"POST http://localhost:3000/queue/article-1/status",
			);
		});

		it("should return not-found when server responds with 404", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse([
							articleEntity({
								id: "article-1",
								url: "https://example.com/a",
								title: "A",
								savedAt: "2026-01-15T10:00:00.000Z",
							}),
						]),
					},
					"POST http://localhost:3000/queue/article-1/status": {
						status: 404,
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			const result = await list.invokeAction({
				id: ReadingListItemIdSchema.parse("article-1"),
				name: "update-status",
			});
			expect(result).toEqual({ ok: false, reason: "not-found" });
		});

		it("should propagate server errors other than 404", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse([
							articleEntity({
								id: "article-1",
								url: "https://example.com/a",
								title: "A",
								savedAt: "2026-01-15T10:00:00.000Z",
							}),
						]),
					},
					"POST http://localhost:3000/queue/article-1/status": {
						status: 500,
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			await expect(
				list.invokeAction({ id: ReadingListItemIdSchema.parse("article-1"), name: "update-status" }),
			).rejects.toThrow("update-status failed: 500");
		});

		it("should propagate network errors from the action", async () => {
			const networkError = new Error("Network unreachable");
			const fetchFn: ExtensionDeps["fetchFn"] = async (input, init) => {
				const url = requestInfoToUrl(input);
				const method = init?.method ?? "GET";
				if (
					method === "POST" &&
					url === "http://localhost:3000/queue/article-1/status"
				) {
					throw networkError;
				}
				return new Response(
					collectionResponse([
						articleEntity({
							id: "article-1",
							url: "https://example.com/a",
							title: "A",
							savedAt: "2026-01-15T10:00:00.000Z",
						}),
					]),
					{
						status: 200,
						headers: { "Content-Type": "application/vnd.siren+json" },
					},
				);
			};
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			await expect(
				list.invokeAction({ id: ReadingListItemIdSchema.parse("article-1"), name: "update-status" }),
			).rejects.toThrow("Network unreachable");
		});

		it("returns not-found when the entity advertises no per-item action", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse([
							articleEntity({
								id: "article-1",
								url: "https://example.com/a",
								title: "A",
								savedAt: "2026-01-15T10:00:00.000Z",
								actions: [],
							}),
						]),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			const result = await list.invokeAction({ id: ReadingListItemIdSchema.parse("article-1"), name: "update-status" });
			expect(result).toEqual({ ok: false, reason: "not-found" });
		});

		it("should throw when fallback collection fetch fails", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": { status: 500 },
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			await expect(
				list.invokeAction({ id: ReadingListItemIdSchema.parse("article-1"), name: "update-status" }),
			).rejects.toThrow("Navigation failed: 500");
		});

		it("returns not-found when the fallback collection has no matching entity", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: JSON.stringify({
							actions: COLLECTION_ACTIONS,
							links: [{ rel: ["self"], href: "/queue" }],
						}),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			const result = await list.invokeAction({ id: ReadingListItemIdSchema.parse("article-1"), name: "update-status" });
			expect(result).toEqual({ ok: false, reason: "not-found" });
		});

		it("invokeAction invokes the named action and returns the refreshed list", async () => {
			const remaining = articleEntity({
				id: "article-2",
				url: "https://example.com/b",
				title: "B",
				savedAt: "2026-01-15T11:00:00.000Z",
			});
			const { fetchFn, calls } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse([
							articleEntity({
								id: "article-1",
								url: "https://example.com/a",
								title: "A",
								savedAt: "2026-01-15T10:00:00.000Z",
								actions: [
									{
										name: "mark-read",
										href: "/queue/article-1/read",
										method: "POST",
									},
								],
							}),
							remaining,
						]),
					},
					"POST http://localhost:3000/queue/article-1/read": {
						status: 200,
						body: collectionResponse([remaining]),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			await list.getItems();
			const result = await list.invokeAction({
				id: ReadingListItemIdSchema.parse("article-1"),
				name: "mark-read",
			});
			assert.equal(result.ok, true);
			const items = (result as Extract<typeof result, { ok: true }>).items;
			expect(items.map((i) => i.url)).toEqual(["https://example.com/b"]);
			expect(calls).toContain(
				"POST http://localhost:3000/queue/article-1/read",
			);
		});

		it("invokeAction applies update-status via the (id, name) path with the declared value as urlencoded form data", async () => {
			let observedBody = "";
			let observedContentType: string | null = null;
			const remaining = articleEntity({
				id: "article-2",
				url: "https://example.com/b",
				title: "B",
				savedAt: "2026-01-15T11:00:00.000Z",
			});
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse([
							articleEntity({
								id: "article-1",
								url: "https://example.com/a",
								title: "A",
								savedAt: "2026-01-15T10:00:00.000Z",
								actions: [
									{
										name: "update-status",
										href: "/queue/article-1/status",
										method: "POST",
										type: "application/x-www-form-urlencoded",
										fields: [
											{ name: "status", type: "text", value: "read" },
										],
									},
								],
							}),
							remaining,
						]),
					},
					"POST http://localhost:3000/queue/article-1/status": (init) => {
						observedBody = String(init?.body);
						observedContentType = new Headers(init?.headers).get("Content-Type");
						return { status: 200, body: collectionResponse([remaining]) };
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			await list.getItems();
			/** The popup re-invokes by (id, name) only — no field knowledge crosses
			 * the boundary — so the server must still receive status=read, sourced
			 * from the action's declared field value and urlencoded per its type. */
			const result = await list.invokeAction({
				id: ReadingListItemIdSchema.parse("article-1"),
				name: "update-status",
			});
			assert.equal(result.ok, true);
			expect(observedContentType).toBe("application/x-www-form-urlencoded");
			expect(observedBody).toBe("status=read");
		});

		it("invokeAction returns not-found for an item the server does not advertise", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse(),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			const result = await list.invokeAction({
				id: ReadingListItemIdSchema.parse("ghost"),
				name: "mark-read",
			});
			expect(result).toEqual({ ok: false, reason: "not-found" });
		});
	});

	describe("findByUrl", () => {
		it("should use filter action to find by URL", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse(),
						headers: { etag: '"v1"' },
					},
					"GET http://localhost:3000/queue?url=https%3A%2F%2Fexample.com%2Farticle":
						{
							status: 200,
							body: collectionResponse([
								articleEntity({
									id: "article-1",
									url: "https://example.com/article",
									title: "Found Article",
									savedAt: "2026-01-15T10:00:00.000Z",
								}),
							]),
						},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			const found = await list.findByUrl("https://example.com/article");
			expect(found?.url).toBe("https://example.com/article");
			expect(found?.title).toBe("Found Article");
		});

		it("uses the advertised account-wide lookup for previously saved articles", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse([], [...COLLECTION_ACTIONS, {
							name: "lookup-article", href: "/saved-article", method: "GET", fields: [{ name: "url", type: "url" }],
						}]),
						headers: { etag: '"v1"' },
					},
					"GET http://localhost:3000/saved-article?url=https%3A%2F%2Fexample.com%2Farticle":
						{
							status: 200,
							body: collectionResponse([
								articleEntity({
									id: "article-1",
									url: "https://example.com/article",
									title: "Found Article",
									savedAt: "2026-01-15T10:00:00.000Z",
								}),
							]),
						},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			const found = await list.findByUrl("https://example.com/article");
			expect(found?.url).toBe("https://example.com/article");
			expect(found?.title).toBe("Found Article");
		});

		it("should carry the server's browser-capture state onto the found item", async () => {
			const entity = articleEntity({
				id: "article-1",
				url: "https://example.com/article",
				title: "Blocked Article",
				savedAt: "2026-01-15T10:00:00.000Z",
			});
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse(),
					},
					"GET http://localhost:3000/queue?url=https%3A%2F%2Fexample.com%2Farticle":
						{
							status: 200,
							body: collectionResponse([
								{
									...entity,
									properties: {
										...entity.properties,
										needsBrowserCapture: true,
									},
								},
							]),
						},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			const found = await list.findByUrl("https://example.com/article");

			expect(found?.needsBrowserCapture).toBe(true);
		});

		it("should need no browser capture when the server describes none", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse(),
					},
					"GET http://localhost:3000/queue?url=https%3A%2F%2Fexample.com%2Farticle":
						{
							status: 200,
							body: collectionResponse([
								articleEntity({
									id: "article-1",
									url: "https://example.com/article",
									title: "Found Article",
									savedAt: "2026-01-15T10:00:00.000Z",
								}),
							]),
						},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			const found = await list.findByUrl("https://example.com/article");

			expect(found?.needsBrowserCapture).toBe(false);
		});

		it("should return null when no entities match", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse(),
					},
					"GET http://localhost:3000/queue?url=https%3A%2F%2Fexample.com%2Fmissing":
						{
							status: 200,
							body: collectionResponse(),
						},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			expect(
				await list.findByUrl("https://example.com/missing"),
			).toBeNull();
		});

		it("should throw UnauthorizedError and call onUnauthorized on 401 during findByUrl", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse(),
					},
					"GET http://localhost:3000/queue?url=https%3A%2F%2Fexample.com%2Farticle":
						{ status: 401 },
				},
			);
			let onUnauthorizedCallCount = 0;
			const list = initSirenReadingList(
				createAdapterDeps(fetchFn, async () => {
					onUnauthorizedCallCount++;
				}),
			);
			await expect(
				list.findByUrl("https://example.com/article"),
			).rejects.toBeInstanceOf(UnauthorizedError);
			expect(onUnauthorizedCallCount).toBe(1);
		});

		it("should return null when server returns a non-401 error on filter", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse(),
					},
					"GET http://localhost:3000/queue?url=https%3A%2F%2Fexample.com%2Farticle":
						{ status: 500 },
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			expect(
				await list.findByUrl("https://example.com/article"),
			).toBeNull();
		});
	});

	describe("getItems", () => {
		it("lists the \"All\" readlist even when the collection links a home", async () => {
			const root = JSON.parse(collectionResponse());
			root.links.push({ rel: ["home"], href: "/my-home" });
			root.properties = {
				browseReadlists: [
					{ rel: "readlist", label: "Hand Picked", href: "/queue?scope=hand-picked" },
					{ rel: "current", label: "All", href: "/queue" },
				],
			};
			const { calls, fetchFn } = createRoutingFetch({
				"GET http://localhost:3000/queue": { status: 200, body: JSON.stringify(root) },
			});
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			const page = await list.getItems();

			expect(page.readlist).toEqual({ label: "All" });
			expect(calls).toEqual(["GET http://localhost:3000/queue"]);
		});

		it("should return all items from the collection", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse([
							articleEntity({
								id: "1",
								url: "https://example.com/a",
								title: "A",
								savedAt: "2026-01-15T10:00:00.000Z",
							}),
							articleEntity({
								id: "2",
								url: "https://example.com/b",
								title: "B",
								savedAt: "2026-01-15T11:00:00.000Z",
							}),
						]),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			const { items } = await list.getItems();
			expect(items.map((i) => i.url)).toEqual([
				"https://example.com/a",
				"https://example.com/b",
			]);
		});

		it("should return empty array when collection is empty", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse(),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			expect((await list.getItems()).items).toEqual([]);
		});

		it("should throw when server returns an error", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": { status: 500 },
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			await expect(list.getItems()).rejects.toThrow(
				"Navigation failed: 500",
			);
		});

		it("publishes the page list without fetching those pages, and serves one when the reader picks it", async () => {
			const { fetchFn, calls } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: pagedCollection({
							self: "/queue",
							entities: [
								articleEntity({
									id: "1",
									url: "https://example.com/a",
									title: "A",
									savedAt: "2026-01-15T10:00:00.000Z",
								}),
							],
							pages: [
								{ label: "1", rel: "current", href: "/queue?page=1" },
								{ label: "2", rel: "next", href: "/queue?page=2" },
							],
						}),
					},
					"GET http://localhost:3000/queue?page=2": {
						status: 200,
						body: pagedCollection({
							self: "/queue?page=2",
							entities: [
								articleEntity({
									id: "2",
									url: "https://example.com/b",
									title: "B",
									savedAt: "2026-01-15T11:00:00.000Z",
								}),
							],
							pages: [
								{ label: "1", rel: "prev", href: "/queue?page=1" },
								{ label: "2", rel: "current", href: "/queue?page=2" },
							],
						}),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			const first = await list.getItems();
			expect(first.items.map((item) => item.url)).toEqual(["https://example.com/a"]);
			expect(first.pages).toEqual([
				{ label: "1", rel: "current" },
				{ label: "2", rel: "next" },
			]);
			expect(calls).not.toContain("GET http://localhost:3000/queue?page=2");

			const second = collectionPage(await list.loadPage({ index: 1 }));

			expect(second.items.map((item) => item.url)).toEqual(["https://example.com/b"]);
			expect(second.pages).toEqual([
				{ label: "1", rel: "prev" },
				{ label: "2", rel: "current" },
			]);
		});

		it("keeps every page the server advertised, in order, however its states repeat", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: pagedCollection({
							self: "/queue?page=3",
							entities: [],
							pages: [
								{ label: "1", rel: "prev", href: "/queue?page=1" },
								{ label: "2", rel: "prev", href: "/queue?page=2" },
								{ label: "Latest", rel: "current", href: "/queue?page=3" },
								{ label: "4", rel: "next", href: "/queue?page=4" },
								{ label: "5", rel: "next", href: "/queue?page=5" },
							],
						}),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			const page = await list.getItems();

			expect(page.pages).toEqual([
				{ label: "1", rel: "prev" },
				{ label: "2", rel: "prev" },
				{ label: "Latest", rel: "current" },
				{ label: "4", rel: "next" },
				{ label: "5", rel: "next" },
			]);
		});

		it("drops a malformed or unactionable page entry and keeps its siblings", async () => {
			const { fetchFn, calls } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: pagedCollection({
							self: "/queue",
							entities: [],
							pages: [
								{ label: "1", rel: "current", href: "/queue?page=1" },
								{ label: "2", rel: "sideways", href: "/queue?page=2" },
								{ label: "3", rel: "next", href: "mailto:someone@example.com" },
								{ label: "4", rel: "next", href: "http://localhost:3000/queue?page=4" },
							],
						}),
					},
					"GET http://localhost:3000/queue?page=4": {
						status: 200,
						body: pagedCollection({
							self: "/queue?page=4",
							entities: [],
							pages: [{ label: "4", rel: "current", href: "/queue?page=4" }],
						}),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			const page = await list.getItems();
			expect(page.pages).toEqual([
				{ label: "1", rel: "current" },
				{ label: "4", rel: "next" },
			]);

			collectionPage(await list.loadPage({ index: 1 }));
			expect(calls).toContain("GET http://localhost:3000/queue?page=4");
		});

		it("has no pager for a collection the server advertised no pages for", async () => {
			const { fetchFn, calls } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse([
							articleEntity({
								id: "1",
								url: "https://example.com/a",
								title: "A",
								savedAt: "2026-01-15T10:00:00.000Z",
							}),
						]),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			const page = await list.getItems();
			expect(page.pages).toEqual([]);

			expect(await list.loadPage({ index: 0 })).toEqual({ pageList: "lost" });
			expect(calls).not.toContain("GET http://localhost:3000/queue?page=1");
		});

		it("keeps the reader on the page they have when loading another one fails", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: pagedCollection({
							self: "/queue",
							entities: [
								articleEntity({
									id: "1",
									url: "https://example.com/a",
									title: "A",
									savedAt: "2026-01-15T10:00:00.000Z",
								}),
							],
							pages: [
								{ label: "1", rel: "current", href: "/queue?page=1" },
								{ label: "2", rel: "next", href: "/queue?page=2" },
							],
						}),
					},
					"GET http://localhost:3000/queue?page=2": { status: 500 },
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			await list.getItems();
			const page = collectionPage(await list.loadPage({ index: 1 }));

			expect(page.items.map((item) => item.url)).toEqual(["https://example.com/a"]);
			expect(page.pages).toEqual([
				{ label: "1", rel: "current" },
				{ label: "2", rel: "next" },
			]);
		});

		it("surfaces an expired session while loading a page rather than swallowing it", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: pagedCollection({
							self: "/queue",
							entities: [],
							pages: [
								{ label: "1", rel: "current", href: "/queue?page=1" },
								{ label: "2", rel: "next", href: "/queue?page=2" },
							],
						}),
					},
					"GET http://localhost:3000/queue?page=2": { status: 401 },
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			await list.getItems();

			await expect(list.loadPage({ index: 1 })).rejects.toThrow(UnauthorizedError);
		});

		it("reports a lost page list when it holds none, rather than an empty list", async () => {
			const { fetchFn, calls } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse([]),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			const page = await list.loadPage({ index: 0 });

			expect(page).toEqual({ pageList: "lost" });
			expect(calls).toEqual([]);
		});

		it("fetches one page at most once when asked for it twice at once", async () => {
			const { fetchFn, calls } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: pagedCollection({
							self: "/queue",
							entities: [],
							pages: [
								{ label: "1", rel: "current", href: "/queue?page=1" },
								{ label: "2", rel: "next", href: "/queue?page=2" },
							],
						}),
					},
					"GET http://localhost:3000/queue?page=2": {
						status: 200,
						body: pagedCollection({
							self: "/queue?page=2",
							entities: [
								articleEntity({
									id: "2",
									url: "https://example.com/b",
									title: "B",
									savedAt: "2026-01-15T11:00:00.000Z",
								}),
							],
							pages: [
								{ label: "1", rel: "prev", href: "/queue?page=1" },
								{ label: "2", rel: "current", href: "/queue?page=2" },
							],
						}),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			await list.getItems();

			const [first, second] = await Promise.all([
				list.loadPage({ index: 1 }),
				list.loadPage({ index: 1 }),
			]);

			expect(
				calls.filter((call) => call === "GET http://localhost:3000/queue?page=2"),
			).toHaveLength(1);
			expect(collectionPage(first).items.map((item) => item.id)).toEqual(["2"]);
			expect(collectionPage(second).items.map((item) => item.id)).toEqual(["2"]);
		});

		it("shows the page the reader asked for last when an earlier one settles after it", async () => {
			const pageTwo = pagedCollection({
				self: "/queue?page=2",
				entities: [
					articleEntity({
						id: "2",
						url: "https://example.com/b",
						title: "B",
						savedAt: "2026-01-15T11:00:00.000Z",
					}),
				],
				pages: [
					{ label: "1", rel: "prev", href: "/queue?page=1" },
					{ label: "2", rel: "current", href: "/queue?page=2" },
					{ label: "3", rel: "next", href: "/queue?page=3" },
				],
			});
			const pageThree = pagedCollection({
				self: "/queue?page=3",
				entities: [
					articleEntity({
						id: "3",
						url: "https://example.com/c",
						title: "C",
						savedAt: "2026-01-15T09:00:00.000Z",
					}),
				],
				pages: [
					{ label: "1", rel: "prev", href: "/queue?page=1" },
					{ label: "2", rel: "prev", href: "/queue?page=2" },
					{ label: "3", rel: "current", href: "/queue?page=3" },
				],
			});
			let releasePageTwo: () => void = () => {};
			const pageTwoArrives = new Promise<void>((resolve) => {
				releasePageTwo = resolve;
			});
			const { fetchFn: routed } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: pagedCollection({
							self: "/queue",
							entities: [],
							pages: [
								{ label: "1", rel: "current", href: "/queue?page=1" },
								{ label: "2", rel: "next", href: "/queue?page=2" },
								{ label: "3", rel: "next", href: "/queue?page=3" },
							],
						}),
					},
					"GET http://localhost:3000/queue?page=2": { status: 200, body: pageTwo },
					"GET http://localhost:3000/queue?page=3": { status: 200, body: pageThree },
				},
			);
			const fetchFn: SirenReadingListDeps["fetchFn"] = async (input, init) => {
				if (requestInfoToUrl(input).includes("page=2")) await pageTwoArrives;
				return routed(input, init);
			};
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			await list.getItems();

			const pendingTwo = list.loadPage({ index: 1 });
			const three = collectionPage(await list.loadPage({ index: 2 }));
			releasePageTwo();
			const two = collectionPage(await pendingTwo);

			expect(three.items.map((item) => item.id)).toEqual(["3"]);
			expect(two.items.map((item) => item.id)).toEqual(["3"]);
		});

		it("pages on from the mutation's own answer, not from the pages it replaced", async () => {
			const beforeMutation = pagedCollection({
				self: "/queue",
				entities: [
					articleEntity({
						id: "article-1",
						url: "https://example.com/a",
						title: "A",
						savedAt: "2026-01-15T10:00:00.000Z",
					}),
					articleEntity({
						id: "article-2",
						url: "https://example.com/b",
						title: "B",
						savedAt: "2026-01-15T11:00:00.000Z",
					}),
				],
				pages: [
					{ label: "1", rel: "current", href: "/queue?page=1" },
					{ label: "2", rel: "next", href: "/queue?page=stale" },
				],
			});
			const afterMutation = pagedCollection({
				self: "/queue",
				entities: [
					articleEntity({
						id: "article-2",
						url: "https://example.com/b",
						title: "B",
						savedAt: "2026-01-15T11:00:00.000Z",
					}),
				],
				pages: [
					{ label: "1", rel: "current", href: "/queue?page=1" },
					{ label: "2", rel: "next", href: "/queue?page=fresh" },
				],
			});
			const freshSecondPage = pagedCollection({
				self: "/queue?page=fresh",
				entities: [
					articleEntity({
						id: "article-3",
						url: "https://example.com/c",
						title: "C",
						savedAt: "2026-01-15T09:00:00.000Z",
					}),
				],
				pages: [
					{ label: "1", rel: "prev", href: "/queue?page=1" },
					{ label: "2", rel: "current", href: "/queue?page=fresh" },
				],
			});
			const { fetchFn, calls } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": { status: 200, body: beforeMutation },
					"POST http://localhost:3000/queue/article-1/status": {
						status: 200,
						body: afterMutation,
					},
					"GET http://localhost:3000/queue?page=fresh": {
						status: 200,
						body: freshSecondPage,
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			await list.getItems();

			const invoked = await list.invokeAction({
				id: ReadingListItemIdSchema.parse("article-1"),
				name: "update-status",
			});
			assert(invoked.ok, "the advertised action should apply");
			const second = collectionPage(await list.loadPage({ index: 1 }));

			expect(invoked.items.map((item) => item.id)).toEqual(["article-2"]);
			expect(invoked.pages).toEqual([
				{ label: "1", rel: "current" },
				{ label: "2", rel: "next" },
			]);
			expect(second.items.map((item) => item.id)).toEqual(["article-3"]);
			expect(calls).not.toContain("GET http://localhost:3000/queue?page=stale");
		});

		it("drops a page that lands after a mutation replaced the list", async () => {
			const beforeMutation = pagedCollection({
				self: "/queue",
				entities: [
					articleEntity({
						id: "article-1",
						url: "https://example.com/a",
						title: "A",
						savedAt: "2026-01-15T10:00:00.000Z",
					}),
				],
				pages: [
					{ label: "1", rel: "current", href: "/queue?page=1" },
					{ label: "2", rel: "next", href: "/queue?page=stale" },
				],
			});
			const stalePage = pagedCollection({
				self: "/queue?page=stale",
				entities: [
					articleEntity({
						id: "article-9",
						url: "https://example.com/i",
						title: "I",
						savedAt: "2026-01-15T08:00:00.000Z",
					}),
				],
				pages: [
					{ label: "1", rel: "prev", href: "/queue?page=1" },
					{ label: "2", rel: "current", href: "/queue?page=stale" },
				],
			});
			const afterMutation = pagedCollection({
				self: "/queue",
				entities: [
					articleEntity({
						id: "article-2",
						url: "https://example.com/b",
						title: "B",
						savedAt: "2026-01-15T11:00:00.000Z",
					}),
				],
				pages: [{ label: "1", rel: "current", href: "/queue?page=1" }],
			});
			let releaseStalePage: () => void = () => {};
			const stalePageArrives = new Promise<void>((resolve) => {
				releaseStalePage = resolve;
			});
			const { fetchFn: routed } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": { status: 200, body: beforeMutation },
					"GET http://localhost:3000/queue?page=stale": {
						status: 200,
						body: stalePage,
					},
					"POST http://localhost:3000/queue/article-1/status": {
						status: 200,
						body: afterMutation,
					},
				},
			);
			const fetchFn: SirenReadingListDeps["fetchFn"] = async (input, init) => {
				if (requestInfoToUrl(input).includes("page=stale")) await stalePageArrives;
				return routed(input, init);
			};
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			await list.getItems();

			const pendingPage = list.loadPage({ index: 1 });
			const invoked = await list.invokeAction({
				id: ReadingListItemIdSchema.parse("article-1"),
				name: "update-status",
			});
			assert(invoked.ok, "the advertised action should apply");
			releaseStalePage();
			const page = collectionPage(await pendingPage);

			expect(page.items.map((item) => item.id)).toEqual(["article-2"]);
			expect(page.pages).toEqual([{ label: "1", rel: "current" }]);
		});

		it("re-serves a page from cache when the server answers not-modified", async () => {
			const pageTwoBody = pagedCollection({
				self: "/queue?page=2",
				entities: [
					articleEntity({
						id: "2",
						url: "https://example.com/b",
						title: "B",
						savedAt: "2026-01-15T11:00:00.000Z",
					}),
				],
				pages: [
					{ label: "1", rel: "prev", href: "/queue?page=1" },
					{ label: "2", rel: "current", href: "/queue?page=2" },
				],
			});
			const firstPageBody = pagedCollection({
				self: "/queue",
				entities: [],
				pages: [
					{ label: "1", rel: "current", href: "/queue?page=1" },
					{ label: "2", rel: "next", href: "/queue?page=2" },
				],
			});
			const sentIfNoneMatch: (string | undefined)[] = [];
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": { status: 200, body: firstPageBody },
					"GET http://localhost:3000/queue?page=2": (init) => {
						const headers = init?.headers as Record<string, string> | undefined;
						sentIfNoneMatch.push(headers?.["If-None-Match"]);
						if (headers?.["If-None-Match"] === '"page-2"') return { status: 304 };
						return { status: 200, body: pageTwoBody, headers: { ETag: '"page-2"' } };
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			await list.getItems();
			const first = collectionPage(await list.loadPage({ index: 1 }));
			await list.getItems();
			const again = collectionPage(await list.loadPage({ index: 1 }));

			expect(sentIfNoneMatch).toEqual([undefined, '"page-2"']);
			expect(first.items.map((item) => item.id)).toEqual(["2"]);
			expect(again.items.map((item) => item.id)).toEqual(["2"]);
		});

		it("should throw when save-article action is missing from collection", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: JSON.stringify({
							entities: [],
							links: [{ rel: ["self"], href: "/queue" }],
						}),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			await list.getItems();
			await expect(
				list.saveUrl({ url: "https://example.com", title: "Test" }),
			).rejects.toThrow(
				'Expected Siren action "save-article" not found in response',
			);
		});

		it("should throw when search action is missing from collection", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: JSON.stringify({
							entities: [],
							actions: [],
							links: [{ rel: ["self"], href: "/queue" }],
						}),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			await expect(
				list.findByUrl("https://example.com"),
			).rejects.toThrow(
				'Expected Siren action "search" not found in response',
			);
		});
	});

	describe("count and sort", () => {
		const newest = articleEntity({
			id: "article-new",
			url: "https://example.com/new",
			title: "New",
			savedAt: "2026-01-15T11:00:00.000Z",
		});
		const oldest = articleEntity({
			id: "article-old",
			url: "https://example.com/old",
			title: "Old",
			savedAt: "2026-01-15T09:00:00.000Z",
		});

		it("hands the popup the server's count label and each order's label, relation and order, but no href", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: sortedCollection({
							self: "/queue",
							entities: [newest],
							total: { label: "2 Saved Articles" },
							sort: NEWEST_FIRST_SORT,
						}),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			const page = await list.getItems();

			expect(page.total).toEqual({ label: "2 Saved Articles" });
			expect(page.sort).toEqual([
				{ label: "Newest first", rel: "current", order: "desc" },
				{ label: "Oldest first", rel: "sort", order: "asc" },
			]);
		});

		it("drops a malformed or unactionable sort entry and a malformed count, keeping the rest", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: sortedCollection({
							self: "/queue",
							entities: [],
							total: { count: 2 },
							sort: [
								{ label: "Newest first", rel: "current", order: "desc", href: "/queue?order=desc" },
								{ label: "Sideways", rel: "sideways", order: "asc", href: "/queue?order=asc" },
								{ label: "Random", rel: "sort", order: "random", href: "/queue?order=random" },
								{ label: "Elsewhere", rel: "sort", order: "asc", href: "mailto:someone@example.com" },
								{ label: "Oldest first", rel: "sort", order: "asc", href: "/queue?order=asc" },
							],
						}),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			const page = await list.getItems();

			expect(page.total).toBeUndefined();
			expect(page.sort).toEqual([
				{ label: "Newest first", rel: "current", order: "desc" },
				{ label: "Oldest first", rel: "sort", order: "asc" },
			]);
		});

		it("reads a collection that carries neither as no count and no sort", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse([newest]),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			const page = await list.getItems();

			expect(page.total).toBeUndefined();
			expect(page.sort).toEqual([]);
		});

		it("follows the server's href for the other order and adopts its answer, count and sort included", async () => {
			const { fetchFn, calls } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: sortedCollection({
							self: "/queue",
							entities: [newest, oldest],
							total: { label: "2 Saved Articles" },
							sort: NEWEST_FIRST_SORT,
						}),
					},
					"GET http://localhost:3000/queue?status=unread&order=asc": {
						status: 200,
						body: sortedCollection({
							self: "/queue?status=unread&order=asc",
							entities: [oldest, newest],
							total: { label: "2 Saved Articles" },
							sort: OLDEST_FIRST_SORT,
						}),
					},
					"GET http://localhost:3000/queue?status=unread&order=desc": {
						status: 200,
						body: sortedCollection({
							self: "/queue?status=unread&order=desc",
							entities: [newest, oldest],
							total: { label: "2 Saved Articles" },
							sort: NEWEST_FIRST_SORT,
						}),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			await list.getItems();

			const oldestFirst = collectionPage(await list.loadSort({ index: 1 }));
			const newestFirst = collectionPage(await list.loadSort({ index: 0 }));

			expect(oldestFirst.items.map((item) => item.id)).toEqual(["article-old", "article-new"]);
			expect(oldestFirst.sort).toEqual([
				{ label: "Newest first", rel: "sort", order: "desc" },
				{ label: "Oldest first", rel: "current", order: "asc" },
			]);
			expect(newestFirst.items.map((item) => item.id)).toEqual(["article-new", "article-old"]);
			expect(calls).toEqual([
				"GET http://localhost:3000/queue",
				"GET http://localhost:3000/queue?status=unread&order=asc",
				"GET http://localhost:3000/queue?status=unread&order=desc",
			]);
		});

		it("reports a lost list for a sort when it holds no list, or no entry at that position", async () => {
			const { fetchFn, calls } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: sortedCollection({
							self: "/queue",
							entities: [newest],
							total: { label: "1 Saved Article" },
							sort: NEWEST_FIRST_SORT,
						}),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			expect(await list.loadSort({ index: 1 })).toEqual({ pageList: "lost" });
			await list.getItems();
			expect(await list.loadSort({ index: 2 })).toEqual({ pageList: "lost" });
			expect(calls).toEqual(["GET http://localhost:3000/queue"]);
		});

		it("fetches a page and a sort at the same position, rather than answering one with the other", async () => {
			const { fetchFn, calls } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: JSON.stringify({
							class: ["collection", "articles"],
							properties: {
								pages: [
									{ label: "1", rel: "current", href: "/queue?page=1" },
									{ label: "2", rel: "next", href: "/queue?page=2" },
								],
								total: { label: "11 Saved Articles" },
								sort: NEWEST_FIRST_SORT,
							},
							entities: [newest],
							links: [{ rel: ["self"], href: "/queue" }],
							actions: COLLECTION_ACTIONS,
						}),
					},
					"GET http://localhost:3000/queue?page=2": {
						status: 200,
						body: pagedCollection({
							self: "/queue?page=2",
							entities: [oldest],
							pages: [
								{ label: "1", rel: "prev", href: "/queue?page=1" },
								{ label: "2", rel: "current", href: "/queue?page=2" },
							],
						}),
					},
					"GET http://localhost:3000/queue?status=unread&order=asc": {
						status: 200,
						body: sortedCollection({
							self: "/queue?status=unread&order=asc",
							entities: [oldest],
							total: { label: "11 Saved Articles" },
							sort: OLDEST_FIRST_SORT,
						}),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			await list.getItems();

			const [, sorted] = await Promise.all([
				list.loadPage({ index: 1 }),
				list.loadSort({ index: 1 }),
			]);

			expect(calls).toContain("GET http://localhost:3000/queue?page=2");
			expect(calls).toContain("GET http://localhost:3000/queue?status=unread&order=asc");
			expect(collectionPage(sorted).sort).toEqual([
				{ label: "Newest first", rel: "sort", order: "desc" },
				{ label: "Oldest first", rel: "current", order: "asc" },
			]);
		});

		it("drops a sort that lands after a mutation replaced the list", async () => {
			const markable = articleEntity({
				id: "article-1",
				url: "https://example.com/a",
				title: "A",
				savedAt: "2026-01-15T10:00:00.000Z",
			});
			let releaseSort: () => void = () => {};
			const sortArrives = new Promise<void>((resolve) => {
				releaseSort = resolve;
			});
			const { fetchFn: routed } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: sortedCollection({
							self: "/queue",
							entities: [markable, newest],
							total: { label: "2 Saved Articles" },
							sort: NEWEST_FIRST_SORT,
						}),
					},
					"GET http://localhost:3000/queue?status=unread&order=asc": {
						status: 200,
						body: sortedCollection({
							self: "/queue?status=unread&order=asc",
							entities: [oldest],
							total: { label: "2 Saved Articles" },
							sort: OLDEST_FIRST_SORT,
						}),
					},
					"POST http://localhost:3000/queue/article-1/status": {
						status: 200,
						body: sortedCollection({
							self: "/queue",
							entities: [newest],
							total: { label: "1 Saved Article" },
							sort: NEWEST_FIRST_SORT,
						}),
					},
				},
			);
			const fetchFn: SirenReadingListDeps["fetchFn"] = async (input, init) => {
				if (requestInfoToUrl(input).includes("order=asc")) await sortArrives;
				return routed(input, init);
			};
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			await list.getItems();

			const pendingSort = list.loadSort({ index: 1 });
			const invoked = await list.invokeAction({
				id: ReadingListItemIdSchema.parse("article-1"),
				name: "update-status",
			});
			assert(invoked.ok, "the advertised action should apply");
			releaseSort();
			const page = collectionPage(await pendingSort);

			expect(invoked.total).toEqual({ label: "1 Saved Article" });
			expect(invoked.readlist).toBeUndefined();
			expect(invoked.sort).toEqual([
				{ label: "Newest first", rel: "current", order: "desc" },
				{ label: "Oldest first", rel: "sort", order: "asc" },
			]);
			expect(page.items.map((item) => item.id)).toEqual(["article-new"]);
			expect(page.total).toEqual({ label: "1 Saved Article" });
		});

		it("hands back the refusal's count and sort with a not-saveable save, which the server sends neither of", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: sortedCollection({
							self: "/queue",
							entities: [newest],
							total: { label: "1 Saved Article" },
							sort: NEWEST_FIRST_SORT,
						}),
					},
					"POST http://localhost:3000/queue": {
						status: 422,
						body: collectionResponse([newest]),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			const result = await list.saveUrl({ url: "chrome://newtab/", title: "New Tab" });

			assert(!result.ok && "reason" in result && result.reason === "not-saveable", "the save should be refused as not saveable");
			expect(result.total).toBeUndefined();
			expect(result.readlist).toBeUndefined();
			expect(result.sort).toEqual([]);
		});
	});

	describe("savePages", () => {
		const COLLECTION_ACTIONS_WITH_SAVE_ARTICLES = [
			COLLECTION_ACTIONS[0],
			{
				name: "save-articles",
				href: "/queue/save-articles",
				method: "POST",
				type: "multipart/form-data",
				fields: [
					{ name: "manifest", type: "text" },
					{ name: "content", type: "file" },
				],
			},
			COLLECTION_ACTIONS[1],
		];

		function collectionWithSaveArticles() {
			return JSON.stringify({
				class: ["collection", "articles"],
				entities: [],
				links: [{ rel: ["self"], href: "/queue" }],
				actions: COLLECTION_ACTIONS_WITH_SAVE_ARTICLES,
			});
		}

		it("discovers the collection, encodes the pages into a multipart body, and returns the bulk summary", async () => {
			let capturedBody: FormData | undefined;
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionWithSaveArticles(),
					},
					"POST http://localhost:3000/queue/save-articles": (init) => {
						capturedBody = init?.body instanceof FormData ? init.body : undefined;
						return {
							status: 200,
							body: JSON.stringify({
								class: ["save-articles-result"],
								properties: {
									saved: 1,
									skipped: 1,
									failed: 0,
									tooBig: [],
									skippedUrls: [{ url: "chrome://x", code: "unsupported_scheme" }],
								},
							}),
						};
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			const result = await list.savePages({
				pages: [
					{ url: "https://example.com/a", title: "A", content: { bytes: new TextEncoder().encode("<html>a</html>").buffer, mediaType: "text/html" } },
					{ url: "chrome://x" },
				],
			});
			expect(result).toEqual({
				queued: 0,
				saved: 1,
				skipped: 1,
				failed: 0,
				tooBig: [],
				skippedUrls: [{ url: "chrome://x", code: "unsupported_scheme" }],
				failedUrls: [],
				alreadySaved: 0,
				pendingRetry: 0,
				unauthorized: false,
			});
			assert(capturedBody, "savePages must POST a FormData body");
			expect(capturedBody.get("manifest")).toBe(
				JSON.stringify([
					{ url: "https://example.com/a", title: "A", mediaType: "text/html" },
					{ url: "chrome://x" },
				]),
			);
			const contentPart = capturedBody.get("content-0");
			assert(contentPart instanceof Blob, "the captured page rides as a content-0 Blob");
			expect(await contentPart.text()).toBe("<html>a</html>");
			expect(capturedBody.get("content-1")).toBeNull();
		});

		it("asserts when the collection has no save-articles action", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionResponse(),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			await expect(
				list.savePages({ pages: [{ url: "https://example.com/a" }] }),
			).rejects.toThrow('Expected Siren action "save-articles" not found in response');
		});

		it("returns a zero summary without touching the network when the window is empty", async () => {
			const { fetchFn, calls } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionWithSaveArticles(),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			const result = await list.savePages({ pages: [] });

			expect(result).toEqual({
				queued: 0,
				saved: 0,
				skipped: 0,
				failed: 0,
				tooBig: [],
				skippedUrls: [],
				failedUrls: [],
				alreadySaved: 0,
				pendingRetry: 0,
				unauthorized: false,
			});
			expect(calls).toEqual([]);
		});
	});

	describe("savePages against server-advertised limits", () => {
		function collectionAdvertising(limits: { maxItems?: number; maxBytes?: number; maxRequestBytes?: number }) {
			const manifestField: Record<string, unknown> = { name: "manifest", type: "text" };
			if (limits.maxItems !== undefined) manifestField.maxItems = limits.maxItems;
			const contentField: Record<string, unknown> = { name: "content", type: "file" };
			if (limits.maxBytes !== undefined) contentField.maxBytes = limits.maxBytes;
			if (limits.maxRequestBytes !== undefined) contentField.maxRequestBytes = limits.maxRequestBytes;
			return JSON.stringify({
				class: ["collection", "articles"],
				entities: [],
				links: [{ rel: ["self"], href: "/queue" }],
				actions: [
					COLLECTION_ACTIONS[0],
					{
						name: "save-articles",
						href: "/queue/save-articles",
						method: "POST",
						type: "multipart/form-data",
						fields: [manifestField, contentField],
					},
					COLLECTION_ACTIONS[1],
				],
			});
		}

		function bulkRoutes(collection: string, onRequest: (body: FormData) => void) {
			return {
				"GET http://localhost:3000/queue": { status: 200, body: collection },
				"POST http://localhost:3000/queue/save-articles": (init?: RequestInit) => {
					const body = init?.body;
					assert(body instanceof FormData, "save-articles must POST FormData");
					onRequest(body);
					const manifest = JSON.parse(String(body.get("manifest")));
					return {
						status: 200,
						body: JSON.stringify({
							class: ["save-articles-result"],
							properties: {
								saved: manifest.length,
								skipped: 0,
								failed: 0,
								tooBig: [],
								skippedUrls: [],
							},
						}),
					};
				},
			};
		}

		function manifestsOf(requests: FormData[]): unknown[][] {
			return requests.map((body) => JSON.parse(String(body.get("manifest"))));
		}

		it("keeps the latest notice across chunks, including a last chunk refused for the day", async () => {
			let first = true;
			const { fetchFn } = createRoutingFetch({
				"GET http://localhost:3000/queue": { status: 200, body: collectionAdvertising({ maxItems: 1 }) },
				"POST http://localhost:3000/queue/save-articles": () => {
					if (!first) return {
						status: 429,
						body: JSON.stringify({ properties: { code: "daily_save_limit", message: exhausted.content.body }, links: [offered] }),
					};
					first = false;
					return {
						status: 200,
						body: JSON.stringify({ properties: { saved: 1, failed: 0, skipped: 0, skippedUrls: [], tooBig: [], messages: [warning] } }),
					};
				},
			});
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			const result = await list.savePages({ pages: [{ url: "https://a.org" }, { url: "https://b.org" }] });
			expect(result).toMatchObject({ saved: 1, skipped: 1, notice: { messages: [exhausted], related } });
		});

		it("keeps a bulk warning and its link on partial success", async () => {
			const { fetchFn } = createRoutingFetch({
				"GET http://localhost:3000/queue": { status: 200, body: collectionAdvertising({ maxItems: 2 }) },
				"POST http://localhost:3000/queue/save-articles": {
					status: 200,
					body: JSON.stringify({
						properties: {
							saved: 1, failed: 0, skipped: 1, tooBig: [], messages: [exhausted],
							skippedUrls: [{ url: "https://b.org", code: "daily_save_limit" }],
						},
						links: [offered],
					}),
				},
			});
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			const result = await list.savePages({ pages: [{ url: "https://a.org" }, { url: "https://b.org" }] });
			expect(result).toMatchObject({ saved: 1, skipped: 1, notice: { messages: [exhausted], related } });
		});

		it("splits a window into requests of at most the advertised maxItems", async () => {
			const requests: FormData[] = [];
			const { fetchFn } = createRoutingFetch(
				bulkRoutes(collectionAdvertising({ maxItems: 2 }), (b) => requests.push(b)),
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			const result = await list.savePages({
				pages: Array.from({ length: 5 }, (_v, i) => ({ url: `https://example.com/${i}` })),
			});

			expect(manifestsOf(requests).map((m) => m.length)).toEqual([2, 2, 1]);
			expect(result.saved).toBe(5);
		});

		it("splits a window so each request's captured content fits the advertised maxBytes", async () => {
			const requests: FormData[] = [];
			const { fetchFn } = createRoutingFetch(
				bulkRoutes(collectionAdvertising({ maxBytes: 100 }), (b) => requests.push(b)),
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			const result = await list.savePages({
				pages: Array.from({ length: 4 }, (_v, i) => ({
					url: `https://example.com/${i}`,
					content: { bytes: new ArrayBuffer(60), mediaType: "text/html" },
				})),
			});

			expect(manifestsOf(requests).map((m) => m.length)).toEqual([1, 1, 1, 1]);
			expect(result.saved).toBe(4);
		});

		it("sends a page whose capture alone exceeds maxBytes url-only, reports it as too big, and warns", async () => {
			const requests: FormData[] = [];
			const { fetchFn } = createRoutingFetch(
				bulkRoutes(collectionAdvertising({ maxBytes: 3 * 1024 * 1024 }), (b) => requests.push(b)),
			);
			const warnings: string[] = [];
			const list = initSirenReadingList({
				...createAdapterDeps(fetchFn),
				logger: Logger.from({ ...noopLogger, warn: (m: unknown) => warnings.push(String(m)) }),
			});

			const result = await list.savePages({
				pages: [
					{
						url: "https://oversize.example",
						content: { bytes: new ArrayBuffer(4 * 1024 * 1024), mediaType: "text/html" },
					},
				],
			});

			expect(result.tooBig).toEqual([{ url: "https://oversize.example", mb: 4 }]);
			expect(result.saved).toBe(1);
			expect(manifestsOf(requests)).toEqual([[{ url: "https://oversize.example" }]]);
			const request = requests[0];
			assert(request, "the stripped page still rides in one bulk request");
			expect([...request.keys()]).toEqual(["manifest"]);
			expect(warnings).toEqual([
				`Captured page of ${4 * 1024 * 1024} bytes exceeds the ${3 * 1024 * 1024}-byte bulk upload limit — saving URL-only`,
			]);
		});

		it("keeps the capture of a page sized exactly at the advertised maxBytes", async () => {
			const requests: FormData[] = [];
			const { fetchFn } = createRoutingFetch(
				bulkRoutes(collectionAdvertising({ maxBytes: 64 }), (b) => requests.push(b)),
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			const result = await list.savePages({
				pages: [
					{
						url: "https://atcap.example",
						content: { bytes: new ArrayBuffer(64), mediaType: "text/html" },
					},
				],
			});

			expect(result.tooBig).toEqual([]);
			expect(requests[0]?.get("content-0")).toBeInstanceOf(Blob);
		});

		it("charges manifest bytes against the budget so a huge title cannot sink a full-content sibling", async () => {
			const requests: FormData[] = [];
			const { fetchFn } = createRoutingFetch(
				bulkRoutes(collectionAdvertising({ maxBytes: 1024 }), (b) => requests.push(b)),
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			const result = await list.savePages({
				pages: [
					{
						url: "https://capture.example",
						content: { bytes: new ArrayBuffer(1000), mediaType: "text/html" },
					},
					{ url: "https://big-title.example", title: "t".repeat(2048) },
				],
			});

			expect(manifestsOf(requests).map((m) => m.length)).toEqual([1, 1]);
			expect(result.saved).toBe(2);
		});

		it("never emits an empty request even for a degenerate advertised maxItems of 0", async () => {
			const requests: FormData[] = [];
			const { fetchFn } = createRoutingFetch(
				bulkRoutes(collectionAdvertising({ maxItems: 0 }), (b) => requests.push(b)),
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			const result = await list.savePages({
				pages: [{ url: "https://example.com/a" }, { url: "https://example.com/b" }],
			});

			expect(manifestsOf(requests).map((m) => m.length)).toEqual([1, 1]);
			expect(result.saved).toBe(2);
		});

		it("chunks a window at the legacy 20-page limit when the server advertises no maxItems", async () => {
			const requests: FormData[] = [];
			const { fetchFn } = createRoutingFetch(
				bulkRoutes(collectionAdvertising({}), (b) => requests.push(b)),
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			const result = await list.savePages({
				pages: Array.from({ length: 30 }, (_v, i) => ({
					url: `https://example.com/${i}`,
					content: { bytes: new ArrayBuffer(1024), mediaType: "text/html" },
				})),
			});

			expect(manifestsOf(requests).map((m) => m.length)).toEqual([20, 10]);
			expect(result.saved).toBe(30);
		});

		it("strips a capture over the legacy 20 MiB budget when the server advertises no maxBytes", async () => {
			const requests: FormData[] = [];
			const { fetchFn } = createRoutingFetch(
				bulkRoutes(collectionAdvertising({}), (b) => requests.push(b)),
			);
			const warnings: string[] = [];
			const list = initSirenReadingList({
				...createAdapterDeps(fetchFn),
				logger: Logger.from({ ...noopLogger, warn: (m: unknown) => warnings.push(String(m)) }),
			});

			const result = await list.savePages({
				pages: [
					{
						url: "https://legacy-oversize.example",
						content: { bytes: new ArrayBuffer(20 * 1024 * 1024 + 1), mediaType: "text/html" },
					},
				],
			});

			expect(result.tooBig).toEqual([{ url: "https://legacy-oversize.example", mb: 20 }]);
			expect(result.saved).toBe(1);
			const request = requests[0];
			assert(request, "the stripped page still rides in one bulk request");
			expect([...request.keys()]).toEqual(["manifest"]);
			expect(warnings).toEqual([
				`Captured page of ${20 * 1024 * 1024 + 1} bytes exceeds the ${20 * 1024 * 1024}-byte bulk upload limit — saving URL-only`,
			]);
		});

		it("folds a failing request into the failed count and keeps saving the rest", async () => {
			let call = 0;
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionAdvertising({ maxItems: 2 }),
					},
					"POST http://localhost:3000/queue/save-articles": () => {
						call += 1;
						if (call === 2) return { status: 500, body: "boom" };
						return {
							status: 200,
							body: JSON.stringify({
								class: ["save-articles-result"],
								properties: { saved: 2, skipped: 0, failed: 0, tooBig: [], skippedUrls: [] },
							}),
						};
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			const result = await list.savePages({
				pages: Array.from({ length: 4 }, (_v, i) => ({ url: `https://example.com/${i}` })),
			});

			expect(result.saved).toBe(2);
			expect(result.failed).toBe(2);
			expect(result.failedUrls).toEqual([
				{ url: "https://example.com/2" },
				{ url: "https://example.com/3" },
			]);
		});

		it("resolves the partial summary when the session dies mid-run, naming every unsent page", async () => {
			let call = 0;
			const { fetchFn, calls } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionAdvertising({ maxItems: 2 }),
					},
					"POST http://localhost:3000/queue/save-articles": () => {
						call += 1;
						if (call === 1) {
							return {
								status: 200,
								body: JSON.stringify({
									class: ["save-articles-result"],
									properties: { saved: 2, skipped: 0, failed: 0, tooBig: [], skippedUrls: [] },
								}),
							};
						}
						return { status: 401 };
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			const result = await list.savePages({
				pages: Array.from({ length: 6 }, (_v, i) => ({ url: `https://example.com/tab-${i}` })),
			});

			expect(result).toEqual({
				queued: 0,
				saved: 2,
				skipped: 0,
				failed: 4,
				tooBig: [],
				skippedUrls: [],
				failedUrls: [
					{ url: "https://example.com/tab-2" },
					{ url: "https://example.com/tab-3" },
					{ url: "https://example.com/tab-4" },
					{ url: "https://example.com/tab-5" },
				],
				alreadySaved: 0,
				pendingRetry: 0,
				unauthorized: true,
			});
			expect(calls.filter((c) => c.startsWith("POST")).length).toBe(2);
		});

		it("still rejects a 401 from the entry point, where nothing was attempted", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": { status: 401 },
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			await expect(
				list.savePages({ pages: [{ url: "https://example.com/a" }] }),
			).rejects.toBeInstanceOf(UnauthorizedError);
		});

		it("folds a server count shortfall into the failed count and names the chunk's pages", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionAdvertising({ maxItems: 20 }),
					},
					"POST http://localhost:3000/queue/save-articles": {
						status: 200,
						body: JSON.stringify({
							class: ["save-articles-result"],
							properties: { saved: 2, skipped: 0, failed: 0, tooBig: [], skippedUrls: [] },
						}),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			const result = await list.savePages({
				pages: Array.from({ length: 3 }, (_v, i) => ({ url: `https://example.com/tab-${i}` })),
			});

			expect(result.saved + result.skipped + result.failed).toBe(3);
			expect(result.failedUrls).toEqual([
				{ url: "https://example.com/tab-0" },
				{ url: "https://example.com/tab-1" },
				{ url: "https://example.com/tab-2" },
			]);
		});

		it("accounts for queued wrappers over multiple chunks without counting them saved or failed", async () => {
			const { fetchFn } = createRoutingFetch({
				"GET http://localhost:3000/queue": { status: 200, body: collectionAdvertising({ maxItems: 1 }) },
				"POST http://localhost:3000/queue/save-articles": { status: 200, body: JSON.stringify({ class: ["save-articles-result"], properties: { saved: 1, queued: 1, skipped: 0, failed: 0, tooBig: [], skippedUrls: [], results: [{ url: "https://archive.ph/abc", outcome: "created", code: "queued" }] } }) },
			});
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			const result = await list.savePages({ pages: [{ url: "https://archive.ph/abc" }, { url: "https://archive.ph/def" }] });
			expect(result).toMatchObject({ saved: 0, queued: 2, failed: 0, pendingRetry: 0, failedUrls: [] });
		});

		it("counts pages the server reports as merged in alreadySaved", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionAdvertising({ maxItems: 20 }),
					},
					"POST http://localhost:3000/queue/save-articles": {
						status: 200,
						body: JSON.stringify({
							class: ["save-articles-result"],
							properties: {
								saved: 2,
								skipped: 0,
								failed: 0,
								tooBig: [],
								skippedUrls: [],
								results: [
									{ url: "https://example.com/tab-0", outcome: "created" },
									{ url: "https://example.com/tab-1", outcome: "merged" },
								],
							},
						}),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			const result = await list.savePages({
				pages: [{ url: "https://example.com/tab-0" }, { url: "https://example.com/tab-1" }],
			});

			expect(result.saved).toBe(2);
			expect(result.alreadySaved).toBe(1);
			expect(result.failedUrls).toEqual([]);
		});

		it("names the pages the server itself reports as failed", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionAdvertising({ maxItems: 20 }),
					},
					"POST http://localhost:3000/queue/save-articles": {
						status: 200,
						body: JSON.stringify({
							class: ["save-articles-result"],
							properties: {
								saved: 1,
								skipped: 0,
								failed: 1,
								tooBig: [],
								skippedUrls: [],
								results: [
									{ url: "https://example.com/tab-0", outcome: "created" },
									{ url: "https://example.com/tab-1", outcome: "failed" },
								],
							},
						}),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			const result = await list.savePages({
				pages: [{ url: "https://example.com/tab-0" }, { url: "https://example.com/tab-1" }],
			});

			expect(result.failed).toBe(1);
			expect(result.failedUrls).toEqual([{ url: "https://example.com/tab-1" }]);
		});

		it("names only the unaccounted pages when a shortfall arrives alongside per-entry results", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionAdvertising({ maxItems: 20 }),
					},
					"POST http://localhost:3000/queue/save-articles": {
						status: 200,
						body: JSON.stringify({
							class: ["save-articles-result"],
							properties: {
								saved: 1,
								skipped: 0,
								failed: 0,
								tooBig: [],
								skippedUrls: [],
								results: [{ url: "https://example.com/tab-0", outcome: "created" }],
							},
						}),
					},
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			const result = await list.savePages({
				pages: [{ url: "https://example.com/tab-0" }, { url: "https://example.com/tab-1" }],
			});

			expect(result.saved + result.skipped + result.failed).toBe(2);
			expect(result.failedUrls).toEqual([{ url: "https://example.com/tab-1" }]);
		});

		it("rejects a 401 on the first save request, where nothing was attempted", async () => {
			const { fetchFn } = createRoutingFetch(
				{
					"GET http://localhost:3000/queue": {
						status: 200,
						body: collectionAdvertising({ maxItems: 2 }),
					},
					"POST http://localhost:3000/queue/save-articles": { status: 401 },
				},
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			await expect(
				list.savePages({ pages: [{ url: "https://example.com/a" }] }),
			).rejects.toBeInstanceOf(UnauthorizedError);
		});

		it("drops the title of a page whose manifest entry alone cannot fit one request", async () => {
			const requestBudget = 80;
			const requests: FormData[] = [];
			const { fetchFn } = createRoutingFetch(
				bulkRoutes(
					collectionAdvertising({
						maxItems: 20,
						maxBytes: 64,
						maxRequestBytes: requestBudget + 16 * 1024,
					}),
					(body) => requests.push(body),
				),
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			const result = await list.savePages({
				pages: [{ url: "https://example.com/a", title: "t".repeat(200) }],
			});

			expect(result.saved).toBe(1);
			expect(result.tooBig).toEqual([]);
			const request = requests[0];
			assert(request, "the title-less page still rides in one bulk request");
			expect(request.get("manifest")).toBe(JSON.stringify([{ url: "https://example.com/a" }]));
		});

		it("saves a page URL-only when its capture plus manifest entry cannot fit one request", async () => {
			const requestBudget = 96;
			const advertisedMaxRequestBytes = requestBudget + 16 * 1024;
			const requests: FormData[] = [];
			const { fetchFn } = createRoutingFetch(
				bulkRoutes(
					collectionAdvertising({ maxItems: 20, maxBytes: 64, maxRequestBytes: advertisedMaxRequestBytes }),
					(body) => requests.push(body),
				),
			);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			const result = await list.savePages({
				pages: [
					{
						url: "https://example.com/at-cap",
						title: "t".repeat(60),
						content: { bytes: new ArrayBuffer(64), mediaType: "text/html" },
					},
				],
			});

			expect(result.saved).toBe(1);
			expect(result.tooBig).toEqual([{ url: "https://example.com/at-cap", mb: 0 }]);
			const request = requests[0];
			assert(request, "the stripped page still rides in one bulk request");
			expect([...request.keys()]).toEqual(["manifest"]);
		});
	});

	describe("saveUrl against the advertised save-content limit", () => {
		function savedArticleResponse() {
			return JSON.stringify({
				class: ["article"],
				properties: {
					id: "article-1",
					url: "https://example.com/doc.pdf",
					title: "Doc",
					savedAt: "2026-01-15T10:00:00.000Z",
				},
				links: [{ rel: ["self"], href: "/queue/article-1" }],
				actions: [],
			});
		}

		function collectionAdvertising(maxBytes?: number) {
			const contentField: Record<string, unknown> = { name: "content", type: "file" };
			if (maxBytes !== undefined) contentField.maxBytes = maxBytes;
			return JSON.stringify({
				class: ["collection", "articles"],
				entities: [],
				links: [{ rel: ["self"], href: "/queue" }],
				actions: [
					COLLECTION_ACTIONS[0],
					{
						name: "save-content",
						href: "/queue/save-content",
						method: "POST",
						type: "multipart/form-data",
						fields: [
							{ name: "url", type: "url" },
							contentField,
							{ name: "mediaType", type: "text" },
							{ name: "title", type: "text" },
						],
					},
					COLLECTION_ACTIONS[1],
				],
			});
		}

		function routes(collection: string) {
			return {
				"GET http://localhost:3000/queue": { status: 200, body: collection },
				"POST http://localhost:3000/queue/save-content": {
					status: 201,
					body: savedArticleResponse(),
				},
				"POST http://localhost:3000/queue": {
					status: 201,
					body: savedArticleResponse(),
				},
			};
		}

		it("uploads a capture that fits the advertised ceiling", async () => {
			const { fetchFn, calls } = createRoutingFetch(routes(collectionAdvertising(1024)));
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			const result = await list.saveUrl({
				url: "https://example.com/doc.pdf",
				title: "Doc",
				content: { bytes: new ArrayBuffer(1024), mediaType: "application/pdf" },
			});

			assert.equal(result.ok, true);
			expect(calls).toContain("POST http://localhost:3000/queue/save-content");
		});

		it("saves url-only and warns when the capture exceeds the advertised ceiling", async () => {
			const { fetchFn, calls } = createRoutingFetch(routes(collectionAdvertising(1024)));
			const warnings: string[] = [];
			const list = initSirenReadingList({
				...createAdapterDeps(fetchFn),
				logger: Logger.from({ ...noopLogger, warn: (m: unknown) => warnings.push(String(m)) }),
			});

			const result = await list.saveUrl({
				url: "https://example.com/doc.pdf",
				title: "Doc",
				content: { bytes: new ArrayBuffer(1025), mediaType: "application/pdf" },
			});

			assert.equal(result.ok, true);
			expect(calls.filter((c) => c.startsWith("POST "))).toEqual([
				"POST http://localhost:3000/queue",
			]);
			expect(warnings).toEqual([
				"Captured content of 1025 bytes exceeds the advertised 1024-byte upload limit — saving URL-only",
			]);
		});

		it("uploads whatever it captured when the server advertises no ceiling", async () => {
			const { fetchFn, calls } = createRoutingFetch(routes(collectionAdvertising()));
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			const result = await list.saveUrl({
				url: "https://example.com/doc.pdf",
				title: "Doc",
				content: { bytes: new ArrayBuffer(9_999), mediaType: "application/pdf" },
			});

			assert.equal(result.ok, true);
			expect(calls).toContain("POST http://localhost:3000/queue/save-content");
		});
	});

	describe("saveUrl direct-to-S3 upload slot", () => {
		const UPLOAD_URL = "https://s3.example.test/pending-pdf/doc.pdf?sig=abc";

		function collectionAdvertisingSlot() {
			return JSON.stringify({
				class: ["collection", "articles"],
				entities: [],
				links: [{ rel: ["self"], href: "/queue" }],
				actions: [
					COLLECTION_ACTIONS[0],
					{
						name: "save-content",
						href: "/queue/save-content",
						method: "POST",
						type: "multipart/form-data",
						fields: [
							{ name: "url", type: "url" },
							{ name: "content", type: "file", maxBytes: 1024 },
							{ name: "mediaType", type: "text" },
							{ name: "title", type: "text" },
							{ name: "size", type: "number" },
						],
					},
					COLLECTION_ACTIONS[1],
				],
			});
		}

		function uploadSlotResponse() {
			return JSON.stringify({
				class: ["upload-slot"],
				properties: { expiresAt: "2026-01-15T10:15:00.000Z" },
				actions: [
					{ name: "upload-content", href: UPLOAD_URL, method: "PUT", type: "application/pdf" },
					{
						name: "save-uploaded-content",
						href: "/queue/save-content",
						method: "POST",
						type: "multipart/form-data",
						fields: [
							{ name: "url", type: "url", value: "https://example.com/doc.pdf" },
							{ name: "mediaType", type: "text", value: "application/pdf" },
							{ name: "title", type: "text", value: "Doc" },
							{ name: "uploaded", type: "hidden", value: "true" },
						],
					},
				],
			});
		}

		function savedArticleResponse() {
			return JSON.stringify({
				class: ["article"],
				properties: { id: "article-1", url: "https://example.com/doc.pdf", title: "Doc", savedAt: "2026-01-15T10:00:00.000Z" },
				links: [{ rel: ["self"], href: "/queue/article-1" }],
				actions: [],
			});
		}

		function slotRoutes(overrides: { put?: Route; completion?: Route; slot?: Route } = {}) {
			const captured: { putInit?: RequestInit; slotInit?: RequestInit; completionInit?: RequestInit } = {};
			const routes: Record<string, RouteHandler> = {
				"GET http://localhost:3000/queue": { status: 200, body: collectionAdvertisingSlot() },
				"POST http://localhost:3000/queue/save-content": (init) => {
					const body = init?.body;
					if (body instanceof FormData && body.has("uploaded")) {
						captured.completionInit = init;
						return overrides.completion ?? { status: 201, body: savedArticleResponse() };
					}
					captured.slotInit = init;
					return overrides.slot ?? { status: 200, body: uploadSlotResponse() };
				},
				[`PUT ${UPLOAD_URL}`]: (init) => {
					captured.putInit = init;
					return overrides.put ?? { status: 200 };
				},
				"POST http://localhost:3000/queue": { status: 201, body: savedArticleResponse() },
			};
			return { routes, captured };
		}

		it("carries the slot notice alongside the completion confirmation", async () => {
			const slot = JSON.parse(uploadSlotResponse());
			slot.properties.messages = [exhausted];
			slot.links = [offered];
			const completion = JSON.parse(savedArticleResponse());
			const confirmed = { type: "success", content: { type: "text/html", body: "Saved" } };
			completion.properties.messages = [confirmed];
			const { routes } = slotRoutes({
				slot: { status: 200, body: JSON.stringify(slot) },
				completion: { status: 201, body: JSON.stringify(completion) },
			});
			const { fetchFn } = createRoutingFetch(routes);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			const result = await list.saveUrl({
				url: "https://example.com/doc.pdf", title: "Doc",
				content: { bytes: new ArrayBuffer(2048), mediaType: "application/pdf" },
			});
			expect(result).toMatchObject({ ok: true, messages: [confirmed, exhausted], item: { links: [{ rel: "related", ...related }] } });
		});

		it("keeps a daily-limit refusal at slot creation without attempting a second save", async () => {
			const { routes } = slotRoutes({
				slot: { status: 429, body: JSON.stringify({ properties: { code: "daily_save_limit", message: exhausted.content.body }, links: [offered] }) },
			});
			const { fetchFn, calls } = createRoutingFetch(routes);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));
			const result = await list.saveUrl({
				url: "https://example.com/doc.pdf", title: "Doc",
				content: { bytes: new ArrayBuffer(2048), mediaType: "application/pdf" },
			});
			expect(result).toEqual({ ok: false, messages: [exhausted], related });
			expect(calls).toHaveLength(2);
		});

		it("requests a slot, PUTs the raw bytes to S3 without auth, and completes the save", async () => {
			const { routes, captured } = slotRoutes();
			const { fetchFn, calls } = createRoutingFetch(routes);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			const result = await list.saveUrl({
				url: "https://example.com/doc.pdf",
				title: "Doc",
				content: { bytes: new ArrayBuffer(2048), mediaType: "application/pdf" },
			});

			assert.equal(result.ok, true);
			expect(calls).toEqual([
				"GET http://localhost:3000/queue",
				"POST http://localhost:3000/queue/save-content",
				`PUT ${UPLOAD_URL}`,
				"POST http://localhost:3000/queue/save-content",
			]);
			const putHeaders = new Headers(captured.putInit?.headers);
			expect(putHeaders.get("authorization")).toBeNull();
			expect(putHeaders.get("content-type")).toBe("application/pdf");
			expect(captured.putInit?.body).toBeInstanceOf(ArrayBuffer);
			const slotHeaders = new Headers(captured.slotInit?.headers);
			expect(slotHeaders.get("authorization")).toBe("Bearer test-token");
		});

		it("a popup save over the cap completes as manual", async () => {
			const { routes, captured } = slotRoutes();
			const { fetchFn } = createRoutingFetch(routes);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			await list.saveUrl({
				url: "https://example.com/doc.pdf",
				title: "Doc",
				content: { bytes: new ArrayBuffer(2048), mediaType: "application/pdf" },
			});

			const completion = captured.completionInit?.body;
			assert(completion instanceof FormData, "the slot exchange must reach its completion leg");
			expect(completion.get("captureTrigger")).toBe("manual");
		});

		it("falls back to a URL-only save when the presigned PUT fails, naming the leg and S3's reason", async () => {
			const { routes } = slotRoutes({
				put: {
					status: 500,
					body: "<Error><Code>InternalError</Code></Error>",
					headers: { "Content-Type": "application/xml" },
				},
			});
			const warnings: string[] = [];
			const { fetchFn, calls } = createRoutingFetch(routes);
			const list = initSirenReadingList({
				...createAdapterDeps(fetchFn),
				logger: Logger.from({ ...noopLogger, warn: (m: unknown) => warnings.push(String(m)) }),
			});

			const result = await list.saveUrl({
				url: "https://example.com/doc.pdf",
				title: "Doc",
				content: { bytes: new ArrayBuffer(2048), mediaType: "application/pdf" },
			});

			assert.equal(result.ok, true);
			expect(calls).toContain("POST http://localhost:3000/queue");
			expect(
				warnings.some(
					(w) =>
						w.includes("Upload-slot save failed") &&
						w.includes("upload-content failed: 500 <Error><Code>InternalError</Code></Error>"),
				),
			).toBe(true);
		});

		it("falls back to a URL-only save when the completion fails", async () => {
			const { routes } = slotRoutes({ completion: { status: 500, body: JSON.stringify({ properties: { code: "x", message: "y" } }) } });
			const warnings: string[] = [];
			const { fetchFn, calls } = createRoutingFetch(routes);
			const list = initSirenReadingList({
				...createAdapterDeps(fetchFn),
				logger: Logger.from({ ...noopLogger, warn: (m: unknown) => warnings.push(String(m)) }),
			});

			const result = await list.saveUrl({
				url: "https://example.com/doc.pdf",
				title: "Doc",
				content: { bytes: new ArrayBuffer(2048), mediaType: "application/pdf" },
			});

			assert.equal(result.ok, true);
			expect(calls).toContain("POST http://localhost:3000/queue");
			expect(
				warnings.some((w) => w.includes("save-uploaded-content failed: 500")),
			).toBe(true);
		});

		it("falls back to a URL-only save when the slot request is refused", async () => {
			const { routes } = slotRoutes({ slot: { status: 422, body: JSON.stringify({ properties: { code: "content-too-large", message: "too big" } }) } });
			const { fetchFn, calls } = createRoutingFetch(routes);
			const list = initSirenReadingList(createAdapterDeps(fetchFn));

			const result = await list.saveUrl({
				url: "https://example.com/doc.pdf",
				title: "Doc",
				content: { bytes: new ArrayBuffer(2048), mediaType: "application/pdf" },
			});

			assert.equal(result.ok, true);
			expect(calls).toContain("POST http://localhost:3000/queue");
		});
	});

	describe("authHeaders error handling", () => {
		it("answers a request that finds no stored credentials as signed out", async () => {
			const { fetchFn } = createRoutingFetch({
				"GET http://localhost:3000/queue": {
					status: 200,
					body: collectionResponse(),
				},
			});
			const deps: SirenReadingListDeps = {
				serverUrl: "http://localhost:3000",
				getAccessToken: async () => null,
				fetchFn,
				onUnauthorized: async () => {},
				refreshTokens: async () => ({ ok: false, reason: "no-refresh-token" }),
				logger: noopLogger,
				onAdvertisedActions: () => {},
			};
			const list = initSirenReadingList(deps);
			await expect(list.getItems()).rejects.toBeInstanceOf(UnauthorizedError);
		});
	});
});

describe("hypermedia conformance", () => {
	it("renders an unsupported-media-type failure instead of blind-decoding a non-Siren response", async () => {
		const { fetchFn } = createRoutingFetch({
			"GET http://localhost:3000/queue": {
				status: 200,
				body: "<html>a proxy login page</html>",
				headers: { "Content-Type": "text/html" },
			},
		});
		const start = initExtension(createUnderstandings(), createDeps(fetchFn));
		await expect(start()).rejects.toThrow("Unsupported media type: text/html");
	});

	it("reports (none) when a 200 response carries no Content-Type at all", async () => {
		const fetchFn: ExtensionDeps["fetchFn"] = async () =>
			new Response(null, { status: 200 });
		const start = initExtension(createUnderstandings(), createDeps(fetchFn));
		await expect(start()).rejects.toThrow("Unsupported media type: (none)");
	});

	it("treats a non-http(s) read href as no read URL (unactionable scheme)", async () => {
		const { fetchFn } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": {
					status: 200,
					body: collectionResponse([
						articleEntity({
							id: "1",
							url: "https://example.com/a",
							title: "A",
							savedAt: "2026-01-15T10:00:00.000Z",
							links: [{ rel: ["read"], href: "mailto:reader@example.com" }],
						}),
					]),
				},
			},
		);
		const start = initExtension(createUnderstandings(), createDeps(fetchFn));
		const result = await start();
		expect(result.items[0].links).toEqual([]);
	});

	it("uses an absolute read href verbatim rather than concatenating it onto the base", async () => {
		const { fetchFn } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": {
					status: 200,
					body: collectionResponse([
						articleEntity({
							id: "1",
							url: "https://example.com/a",
							title: "A",
							savedAt: "2026-01-15T10:00:00.000Z",
							links: [{ rel: ["read"], href: "https://cdn.example.com/read/1" }],
						}),
					]),
				},
			},
		);
		const start = initExtension(createUnderstandings(), createDeps(fetchFn));
		const result = await start();
		expect(result.items[0].links).toEqual([
			{ rel: "read", href: "https://cdn.example.com/read/1" },
		]);
	});

	it("degrades an entity whose properties omit url, title and savedAt", async () => {
		const { fetchFn } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": {
					status: 200,
					body: collectionResponse([{ properties: { id: "stub" } }]),
				},
			},
		);
		const start = initExtension(createUnderstandings(), createDeps(fetchFn));
		const result = await start();
		expect(result.items[0].id).toBe("stub");
		expect(result.items[0].url).toBe("");
		expect(result.items[0].title).toBe("");
		expect(result.items[0].savedAt).toEqual(new Date(0));
	});

	it("serializes no action descriptors for an entity with no actions", async () => {
		const { fetchFn } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": {
					status: 200,
					body: collectionResponse([
						articleEntity({
							id: "1",
							url: "https://example.com/a",
							title: "A",
							savedAt: "2026-01-15T10:00:00.000Z",
							actions: [],
						}),
					]),
				},
			},
		);
		const start = initExtension(createUnderstandings(), createDeps(fetchFn));
		const result = await start();
		expect(result.items[0].actions).toEqual([]);
	});

	it("serializes each advertised action as a {name, title} descriptor on the item", async () => {
		const { fetchFn } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": {
					status: 200,
					body: collectionResponse([
						articleEntity({
							id: "1",
							url: "https://example.com/a",
							title: "A",
							savedAt: "2026-01-15T10:00:00.000Z",
							actions: [
								{
									name: "update-status",
									title: "Mark as read",
									href: "/queue/1/status",
									method: "POST",
								},
								{ name: "mark-read", href: "/queue/1/read", method: "POST" },
							],
						}),
					]),
				},
			},
		);
		const start = initExtension(createUnderstandings(), createDeps(fetchFn));
		const result = await start();
		expect(result.items[0].actions).toEqual([
			{ name: "update-status", title: "Mark as read" },
			{ name: "mark-read" },
		]);
	});

	it("drops a malformed (hrefless) entity action but keeps the valid ones", async () => {
		const { fetchFn } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": {
					status: 200,
					body: collectionResponse([
						articleEntity({
							id: "1",
							url: "https://example.com/a",
							title: "A",
							savedAt: "2026-01-15T10:00:00.000Z",
							actions: [
								{ name: "broken", method: "POST" },
								{ name: "update-status", href: "/queue/1/status", method: "POST" },
							],
						}),
					]),
				},
			},
		);
		const start = initExtension(createUnderstandings(), createDeps(fetchFn));
		const result = await start();
		expect(result.items[0].actions.map((a) => a.name)).toEqual(["update-status"]);
	});

	it("leaves an advertised page unfetched until something follows it", async () => {
		const page1 = JSON.stringify({
			class: ["collection", "articles"],
			properties: {
				pages: [
					{ label: "1", rel: "current", href: "/queue?page=1" },
					{ label: "2", rel: "next", href: "/queue?page=2" },
				],
			},
			entities: [
				articleEntity({
					id: "1",
					url: "https://example.com/a",
					title: "A",
					savedAt: "2026-01-15T10:00:00.000Z",
				}),
			],
			links: [{ rel: ["self"], href: "/queue" }],
			actions: COLLECTION_ACTIONS,
		});
		const page2 = JSON.stringify({
			class: ["collection", "articles"],
			properties: {
				pages: [
					{ label: "1", rel: "prev", href: "/queue?page=1" },
					{ label: "2", rel: "current", href: "/queue?page=2" },
				],
			},
			entities: [
				articleEntity({
					id: "2",
					url: "https://example.com/b",
					title: "B",
					savedAt: "2026-01-15T11:00:00.000Z",
				}),
			],
			links: [{ rel: ["self"], href: "/queue?page=2" }],
			actions: COLLECTION_ACTIONS,
		});
		const { fetchFn, calls } = createRoutingFetch({
			"GET http://localhost:3000/queue": { status: 200, body: page1 },
			"GET http://localhost:3000/queue?page=2": { status: 200, body: page2 },
		});
		const start = initExtension(createUnderstandings(), createDeps(fetchFn));

		const result = await start();

		expect(result.items.map((i) => i.id)).toEqual(["1"]);
		expect(result.pages.map((page) => page.href)).toEqual([
			"http://localhost:3000/queue?page=1",
			"http://localhost:3000/queue?page=2",
		]);
		expect(calls).not.toContain("GET http://localhost:3000/queue?page=2");

		const followed = await result.followPage("http://localhost:3000/queue?page=2");

		expect(followed.items.map((i) => i.id)).toEqual(["2"]);
		expect(followed.pages.map((page) => page.rel)).toEqual(["prev", "current"]);
	});

	it("fails loudly when an advertised page cannot be fetched", async () => {
		const page1 = JSON.stringify({
			class: ["collection", "articles"],
			properties: {
				pages: [
					{ label: "1", rel: "current", href: "/queue?page=1" },
					{ label: "2", rel: "next", href: "/queue?page=2" },
				],
			},
			entities: [],
			links: [{ rel: ["self"], href: "/queue" }],
			actions: COLLECTION_ACTIONS,
		});
		const { fetchFn } = createRoutingFetch({
			"GET http://localhost:3000/queue": { status: 200, body: page1 },
			"GET http://localhost:3000/queue?page=2": { status: 500 },
		});
		const start = initExtension(createUnderstandings(), createDeps(fetchFn));
		const result = await start();

		await expect(
			result.followPage("http://localhost:3000/queue?page=2"),
		).rejects.toThrow("Page load failed: 500");
	});

	it("returns the search's own page list and leaves those pages unfetched", async () => {
		const searchPage = JSON.stringify({
			class: ["collection", "articles"],
			properties: {
				pages: [
					{ label: "1", rel: "current", href: "/queue?url=x&page=1" },
					{ label: "2", rel: "next", href: "/queue?url=x&page=2" },
				],
			},
			entities: [
				articleEntity({
					id: "1",
					url: "https://example.com/a",
					title: "A",
					savedAt: "2026-01-15T10:00:00.000Z",
				}),
			],
			links: [{ rel: ["self"], href: "/queue?url=x" }],
			actions: COLLECTION_ACTIONS,
		});
		const { fetchFn, calls } = createRoutingFetch({
			"GET http://localhost:3000/queue": { status: 200, body: collectionResponse() },
			"GET http://localhost:3000/queue?url=x": { status: 200, body: searchPage },
		});
		const start = initExtension(createUnderstandings(), createDeps(fetchFn));
		const collection = await start();
		const search = collection.actions.search;
		assert(search, "the collection advertises a search action");

		const result = await search({ url: "x" });

		expect(result.items.map((i) => i.id)).toEqual(["1"]);
		expect(result.pages.map((page) => page.href)).toEqual([
			"http://localhost:3000/queue?url=x&page=1",
			"http://localhost:3000/queue?url=x&page=2",
		]);
		expect(calls).not.toContain("GET http://localhost:3000/queue?url=x&page=2");
	});

	it("answers an empty search when the server refuses it", async () => {
		const { fetchFn } = createRoutingFetch({
			"GET http://localhost:3000/queue": { status: 200, body: collectionResponse() },
			"GET http://localhost:3000/queue?url=x": { status: 500 },
		});
		const start = initExtension(createUnderstandings(), createDeps(fetchFn));
		const collection = await start();
		const search = collection.actions.search;
		assert(search, "the collection advertises a search action");

		const result = await search({ url: "x" });

		expect(result.items).toEqual([]);
		expect(result.pages).toEqual([]);
	});
	it("sends no params for a search action that declares no fields", async () => {
		const fieldlessSearch = [
			COLLECTION_ACTIONS[0],
			{ name: "search", href: "/queue", method: "GET" },
		];
		const { fetchFn, calls } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": {
					status: 200,
					body: JSON.stringify({
						class: ["collection", "articles"],
						entities: [],
						links: [{ rel: ["self"], href: "/queue" }],
						actions: fieldlessSearch,
					}),
				},
			},
		);
		const start = initExtension(createUnderstandings(), createDeps(fetchFn));
		const collection = await start();
		const result = await collection.actions.search({ url: "https://example.com/x" });
		expect(result.items).toEqual([]);
		expect(calls).toContain("GET http://localhost:3000/queue");
	});
});

describe("initSirenReadingList deferred content upload", () => {
	const SERVER = "http://localhost:3000";
	const SLOT_UPLOAD_URL = "https://s3.example.test/pending/doc?sig=abc";

	function uploadDeps(
		fetchFn: SirenReadingListDeps["fetchFn"],
		overrides: Partial<SirenReadingListDeps> = {},
	): SirenReadingListDeps {
		return {
			serverUrl: SERVER,
			getAccessToken: async () => "test-token",
			fetchFn,
			onUnauthorized: async () => {},
			refreshTokens: async () => ({ ok: false, reason: "no-refresh-token" }),
			logger: noopLogger,
			onAdvertisedActions: () => {},
			...overrides,
		};
	}

	function collectionAdvertising(saveContentFields?: unknown[]) {
		const actions: unknown[] = [COLLECTION_ACTIONS[0], COLLECTION_ACTIONS[1]];
		if (saveContentFields) {
			actions.push({
				name: "save-content",
				href: "/queue/save-content",
				method: "POST",
				type: "multipart/form-data",
				fields: saveContentFields,
			});
		}
		return JSON.stringify({
			class: ["collection", "articles"],
			entities: [],
			links: [{ rel: ["self"], href: "/queue" }],
			actions,
		});
	}

	const INLINE_FIELDS = [
		{ name: "url", type: "url" },
		{ name: "content", type: "file", maxBytes: 1024 },
		{ name: "mediaType", type: "text" },
		{ name: "title", type: "text" },
	];

	const SLOT_FIELDS = [...INLINE_FIELDS, { name: "size", type: "number" }];

	function uploadSlotResponse() {
		return JSON.stringify({
			class: ["upload-slot"],
			actions: [
				{ name: "upload-content", href: SLOT_UPLOAD_URL, method: "PUT", type: "text/html" },
				{
					name: "save-uploaded-content",
					href: "/queue/save-content",
					method: "POST",
					type: "multipart/form-data",
					fields: [
						{ name: "url", type: "url", value: "https://example.com/a" },
						{ name: "uploaded", type: "hidden", value: "true" },
					],
				},
			],
		});
	}

	it("posts the captured bytes as a multipart part, never a base64 field", async () => {
		let uploaded: FormData | undefined;
		const { fetchFn, calls } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": {
					status: 200,
					body: collectionAdvertising(INLINE_FIELDS),
				},
				"POST http://localhost:3000/queue/save-content": (init) => {
					uploaded = init?.body instanceof FormData ? init.body : undefined;
					return { status: 201 };
				},
			},
		);
		const { uploadContent } = initSirenReadingList(uploadDeps(fetchFn));

		const result = await uploadContent({
			url: "https://example.com/a",
			trigger: "manual",
			title: "A",
			content: { bytes: new TextEncoder().encode("<html>a</html>").buffer, mediaType: "text/html" },
		});

		expect(result).toEqual({ ok: true });
		expect(calls[0]).toBe("GET http://localhost:3000/queue");
		assert(uploaded, "save-content must carry a multipart body");
		expect(uploaded.get("url")).toBe("https://example.com/a");
		expect(uploaded.get("mediaType")).toBe("text/html");
		expect(uploaded.get("title")).toBe("A");
		expect(uploaded.get("contentBase64")).toBeNull();
		const part = uploaded.get("content");
		assert(part instanceof Blob, "content part must be a Blob");
		expect(await part.text()).toBe("<html>a</html>");
	});

	it("labels an automatic capture on the inline form and a tap capture manual", async () => {
		const uploaded: FormData[] = [];
		const { fetchFn } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": {
					status: 200,
					body: collectionAdvertising(INLINE_FIELDS),
				},
				"POST http://localhost:3000/queue/save-content": (init) => {
					assert(init?.body instanceof FormData, "save-content must carry a multipart body");
					uploaded.push(init.body);
					return { status: 201 };
				},
			},
		);
		const { uploadContent } = initSirenReadingList(uploadDeps(fetchFn));

		await uploadContent({
			url: "https://example.com/a",
			content: { bytes: new ArrayBuffer(8), mediaType: "text/html" },
			trigger: "automatic",
		});
		await uploadContent({
			url: "https://example.com/a",
			content: { bytes: new ArrayBuffer(8), mediaType: "text/html" },
			trigger: "manual",
		});

		expect(uploaded.map((form) => form.get("captureTrigger"))).toEqual(["automatic", "manual"]);
	});

	it("labels the slot completion request with the trigger and leaves the slot request unlabelled", async () => {
		const forms: { slot?: FormData; completion?: FormData } = {};
		const { fetchFn } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": {
					status: 200,
					body: collectionAdvertising(SLOT_FIELDS),
				},
				"POST http://localhost:3000/queue/save-content": (init) => {
					const body = init?.body;
					assert(body instanceof FormData, "save-content must carry a multipart body");
					if (body.has("uploaded")) {
						forms.completion = body;
						return { status: 201 };
					}
					forms.slot = body;
					return { status: 200, body: uploadSlotResponse() };
				},
				[`PUT ${SLOT_UPLOAD_URL}`]: { status: 200 },
			},
		);
		const { uploadContent } = initSirenReadingList(uploadDeps(fetchFn));

		await uploadContent({
			url: "https://example.com/a",
			content: { bytes: new ArrayBuffer(2048), mediaType: "text/html" },
			trigger: "automatic",
		});

		assert(forms.completion, "the slot exchange must reach its completion leg");
		assert(forms.slot, "the slot exchange must start with a slot request");
		expect(forms.completion.get("captureTrigger")).toBe("automatic");
		expect([...forms.slot.keys()]).toEqual(["url", "mediaType", "size"]);
	});

	it("omits the title part when the tab had none", async () => {
		let uploaded: FormData | undefined;
		const { fetchFn } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": {
					status: 200,
					body: collectionAdvertising(INLINE_FIELDS),
				},
				"POST http://localhost:3000/queue/save-content": (init) => {
					uploaded = init?.body instanceof FormData ? init.body : undefined;
					return { status: 201 };
				},
			},
		);
		const { uploadContent } = initSirenReadingList(uploadDeps(fetchFn));

		await uploadContent({
			url: "https://example.com/a",
			trigger: "manual",
			content: { bytes: new ArrayBuffer(8), mediaType: "text/html" },
		});

		assert(uploaded, "save-content must carry a multipart body");
		expect(uploaded.get("title")).toBeNull();
	});

	it("uploads whatever it captured when the server advertises no ceiling", async () => {
		const { fetchFn, calls } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": {
					status: 200,
					body: collectionAdvertising([
						{ name: "url", type: "url" },
						{ name: "content", type: "file" },
					]),
				},
				"POST http://localhost:3000/queue/save-content": { status: 201 },
			},
		);
		const { uploadContent } = initSirenReadingList(uploadDeps(fetchFn));

		const result = await uploadContent({
			url: "https://example.com/a",
			trigger: "manual",
			content: { bytes: new ArrayBuffer(9_999), mediaType: "text/html" },
		});

		expect(result).toEqual({ ok: true });
		expect(calls).toContain("POST http://localhost:3000/queue/save-content");
	});

	it("takes the presigned slot when the capture is over the advertised ceiling", async () => {
		const captured: { putInit?: RequestInit } = {};
		const { fetchFn, calls } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": {
					status: 200,
					body: collectionAdvertising(SLOT_FIELDS),
				},
				"POST http://localhost:3000/queue/save-content": (init) => {
					const body = init?.body;
					assert(body instanceof FormData);
					if (body.has("uploaded")) {
						expect(new Headers(init?.headers).get("X-Readplace-Attachment")).toBe("1");
						return { status: 201 };
					}
					expect(body.get("pickGesture")).toBe("original");
					return { status: 200, body: uploadSlotResponse() };
				},
				[`PUT ${SLOT_UPLOAD_URL}`]: (init) => {
					captured.putInit = init;
					return { status: 200 };
				},
			},
		);
		const { uploadContent } = initSirenReadingList(uploadDeps(fetchFn));

		const result = await uploadContent({
			url: "https://example.com/a",
			trigger: "manual",
			pickGesture: "original",
			content: { bytes: new ArrayBuffer(2048), mediaType: "text/html" },
		});

		expect(result).toEqual({ ok: true });
		expect(calls).toEqual([
			"GET http://localhost:3000/queue",
			"POST http://localhost:3000/queue/save-content",
			`PUT ${SLOT_UPLOAD_URL}`,
			"POST http://localhost:3000/queue/save-content",
		]);
		expect(new Headers(captured.putInit?.headers).get("authorization")).toBeNull();
	});

	it("reports a refused slot request as rejected rather than degrading to a URL-only save", async () => {
		const { fetchFn, calls } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": {
					status: 200,
					body: collectionAdvertising(SLOT_FIELDS),
				},
				"POST http://localhost:3000/queue/save-content": { status: 422, body: "too big" },
			},
		);
		const { uploadContent } = initSirenReadingList(uploadDeps(fetchFn));

		const result = await uploadContent({
			url: "https://example.com/a",
			trigger: "manual",
			content: { bytes: new ArrayBuffer(2048), mediaType: "text/html" },
		});

		expect(result).toEqual({ ok: false, reason: "rejected" });
		expect(calls).not.toContain("POST http://localhost:3000/queue");
	});

	it("reports a failed presigned PUT as retryable", async () => {
		const { fetchFn } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": {
					status: 200,
					body: collectionAdvertising(SLOT_FIELDS),
				},
				"POST http://localhost:3000/queue/save-content": {
					status: 200,
					body: uploadSlotResponse(),
				},
				[`PUT ${SLOT_UPLOAD_URL}`]: { status: 503 },
			},
		);
		const { uploadContent } = initSirenReadingList(uploadDeps(fetchFn));

		await expect(
			uploadContent({
				url: "https://example.com/a",
				trigger: "manual",
				content: { bytes: new ArrayBuffer(2048), mediaType: "text/html" },
			}),
		).rejects.toThrow("upload-content failed: 503");
	});

	it("names the leg that ended a failed exchange and carries the store's own explanation", async () => {
		const { fetchFn } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": {
					status: 200,
					body: collectionAdvertising(SLOT_FIELDS),
				},
				"POST http://localhost:3000/queue/save-content": {
					status: 200,
					body: uploadSlotResponse(),
				},
				[`PUT ${SLOT_UPLOAD_URL}`]: {
					status: 503,
					body: "<Error><Code>SlowDown</Code></Error>",
					headers: { "Content-Type": "application/xml" },
				},
			},
		);
		const { uploadContent } = initSirenReadingList(uploadDeps(fetchFn));

		await expect(
			uploadContent({
				url: "https://example.com/a",
				trigger: "manual",
				content: { bytes: new ArrayBuffer(2048), mediaType: "text/html" },
			}),
		).rejects.toThrow("upload-content failed: 503 <Error><Code>SlowDown</Code></Error>");
	});

	it("reports unsupported when the server advertises no save-content action", async () => {
		const { fetchFn } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": { status: 200, body: collectionAdvertising() },
			},
		);
		const warnings: string[] = [];
		const { uploadContent } = initSirenReadingList(
			uploadDeps(fetchFn, {
				logger: Logger.from({ ...noopLogger, warn: (m: unknown) => warnings.push(String(m)) }),
			}),
		);

		const result = await uploadContent({
			url: "https://example.com/a",
			trigger: "manual",
			content: { bytes: new ArrayBuffer(8), mediaType: "text/html" },
		});

		expect(result).toEqual({ ok: false, reason: "unsupported" });
		expect(warnings.some((w) => w.includes("no save-content action"))).toBe(true);
	});

	it("reports unsupported when the capture is over the ceiling and no slot is advertised", async () => {
		const { fetchFn } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": {
					status: 200,
					body: collectionAdvertising(INLINE_FIELDS),
				},
			},
		);
		const warnings: string[] = [];
		const { uploadContent } = initSirenReadingList(
			uploadDeps(fetchFn, {
				logger: Logger.from({ ...noopLogger, warn: (m: unknown) => warnings.push(String(m)) }),
			}),
		);

		const result = await uploadContent({
			url: "https://example.com/a",
			trigger: "manual",
			content: { bytes: new ArrayBuffer(2048), mediaType: "text/html" },
		});

		expect(result).toEqual({ ok: false, reason: "unsupported" });
		expect(warnings.some((w) => w.includes("advertises no upload slot"))).toBe(true);
	});

	it("reports a 4xx refusal as rejected", async () => {
		const { fetchFn } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": {
					status: 200,
					body: collectionAdvertising(INLINE_FIELDS),
				},
				"POST http://localhost:3000/queue/save-content": { status: 415, body: "nope" },
			},
		);
		const { uploadContent } = initSirenReadingList(uploadDeps(fetchFn));

		const result = await uploadContent({
			url: "https://example.com/a",
			trigger: "manual",
			content: { bytes: new ArrayBuffer(8), mediaType: "text/html" },
		});

		expect(result).toEqual({ ok: false, reason: "rejected" });
	});

	it("throws on a server-side failure so the caller can back off", async () => {
		const { fetchFn } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": {
					status: 200,
					body: collectionAdvertising(INLINE_FIELDS),
				},
				"POST http://localhost:3000/queue/save-content": { status: 500 },
			},
		);
		const { uploadContent } = initSirenReadingList(uploadDeps(fetchFn));

		await expect(
			uploadContent({
				url: "https://example.com/a",
				trigger: "manual",
				content: { bytes: new ArrayBuffer(8), mediaType: "text/html" },
			}),
		).rejects.toThrow("save-content failed: 500");
	});

	it("asserts when the advertised save-content href is not actionable", async () => {
		const { fetchFn } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": {
					status: 200,
					body: JSON.stringify({
						class: ["collection", "articles"],
						entities: [],
						links: [{ rel: ["self"], href: "/queue" }],
						actions: [
							COLLECTION_ACTIONS[0],
							{
								name: "save-content",
								href: "mailto:ops@example.com",
								method: "POST",
								fields: INLINE_FIELDS,
							},
						],
					}),
				},
			},
		);
		const { uploadContent } = initSirenReadingList(uploadDeps(fetchFn));

		await expect(
			uploadContent({
				url: "https://example.com/a",
				trigger: "manual",
				content: { bytes: new ArrayBuffer(8), mediaType: "text/html" },
			}),
		).rejects.toThrow("save-content action href is not actionable");
	});
});

/** The reader's readlist is not a dependency of saving to it. A save fetched every
 * page of the readlist twice before this budget existed — the walker collected all
 * pages eagerly, and a save walks twice — which is why the cost is asserted as
 * an exact request list rather than a maximum. Anything that reintroduces a
 * collection read here shows up as an extra entry. */
describe("initSirenReadingList request budget", () => {
	function budgetDeps(
		fetchFn: SirenReadingListDeps["fetchFn"],
	): SirenReadingListDeps {
		return {
			serverUrl: "http://localhost:3000",
			getAccessToken: async () => "test-token",
			fetchFn,
			onUnauthorized: async () => {},
			refreshTokens: async () => ({ ok: false, reason: "no-refresh-token" }),
			logger: noopLogger,
			onAdvertisedActions: () => {},
		};
	}

	it("spends one entry-point walk and the save itself, and never reads the readlist", async () => {
		const { fetchFn, calls } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": {
					status: 200,
					body: collectionResponse([
						articleEntity({
							id: "1",
							url: "https://example.com/a",
							title: "A",
							savedAt: "2026-01-15T10:00:00.000Z",
						}),
					]),
				},
				"POST http://localhost:3000/queue": {
					status: 201,
					body: JSON.stringify(
						articleEntity({
							id: "2",
							url: "https://example.com/b",
							title: "B",
							savedAt: "2026-01-15T11:00:00.000Z",
						}),
					),
				},
			},
		);
		const { saveUrl } = initSirenReadingList(budgetDeps(fetchFn));

		const result = await saveUrl({ url: "https://example.com/b", title: "B" });

		expect(result.ok).toBe(true);
		expect(calls).toEqual([
			"GET http://localhost:3000/queue",
			"POST http://localhost:3000/queue",
		]);
	});

	it("reads one page to show the list, and one more only when asked for another", async () => {
		const { fetchFn, calls } = createRoutingFetch(
			{
				"GET http://localhost:3000/queue": {
					status: 200,
					body: pagedCollection({
						self: "/queue",
						entities: [
							articleEntity({
								id: "1",
								url: "https://example.com/a",
								title: "A",
								savedAt: "2026-01-15T10:00:00.000Z",
							}),
						],
						pages: [
							{ label: "1", rel: "current", href: "/queue?page=1" },
							{ label: "2", rel: "next", href: "/queue?page=2" },
						],
					}),
				},
				"GET http://localhost:3000/queue?page=2": {
					status: 200,
					body: collectionResponse([
						articleEntity({
							id: "2",
							url: "https://example.com/b",
							title: "B",
							savedAt: "2026-01-15T09:00:00.000Z",
						}),
					]),
				},
			},
		);
		const { getItems, loadPage } = initSirenReadingList(budgetDeps(fetchFn));

		const first = await getItems();
		expect(first.items).toHaveLength(1);
		expect(calls).toEqual(["GET http://localhost:3000/queue"]);

		const second = collectionPage(await loadPage({ index: 1 }));
		expect(second.items).toHaveLength(1);
		expect(calls).toEqual([
			"GET http://localhost:3000/queue",
			"GET http://localhost:3000/queue?page=2",
		]);
	});
});
