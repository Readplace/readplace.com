import { GENERATED_CONTENT_OUTSIDE_A_REQUEST } from "@packages/domain/article";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_READLIST_SLUG, ReadlistSlugSchema } from "@packages/domain/readlist";
import { authenticatedUserIdFrom } from "@packages/domain/user";
import { MCP_TOOL_OUTCOMES, MCP_UA_CLIENTS } from "@packages/web-analytics";
import { MCP_PROTOCOL_VERSION, MCP_SERVER_INFO } from "./protocol";
import { decodeReadlistCursor, encodeReadlistCursor } from "./cursor";
import { initMcpServer } from "./mcp-server";
import type { McpArticle, McpHighlight, CreateHighlightResult, FindQuotesResult, ListHighlightsResult, CreateReadlistResult, AddToReadlistResult, McpHandshakeRecord, McpServerDeps, McpToolCallRecord } from "./mcp-ports.types";
import {
	GET_ARTICLE_SUMMARY_LEGACY_NAME,
	GET_RELATED_ARTICLES_LEGACY_NAME,
	TOOL_DEFINITIONS,
} from "./tool-definitions";
import { articleBody } from "@packages/test-fixtures";
import { initInMemoryRateLimit } from "@packages/test-fixtures/providers/rate-limit";

const userId = authenticatedUserIdFrom("00000000000000000000000000000001");
const context = { userId, oauthClientId: "dyn-registered-mcp-client", uaClient: MCP_UA_CLIENTS.other, generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST, recordSaveRefused: () => {} };

function fakeDeps(overrides?: Partial<McpServerDeps>): McpServerDeps {
	return {
		appOrigin: "https://readplace.test",
		saveLink: async () => ({
			ok: true,
			id: "0".repeat(32),
			title: "Example",
			url: "https://example.com/",
			filedInto: [{ id: DEFAULT_READLIST_SLUG, name: "All" }],
		}),
		saveLinks: async ({ urls }) => ({ ok: true, links: urls.map((url) => ({ url, repeat: false, outcome: { status: "failed" } })) }),
		listReadlists: async () => [{ id: DEFAULT_READLIST_SLUG, name: "All" }],
		createReadlist: async () => ({ status: "invalid_name" }),
		addToReadlist: async () => ({ status: "article_not_found" }),
		listReadlist: async () => ({ total: 0, page: 1, pageSize: 20, articles: [] }),
		getArticle: async () => null,
		getArticleContent: async () => ({ status: "not_found" }),
		getArticleSummary: async () => ({ status: "not_found" }),
		getRelatedArticles: async () => ({ status: "not_found" }),
		markAsRead: async () => ({ status: "not_found" }),
		markAsUnread: async () => ({ status: "not_found" }),
		findQuotes: async () => ({ status: "not_found" }),
		listHighlights: async () => ({ status: "not_found" }),
		createHighlight: async () => ({ status: "not_found" }),
		resolveToolAccess: async () => ({ state: "ok", dailyLimited: false, paidFeatures: true }),
		claimRateLimitUnits: async () => {
			throw new Error("claimRateLimitUnits must not be called for an account without a daily limit");
		},
		mcpCallRule: { limit: 269, windowSeconds: 86_400 },
		recordToolCall: () => {},
		recordHandshake: () => {},
		logError: () => {},
		...overrides,
	};
}

function mcpArticle(overrides: Partial<McpArticle> = {}): McpArticle {
	return {
		id: "0".repeat(32),
		url: "https://a.test/",
		title: "A",
		siteName: "Example",
		excerpt: "",
		wordCount: 10,
		readTime: { value: "1", label: "1 min read" },
		status: "unread",
		savedAt: "2026-01-01T00:00:00.000Z",
		readlists: [{ id: DEFAULT_READLIST_SLUG, name: "All" }],
		...overrides,
	};
}

function call(
	server: ReturnType<typeof initMcpServer>,
	id: number,
	name: string,
	args?: unknown,
) {
	return server.handle(
		{
			jsonrpc: "2.0",
			id,
			method: "tools/call",
			params: { name, ...(args !== undefined ? { arguments: args } : {}) },
		},
		context,
	);
}

describe("initMcpServer", () => {
	it("answers initialize with the protocol version, tool capability, and server info", async () => {
		const server = initMcpServer(fakeDeps());
		const response = await server.handle(
			{ jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
			context,
		);
		expect(response).toMatchObject({
			jsonrpc: "2.0",
			id: 1,
			result: {
				protocolVersion: MCP_PROTOCOL_VERSION,
				capabilities: { tools: { listChanged: false } },
				serverInfo: MCP_SERVER_INFO,
			},
		});
	});

	it("instructs that the mark tools change the readlist and only deleting stays app-only", async () => {
		const server = initMcpServer(fakeDeps());
		const response = await server.handle(
			{ jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
			context,
		);
		for (const claim of [
			"mark_as_read and mark_as_unread really change the readlist",
			"a summary you produced is not the same as the user reading it",
			"Each article's url opens its private Readplace reader view",
			"Pass readlists to save_link to file a new save into several at once. To save several links, such as the sources of an answer, call save_links once if it is listed, otherwise save_link for each. All receives every save",
			"get_article_deletion_steps changes nothing",
			"Readplace app",
			"list_highlights returns the user's highlights and notes for one article; create_highlight highlights a passage the user asks you to keep, quoted exactly from get_article_content, never one you chose yourself. Editing or deleting a highlight happens in the reader's Highlights rail in the Readplace app; get_article_deletion_steps is about whole articles. To show what backs a claim, read the saved source (ask before saving one), pick the passage and pass it to find_quotes if it is listed. If you read all of the text and no passage backs the claim, say none was found in the text Readplace saved. If a source has no text, or was too long to read in full, say it was not checked. Report allowance notices",
		]) {
			expect(response).toMatchObject({
				result: { instructions: expect.stringContaining(claim) },
			});
		}
	});

	it("answers ping with an empty result", async () => {
		const server = initMcpServer(fakeDeps());
		const response = await server.handle(
			{ jsonrpc: "2.0", id: "p", method: "ping" },
			context,
		);
		expect(response).toEqual({ jsonrpc: "2.0", id: "p", result: {} });
	});

	it("lists every tool, in order, with schemas and annotations", async () => {
		const server = initMcpServer(fakeDeps());
		const response = await server.handle(
			{ jsonrpc: "2.0", id: 2, method: "tools/list" },
			context,
		);
		expect(response).toMatchObject({
			id: 2,
			result: {
				tools: [
					{ name: "save_link", annotations: { openWorldHint: true } },
					{ name: "save_links", annotations: { openWorldHint: true } },
					{ name: "list_readlists", annotations: { readOnlyHint: true } },
					{ name: "list_readlist_articles", annotations: { readOnlyHint: true } },
					{ name: "get_article", annotations: { readOnlyHint: true } },
					{ name: "get_article_content", annotations: { readOnlyHint: true } },
					{ name: "find_quotes", annotations: { readOnlyHint: true } },
					{ name: "create_readlist", annotations: { readOnlyHint: false } },
					{ name: "add_to_readlist", annotations: { readOnlyHint: false } },
					{ name: "mark_as_read", annotations: { readOnlyHint: false } },
					{ name: "mark_as_unread", annotations: { readOnlyHint: false } },
					{ name: "get_article_deletion_steps", annotations: { readOnlyHint: true } },
					{ name: "list_highlights", annotations: { readOnlyHint: true } },
					{ name: "create_highlight", annotations: { readOnlyHint: false, destructiveHint: false } },
				],
			},
		});
	});

	it("stops listing get_article_summary and get_related_articles but still answers a call to either", async () => {
		const server = initMcpServer(
			fakeDeps({
				getArticleSummary: async () => ({ status: "ready", summary: "The gist." }),
				getRelatedArticles: async () => ({ status: "skipped" }),
			}),
		);
		const listed = await server.handle({ jsonrpc: "2.0", id: 3, method: "tools/list" }, context);
		for (const unlisted of [GET_ARTICLE_SUMMARY_LEGACY_NAME, GET_RELATED_ARTICLES_LEGACY_NAME]) {
			expect(listed).toMatchObject({
				result: {
					tools: expect.not.arrayContaining([expect.objectContaining({ name: unlisted })]),
				},
			});
		}
		expect(
			await call(server, 4, GET_ARTICLE_SUMMARY_LEGACY_NAME, { id: "x".repeat(32) }),
		).toMatchObject({ result: { content: [{ text: "The gist." }] } });
		expect(
			await call(server, 5, GET_RELATED_ARTICLES_LEGACY_NAME, { id: "x".repeat(32) }),
		).toMatchObject({
			result: { content: [{ text: "No related saves are available for that article." }] },
		});
	});

	it("answers tools/list with exactly the pinned catalogue", async () => {
		const server = initMcpServer(fakeDeps());
		const response = await server.handle({ jsonrpc: "2.0", id: 2, method: "tools/list" }, context);
		expect(`${JSON.stringify(response, null, 2)}\n`).toBe(readFileSync(join(__dirname, "tools-list.pinned.json"), "utf-8"));
	});

	it("returns no response for a notification (a message without an id)", async () => {
		const server = initMcpServer(fakeDeps());
		const response = await server.handle(
			{ jsonrpc: "2.0", method: "notifications/initialized" },
			context,
		);
		expect(response).toBeUndefined();
	});

	it("treats a message with an explicit null id as a request and echoes null", async () => {
		const server = initMcpServer(fakeDeps());
		const response = await server.handle(
			{ jsonrpc: "2.0", id: null, method: "ping" },
			context,
		);
		expect(response).toEqual({ jsonrpc: "2.0", id: null, result: {} });
	});

	it("rejects a structurally invalid message, echoing a string id", async () => {
		const server = initMcpServer(fakeDeps());
		const response = await server.handle({ jsonrpc: "2.0", id: "abc" }, context);
		expect(response).toEqual({
			jsonrpc: "2.0",
			id: "abc",
			error: { code: -32600, message: "Invalid Request" },
		});
	});

	it("rejects a structurally invalid message, echoing a numeric id", async () => {
		const server = initMcpServer(fakeDeps());
		const response = await server.handle({ jsonrpc: "2.0", id: 42 }, context);
		expect(response).toMatchObject({ id: 42, error: { code: -32600 } });
	});

	it("rejects an invalid object that carries no usable id with a null id", async () => {
		const server = initMcpServer(fakeDeps());
		const response = await server.handle({ jsonrpc: "2.0" }, context);
		expect(response).toEqual({
			jsonrpc: "2.0",
			id: null,
			error: { code: -32600, message: "Invalid Request" },
		});
	});

	it("rejects a non-object message with a null id", async () => {
		const server = initMcpServer(fakeDeps());
		expect(await server.handle(["not", "an", "object"], context)).toMatchObject({
			id: null,
			error: { code: -32600 },
		});
		expect(await server.handle("a string", context)).toMatchObject({
			id: null,
			error: { code: -32600 },
		});
	});

	it("returns method-not-found for an unknown method", async () => {
		const server = initMcpServer(fakeDeps());
		const response = await server.handle(
			{ jsonrpc: "2.0", id: 3, method: "resources/list" },
			context,
		);
		expect(response).toMatchObject({
			id: 3,
			error: { code: -32601, message: "Method not found: resources/list" },
		});
	});

	describe("tools/call save_link", () => {
		it("saves the url for the authenticated user and reports the title", async () => {
			const saveLink = jest.fn(async () => ({
				ok: true as const,
				id: "a".repeat(32),
				filedInto: [{ id: DEFAULT_READLIST_SLUG, name: "All" }],
				title: "My Article",
				url: "https://example.com/a",
			}));
			const server = initMcpServer(fakeDeps({ saveLink }));
			const response = await call(server, 4, "save_link", {
				url: "https://example.com/a",
			});
			expect(saveLink).toHaveBeenCalledWith({
				userId,
				url: "https://example.com/a",
				oauthClientId: "dyn-registered-mcp-client",
				readlists: [],
			});
			expect(response).toMatchObject({
				id: 4,
				result: {
					content: [
						{
							type: "text",
							text: expect.stringContaining(
								`Read in Readplace: https://readplace.test/queue/${"a".repeat(32)}/view?from=mcp`,
							),
						},
					],
					structuredContent: {
						id: "a".repeat(32),
						url: `https://readplace.test/queue/${"a".repeat(32)}/view?from=mcp`,
					},
				},
			});
			expect(response).not.toHaveProperty("result.structuredContent.readerUrl");
			expect(JSON.stringify(response)).not.toContain("https://example.com/a");
		});

		it("surfaces a save rejection as an error result", async () => {
			const saveLink = jest.fn(async () => ({ ok: false as const, message: "Not a saveable URL" }));
			const server = initMcpServer(fakeDeps({ saveLink }));
			const response = await call(server, 5, "save_link", { url: "chrome://x" });
			expect(response).toMatchObject({
				id: 5,
				result: { content: [{ type: "text", text: "Not a saveable URL" }], isError: true },
			});
		});

		it("returns an error result when the url argument is missing", async () => {
			const server = initMcpServer(fakeDeps());
			const response = await call(server, 6, "save_link");
			expect(response).toMatchObject({
				id: 6,
				result: { isError: true, content: [{ text: expect.stringContaining("url") }] },
			});
		});

		it("logs the cause when the save throws and answers without echoing it", async () => {
			const saveLink = jest.fn(async () => {
				throw new Error("boom");
			});
			const logError = jest.fn();
			const server = initMcpServer(fakeDeps({ saveLink, logError }));
			const response = await call(server, 7, "save_link", { url: "https://example.com/a" });
			expect(response).toMatchObject({
				id: 7,
				result: {
					isError: true,
					content: [
						{
							text: "Could not save the link — something went wrong on Readplace's side. Try again in a moment.",
						},
					],
				},
			});
			expect(logError).toHaveBeenCalledWith("MCP save_link failed", new Error("boom"));
		});

		it("still answers when the save rejects with something that is not an Error", async () => {
			const saveLink = jest.fn(async () => {
				throw "boom";
			});
			const logError = jest.fn();
			const server = initMcpServer(fakeDeps({ saveLink, logError }));
			const response = await call(server, 7, "save_link", { url: "https://example.com/a" });
			expect(response).toMatchObject({
				id: 7,
				result: {
					isError: true,
					content: [
						{
							text: "Could not save the link — something went wrong on Readplace's side. Try again in a moment.",
						},
					],
				},
			});
			expect(logError).toHaveBeenCalledWith("MCP save_link failed", undefined);
		});
	});

	describe("tools/call save_links", () => {
		type SentLinks = Extract<Awaited<ReturnType<McpServerDeps["saveLinks"]>>, { ok: true }>["links"];
		const paper = { id: "a".repeat(32), title: "A paper" };
		const essay = { id: "b".repeat(32), title: "An essay" };
		const readerUrl = (id: string) => `https://readplace.test/queue/${id}/view?from=mcp`;
		const NEW_LINKS = "New links load in the background. Most are ready to read within 2 minutes.";
		const BAD_LIST = "save_links takes `urls`, a list of 1 to 10 links. Nothing was saved. Send a longer list in parts, the last part first.";

		function answering(links: SentLinks) {
			return fakeDeps({ saveLinks: async () => ({ ok: true, links }) });
		}

		it("saves the list for the authenticated user and answers for each link in the order sent", async () => {
			const urls = ["https://source.test/paper", "https://source.test/essay", "chrome://settings", "https://source.test/third", "https://source.test/fourth", "https://source.test/paper#part-2"];
			const saveLinks = jest.fn<ReturnType<McpServerDeps["saveLinks"]>, Parameters<McpServerDeps["saveLinks"]>>(async () => ({
				ok: true,
				links: [
					{ url: urls[0], repeat: false, outcome: { status: "saved", ...paper } },
					{ url: urls[1], repeat: false, outcome: { status: "already_saved", ...essay } },
					{ url: urls[2], repeat: false, outcome: { status: "not_saved", reason: "invalid_link" } },
					{ url: urls[3], repeat: false, outcome: { status: "not_saved", reason: "daily_limit" } },
					{ url: urls[4], repeat: false, outcome: { status: "failed" } },
					{ url: urls[5], repeat: true, outcome: { status: "already_saved", ...paper } },
				],
			}));

			const response = await call(initMcpServer(fakeDeps({ saveLinks })), 4, "save_links", { urls });

			expect(saveLinks.mock.calls).toEqual([[{ userId, urls, oauthClientId: "dyn-registered-mcp-client" }]]);
			expect(response).toEqual({
				jsonrpc: "2.0",
				id: 4,
				result: {
					content: [
						{
							type: "text",
							text: [
								"Saved 3 of 6 links to your Readplace readlist. 1 of them was already there.",
								`1. Saved "A paper". Read in Readplace: ${readerUrl(paper.id)}`,
								`2. Already saved, now at the top and unread: "An essay". Read in Readplace: ${readerUrl(essay.id)}`,
								"3. Not saved: Readplace can't save this address. It saves public http and https links only.",
								"4. Not saved: you've reached today's limit for new saves.",
								"5. May not be saved: something went wrong on Readplace's side. Send this link again.",
								`6. Already saved, now at the top and unread: "A paper". Read in Readplace: ${readerUrl(paper.id)}`,
								NEW_LINKS,
							].join("\n"),
						},
					],
					structuredContent: {
						results: [
							{ position: 1, status: "saved", ...paper, url: readerUrl(paper.id) },
							{ position: 2, status: "already_saved", ...essay, url: readerUrl(essay.id) },
							{ position: 3, status: "not_saved", reason: "invalid_link" },
							{ position: 4, status: "not_saved", reason: "daily_limit" },
							{ position: 5, status: "failed" },
							{ position: 6, status: "already_saved", ...paper, url: readerUrl(paper.id) },
						],
					},
				},
			});
		});

		it("counts each link that was already there once, and says nothing about loading when no link is new", async () => {
			const response = await call(initMcpServer(answering([
				{ url: "https://source.test/paper", repeat: false, outcome: { status: "already_saved", ...paper } },
				{ url: "https://source.test/essay", repeat: false, outcome: { status: "already_saved", ...essay } },
				{ url: "https://source.test/essay", repeat: true, outcome: { status: "already_saved", ...essay } },
			])), 4, "save_links", { urls: ["https://source.test/paper", "https://source.test/essay", "https://source.test/essay"] });

			expect(response).toMatchObject({
				result: {
					content: [
						{
							text: [
								"Saved 3 of 3 links to your Readplace readlist. 2 of them were already there.",
								`1. Already saved, now at the top and unread: "A paper". Read in Readplace: ${readerUrl(paper.id)}`,
								`2. Already saved, now at the top and unread: "An essay". Read in Readplace: ${readerUrl(essay.id)}`,
								`3. Already saved, now at the top and unread: "An essay". Read in Readplace: ${readerUrl(essay.id)}`,
							].join("\n"),
						},
					],
				},
			});
		});

		it("prints the private url in place of an empty title", async () => {
			const response = await call(initMcpServer(answering([
				{ url: "https://source.test/paper", repeat: false, outcome: { status: "saved", id: paper.id, title: "" } },
			])), 4, "save_links", { urls: ["https://source.test/paper"] });

			expect(response).toMatchObject({
				result: {
					content: [
						{
							text: [
								"Saved 1 of 1 link to your Readplace readlist.",
								`1. Saved "${readerUrl(paper.id)}". Read in Readplace: ${readerUrl(paper.id)}`,
								NEW_LINKS,
							].join("\n"),
						},
					],
					structuredContent: { results: [{ position: 1, status: "saved", id: paper.id, title: "", url: readerUrl(paper.id) }] },
				},
			});
		});

		it("is an error, with each link's result, only when no link is held", async () => {
			const response = await call(initMcpServer(answering([
				{ url: "", repeat: false, outcome: { status: "not_saved", reason: "invalid_link" } },
				{ url: "https://source.test/paper", repeat: false, outcome: { status: "failed" } },
			])), 4, "save_links", { urls: ["", "https://source.test/paper"] });

			expect(response).toMatchObject({
				result: {
					isError: true,
					content: [{ text: expect.stringContaining("Saved 0 of 2 links to your Readplace readlist.\n1. Not saved:") }],
					structuredContent: { results: [{ position: 1, status: "not_saved", reason: "invalid_link" }, { position: 2, status: "failed" }] },
				},
			});
		});

		it.each([
			{ list: "no list", args: {} },
			{ list: "one address in place of a list", args: { urls: "https://source.test/paper" } },
			{ list: "an empty list", args: { urls: [] } },
			{ list: "an item that is not text", args: { urls: [1] } },
			{ list: "11 links", args: { urls: Array.from({ length: 11 }, (_, index) => `https://source.test/${index}`) } },
		])("refuses $list without saving", async ({ args }) => {
			const saveLinks = jest.fn(fakeDeps().saveLinks);

			const response = await call(initMcpServer(fakeDeps({ saveLinks })), 4, "save_links", args);

			expect(response).toEqual({ jsonrpc: "2.0", id: 4, result: { content: [{ type: "text", text: BAD_LIST }], isError: true } });
			expect(saveLinks).not.toHaveBeenCalled();
		});

		it("answers a refused account with its message", async () => {
			const server = initMcpServer(fakeDeps({ saveLinks: async () => ({ ok: false, message: "Your account is locked." }) }));

			expect(await call(server, 4, "save_links", { urls: ["https://source.test/paper"] })).toEqual({
				jsonrpc: "2.0",
				id: 4,
				result: { content: [{ type: "text", text: "Your account is locked." }], isError: true },
			});
		});

		it("logs the cause when saving the list throws and answers without echoing it", async () => {
			const logError = jest.fn();
			const server = initMcpServer(fakeDeps({
				saveLinks: async () => {
					throw new Error("boom");
				},
				logError,
			}));

			expect(await call(server, 4, "save_links", { urls: ["https://source.test/paper"] })).toEqual({
				jsonrpc: "2.0",
				id: 4,
				result: {
					content: [{ type: "text", text: "Could not save the links — something went wrong on Readplace's side. Try again in a moment." }],
					isError: true,
				},
			});
			expect(logError.mock.calls).toEqual([["MCP save_links failed", new Error("boom")]]);
		});
	});

	describe("tools/call list_readlist_articles", () => {
		it("nudges the assistant to save the first article when the combined readlist is empty", async () => {
			const server = initMcpServer(fakeDeps());
			const response = await call(server, 8, "list_readlist_articles");
			expect(response).toMatchObject({
				id: 8,
				result: { content: [{ type: "text", text: "Your Readplace readlist is empty. Ask the user for a link they want to read later and save it with save_link." }] },
			});
		});

		it("keeps the plain empty text for a named readlist that is empty", async () => {
			const workSlug = ReadlistSlugSchema.parse("work");
			const server = initMcpServer(
				fakeDeps({
					listReadlists: async () => [
						{ id: workSlug, name: "Work" },
						{ id: DEFAULT_READLIST_SLUG, name: "All" },
					],
				}),
			);
			const response = await call(server, 81, "list_readlist_articles", { readlist: workSlug });
			expect(response).toMatchObject({
				id: 81,
				result: { content: [{ type: "text", text: "Your Readplace readlist in Work is empty." }] },
			});
		});

		it("formats saved articles, exposes ids in structuredContent, and forwards the status filter", async () => {
			const listReadlist = jest.fn(async () => ({
				total: 2,
				page: 1,
				pageSize: 20,
				articles: [
					mcpArticle({ id: "a".repeat(32), url: "https://a.test/", title: "A", status: "unread" }),
					mcpArticle({ id: "b".repeat(32), url: "https://b.test/", title: "", status: "read" }),
				],
			}));
			const server = initMcpServer(fakeDeps({ listReadlist }));
			const response = await call(server, 9, "list_readlist_articles", { status: "unread" });
			expect(listReadlist).toHaveBeenCalledWith({
				userId,
				status: "unread",
				page: 1,
				sort: undefined,
				order: undefined,
				pageSize: undefined,
			});
			expect(response).toMatchObject({
				result: {
					content: [{ text: expect.stringContaining("You have 2 saved article(s)") }],
					structuredContent: {
						total: 2,
						count: 2,
						articles: [{ id: "a".repeat(32) }, { id: "b".repeat(32) }],
					},
				},
			});
			expect(response).toMatchObject({
				result: {
					content: [
						{
							text: expect.stringContaining(
								`https://readplace.test/queue/${"b".repeat(32)}/view?from=mcp`,
							),
						},
					],
				},
			});
		});

		it("uses the named readlist reader URL as the primary article link", async () => {
			const work = { id: ReadlistSlugSchema.parse("work"), name: "Work" };
			const article = mcpArticle({
				id: "c".repeat(32),
				url: "https://publisher.test/article",
				readlists: [work],
			});
			const server = initMcpServer(
				fakeDeps({ listReadlist: async () => ({ total: 1, page: 1, pageSize: 20, articles: [article] }) }),
			);
			const response = await call(server, 91, "list_readlist_articles");
			const privateUrl = `https://readplace.test/queue/${article.id}/view?from=mcp&queue=work`;
			expect(response).toMatchObject({
				result: {
					content: [{ text: expect.stringContaining(`- A [unread] ${privateUrl}`) }],
					structuredContent: {
						articles: [{ id: article.id, url: privateUrl }],
					},
				},
			});
			expect(response).not.toHaveProperty(
				"result.structuredContent.articles.0.readerUrl",
			);
			expect(JSON.stringify(response)).not.toContain(article.url);
		});

		it("flags that only the first page is shown when the total exceeds the listed articles", async () => {
			const listReadlist = jest.fn(async () => ({
				total: 5,
				page: 1,
				pageSize: 20,
				articles: [mcpArticle({ title: "A" }), mcpArticle({ title: "B" })],
			}));
			const server = initMcpServer(fakeDeps({ listReadlist }));
			const response = await call(server, 14, "list_readlist_articles");
			expect(response).toMatchObject({
				result: {
					content: [
						{ text: expect.stringContaining("You have 5 saved article(s); showing the first 2:") },
					],
				},
			});
		});

		it("emits a nextCursor when more pages remain", async () => {
			const listReadlist = jest.fn(async () => ({
				total: 5,
				page: 1,
				pageSize: 2,
				articles: [mcpArticle({ title: "A" }), mcpArticle({ title: "B" })],
			}));
			const server = initMcpServer(fakeDeps({ listReadlist }));
			const response = await call(server, 20, "list_readlist_articles", { limit: 2 });
			expect(response).toMatchObject({
				result: { structuredContent: { nextCursor: expect.any(String) } },
			});
		});

		it("continues from a cursor at the next page", async () => {
			const cursor = encodeReadlistCursor({ page: 2, pageSize: 2, scope: "combined" });
			const listReadlist = jest.fn(async () => ({
				total: 5,
				page: 2,
				pageSize: 2,
				articles: [mcpArticle({ title: "C" }), mcpArticle({ title: "D" })],
			}));
			const server = initMcpServer(fakeDeps({ listReadlist }));
			const response = await call(server, 21, "list_readlist_articles", { cursor });
			expect(listReadlist).toHaveBeenCalledWith({
				userId,
				page: 2,
				pageSize: 2,
				status: undefined,
				sort: undefined,
				order: undefined,
			});
			expect(response).toMatchObject({
				result: { content: [{ text: expect.stringContaining("Showing 2 more of your 5 saved article(s):") }] },
			});
		});

		it("reports no-more-articles for a page past the end", async () => {
			const cursor = encodeReadlistCursor({ page: 9, pageSize: 2 });
			const listReadlist = jest.fn(async () => ({
				total: 5,
				page: 9,
				pageSize: 2,
				articles: [],
			}));
			const server = initMcpServer(fakeDeps({ listReadlist }));
			const response = await call(server, 22, "list_readlist_articles", { cursor });
			expect(response).toMatchObject({
				result: { content: [{ text: "No more saved articles." }] },
			});
		});

		it("rejects an invalid cursor with a restart instruction", async () => {
			const server = initMcpServer(fakeDeps());
			const response = await call(server, 23, "list_readlist_articles", { cursor: "garbage" });
			expect(response).toMatchObject({
				id: 23,
				result: { isError: true, content: [{ text: expect.stringContaining("without a cursor") }] },
			});
		});

		it("maps sort:read to the readAt index when status is read", async () => {
			const listReadlist = jest.fn(async () => ({ total: 0, page: 1, pageSize: 20, articles: [] }));
			const server = initMcpServer(fakeDeps({ listReadlist }));
			await call(server, 24, "list_readlist_articles", { status: "read", sort: "read", order: "asc" });
			expect(listReadlist).toHaveBeenCalledWith({
				userId,
				status: "read",
				sort: "readAt",
				order: "asc",
				page: 1,
				pageSize: undefined,
			});
		});

		it("maps sort:saved to the savedAt index", async () => {
			const listReadlist = jest.fn(async () => ({ total: 0, page: 1, pageSize: 20, articles: [] }));
			const server = initMcpServer(fakeDeps({ listReadlist }));
			await call(server, 25, "list_readlist_articles", { sort: "saved" });
			expect(listReadlist).toHaveBeenCalledWith(
				expect.objectContaining({ sort: "savedAt" }),
			);
		});

		it("refuses sort:read without status:read", async () => {
			const listReadlist = jest.fn(async () => ({ total: 0, page: 1, pageSize: 20, articles: [] }));
			const server = initMcpServer(fakeDeps({ listReadlist }));
			const response = await call(server, 26, "list_readlist_articles", { sort: "read" });
			expect(response).toMatchObject({
				id: 26,
				result: { isError: true, content: [{ text: expect.stringContaining('status:"read"') }] },
			});
			expect(listReadlist).not.toHaveBeenCalled();
		});

		it("returns an error result for an invalid status", async () => {
			const server = initMcpServer(fakeDeps());
			const response = await call(server, 10, "list_readlist_articles", { status: "archived" });
			expect(response).toMatchObject({ id: 10, result: { isError: true } });
		});

		it("logs the cause when the listing throws and answers without echoing it", async () => {
			const listReadlist = jest.fn(async () => {
				throw new Error("db down");
			});
			const logError = jest.fn();
			const server = initMcpServer(fakeDeps({ listReadlist, logError }));
			const response = await call(server, 11, "list_readlist_articles");
			expect(response).toMatchObject({
				id: 11,
				result: {
					isError: true,
					content: [
						{
							text: "Could not list your readlist — something went wrong on Readplace's side. Try again in a moment.",
						},
					],
				},
			});
			expect(logError).toHaveBeenCalledWith("MCP list_readlist_articles failed", new Error("db down"));
		});
	});

	describe("tools/call get_article", () => {
		it("returns the article's metadata and structured payload", async () => {
			const article = mcpArticle({ title: "Deep Work", url: "https://a.test/dw" });
			const server = initMcpServer(fakeDeps({ getArticle: async () => article }));
			const response = await call(server, 30, "get_article", { id: article.id });
			expect(response).toMatchObject({
				result: {
					content: [{ text: expect.stringContaining("Deep Work") }],
					structuredContent: {
						found: true,
						article: {
							id: article.id,
							url: `https://readplace.test/queue/${article.id}/view?from=mcp`,
						},
					},
				},
			});
			expect(response).not.toHaveProperty(
				"result.structuredContent.article.readerUrl",
			);
			expect(JSON.stringify(response)).not.toContain(article.url);
		});

		it("renders the server's read-time label verbatim in the meta line", async () => {
			const article = mcpArticle({ siteName: "Example", wordCount: 10 });
			const server = initMcpServer(fakeDeps({ getArticle: async () => article }));
			const response = await call(server, 32, "get_article", { id: article.id });
			expect(response).toMatchObject({
				result: {
					content: [
						{ text: expect.stringContaining("Example · 1 min read · 10 words") },
					],
				},
			});
		});

		it("drops the read-time from the meta line when the crawl has not landed", async () => {
			const article = mcpArticle({ siteName: "Example", wordCount: 0, readTime: undefined });
			const server = initMcpServer(fakeDeps({ getArticle: async () => article }));
			const response = await call(server, 33, "get_article", { id: article.id });
			expect(response).toMatchObject({
				result: { content: [{ text: expect.stringContaining("Example · 0 words") }] },
			});
		});

		it("falls back to the url and shows read date and excerpt when present", async () => {
			const article = mcpArticle({
				title: "",
				url: "https://a.test/x",
				excerpt: "A short take",
				status: "read",
				readAt: "2026-03-03T00:00:00.000Z",
			});
			const server = initMcpServer(fakeDeps({ getArticle: async () => article }));
			const response = await call(server, 34, "get_article", { id: article.id });
			for (const fragment of [
				`https://readplace.test/queue/${article.id}/view?from=mcp`,
				"A short take",
				"read 2026-03-03",
			]) {
				expect(response).toMatchObject({
					result: { content: [{ text: expect.stringContaining(fragment) }] },
				});
			}
			expect(JSON.stringify(response)).not.toContain(article.url);
		});

		it("shows date-only in the text block but keeps the ISO timestamps in structuredContent", async () => {
			const article = mcpArticle({
				savedAt: "2026-01-01T12:34:56.000Z",
				status: "read",
				readAt: "2026-03-03T08:09:10.000Z",
			});
			const server = initMcpServer(fakeDeps({ getArticle: async () => article }));
			const response = await call(server, 35, "get_article", { id: article.id });
			expect(response).toMatchObject({
				result: {
					content: [
						{ text: expect.stringContaining("Saved 2026-01-01; read 2026-03-03") },
					],
					structuredContent: {
						article: {
							savedAt: "2026-01-01T12:34:56.000Z",
							readAt: "2026-03-03T08:09:10.000Z",
						},
					},
				},
			});
		});

		it("leads the dates line with the publish date when the article has one", async () => {
			const article = mcpArticle({
				savedAt: "2026-10-08T12:34:56.000Z",
				publishedOn: "2025-10-08",
				status: "read",
				readAt: "2026-10-09T08:09:10.000Z",
			});
			const server = initMcpServer(fakeDeps({ getArticle: async () => article }));
			const response = await call(server, 36, "get_article", { id: article.id });
			expect(response).toMatchObject({
				result: {
					content: [{ text: expect.stringContaining("\nPublished 2025-10-08; saved 2026-10-08; read 2026-10-09") }],
					structuredContent: { article: { publishedOn: "2025-10-08" } },
				},
			});
		});

		it("reports not found for an id that does not resolve", async () => {
			const server = initMcpServer(fakeDeps({ getArticle: async () => null }));
			const response = await call(server, 31, "get_article", { id: "x".repeat(32) });
			expect(response).toMatchObject({
				result: {
					content: [{ text: expect.stringContaining("No saved article") }],
					structuredContent: { found: false },
				},
			});
		});

		it("rejects a missing id", async () => {
			const server = initMcpServer(fakeDeps());
			const response = await call(server, 32, "get_article", {});
			expect(response).toMatchObject({
				id: 32,
				result: { isError: true, content: [{ text: expect.stringContaining("id") }] },
			});
		});

		it("logs the cause when the lookup throws and answers without echoing it", async () => {
			const logError = jest.fn();
			const server = initMcpServer(
				fakeDeps({
					logError,
					getArticle: async () => {
						throw new Error("kaboom");
					},
				}),
			);
			const response = await call(server, 33, "get_article", { id: "x".repeat(32) });
			expect(response).toMatchObject({
				result: {
					isError: true,
					content: [
						{
							text: "Could not load the article — something went wrong on Readplace's side. Try again in a moment.",
						},
					],
				},
			});
			expect(logError).toHaveBeenCalledWith("MCP get_article failed", new Error("kaboom"));
		});
	});

	describe("tools/call get_article_content", () => {
		it("returns the cleaned HTML when ready", async () => {
			const server = initMcpServer(
				fakeDeps({ getArticleContent: async () => ({ status: "ready", content: articleBody("<p>hi</p>") }) }),
			);
			const response = await call(server, 40, "get_article_content", { id: "x".repeat(32) });
			expect(response).toMatchObject({
				result: {
					content: [{ text: "<p>hi</p>" }],
					structuredContent: { status: "ready", content: "<p>hi</p>" },
				},
			});
		});

		it("points to the reader when the body's encoded response would cross the Lambda payload cap", async () => {
			const server = initMcpServer(
				fakeDeps({
					getArticleContent: async () => ({ status: "ready", content: articleBody('"\n'.repeat(500_000)) }),
				}),
			);
			const response = await call(server, 46, "get_article_content", { id: "x".repeat(32) });
			expect(response).toEqual({
				jsonrpc: "2.0",
				id: 46,
				result: {
					content: [
						{
							type: "text",
							text: "This article is too large to read through the assistant. Open it in the Readplace reader instead.",
						},
					],
					structuredContent: { status: "too_large_for_mcp" },
				},
			});
		});

		it("returns a plain-text body of the same raw size, whose encoded response fits", async () => {
			const body = "a".repeat(1_000_000);
			const server = initMcpServer(
				fakeDeps({ getArticleContent: async () => ({ status: "ready", content: articleBody(body) }) }),
			);
			const response = await call(server, 47, "get_article_content", { id: "x".repeat(32) });
			expect(response).toMatchObject({
				result: {
					content: [{ text: body }],
					structuredContent: { status: "ready", content: body },
				},
			});
		});

		it("points to the reader when a plain-text body carried twice leaves no room for the response envelope under the cap", async () => {
			const server = initMcpServer(
				fakeDeps({
					getArticleContent: async () => ({ status: "ready", content: articleBody("a".repeat(2_999_500)) }),
				}),
			);
			const response = await call(server, 48, "get_article_content", { id: "x".repeat(32) });
			expect(response).toMatchObject({
				result: { structuredContent: { status: "too_large_for_mcp" } },
			});
		});

		it.each([
			{ status: "pending", reply: "That article is still being fetched; its reader view isn't ready yet. Check again in about 2 minutes." },
			{ status: "gone", reply: "The site says this page doesn't exist, so there's no text to read. The link is still saved." },
			{ status: "unavailable", reply: "Readplace has no readable text for this page and isn't fetching it now. The link is still saved." },
		] as const)("says why a saved page has no text when it is $status", async ({ status, reply }) => {
			const server = initMcpServer(
				fakeDeps({ getArticleContent: async () => ({ status }) }),
			);
			expect(await call(server, 41, "get_article_content", { id: "x".repeat(32) })).toEqual({
				jsonrpc: "2.0",
				id: 41,
				result: { content: [{ type: "text", text: reply }], structuredContent: { status } },
			});
		});

		it("reports not found", async () => {
			const server = initMcpServer(
				fakeDeps({ getArticleContent: async () => ({ status: "not_found" }) }),
			);
			const response = await call(server, 42, "get_article_content", { id: "x".repeat(32) });
			expect(response).toMatchObject({
				result: { content: [{ text: expect.stringContaining("No saved article") }] },
			});
		});

		it("says the link is not an article rather than handing back what was captured", async () => {
			const server = initMcpServer(
				fakeDeps({ getArticleContent: async () => ({ status: "not_an_article" }) }),
			);
			const response = await call(server, 45, "get_article_content", { id: "x".repeat(32) });
			expect(response).toMatchObject({
				result: {
					content: [
						{
							text: "This link isn't an article, so there's no reader view — open the link itself.",
						},
					],
					structuredContent: { status: "not_an_article" },
				},
			});
		});

		it("rejects a missing id", async () => {
			const server = initMcpServer(fakeDeps());
			const response = await call(server, 43, "get_article_content", {});
			expect(response).toMatchObject({ result: { isError: true } });
		});

		it("logs the cause when the lookup throws and answers without echoing it", async () => {
			const logError = jest.fn();
			const server = initMcpServer(
				fakeDeps({
					logError,
					getArticleContent: async () => {
						throw new Error("read fail");
					},
				}),
			);
			const response = await call(server, 44, "get_article_content", { id: "x".repeat(32) });
			expect(response).toMatchObject({
				result: {
					isError: true,
					content: [
						{
							text: "Could not load the article content — something went wrong on Readplace's side. Try again in a moment.",
						},
					],
				},
			});
			expect(logError).toHaveBeenCalledWith(
				"MCP get_article_content failed",
				new Error("read fail"),
			);
		});
	});

	describe("tools/call find_quotes", () => {
		const articleId = "a".repeat(32);
		const readerUrl = `https://readplace.test/queue/${articleId}/view?from=mcp`;

		it("prints each quote's result in the order sent", async () => {
			const findQuotes = jest.fn(async (): Promise<FindQuotesResult> => ({
				status: "ready",
				articleId,
				readlist: DEFAULT_READLIST_SLUG,
				title: "How tides work",
				quotes: [
					{ status: "found", passage: "The moon pulls the sea.\nThe sun pulls less.", matches: 1 },
					{ status: "found", passage: "high tide", matches: 3 },
					{ status: "not_found" },
				],
			}));
			const server = initMcpServer(fakeDeps({ findQuotes }));
			const quotes = ["The moon pulls the sea. The sun pulls less.", "high tide", "The wind makes the tides."];

			expect(await call(server, 1, "find_quotes", { id: articleId, quotes })).toEqual({
				jsonrpc: "2.0",
				id: 1,
				result: {
					content: [
						{
							type: "text",
							text: [
								`Found 2 of 3 quotes in the text Readplace saved for "How tides work". Read in Readplace: ${readerUrl}`,
								"1. Found:\n> The moon pulls the sea.\n> The sun pulls less.",
								"2. Found in 3 places. The first:\n> high tide",
								"3. Not found: these exact words aren't in the saved text, which may be only part of the page.",
								"Found means the words are in the saved text. It doesn't mean they support a claim.",
							].join("\n\n"),
						},
					],
					structuredContent: {
						status: "ready",
						articleId,
						title: "How tides work",
						url: readerUrl,
						quotes: [
							{ position: 1, status: "found", passage: "The moon pulls the sea.\nThe sun pulls less.", matches: 1 },
							{ position: 2, status: "found", passage: "high tide", matches: 3 },
							{ position: 3, status: "not_found" },
						],
					},
				},
			});
			expect(findQuotes).toHaveBeenCalledWith({ userId, id: articleId, quotes });
		});

		it("names an article without a title by its private url, and drops the closing line when no quote was found", async () => {
			const url = `${readerUrl}&queue=work`;
			const server = initMcpServer(
				fakeDeps({
					findQuotes: async () => ({
						status: "ready",
						articleId,
						readlist: ReadlistSlugSchema.parse("work"),
						title: "",
						quotes: [{ status: "not_found" }],
					}),
				}),
			);

			expect(await call(server, 1, "find_quotes", { id: articleId, quotes: ["a passage"] })).toEqual({
				jsonrpc: "2.0",
				id: 1,
				result: {
					content: [
						{
							type: "text",
							text: `Found 0 of 1 quote in the text Readplace saved for "${url}". Read in Readplace: ${url}\n\n1. Not found: these exact words aren't in the saved text, which may be only part of the page.`,
						},
					],
					structuredContent: { status: "ready", articleId, title: "", url, quotes: [{ position: 1, status: "not_found" }] },
				},
			});
		});

		it.each<{ outcome: FindQuotesResult; reply: string; answer: unknown }>([
			{ outcome: { status: "not_found" }, reply: `No saved article with id ${articleId} is in your readlist.`, answer: { found: false } },
			{ outcome: { status: "not_an_article" }, reply: "This link isn't an article, so there's no reader view — open the link itself.", answer: { status: "not_an_article" } },
			{ outcome: { status: "pending" }, reply: "That article is still being fetched; its reader view isn't ready yet. Check again in about 2 minutes.", answer: { status: "pending" } },
			{ outcome: { status: "gone" }, reply: "The site says this page doesn't exist, so there's no text to read. The link is still saved.", answer: { status: "gone" } },
			{ outcome: { status: "unavailable" }, reply: "Readplace has no readable text for this page and isn't fetching it now. The link is still saved.", answer: { status: "unavailable" } },
		])("says why nothing was searched when the article is $outcome.status", async ({ outcome, reply, answer }) => {
			const server = initMcpServer(fakeDeps({ findQuotes: async () => outcome }));

			expect(await call(server, 1, "find_quotes", { id: articleId, quotes: ["a passage"] })).toEqual({
				jsonrpc: "2.0",
				id: 1,
				result: { content: [{ type: "text", text: reply }], structuredContent: answer },
			});
		});

		it("refuses arguments it cannot read before reading the article", async () => {
			const findQuotes = jest.fn(fakeDeps().findQuotes);
			const server = initMcpServer(fakeDeps({ findQuotes }));

			expect(await call(server, 1, "find_quotes", { id: articleId, quotes: Array.from({ length: 21 }, () => "a passage") })).toEqual({
				jsonrpc: "2.0",
				id: 1,
				result: {
					isError: true,
					content: [
						{
							type: "text",
							text: "find_quotes takes an `id` and `quotes`, a list of 1 to 20 passages of up to 8191 characters each. Nothing was checked.",
						},
					],
				},
			});
			expect(findQuotes).toHaveBeenCalledTimes(0);
		});

		it("logs a failed find_quotes and hides the cause", async () => {
			const logError = jest.fn();
			const server = initMcpServer(
				fakeDeps({
					findQuotes: async () => {
						throw new Error("body store unavailable");
					},
					logError,
				}),
			);

			expect(await call(server, 1, "find_quotes", { id: articleId, quotes: ["a passage"] })).toEqual({
				jsonrpc: "2.0",
				id: 1,
				result: {
					isError: true,
					content: [
						{ type: "text", text: "Could not find the quotes — something went wrong on Readplace's side. Try again in a moment." },
					],
				},
			});
			expect(logError).toHaveBeenCalledWith("MCP find_quotes failed", new Error("body store unavailable"));
		});
	});

	describe("tools/call the unlisted get_article_summary", () => {
		it("returns the summary when ready", async () => {
			const server = initMcpServer(
				fakeDeps({ getArticleSummary: async () => ({ status: "ready", summary: "The gist." }) }),
			);
			const response = await call(server, 50, GET_ARTICLE_SUMMARY_LEGACY_NAME, { id: "x".repeat(32) });
			expect(response).toMatchObject({
				result: {
					content: [{ text: "The gist." }],
					structuredContent: { status: "ready", summary: "The gist." },
				},
			});
		});

		it("reports a pending summary", async () => {
			const server = initMcpServer(
				fakeDeps({ getArticleSummary: async () => ({ status: "pending" }) }),
			);
			const response = await call(server, 51, GET_ARTICLE_SUMMARY_LEGACY_NAME, { id: "x".repeat(32) });
			expect(response).toMatchObject({
				result: { content: [{ text: expect.stringContaining("still being generated") }] },
			});
		});

		it("says the link is not an article rather than summarising a mail session", async () => {
			const server = initMcpServer(
				fakeDeps({ getArticleSummary: async () => ({ status: "not_an_article" }) }),
			);
			const response = await call(server, 55, GET_ARTICLE_SUMMARY_LEGACY_NAME, { id: "x".repeat(32) });
			expect(response).toMatchObject({
				result: {
					content: [
						{
							text: "This link isn't an article, so there's no reader view — open the link itself.",
						},
					],
					structuredContent: { status: "not_an_article" },
				},
			});
		});

		it("reports a failed summary with its reason", async () => {
			const server = initMcpServer(
				fakeDeps({ getArticleSummary: async () => ({ status: "failed", reason: "model error" }) }),
			);
			const response = await call(server, 52, GET_ARTICLE_SUMMARY_LEGACY_NAME, { id: "x".repeat(32) });
			expect(response).toMatchObject({
				result: { content: [{ text: expect.stringContaining("model error") }] },
			});
		});

		it("reports a skipped summary", async () => {
			const server = initMcpServer(
				fakeDeps({ getArticleSummary: async () => ({ status: "skipped" }) }),
			);
			const response = await call(server, 53, GET_ARTICLE_SUMMARY_LEGACY_NAME, { id: "x".repeat(32) });
			expect(response).toMatchObject({
				result: { content: [{ text: expect.stringContaining("No summary was generated") }] },
			});
		});

		it("reports not found", async () => {
			const server = initMcpServer(
				fakeDeps({ getArticleSummary: async () => ({ status: "not_found" }) }),
			);
			const response = await call(server, 54, GET_ARTICLE_SUMMARY_LEGACY_NAME, { id: "x".repeat(32) });
			expect(response).toMatchObject({
				result: { content: [{ text: expect.stringContaining("No saved article") }] },
			});
		});

		it("rejects a missing id", async () => {
			const server = initMcpServer(fakeDeps());
			const response = await call(server, 55, GET_ARTICLE_SUMMARY_LEGACY_NAME, {});
			expect(response).toMatchObject({ result: { isError: true } });
		});

		it("logs the cause when the lookup throws and answers without echoing it", async () => {
			const logError = jest.fn();
			const server = initMcpServer(
				fakeDeps({
					logError,
					getArticleSummary: async () => {
						throw new Error("summary fail");
					},
				}),
			);
			const response = await call(server, 56, GET_ARTICLE_SUMMARY_LEGACY_NAME, { id: "x".repeat(32) });
			expect(response).toMatchObject({
				result: {
					isError: true,
					content: [
						{
							text: "Could not load the article summary — something went wrong on Readplace's side. Try again in a moment.",
						},
					],
				},
			});
			expect(logError).toHaveBeenCalledWith(
				"MCP get_article_summary failed",
				new Error("summary fail"),
			);
		});
	});

	describe("tools/call the unlisted get_related_articles", () => {
		it("lists each relation with the reason it was picked and how far the reader got", async () => {
			const server = initMcpServer(
				fakeDeps({
					getRelatedArticles: async () => ({
						status: "ready",
						articles: [
							{
								id: "y".repeat(32),
								title: "Earlier read",
								siteName: "Example",
								reason: "Same argument",
								status: "read",
								savedAt: "2026-06-01T00:00:00.000Z",
								readAt: "2026-07-01T00:00:00.000Z",
							},
							{
								id: "z".repeat(32),
								title: "Still to read",
								siteName: "Example",
								reason: "Follow-up",
								status: "unread",
								savedAt: "2026-05-01T00:00:00.000Z",
							},
						],
					}),
				}),
			);
			const response = await call(server, 57, GET_RELATED_ARTICLES_LEGACY_NAME, { id: "x".repeat(32) });
			expect(response).toMatchObject({
				result: {
					content: [
						{
							text: `Earlier read (Example) [read]: https://readplace.test/queue/${"y".repeat(32)}/view?from=mcp\nReason: Same argument\nStill to read (Example) [unread]: https://readplace.test/queue/${"z".repeat(32)}/view?from=mcp\nReason: Follow-up`,
						},
					],
					structuredContent: {
						status: "ready",
						articles: [
							{
								id: "y".repeat(32),
								url: `https://readplace.test/queue/${"y".repeat(32)}/view?from=mcp`,
							},
							{
								id: "z".repeat(32),
								url: `https://readplace.test/queue/${"z".repeat(32)}/view?from=mcp`,
							},
						],
					},
				},
			});
			expect(response).not.toHaveProperty(
				"result.structuredContent.articles.0.readerUrl",
			);
		});

		it("says so plainly when nothing in the readlist relates", async () => {
			const server = initMcpServer(
				fakeDeps({ getRelatedArticles: async () => ({ status: "ready", articles: [] }) }),
			);
			const response = await call(server, 58, GET_RELATED_ARTICLES_LEGACY_NAME, { id: "x".repeat(32) });
			expect(response).toMatchObject({
				result: { content: [{ text: expect.stringContaining("No saves in the readlist") }] },
			});
		});

		it("says so plainly when no related saves have been worked out", async () => {
			const server = initMcpServer(
				fakeDeps({ getRelatedArticles: async () => ({ status: "pending" }) }),
			);
			const response = await call(server, 59, GET_RELATED_ARTICLES_LEGACY_NAME, { id: "x".repeat(32) });
			expect(response).toMatchObject({
				result: { content: [{ text: expect.stringContaining("No related saves have been worked out") }] },
			});
		});

		it("reports a skipped computation", async () => {
			const server = initMcpServer(
				fakeDeps({ getRelatedArticles: async () => ({ status: "skipped" }) }),
			);
			const response = await call(server, 66, GET_RELATED_ARTICLES_LEGACY_NAME, { id: "x".repeat(32) });
			expect(response).toMatchObject({
				result: { content: [{ text: "No related saves are available for that article." }] },
			});
		});

		it("reports not found", async () => {
			const server = initMcpServer(
				fakeDeps({ getRelatedArticles: async () => ({ status: "not_found" }) }),
			);
			const response = await call(server, 67, GET_RELATED_ARTICLES_LEGACY_NAME, { id: "x".repeat(32) });
			expect(response).toMatchObject({
				result: { content: [{ text: expect.stringContaining("No saved article") }] },
			});
		});

		it("rejects a missing id", async () => {
			const server = initMcpServer(fakeDeps());
			const response = await call(server, 68, GET_RELATED_ARTICLES_LEGACY_NAME, {});
			expect(response).toMatchObject({ result: { isError: true } });
		});

		it("logs the cause when the lookup throws and answers without echoing it", async () => {
			const logError = jest.fn();
			const server = initMcpServer(
				fakeDeps({
					logError,
					getRelatedArticles: async () => {
						throw new Error("related fail");
					},
				}),
			);
			const response = await call(server, 69, GET_RELATED_ARTICLES_LEGACY_NAME, { id: "x".repeat(32) });
			expect(response).toMatchObject({
				result: {
					isError: true,
					content: [
						{
							text: "Could not load the related articles — something went wrong on Readplace's side. Try again in a moment.",
						},
					],
				},
			});
			expect(logError).toHaveBeenCalledWith(
				"MCP get_related_articles failed",
				new Error("related fail"),
			);
		});
	});

	describe("tools/call reading-status write tools", () => {
		const id = "x".repeat(32);

		it("marks the article read and reports the state the store now holds", async () => {
			const article = mcpArticle({
				title: "Deep Work",
				status: "read",
				readAt: "2026-03-03T00:00:00.000Z",
			});
			const markAsRead = jest.fn(async () => ({
				status: "ok" as const,
				article,
			}));
			const server = initMcpServer(fakeDeps({ markAsRead }));
			const response = await call(server, 80, "mark_as_read", { id });

			expect(markAsRead).toHaveBeenCalledWith({ userId, id });
			expect(response).toMatchObject({
				id: 80,
				result: {
					content: [{ text: expect.stringContaining("Marked read") }],
					structuredContent: {
						found: true,
						marked: true,
						article: { status: "read", readAt: "2026-03-03T00:00:00.000Z" },
					},
				},
			});
			expect(response).toMatchObject({
				result: { content: [{ text: expect.stringContaining("[read]") }] },
			});
			expect(response).toMatchObject({
				result: {
					content: [
						{
							text: expect.stringContaining(
								`https://readplace.test/queue/${article.id}/view?from=mcp`,
							),
						},
					],
					structuredContent: {
						article: {
							url: `https://readplace.test/queue/${article.id}/view?from=mcp`,
						},
					},
				},
			});
			expect(response).not.toHaveProperty(
				"result.structuredContent.article.readerUrl",
			);
			expect(JSON.stringify(response)).not.toContain(article.url);
		});

		it("marks the article unread with the read date gone", async () => {
			const markAsUnread = jest.fn(async () => ({
				status: "ok" as const,
				article: mcpArticle({ status: "unread" }),
			}));
			const server = initMcpServer(fakeDeps({ markAsUnread }));
			const response = await call(server, 81, "mark_as_unread", { id });

			expect(markAsUnread).toHaveBeenCalledWith({ userId, id });
			expect(response).toMatchObject({
				id: 81,
				result: {
					content: [{ text: expect.stringContaining("Marked unread") }],
					structuredContent: {
						found: true,
						marked: true,
						article: { status: "unread" },
					},
				},
			});
			expect(response).not.toMatchObject({
				result: { structuredContent: { article: { readAt: expect.anything() } } },
			});
		});

		it("reports not found for an id the caller does not own, without erroring", async () => {
			const server = initMcpServer(fakeDeps());
			const response = await call(server, 82, "mark_as_read", { id });
			expect(response).toMatchObject({
				id: 82,
				result: {
					content: [{ text: expect.stringContaining("No saved article") }],
					structuredContent: { found: false },
				},
			});
			expect(response).not.toMatchObject({ result: { isError: true } });
		});

		it("rejects a missing id, naming the tool that needs it", async () => {
			const markAsRead = jest.fn(async () => ({ status: "not_found" as const }));
			const markAsUnread = jest.fn(async () => ({ status: "not_found" as const }));
			const server = initMcpServer(fakeDeps({ markAsRead, markAsUnread }));
			expect(await call(server, 83, "mark_as_read", {})).toMatchObject({
				id: 83,
				result: {
					isError: true,
					content: [{ text: expect.stringContaining("mark_as_read requires an `id`") }],
				},
			});
			expect(await call(server, 84, "mark_as_unread", {})).toMatchObject({
				id: 84,
				result: {
					isError: true,
					content: [
						{ text: expect.stringContaining("mark_as_unread requires an `id`") },
					],
				},
			});
			expect(markAsRead).not.toHaveBeenCalled();
			expect(markAsUnread).not.toHaveBeenCalled();
		});

		it("logs the cause when the status write throws and answers without echoing it", async () => {
			const logError = jest.fn();
			const server = initMcpServer(
				fakeDeps({
					logError,
					markAsRead: async () => {
						throw new Error("status write failed");
					},
				}),
			);
			const response = await call(server, 85, "mark_as_read", { id });
			expect(response).toMatchObject({
				id: 85,
				result: {
					isError: true,
					content: [
						{
							text: "Could not change the article's status — something went wrong on Readplace's side. Try again in a moment.",
						},
					],
				},
			});
			expect(logError).toHaveBeenCalledWith(
				"MCP mark_as_read failed",
				new Error("status write failed"),
			);
		});
	});

	describe("tools/call the app-only write tool", () => {
		it.each(["get_article_deletion_steps", "delete_article"])(
			"redirects %s to the app without deleting",
			async (name) => {
				const server = initMcpServer(fakeDeps());
				const response = await call(server, 61, name);
				expect(response).toMatchObject({
					id: 61,
					result: {
						content: [{ text: expect.stringContaining("Readplace app") }],
						structuredContent: { action: "get_article_deletion_steps", performed: false },
					},
				});
			},
		);

		it("points the deletion steps at the readlist on the app's own origin", async () => {
			const server = initMcpServer(fakeDeps());
			const response = await call(server, 62, "get_article_deletion_steps");
			expect(response).toMatchObject({
				id: 62,
				result: {
					content: [{ text: expect.stringContaining("Open your readlist at https://readplace.test/queue to delete an article.") }],
					structuredContent: { completeInApp: "https://readplace.test/queue" },
				},
			});
		});
	});

	describe("subscription gating", () => {
		const free: McpServerDeps["resolveToolAccess"] = async () => ({
			state: "ok",
			dailyLimited: true,
			paidFeatures: false,
		});
		const unlimited = initInMemoryRateLimit({ now: () => new Date("2026-06-16T00:00:00.000Z") }).claimRateLimitUnits;

		it("runs save_link for a free account under its daily limits", async () => {
			const saveLink = jest.fn(async () => ({
				ok: true as const,
				id: "x".repeat(32),
				filedInto: [{ id: DEFAULT_READLIST_SLUG, name: "All" }],
				title: "x",
				url: "https://e.test/",
			}));
			const server = initMcpServer(
				fakeDeps({ saveLink, resolveToolAccess: free, claimRateLimitUnits: unlimited }),
			);
			const response = await call(server, 70, "save_link", { url: "https://e.test/" });
			expect(response).toMatchObject({ id: 70, result: { structuredContent: { id: "x".repeat(32) } } });
			expect(saveLink).toHaveBeenCalledTimes(1);
		});

		it("runs create_highlight for a free account, since highlights are core", async () => {
			const createHighlight = jest.fn(fakeDeps().createHighlight);
			const server = initMcpServer(
				fakeDeps({ createHighlight, resolveToolAccess: free, claimRateLimitUnits: unlimited }),
			);
			await call(server, 69, "create_highlight", { id: "x".repeat(32), quote: "a passage" });
			expect(createHighlight).toHaveBeenCalledTimes(1);
		});

		it("leaves the read tools, the status writes, and the deletion steps open for a free account", async () => {
			const listReadlist = jest.fn(async () => ({
				total: 1,
				page: 1,
				pageSize: 20,
				articles: [mcpArticle({ title: "Still readable" })],
			}));
			const marked = {
				status: "ok" as const,
				article: mcpArticle({ status: "read", readAt: "2026-03-03T00:00:00.000Z" }),
			};
			const markAsRead = jest.fn(async () => marked);
			const markAsUnread = jest.fn(async () => marked);
			const server = initMcpServer(
				fakeDeps({ resolveToolAccess: free, claimRateLimitUnits: unlimited, listReadlist, markAsRead, markAsUnread }),
			);
			for (const tool of [
				"list_readlists",
				"list_readlist_articles",
				"get_article",
				"get_article_content",
				GET_ARTICLE_SUMMARY_LEGACY_NAME,
				"mark_as_read",
				"mark_as_unread",
				"get_article_deletion_steps",
				"delete_article",
				"list_highlights",
			]) {
				const response = await call(server, 71, tool, { id: "x".repeat(32) });
				expect(response).not.toMatchObject({ result: { isError: true } });
			}
			expect(await call(server, 71, "find_quotes", { id: "x".repeat(32), quotes: ["a passage"] })).toMatchObject({ result: { structuredContent: { found: false } } });
			expect(listReadlist).toHaveBeenCalled();
			expect(markAsRead).toHaveBeenCalledTimes(1);
			expect(markAsUnread).toHaveBeenCalledTimes(1);
		});

		it("refuses the related articles to a free account without loading them, saying they are paid-only, and records the paywalled outcome", async () => {
			const getRelatedArticles = jest.fn(fakeDeps().getRelatedArticles);
			const recordToolCall = jest.fn();
			const server = initMcpServer(
				fakeDeps({ getRelatedArticles, recordToolCall, resolveToolAccess: free, claimRateLimitUnits: unlimited }),
			);
			const response = await call(server, 78, GET_RELATED_ARTICLES_LEGACY_NAME, { id: "x".repeat(32) });
			expect(response).toMatchObject({
				id: 78,
				result: {
					isError: true,
					content: [{ type: "text", text: "Related articles are only on Readplace's paid plans, and this account is on the free plan. Upgrading to a paid plan in Readplace turns them on." }],
				},
			});
			expect(getRelatedArticles).not.toHaveBeenCalled();
			expect(recordToolCall).toHaveBeenCalledWith(expect.objectContaining({ tool: GET_RELATED_ARTICLES_LEGACY_NAME, outcome: "paywalled" }));
		});

		it("does not spend a free account's daily tool calls on a refused related-articles call", async () => {
			const claimRateLimitUnits = jest.fn(unlimited);
			const server = initMcpServer(fakeDeps({ resolveToolAccess: free, claimRateLimitUnits }));
			await call(server, 79, GET_RELATED_ARTICLES_LEGACY_NAME, { id: "x".repeat(32) });
			expect(claimRateLimitUnits).not.toHaveBeenCalled();
		});

		it("serves the related articles to an account with the paid features", async () => {
			const getRelatedArticles = jest.fn(fakeDeps().getRelatedArticles);
			const server = initMcpServer(fakeDeps({ getRelatedArticles }));
			const response = await call(server, 80, GET_RELATED_ARTICLES_LEGACY_NAME, { id: "x".repeat(32) });
			expect(response).not.toMatchObject({ result: { isError: true } });
			expect(getRelatedArticles).toHaveBeenCalledTimes(1);
		});

		it("refuses the related articles without loading them when the subscription check throws", async () => {
			const getRelatedArticles = jest.fn(fakeDeps().getRelatedArticles);
			const recordToolCall = jest.fn();
			const server = initMcpServer(
				fakeDeps({
					getRelatedArticles,
					recordToolCall,
					resolveToolAccess: async () => {
						throw new Error("subscription store unavailable");
					},
				}),
			);
			const response = await call(server, 81, GET_RELATED_ARTICLES_LEGACY_NAME, { id: "x".repeat(32) });
			expect(response).toMatchObject({
				id: 81,
				result: {
					isError: true,
					content: [{ type: "text", text: "Related articles weren't loaded because the subscription check didn't go through. Try again in a moment." }],
				},
			});
			expect(getRelatedArticles).not.toHaveBeenCalled();
			expect(recordToolCall).toHaveBeenCalledWith(expect.objectContaining({ tool: GET_RELATED_ARTICLES_LEGACY_NAME, outcome: "access_check_failed" }));
		});

		const ACCESS_CHECK_FAILED_MESSAGE =
			"This link wasn't saved because the subscription check didn't go through. Try again in a moment.";

		it("refuses save_link without running the save when the subscription check throws", async () => {
			const saveLink = jest.fn(async () => ({
				ok: true as const,
				id: "x".repeat(32),
				filedInto: [{ id: DEFAULT_READLIST_SLUG, name: "All" }],
				title: "Saved",
				url: "https://e.test/a",
			}));
			const server = initMcpServer(
				fakeDeps({
					saveLink,
					resolveToolAccess: async () => {
						throw new Error("subscription store unavailable");
					},
				}),
			);
			const response = await call(server, 72, "save_link", { url: "https://e.test/a" });
			expect(response).toMatchObject({
				id: 72,
				result: {
					isError: true,
					content: [{ type: "text", text: ACCESS_CHECK_FAILED_MESSAGE }],
				},
			});
			expect(saveLink).not.toHaveBeenCalled();
		});

		it("refuses save_links without running the save when the subscription check throws", async () => {
			const saveLinks = jest.fn(fakeDeps().saveLinks);
			const server = initMcpServer(
				fakeDeps({
					saveLinks,
					resolveToolAccess: async () => {
						throw new Error("subscription store unavailable");
					},
				}),
			);
			expect(await call(server, 72, "save_links", { urls: ["https://e.test/a"] })).toMatchObject({
				result: {
					isError: true,
					content: [{ type: "text", text: "This list of links wasn't saved because the subscription check didn't go through. Try again in a moment." }],
				},
			});
			expect(saveLinks).not.toHaveBeenCalled();
		});

		it("logs the subscription-check failure so a fail-closed save is observable in prod", async () => {
			const storeError = new Error("subscription store unavailable");
			const logError = jest.fn();
			const server = initMcpServer(
				fakeDeps({
					resolveToolAccess: async () => {
						throw storeError;
					},
					logError,
				}),
			);
			await call(server, 73, "save_link", { url: "https://e.test/a" });
			expect(logError).toHaveBeenCalledWith(
				"MCP subscription access check failed",
				storeError,
			);
		});

		it("logs the subscription-check failure without a second argument when it rejects with something that is not an Error", async () => {
			const logError = jest.fn();
			const server = initMcpServer(
				fakeDeps({
					resolveToolAccess: async () => {
						throw "subscription store unavailable";
					},
					logError,
				}),
			);
			await call(server, 75, "save_link", { url: "https://e.test/a" });
			expect(logError).toHaveBeenCalledWith(
				"MCP subscription access check failed",
				undefined,
			);
		});

		it("leaves the read tools open when the subscription check throws", async () => {
			const listReadlist = jest.fn(async () => ({
				total: 1,
				page: 1,
				pageSize: 20,
				articles: [mcpArticle({ title: "Still readable" })],
			}));
			const server = initMcpServer(
				fakeDeps({
					listReadlist,
					resolveToolAccess: async () => {
						throw new Error("subscription store unavailable");
					},
				}),
			);
			const response = await call(server, 74, "list_readlist_articles", {});
			expect(response).toMatchObject({
				id: 74,
				result: { structuredContent: { total: 1 } },
			});
			expect(listReadlist).toHaveBeenCalled();
			expect(await call(server, 77, "list_highlights", { id: "x".repeat(32) })).not.toMatchObject({ result: { isError: true } });
			expect(await call(server, 78, "find_quotes", { id: "x".repeat(32), quotes: ["a passage"] })).toMatchObject({ result: { structuredContent: { found: false } } });
		});

		it("lists every tool to a caller on the free plan", async () => {
			const server = initMcpServer(fakeDeps({ resolveToolAccess: free }));
			const response = await server.handle({ jsonrpc: "2.0", id: 76, method: "tools/list" }, context);
			expect(response).toMatchObject({
				id: 76,
				result: { tools: TOOL_DEFINITIONS.map(({ name }) => ({ name })) },
			});
		});

		it("lists every tool without running the subscription check, even when that check throws", async () => {
			const resolveToolAccess = jest.fn(async () => {
				throw new Error("subscription store unavailable");
			});
			const server = initMcpServer(fakeDeps({ resolveToolAccess }));
			const response = await server.handle({ jsonrpc: "2.0", id: 77, method: "tools/list" }, context);
			expect(response).toMatchObject({
				id: 77,
				result: { tools: TOOL_DEFINITIONS.map(({ name }) => ({ name })) },
			});
			expect(resolveToolAccess).toHaveBeenCalledTimes(0);
		});

		it("answers an unknown tool with the unknown-tool error for a free account", async () => {
			const server = initMcpServer(fakeDeps({ resolveToolAccess: free }));
			const response = await call(server, 78, "delete_everything");
			expect(response).toEqual({
				jsonrpc: "2.0",
				id: 78,
				error: { code: -32602, message: "Unknown tool: delete_everything" },
			});
		});
	});

	describe("daily tool-call limit", () => {
		const DAILY_LIMIT_MESSAGE = "You've reached today's limit of tool calls. Try again tomorrow.";

		function meteredServer(overrides: Partial<McpServerDeps> = {}) {
			const limiter = initInMemoryRateLimit({ now: () => new Date("2026-08-04T00:00:00.000Z") });
			const claimRateLimitUnits = jest.fn(limiter.claimRateLimitUnits);
			const recordToolCall = jest.fn<void, [McpToolCallRecord]>();
			const server = initMcpServer(
				fakeDeps({
					resolveToolAccess: async () => ({ state: "ok", dailyLimited: true, paidFeatures: false }),
					claimRateLimitUnits,
					mcpCallRule: { limit: 2, windowSeconds: 86_400 },
					recordToolCall,
					...overrides,
				}),
			);
			return { server, claimRateLimitUnits, recordToolCall };
		}

		it("refuses the call after today's tool calls are spent and records the daily-limit outcome", async () => {
			const listReadlist = jest.fn(fakeDeps().listReadlist);
			const { server, claimRateLimitUnits, recordToolCall } = meteredServer({ listReadlist });

			await call(server, 1, "list_readlist_articles", {});
			await call(server, 2, "list_readlist_articles", {});
			const refused = await call(server, 3, "list_readlist_articles", {});

			expect(refused).toMatchObject({
				id: 3,
				result: { isError: true, content: [{ type: "text", text: DAILY_LIMIT_MESSAGE }, { text: expect.stringContaining("Plan limits:") }] },
			});
			expect(listReadlist).toHaveBeenCalledTimes(2);
			expect(claimRateLimitUnits.mock.calls.map(([params]) => [params.bucket, params.key])).toEqual([
				["mcp-call", userId],
				["mcp-call", userId],
				["mcp-call", userId],
			]);
			expect(recordToolCall.mock.calls.map(([record]) => record.outcome)).toEqual([
				MCP_TOOL_OUTCOMES.ok,
				MCP_TOOL_OUTCOMES.ok,
				MCP_TOOL_OUTCOMES.dailyLimit,
			]);
		});

		it("returns the saved article when both allowances reach zero", async () => {
			const { server } = meteredServer({
				mcpCallRule: { limit: 1, windowSeconds: 86_400 },
				saveLink: async () => ({
					ok: true,
					id: "0".repeat(32),
					title: "Example",
					filedInto: [{ id: DEFAULT_READLIST_SLUG, name: "All" }],
					notice: { remaining: 0, resetsAt: "2026-08-05T00:00:00.000Z" },
				}),
			});
			expect(await call(server, 1, "save_link", { url: "https://example.com" })).toMatchObject({
				result: { structuredContent: { id: "0".repeat(32), allowances: { saves: { remaining: 0 }, calls: { remaining: 0 } },
					links: [{ title: "Plan limits", href: expect.stringContaining("https://readplace.test/free-read-it-later-app") }] } },
			});
		});

		it("keeps every link's result when both allowances reach zero", async () => {
			const { server } = meteredServer({
				mcpCallRule: { limit: 1, windowSeconds: 86_400 },
				saveLinks: async ({ urls: [first, second] }) => ({
					ok: true,
					links: [
						{ url: first, repeat: false, outcome: { status: "saved", id: "0".repeat(32), title: "Example" } },
						{ url: second, repeat: false, outcome: { status: "not_saved", reason: "daily_limit" } },
					],
					notice: { remaining: 0, resetsAt: "2026-08-05T00:00:00.000Z" },
				}),
			});
			expect(await call(server, 1, "save_links", { urls: ["https://example.com/a", "https://example.com/b"] })).toMatchObject({
				result: { structuredContent: {
					results: [{ position: 1, status: "saved", id: "0".repeat(32) }, { position: 2, status: "not_saved", reason: "daily_limit" }],
					allowances: { saves: { remaining: 0 }, calls: { remaining: 0 } },
					links: [{ title: "Plan limits", href: expect.stringContaining("https://readplace.test/free-read-it-later-app") }],
				} },
			});
		});

		it("retains the notice when adding it pushes the article over the byte cap", async () => {
			const { server } = meteredServer({
				mcpCallRule: { limit: 1, windowSeconds: 86_400 },
				getArticleContent: async () => ({ status: "ready", content: articleBody("a".repeat(2_998_900)) }),
			});
			expect(await call(server, 1, "get_article_content", { id: "x".repeat(32) })).toMatchObject({
				result: { structuredContent: { status: "too_large_for_mcp", allowances: { calls: { remaining: 0 } } } },
			});
		});

		it("warns on calls 202 through 269 without changing the tool payload", async () => {
			const { server } = meteredServer({ mcpCallRule: { limit: 269, windowSeconds: 86_400 } });
			for (let i = 1; i <= 200; i++) await call(server, i, "list_readlists");
			expect(await call(server, 201, "list_readlists")).toMatchObject({ result: { content: [expect.anything()] } });
			expect(await call(server, 202, "list_readlists")).toMatchObject({
				result: { content: [expect.anything(), { text: expect.stringContaining("67") }],
					structuredContent: { allowances: { calls: { remaining: 67 } } } },
			});
		});

		it("counts the 270th call against the 269-call rule", async () => {
			const { server } = meteredServer({ mcpCallRule: { limit: 269, windowSeconds: 86_400 } });

			for (let n = 1; n <= 269; n++) {
				expect(await call(server, n, "list_readlists")).not.toMatchObject({ result: { isError: true } });
			}

			expect(await call(server, 270, "list_readlists")).toMatchObject({
				result: { isError: true, content: [{ text: DAILY_LIMIT_MESSAGE }, { text: expect.stringContaining("Plan limits:") }] },
			});
		});

		it("never counts initialize, ping or tools/list", async () => {
			const { server, claimRateLimitUnits } = meteredServer();

			await server.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: MCP_PROTOCOL_VERSION, clientInfo: { name: "c", version: "1" } } }, context);
			await server.handle({ jsonrpc: "2.0", id: 2, method: "ping" }, context);
			const listed = await server.handle({ jsonrpc: "2.0", id: 3, method: "tools/list" }, context);

			expect(listed).toMatchObject({ result: { tools: TOOL_DEFINITIONS.map(({ name }) => ({ name })) } });
			expect(claimRateLimitUnits).toHaveBeenCalledTimes(0);
		});

		it("never counts an unknown tool", async () => {
			const { server, claimRateLimitUnits } = meteredServer();

			const response = await call(server, 1, "delete_everything");

			expect(response).toEqual({
				jsonrpc: "2.0",
				id: 1,
				error: { code: -32602, message: "Unknown tool: delete_everything" },
			});
			expect(claimRateLimitUnits).toHaveBeenCalledTimes(0);
		});

		it("never counts a full-access account", async () => {
			const claimRateLimitUnits = jest.fn(fakeDeps().claimRateLimitUnits);
			const server = initMcpServer(fakeDeps({ claimRateLimitUnits, mcpCallRule: { limit: 0, windowSeconds: 86_400 } }));

			const response = await call(server, 1, "list_readlists");

			expect(response).toMatchObject({ result: { structuredContent: expect.anything() } });
			expect(claimRateLimitUnits).toHaveBeenCalledTimes(0);
		});
	});

	describe("subscription state never reaches a successful result", () => {
		it("returns a successful save_link as exactly the tool's own text — no upsell block, because the ChatGPT guidelines forbid promoting an upgrade from a tool response", async () => {
			const server = initMcpServer(
				fakeDeps({
					saveLink: async () => ({
						ok: true,
						id: "a".repeat(32),
						filedInto: [{ id: DEFAULT_READLIST_SLUG, name: "All" }],
						title: "My Article",
						url: "https://e.test/a",
					}),
				}),
			);
			const response = await call(server, 71, "save_link", { url: "https://e.test/a" });
			const result = (response as { result: { content: unknown[] } }).result;
			expect(result.content).toHaveLength(1);
			expect(result.content[0]).toMatchObject({
				type: "text",
				text: expect.stringContaining("My Article"),
			});
		});

		it("returns a successful list_readlist_articles as one text block plus its structuredContent", async () => {
			const server = initMcpServer(fakeDeps());
			const response = await call(server, 72, "list_readlist_articles");
			expect(response).toMatchObject({
				result: {
					content: [{ type: "text", text: "Your Readplace readlist is empty. Ask the user for a link they want to read later and save it with save_link." }],
					structuredContent: { total: 0, count: 0, articles: [] },
				},
			});
			const result = (response as { result: { content: unknown[] } }).result;
			expect(result.content).toHaveLength(1);
		});

		it("explains the entitlement only on the call it actually blocked — the one placement both directories permit", async () => {
			const server = initMcpServer(
				fakeDeps({
					resolveToolAccess: async () => ({ state: "unverified" }),
				}),
			);
			const response = await call(server, 73, "save_link", { url: "https://e.test/a" });
			expect(response).toMatchObject({
				id: 73,
				result: { isError: true, content: [{ type: "text", text: "This link wasn't saved because the subscription check didn't go through. Try again in a moment." }] },
			});
		});
	});

	it("rejects tools/call with malformed params", async () => {
		const server = initMcpServer(fakeDeps());
		const response = await server.handle(
			{ jsonrpc: "2.0", id: 12, method: "tools/call", params: { wrong: true } },
			context,
		);
		expect(response).toMatchObject({ id: 12, error: { code: -32602 } });
	});

	it("rejects tools/call for an unknown tool", async () => {
		const server = initMcpServer(fakeDeps());
		const response = await call(server, 13, "delete_everything");
		expect(response).toMatchObject({
			id: 13,
			error: { code: -32602, message: "Unknown tool: delete_everything" },
		});
	});

	describe("recordToolCall", () => {
		function recording(overrides?: Partial<McpServerDeps>) {
			const records: McpToolCallRecord[] = [];
			const server = initMcpServer(
				fakeDeps({ recordToolCall: (record) => { records.push(record); }, ...overrides }),
			);
			return { server, records };
		}

		it("records a successful call with the calling client and user", async () => {
			const { server, records } = recording();
			await call(server, 1, "list_readlist_articles");
			expect(records).toEqual([
				{
					tool: "list_readlist_articles",
					outcome: "ok",
					userId,
					oauthClientId: "dyn-registered-mcp-client",
				},
			]);
		});

		it("records the submitted url of a save_link so the recorder can derive its host", async () => {
			const { server, records } = recording();
			await call(server, 1, "save_link", { url: "https://example.com/a" });
			expect(records[0]).toMatchObject({
				tool: "save_link",
				outcome: "ok",
				submittedUrl: "https://example.com/a",
			});
		});

		it("records one entry per distinct link of a save_links call", async () => {
			const { server, records } = recording({
				saveLinks: async ({ urls: [first, again, second] }) => ({
					ok: true,
					links: [
						{ url: first, repeat: false, outcome: { status: "saved", id: "0".repeat(32), title: "Example" } },
						{ url: again, repeat: true, outcome: { status: "already_saved", id: "0".repeat(32), title: "Example" } },
						{ url: second, repeat: false, outcome: { status: "failed" } },
					],
				}),
			});
			await call(server, 1, "save_links", { urls: ["https://source.test/a", "https://source.test/a#part-2", "https://source.test/b"] });
			expect(records).toEqual([
				{
					tool: "save_links",
					outcome: "ok",
					userId,
					oauthClientId: "dyn-registered-mcp-client",
					linkSaves: [
						{ url: "https://source.test/a", saved: true },
						{ url: "https://source.test/b", saved: false },
					],
				},
			]);
		});

		it("records the sort order a list_readlist_articles call asked for, so a client requesting oldest-first is countable", async () => {
			const { server, records } = recording();
			await call(server, 1, "list_readlist_articles", { order: "asc" });
			expect(records[0]).toMatchObject({ tool: "list_readlist_articles", sortOrder: "asc" });
		});

		it("records the sort order carried by a pagination cursor, so page two of an ascending listing is not misread as the default", async () => {
			const { server, records } = recording();
			await call(server, 1, "list_readlist_articles", {
				cursor: encodeReadlistCursor({ page: 2, pageSize: 20, order: "asc" }),
			});
			expect(records[0]).toMatchObject({ tool: "list_readlist_articles", sortOrder: "asc" });
		});

		it("records no sort order for a cursor that does not decode, since the call never reached a listing", async () => {
			const { server, records } = recording();
			await call(server, 1, "list_readlist_articles", { cursor: "not-a-cursor" });
			expect(JSON.stringify(records[0])).not.toContain("sortOrder");
		});

		it("records no sort order for a tool that has none, so the field means an order was actually asked for", async () => {
			const { server, records } = recording();
			await call(server, 1, "save_link", { url: "https://example.com/a" });
			expect(JSON.stringify(records[0])).not.toContain("sortOrder");
		});

		it("records a tool that returned an error result as outcome=error", async () => {
			const { server, records } = recording({
				saveLink: async () => ({ ok: false, message: "nope" }),
			});
			await call(server, 1, "save_link", { url: "https://example.com/a" });
			expect(records[0]).toMatchObject({ tool: "save_link", outcome: "error" });
		});

		function callRecordingRefusals(params: {
			access: Awaited<ReturnType<McpServerDeps["resolveToolAccess"]>>;
			name: string;
			args: unknown;
			saveLink?: McpServerDeps["saveLink"];
			saveLinks?: McpServerDeps["saveLinks"];
		}) {
			const server = initMcpServer(
				fakeDeps({
					resolveToolAccess: async () => params.access,
					...(params.saveLink === undefined ? {} : { saveLink: params.saveLink }),
					...(params.saveLinks === undefined ? {} : { saveLinks: params.saveLinks }),
				}),
			);
			let refusals = 0;
			const response = server.handle(
				{ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: params.name, arguments: params.args } },
				{ ...context, recordSaveRefused: () => { refusals += 1; } },
			);
			return { response, refusals: () => refusals };
		}

		it("records save_refused once for a save_link refused by the daily save limit and answers with its tool error", async () => {
			const { response, refusals } = callRecordingRefusals({
				access: { state: "ok", dailyLimited: false, paidFeatures: true },
				name: "save_link",
				args: { url: "https://example.com/a" },
				saveLink: async () => ({ ok: false, refused: "daily-save-limit", message: "limit reached" }),
			});
			expect(await response).toMatchObject({
				result: { isError: true, content: [{ type: "text", text: "limit reached" }] },
			});
			expect(refusals()).toBe(1);
		});

		it.each([
			{ outcomes: "two links are past the daily save limit", reason: "daily_limit" as const, refused: 1 },
			{ outcomes: "neither address can be saved", reason: "invalid_link" as const, refused: 0 },
		])("records save_refused $refused time(s) for a save_links call when $outcomes", async ({ reason, refused }) => {
			const { response, refusals } = callRecordingRefusals({
				access: { state: "ok", dailyLimited: false, paidFeatures: true },
				name: "save_links",
				args: { urls: ["https://example.com/a", "https://example.com/b"] },
				saveLinks: async ({ urls }) => ({ ok: true, links: urls.map((url) => ({ url, repeat: false, outcome: { status: "not_saved", reason } })) }),
			});
			await response;
			expect(refusals()).toBe(refused);
		});

		it("records no save_refused when save_link fails for a reason other than the daily save limit", async () => {
			const { response, refusals } = callRecordingRefusals({
				access: { state: "ok", dailyLimited: false, paidFeatures: true },
				name: "save_link",
				args: { url: "https://example.com/a" },
				saveLink: async () => ({ ok: false, message: "nope" }),
			});
			await response;
			expect(refusals()).toBe(0);
		});

		it("records no save_refused when the subscription check fails", async () => {
			const { response, refusals } = callRecordingRefusals({
				access: { state: "unverified" },
				name: "save_link",
				args: { url: "https://example.com/a" },
			});
			await response;
			expect(refusals()).toBe(0);
		});

		it("distinguishes a save refused by a failed subscription check as outcome=access_check_failed", async () => {
			const { server, records } = recording({
				resolveToolAccess: async () => {
					throw new Error("subscription store unavailable");
				},
			});
			await call(server, 1, "save_link", { url: "https://example.com/a" });
			expect(records[0]).toMatchObject({
				tool: "save_link",
				outcome: "access_check_failed",
				submittedUrl: "https://example.com/a",
			});
		});

		it("records an unknown tool name so a client calling something we do not serve is visible", async () => {
			const { server, records } = recording();
			await call(server, 1, "delete_everything");
			expect(records[0]).toMatchObject({ tool: "delete_everything", outcome: "unknown_tool" });
		});

		it("records malformed params under a placeholder name, since no tool name is available", async () => {
			const { server, records } = recording();
			await server.handle(
				{ jsonrpc: "2.0", id: 1, method: "tools/call", params: { wrong: true } },
				context,
			);
			expect(records[0]).toMatchObject({ tool: "(unknown)", outcome: "invalid_params" });
		});

		it("never lets a failing analytics write break the tool call, so a recoverable tool error cannot become a JSON-RPC protocol error", async () => {
			const errors: string[] = [];
			const server = initMcpServer(
				fakeDeps({
					recordToolCall: () => {
						throw new Error("analytics down");
					},
					logError: (message) => { errors.push(message); },
				}),
			);
			const response = await call(server, 1, "list_readlist_articles");
			expect(response).toMatchObject({ id: 1, result: { content: expect.any(Array) } });
			expect(errors).toEqual(["MCP tool-call analytics failed"]);
		});

		it("omits submittedUrl when save_link arguments carry no usable url", async () => {
			const { server, records } = recording();
			await call(server, 1, "save_link", { wrong: true });
			expect(records[0]).toMatchObject({ tool: "save_link", outcome: "error" });
			expect(records[0]).not.toHaveProperty("submittedUrl");
		});
	});
});

describe("MCP readlist tools", () => {
	const all = { id: DEFAULT_READLIST_SLUG, name: "All" };
	const work = { id: ReadlistSlugSchema.parse("work"), name: "Work" };
	const personal = {
		id: ReadlistSlugSchema.parse("personal"),
		name: "Personal",
	};

	it("lists readlist ids and names for the authenticated user", async () => {
		const listReadlists = jest.fn(async () => [all, work]);
		const server = initMcpServer(fakeDeps({ listReadlists }));
		expect(await call(server, 1, "list_readlists")).toMatchObject({
			result: {
				content: [
					{ text: "You have 2 readlist(s):\n- All (id default)\n- Work (id work)" },
				],
				structuredContent: { readlists: [all, work] },
			},
		});
		expect(listReadlists).toHaveBeenCalledWith({ userId });
	});

	it("serves the legacy listing alias with the same result while recording the original name and sort order", async () => {
		const records: McpToolCallRecord[] = [];
		const server = initMcpServer(
			fakeDeps({ recordToolCall: (record) => records.push(record) }),
		);
		const args = {
			cursor: encodeReadlistCursor({ page: 2, pageSize: 20, order: "asc" }),
			order: "desc",
		};
		expect(await call(server, 1, "list_queue", args)).toEqual(
			await call(server, 1, "list_readlist_articles", args),
		);
		expect(records).toEqual([
			{
				tool: "list_queue",
				outcome: "ok",
				userId,
				oauthClientId: context.oauthClientId,
				sortOrder: "asc",
			},
			{
				tool: "list_readlist_articles",
				outcome: "ok",
				userId,
				oauthClientId: context.oauthClientId,
				sortOrder: "asc",
			},
		]);
	});

	it("teaches the current listing tool name when legacy arguments are invalid", async () => {
		const server = initMcpServer(fakeDeps());
		expect(
			await call(server, 1, "list_queue", { status: "archived" }),
		).toMatchObject({
			result: {
				isError: true,
				content: [{ text: expect.stringContaining("list_readlist_articles") }],
			},
		});
	});

	it("saves into every requested readlist and reports the named destinations", async () => {
		const saveLink = jest.fn(fakeDeps().saveLink);
		saveLink.mockResolvedValue({
			ok: true,
			id: "0".repeat(32),
			title: "Example",
			filedInto: [all, work, personal],
		});
		const server = initMcpServer(
			fakeDeps({ listReadlists: async () => [all, work, personal], saveLink }),
		);
		expect(
			await call(server, 1, "save_link", {
				url: "https://example.com/",
				readlists: [work.id, personal.id],
			}),
		).toMatchObject({
			result: {
				content: [
					{ text: expect.stringContaining("filed it into Work, Personal") },
				],
			},
		});
		expect(saveLink).toHaveBeenCalledWith({
			userId,
			url: "https://example.com/",
			readlists: [work.id, personal.id],
			oauthClientId: context.oauthClientId,
		});
	});

	it.each([
		"unowned",
		"Not A Slug",
	])("refuses unknown readlist %s before saving or listing anything", async (unknownId) => {
		const saveLink = jest.fn(fakeDeps().saveLink);
		const listReadlist = jest.fn(fakeDeps().listReadlist);
		const addToReadlist = jest.fn(fakeDeps().addToReadlist);
		const server = initMcpServer(
			fakeDeps({
				saveLink,
				listReadlist,
				addToReadlist,
				listReadlists: async () => [all, work],
			}),
		);
		const message = `No readlist with id ${unknownId}. Call list_readlists and pass one of the ids it returns.`;
		expect(
			await call(server, 1, "save_link", {
				url: "https://example.com/",
				readlists: [work.id, unknownId],
			}),
		).toMatchObject({
			result: {
				isError: true,
				content: [{ text: `${message} Nothing was saved.` }],
			},
		});
		expect(
			await call(server, 2, "list_readlist_articles", { readlist: unknownId }),
		).toMatchObject({
			result: { isError: true, content: [{ text: message }] },
		});
		expect(
			await call(server, 3, "add_to_readlist", {
				id: "a".repeat(32),
				readlist: unknownId,
			}),
		).toMatchObject({
			result: { isError: true, content: [{ text: message }] },
		});
		expect(saveLink).toHaveBeenCalledTimes(0);
		expect(listReadlist).toHaveBeenCalledTimes(0);
		expect(addToReadlist).toHaveBeenCalledTimes(0);
	});

	it("carries a scoped listing into the next cursor and returns article memberships", async () => {
		const article = mcpArticle({ readlists: [all, work] });
		const listReadlist = jest.fn(async () => ({
			total: 2,
			page: 1,
			pageSize: 1,
			articles: [article],
		}));
		const server = initMcpServer(
			fakeDeps({ listReadlists: async () => [all, work], listReadlist }),
		);
		expect(
			await call(server, 1, "list_readlist_articles", {
				readlist: work.id,
				status: "read",
				sort: "read",
				order: "asc",
				limit: 1,
			}),
		).toMatchObject({
			result: {
				content: [{ text: expect.stringContaining("in Work") }],
				structuredContent: {
					articles: [
						{
							...article,
							url: `https://readplace.test/queue/${article.id}/view?from=mcp`,
						},
					],
					readlist: work,
					nextCursor: encodeReadlistCursor({
						page: 2,
						pageSize: 1,
						readlist: work.id,
						status: "read",
						sort: "readAt",
						order: "asc",
					}),
				},
			},
		});
		expect(listReadlist).toHaveBeenCalledWith({
			userId,
			readlist: work.id,
			status: "read",
			sort: "readAt",
			order: "asc",
			page: 1,
			pageSize: 1,
		});
	});

	it("lets the cursor's readlist, filters and pagination override conflicting arguments", async () => {
		const listReadlist = jest.fn(async () => ({
			total: 4,
			page: 2,
			pageSize: 1,
			articles: [mcpArticle()],
		}));
		const server = initMcpServer(
			fakeDeps({ listReadlists: async () => [all, work], listReadlist }),
		);
		const cursor = encodeReadlistCursor({
			page: 2,
			pageSize: 1,
			readlist: work.id,
			status: "read",
			sort: "readAt",
			order: "asc",
		});
		expect(
			await call(server, 1, "list_readlist_articles", {
				cursor,
				readlist: "unknown",
				status: "unread",
				sort: "saved",
				order: "desc",
				limit: 99,
			}),
		).toMatchObject({ result: { structuredContent: { readlist: work } } });
		expect(listReadlist).toHaveBeenCalledWith({
			userId,
			readlist: work.id,
			status: "read",
			sort: "readAt",
			order: "asc",
			page: 2,
			pageSize: 1,
		});
	});

	it("keeps a combined listing combined across a combined-scope cursor", async () => {
		const listReadlist = jest.fn(async () => ({ total: 0, page: 2, pageSize: 20, articles: [] }));
		const server = initMcpServer(fakeDeps({ listReadlists: async () => [all, work], listReadlist }));
		const cursor = encodeReadlistCursor({ page: 2, pageSize: 20, scope: "combined" });

		const response = await call(server, 1, "list_readlist_articles", { cursor });

		expect(response).not.toMatchObject({ result: { structuredContent: { readlist: expect.anything() } } });
		expect(listReadlist).toHaveBeenCalledWith({
			userId,
			status: undefined,
			sort: undefined,
			order: undefined,
			page: 2,
			pageSize: 20,
		});
	});

	it("keeps an All-scoped listing All across a cursor minted before the combined default", async () => {
		const listReadlist = jest.fn(async () => ({ total: 0, page: 2, pageSize: 20, articles: [] }));
		const server = initMcpServer(fakeDeps({ listReadlists: async () => [all, work], listReadlist }));
		const legacyCursor = Buffer.from(
			JSON.stringify({ page: 2, pageSize: 20 }),
			"utf8",
		).toString("base64url");

		const response = await call(server, 1, "list_readlist_articles", { cursor: legacyCursor });

		expect(response).toMatchObject({ result: { structuredContent: { readlist: all } } });
		expect(listReadlist).toHaveBeenCalledWith({
			userId,
			readlist: all.id,
			status: undefined,
			sort: undefined,
			order: undefined,
			page: 2,
			pageSize: 20,
		});
	});

	it("mints a combined-scope cursor for the next page of a combined listing", async () => {
		const listReadlist = jest.fn(async () => ({
			total: 4,
			page: 1,
			pageSize: 2,
			articles: [mcpArticle(), mcpArticle()],
		}));
		const server = initMcpServer(fakeDeps({ listReadlists: async () => [all, work], listReadlist }));

		const response = await call(server, 1, "list_readlist_articles", { limit: 2 });

		const nextCursor = (response as { result: { structuredContent: { nextCursor: string } } })
			.result.structuredContent.nextCursor;
		expect(decodeReadlistCursor(nextCursor)).toEqual({ page: 2, pageSize: 2, scope: "combined" });
	});

	it("refuses a cursor scoped to a readlist the caller does not own", async () => {
		const listReadlist = jest.fn(fakeDeps().listReadlist);
		const server = initMcpServer(fakeDeps({ listReadlist }));
		const cursor = encodeReadlistCursor({
			page: 2,
			pageSize: 20,
			readlist: work.id,
		});
		expect(
			await call(server, 1, "list_readlist_articles", { cursor }),
		).toMatchObject({
			result: {
				isError: true,
				content: [
					{
						text: "No readlist with id work. Call list_readlists and pass one of the ids it returns.",
					},
				],
			},
		});
		expect(listReadlist).toHaveBeenCalledTimes(0);
	});

	it.each([
		"list_readlists",
		"save_link",
		"list_readlist_articles",
		"add_to_readlist",
	])("reports a failed ownership lookup through %s's tool error", async (tool) => {
		const logError = jest.fn();
		const server = initMcpServer(
			fakeDeps({
				listReadlists: async () => {
					throw new Error("readlists unavailable");
				},
				logError,
			}),
		);
		expect(
			await call(server, 1, tool, {
				url: "https://example.com/",
				id: "article",
				readlist: work.id,
				readlists: [work.id],
			}),
		).toMatchObject({ result: { isError: true } });
		expect(logError).toHaveBeenCalledWith(
			`MCP ${tool} failed`,
			new Error("readlists unavailable"),
		);
	});

	it.each([
		"created",
		"exists",
	] as const)("reports a %s readlist with its reusable id", async (status) => {
		const createReadlist = jest.fn(
			async (): Promise<CreateReadlistResult> => ({ status, readlist: work }),
		);
		const server = initMcpServer(fakeDeps({ createReadlist }));
		expect(
			await call(server, 1, "create_readlist", { name: "Work" }),
		).toMatchObject({
			result: { structuredContent: { status, readlist: work } },
		});
		expect(createReadlist).toHaveBeenCalledWith({ userId, name: "Work" });
	});

	it.each<{ outcome: CreateReadlistResult; message: string }>([
		{
			outcome: { status: "invalid_name" },
			message: "A readlist name must be 1–24 characters",
		},
		{
			outcome: { status: "reserved_name", readlist: all },
			message: "All already receives every save",
		},
		{
			outcome: { status: "limit_reached", limit: 15 },
			message: "maximum of 15 readlists",
		},
		{
			outcome: {
				status: "access_denied",
				message: "Verify your email to create readlists.",
			},
			message: "Verify your email",
		},
	])("explains create_readlist refusal $outcome.status", async ({
		outcome,
		message,
	}) => {
		const server = initMcpServer(
			fakeDeps({ createReadlist: async () => outcome }),
		);
		expect(
			await call(server, 1, "create_readlist", { name: "Work" }),
		).toMatchObject({
			result: {
				isError: true,
				content: [{ text: expect.stringContaining(message) }],
			},
		});
	});

	it("returns argument errors before attempting readlist writes", async () => {
		const createReadlist = jest.fn(fakeDeps().createReadlist);
		const addToReadlist = jest.fn(fakeDeps().addToReadlist);
		const server = initMcpServer(fakeDeps({ createReadlist, addToReadlist }));
		expect(await call(server, 1, "create_readlist", {})).toMatchObject({
			result: {
				isError: true,
				content: [{ text: expect.stringContaining("name") }],
			},
		});
		for (const args of [
			{ id: "article" },
			{ id: "article", readlist: work.id, create_name: "Work" },
		]) {
			expect(await call(server, 1, "add_to_readlist", args)).toMatchObject({
				result: {
					isError: true,
					content: [{ text: expect.stringContaining("exactly one") }],
				},
			});
		}
		expect(createReadlist).toHaveBeenCalledTimes(0);
		expect(addToReadlist).toHaveBeenCalledTimes(0);
	});

	it.each([
		"filed",
		"already_filed",
	] as const)("reports an article %s into a readlist with current membership", async (status) => {
		const article = mcpArticle({ readlists: [all, work] });
		const addToReadlist = jest.fn(
			async (): Promise<AddToReadlistResult> => ({
				status,
				readlist: work,
				article,
			}),
		);
		const server = initMcpServer(
			fakeDeps({ listReadlists: async () => [all, work], addToReadlist }),
		);
		const response = await call(server, 1, "add_to_readlist", {
			id: article.id,
			readlist: work.id,
		});
		expect(response).toMatchObject({
			result: {
				structuredContent: {
					status,
					readlist: work,
					article: {
						...article,
						url: `https://readplace.test/queue/${article.id}/view?from=mcp`,
					},
				},
				content: [
					{ text: expect.stringContaining("In readlists: All, Work") },
				],
			},
		});
		expect(response).not.toHaveProperty(
			"result.structuredContent.article.readerUrl",
		);
		expect(JSON.stringify(response)).not.toContain(article.url);
		expect(addToReadlist).toHaveBeenCalledWith({
			userId,
			id: article.id,
			target: { kind: "existing", readlist: work },
		});
	});

	it("forwards create_name as a create target and reports a missing article", async () => {
		const addToReadlist = jest.fn(fakeDeps().addToReadlist);
		const server = initMcpServer(fakeDeps({ addToReadlist }));
		expect(
			await call(server, 1, "add_to_readlist", {
				id: "unknown",
				create_name: "Work",
			}),
		).toMatchObject({ result: { structuredContent: { found: false } } });
		expect(addToReadlist).toHaveBeenCalledWith({
			userId,
			id: "unknown",
			target: { kind: "create", name: "Work" },
		});
	});

	it.each<{ outcome: AddToReadlistResult; message: string }>([
		{
			outcome: { status: "invalid_name" },
			message: "A readlist name must be 1–24 characters",
		},
		{
			outcome: { status: "reserved_name", readlist: all },
			message: "All already receives every save",
		},
		{
			outcome: { status: "limit_reached", limit: 15 },
			message: "maximum of 15 readlists",
		},
		{
			outcome: {
				status: "access_denied",
				message: "Verify your email to file articles.",
			},
			message: "Verify your email",
		},
		{
			outcome: { status: "readlist_not_found", readlist: work },
			message: `No readlist with id ${work.id}. Call list_readlists`,
		},
	])("explains add_to_readlist refusal $outcome.status", async ({
		outcome,
		message,
	}) => {
		const server = initMcpServer(
			fakeDeps({ addToReadlist: async () => outcome }),
		);
		expect(
			await call(server, 1, "add_to_readlist", {
				id: "article",
				readlist: all.id,
			}),
		).toMatchObject({
			result: {
				isError: true,
				content: [{ text: expect.stringContaining(message) }],
			},
		});
	});

	it.each([
		"create_readlist",
		"add_to_readlist",
		"create_highlight",
	])("logs a failed %s write without exposing the cause", async (tool) => {
		const fail = async (): Promise<never> => {
			throw new Error("store unavailable");
		};
		const logError = jest.fn();
		const server = initMcpServer(
			fakeDeps({ createReadlist: fail, addToReadlist: fail, createHighlight: fail, logError }),
		);
		expect(
			await call(server, 1, tool, {
				name: "Work",
				id: "article",
				create_name: "Work",
				quote: "a passage",
			}),
		).toMatchObject({
			result: {
				isError: true,
				content: [
					{
						text: expect.stringContaining(
							"something went wrong on Readplace's side",
						),
					},
				],
			},
		});
		expect(logError).toHaveBeenCalledWith(
			`MCP ${tool} failed`,
			new Error("store unavailable"),
		);
	});

	it.each([
		{ tool: "create_readlist", subject: "This link" },
		{ tool: "create_highlight", subject: "This highlight" },
	])("refuses $tool when the subscription check fails, naming what was not saved", async ({ tool, subject }) => {
		const createHighlight = jest.fn(fakeDeps().createHighlight);
		const server = initMcpServer(
			fakeDeps({
				createHighlight,
				resolveToolAccess: async () => {
					throw new Error("subscription store unavailable");
				},
			}),
		);
		expect(
			await call(server, 1, tool, { name: "Work", id: "article", quote: "a passage" }),
		).toMatchObject({
			result: { isError: true, content: [{ text: `${subject} wasn't saved because the subscription check didn't go through. Try again in a moment.` }] },
		});
		expect(createHighlight).toHaveBeenCalledTimes(0);
	});
});

describe("MCP readlist name validation", () => {
	it("passes a whitespace-padded maximum-length name to the shared readlist operations", async () => {
		const name = " abcdefghijklmnopqrstuvwx ";
		const readlist = { id: ReadlistSlugSchema.parse("work"), name: name.trim() };
		const article = mcpArticle({ readlists: [readlist] });
		const createReadlist = jest.fn(async (): Promise<CreateReadlistResult> => ({ status: "created", readlist }));
		const addToReadlist = jest.fn(async (): Promise<AddToReadlistResult> => ({ status: "filed", readlist, article }));
		const server = initMcpServer(fakeDeps({ createReadlist, addToReadlist }));
		expect(await call(server, 1, "create_readlist", { name })).toMatchObject({
			result: { structuredContent: { status: "created", readlist } },
		});
		expect(createReadlist).toHaveBeenCalledWith({ userId, name });
		expect(await call(server, 2, "add_to_readlist", { id: article.id, create_name: name })).toMatchObject({
			result: {
				structuredContent: {
					status: "filed",
					readlist,
					article: {
						...article,
						url: `https://readplace.test/queue/${article.id}/view?from=mcp&queue=work`,
					},
				},
			},
		});
		expect(addToReadlist).toHaveBeenCalledWith({ userId, id: article.id, target: { kind: "create", name } });
	});

	it.each(["", "abcdefghijklmnopqrstuvwxy"])("reports the shared invalid-name result for %p", async (name) => {
		const createReadlist = jest.fn(async (): Promise<CreateReadlistResult> => ({ status: "invalid_name" }));
		const addToReadlist = jest.fn(async (): Promise<AddToReadlistResult> => ({ status: "invalid_name" }));
		const server = initMcpServer(fakeDeps({ createReadlist, addToReadlist }));
		for (const request of [
			{ tool: "create_readlist", args: { name } },
			{ tool: "add_to_readlist", args: { id: "article", create_name: name } },
		]) {
			expect(await call(server, 1, request.tool, request.args)).toMatchObject({
				result: { isError: true, content: [{ text: expect.stringContaining("1–24 characters after trimming") }] },
			});
		}
		expect(createReadlist).toHaveBeenCalledTimes(1);
		expect(addToReadlist).toHaveBeenCalledTimes(1);
	});
});

describe("recordHandshake", () => {
	function handshakes(overrides?: Partial<McpServerDeps>) {
		const records: McpHandshakeRecord[] = [];
		const server = initMcpServer(
			fakeDeps({ recordHandshake: (record) => { records.push(record); }, ...overrides }),
		);
		return { server, records };
	}

	it("records what the client declared in initialize, so a scanner's request shape is on file", async () => {
		const { server, records } = handshakes();
		await server.handle(
			{
				jsonrpc: "2.0",
				id: 1,
				method: "initialize",
				params: {
					protocolVersion: "2025-06-18",
					clientInfo: { name: "openai-mcp", version: "1.0.0" },
					capabilities: {},
				},
			},
			context,
		);
		expect(records).toEqual([
			{
				method: "initialize",
				userId,
				oauthClientId: "dyn-registered-mcp-client",
				clientProtocolVersion: "2025-06-18",
				clientName: "openai-mcp",
				clientVersion: "1.0.0",
			},
		]);
	});

	it("records an initialize that declares nothing and still answers it", async () => {
		const { server, records } = handshakes();
		const response = await server.handle({ jsonrpc: "2.0", id: 1, method: "initialize" }, context);
		expect(response).toMatchObject({ id: 1, result: { protocolVersion: MCP_PROTOCOL_VERSION } });
		expect(records).toEqual([
			{
				method: "initialize",
				userId,
				oauthClientId: "dyn-registered-mcp-client",
				clientProtocolVersion: undefined,
				clientName: undefined,
				clientVersion: undefined,
			},
		]);
	});

	it("records malformed initialize params without changing the answer", async () => {
		const { server, records } = handshakes();
		const response = await server.handle(
			{
				jsonrpc: "2.0",
				id: 1,
				method: "initialize",
				params: { protocolVersion: 20250618, clientInfo: "openai-mcp" },
			},
			context,
		);
		expect(response).toMatchObject({ id: 1, result: { protocolVersion: MCP_PROTOCOL_VERSION } });
		expect(records).toEqual([
			{
				method: "initialize",
				userId,
				oauthClientId: "dyn-registered-mcp-client",
				clientProtocolVersion: 20250618,
				clientName: undefined,
				clientVersion: undefined,
			},
		]);
	});

	it("records an initialize whose params are not an object at all", async () => {
		const { server, records } = handshakes();
		await server.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: "hello" }, context);
		expect(records).toEqual([
			expect.objectContaining({ method: "initialize", clientProtocolVersion: undefined, clientName: undefined }),
		]);
	});

	it("records how many tools a tools/list showed the client", async () => {
		const { server, records } = handshakes();
		const response = await server.handle({ jsonrpc: "2.0", id: 2, method: "tools/list" }, context);
		expect(response).toMatchObject({ result: { tools: expect.any(Array) } });
		expect(records).toEqual([
			{
				method: "tools/list",
				userId,
				oauthClientId: "dyn-registered-mcp-client",
				toolCount: TOOL_DEFINITIONS.length,
				uaClient: "other",
			},
		]);
	});

	it("records no handshake for ping or a tool call", async () => {
		const { server, records } = handshakes();
		await server.handle({ jsonrpc: "2.0", id: 3, method: "ping" }, context);
		await call(server, 4, "list_readlist_articles");
		expect(records).toEqual([]);
	});

	it("never lets a failing analytics write break the handshake", async () => {
		const errors: string[] = [];
		const { server } = handshakes({
			recordHandshake: () => {
				throw new Error("analytics down");
			},
			logError: (message) => { errors.push(message); },
		});
		const response = await server.handle({ jsonrpc: "2.0", id: 1, method: "tools/list" }, context);
		expect(response).toMatchObject({ id: 1, result: { tools: expect.any(Array) } });
		expect(errors).toEqual(["MCP handshake analytics failed"]);
	});

	it("logs a failing analytics write that throws something other than an Error without an error object", async () => {
		const logError = jest.fn();
		const { server } = handshakes({
			recordHandshake: () => {
				throw "analytics down";
			},
			logError,
		});
		await server.handle({ jsonrpc: "2.0", id: 1, method: "initialize" }, context);
		expect(logError).toHaveBeenCalledWith("MCP handshake analytics failed", undefined);
	});
});

describe("MCP highlight tools", () => {
	const articleId = "a".repeat(32);
	const work = ReadlistSlugSchema.parse("work");
	const anchored: McpHighlight = {
		id: "11111111-1111-4111-8111-111111111111",
		quote: "First paragraph.\nSecond paragraph.",
		note: "Worth rereading.",
		state: "anchored",
		createdAt: "2026-11-01T00:00:00.000Z",
		updatedAt: "2026-11-02T00:00:00.000Z",
	};
	const orphaned: McpHighlight = {
		id: "22222222-2222-4222-8222-222222222222",
		quote: "A passage that is gone.",
		state: "orphaned",
		createdAt: "2026-11-03T00:00:00.000Z",
		updatedAt: "2026-11-03T00:00:00.000Z",
	};
	const readerUrl = `https://readplace.test/queue/${articleId}/view?from=mcp`;

	it("lists quotes with every line quoted, notes and the not-found line, linking each passage that is still in the article", async () => {
		const listHighlights = jest.fn(async (): Promise<ListHighlightsResult> => ({
			status: "ready",
			articleId,
			readlist: DEFAULT_READLIST_SLUG,
			highlights: [anchored, { ...orphaned, note: "Kept anyway." }],
		}));
		const server = initMcpServer(fakeDeps({ listHighlights }));
		expect(await call(server, 1, "list_highlights", { id: articleId })).toEqual({
			jsonrpc: "2.0",
			id: 1,
			result: {
				content: [
					{
						type: "text",
						text: "> First paragraph.\n> Second paragraph.\nWorth rereading.\n\n> A passage that is gone. (not found in the current version)\nKept anyway.",
					},
				],
				structuredContent: {
					articleId,
					highlights: [
						{ ...anchored, url: `${readerUrl}&section=1#highlight-${anchored.id}` },
						{ ...orphaned, note: "Kept anyway.", url: readerUrl },
					],
				},
			},
		});
		expect(listHighlights).toHaveBeenCalledWith({ userId, id: articleId });
	});

	it("links a highlight through the named readlist that holds its article", async () => {
		const server = initMcpServer(
			fakeDeps({
				listHighlights: async () => ({ status: "ready", articleId, readlist: work, highlights: [orphaned] }),
			}),
		);
		expect(await call(server, 1, "list_highlights", { id: articleId })).toMatchObject({
			result: {
				content: [{ text: "> A passage that is gone. (not found in the current version)" }],
				structuredContent: { highlights: [{ url: `${readerUrl}&queue=work` }] },
			},
		});
	});

	it("says so when the article has no highlights", async () => {
		const server = initMcpServer(
			fakeDeps({
				listHighlights: async () => ({ status: "ready", articleId, readlist: DEFAULT_READLIST_SLUG, highlights: [] }),
			}),
		);
		expect(await call(server, 1, "list_highlights", { id: articleId })).toMatchObject({
			result: {
				content: [{ text: "This article has no highlights yet." }],
				structuredContent: { articleId, highlights: [] },
			},
		});
	});

	it.each<{ tool: string; reply: string; outcome: ListHighlightsResult & CreateHighlightResult }>([
		{ tool: "list_highlights", outcome: { status: "not_found" }, reply: `No saved article with id ${articleId} is in your readlist.` },
		{ tool: "list_highlights", outcome: { status: "not_an_article" }, reply: "This link isn't an article, so there's no reader view — open the link itself." },
		{ tool: "list_highlights", outcome: { status: "pending" }, reply: "That article is still being fetched; its reader view isn't ready yet. Check again in about 2 minutes." },
		{ tool: "create_highlight", outcome: { status: "not_found" }, reply: `No saved article with id ${articleId} is in your readlist.` },
		{ tool: "create_highlight", outcome: { status: "not_an_article" }, reply: "This link isn't an article, so there's no reader view — open the link itself." },
		{ tool: "create_highlight", outcome: { status: "pending" }, reply: "That article is still being fetched; its reader view isn't ready yet. Check again in about 2 minutes." },
	])("answers $tool for an article that is $outcome.status", async ({ tool, outcome, reply }) => {
		const server = initMcpServer(
			fakeDeps({ listHighlights: async () => outcome, createHighlight: async () => outcome }),
		);
		const response = await call(server, 1, tool, { id: articleId, quote: "a passage" });
		expect(response).toMatchObject({ result: { content: [{ text: reply }] } });
		expect(response).not.toMatchObject({ result: { isError: true } });
	});

	it.each([
		{ tool: "list_highlights", args: {}, message: "list_highlights requires an `id` string." },
		{ tool: "create_highlight", args: { id: articleId }, message: "create_highlight requires an `id` string and a `quote`" },
	])("refuses $tool arguments it cannot read before calling the store", async ({ tool, args, message }) => {
		const listHighlights = jest.fn(fakeDeps().listHighlights);
		const createHighlight = jest.fn(fakeDeps().createHighlight);
		const server = initMcpServer(fakeDeps({ listHighlights, createHighlight }));
		expect(await call(server, 1, tool, args)).toMatchObject({
			result: { isError: true, content: [{ text: expect.stringContaining(message) }] },
		});
		expect(listHighlights).toHaveBeenCalledTimes(0);
		expect(createHighlight).toHaveBeenCalledTimes(0);
	});

	it("logs a failed list_highlights read without exposing the cause", async () => {
		const logError = jest.fn();
		const server = initMcpServer(
			fakeDeps({
				listHighlights: async () => {
					throw new Error("store unavailable");
				},
				logError,
			}),
		);
		expect(await call(server, 1, "list_highlights", { id: articleId })).toMatchObject({
			result: {
				isError: true,
				content: [{ text: "Could not list the highlights — something went wrong on Readplace's side. Try again in a moment." }],
			},
		});
		expect(logError).toHaveBeenCalledWith("MCP list_highlights failed", new Error("store unavailable"));
	});

	it("reports a created highlight with its quote, note and link, passing the quote, note and text_before through", async () => {
		const createHighlight = jest.fn(async (): Promise<CreateHighlightResult> => ({
			status: "created",
			articleId,
			readlist: DEFAULT_READLIST_SLUG,
			highlight: anchored,
		}));
		const server = initMcpServer(fakeDeps({ createHighlight }));
		const url = `${readerUrl}&section=1#highlight-${anchored.id}`;
		expect(
			await call(server, 1, "create_highlight", {
				id: articleId,
				quote: anchored.quote,
				note: " Worth rereading.\r\n",
				text_before: "Intro.",
			}),
		).toEqual({
			jsonrpc: "2.0",
			id: 1,
			result: {
				content: [
					{
						type: "text",
						text: `Highlighted:\n> First paragraph.\n> Second paragraph.\nWorth rereading.\nOpen it: ${url}`,
					},
				],
				structuredContent: { outcome: "created", highlight: { ...anchored, url } },
			},
		});
		expect(createHighlight).toHaveBeenCalledWith({
			userId,
			id: articleId,
			quote: anchored.quote,
			note: "Worth rereading.",
			textBefore: "Intro.",
		});
	});

	it("reports a merge with the merged highlight's new id, and passes no note or text_before the caller left out", async () => {
		const merged: McpHighlight = { ...anchored, id: "33333333-3333-4333-8333-333333333333", quote: "One passage.", note: undefined, state: "moved" };
		const createHighlight = jest.fn(async (): Promise<CreateHighlightResult> => ({
			status: "merged",
			articleId,
			readlist: work,
			highlight: merged,
		}));
		const server = initMcpServer(fakeDeps({ createHighlight }));
		const url = `${readerUrl}&queue=work&section=1#highlight-${merged.id}`;
		expect(await call(server, 1, "create_highlight", { id: articleId, quote: "One passage." })).toMatchObject({
			result: {
				content: [
					{
						text: `Merged with an existing highlight, which now has the id ${merged.id}:\n> One passage.\nOpen it: ${url}`,
					},
				],
				structuredContent: { outcome: "merged", highlight: { id: merged.id, state: "moved", url } },
			},
		});
		expect(createHighlight).toHaveBeenCalledWith({ userId, id: articleId, quote: "One passage." });
	});

	it.each<{ outcome: CreateHighlightResult; message: string }>([
		{
			outcome: { status: "quote_not_found" },
			message: "That quote is not in the article's current text. Copy it exactly from get_article_content.",
		},
		{
			outcome: { status: "quote_ambiguous", matches: 3 },
			message: "That quote appears 3 times in the article. Call create_highlight again with text_before holding the text just before the passage you mean.",
		},
		{
			outcome: { status: "too_long", limit: 8191 },
			message: "That highlight would be longer than 8191 characters, counting any highlight it merges with and its note. Quote a shorter passage or write a shorter note.",
		},
		{
			outcome: { status: "conflict" },
			message: "This article's highlights changed while saving this one, so nothing was saved. Call create_highlight again.",
		},
		{
			outcome: { status: "access_denied", message: "Verify your email to create highlights." },
			message: "Verify your email to create highlights.",
		},
	])("explains create_highlight refusal $outcome.status without logging it", async ({ outcome, message }) => {
		const logError = jest.fn();
		const server = initMcpServer(fakeDeps({ createHighlight: async () => outcome, logError }));
		expect(await call(server, 1, "create_highlight", { id: articleId, quote: "a passage" })).toEqual({
			jsonrpc: "2.0",
			id: 1,
			result: { isError: true, content: [{ type: "text", text: message }] },
		});
		expect(logError).not.toHaveBeenCalled();
	});

	it("records a create_highlight call as an MCP tool call and nothing else", async () => {
		const records: McpToolCallRecord[] = [];
		const server = initMcpServer(
			fakeDeps({
				createHighlight: async () => ({ status: "created", articleId, readlist: DEFAULT_READLIST_SLUG, highlight: anchored }),
				recordToolCall: (record) => {
					records.push(record);
				},
			}),
		);
		await call(server, 1, "create_highlight", { id: articleId, quote: anchored.quote });
		expect(records).toEqual([
			{ tool: "create_highlight", outcome: MCP_TOOL_OUTCOMES.ok, userId, oauthClientId: context.oauthClientId },
		]);
	});
});
