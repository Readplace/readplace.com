import {
	MCP_TOOL_OUTCOMES,
	type McpToolOutcome,
	UNKNOWN_MCP_TOOL,
} from "@packages/web-analytics";
import { MCP_PROTOCOL_VERSION, MCP_SERVER_INFO } from "./protocol";
import { CREATE_HIGHLIGHT_PHRASES, type PaidFeatureRefusals, RELATED_ARTICLES_REFUSALS, type RefusalPhrases, SAVE_LINKS_PHRASES, SAVE_TOOL_PHRASES, type ToolAccess, UNVERIFIED_ACCESS, toolRefusalMessage } from "./tool-access";
import {
	CREATE_HIGHLIGHT_TOOL,
	CREATE_READLIST_TOOL,
	ADD_TO_READLIST_TOOL,
	DELETE_ARTICLE_LEGACY_NAME,
	FIND_QUOTES_TOOL,
	GET_ARTICLE_CONTENT_TOOL,
	GET_ARTICLE_SUMMARY_LEGACY_NAME,
	GET_RELATED_ARTICLES_LEGACY_NAME,
	GET_ARTICLE_DELETION_STEPS_TOOL,
	GET_ARTICLE_TOOL,
	LIST_HIGHLIGHTS_TOOL,
	LIST_READLISTS_TOOL,
	LIST_READLIST_ARTICLES_LEGACY_NAME,
	LIST_READLIST_ARTICLES_TOOL,
	MARK_AS_READ_TOOL,
	MARK_AS_UNREAD_TOOL,
	SAVE_LINKS_TOOL,
	SAVE_LINK_TOOL,
	TOOL_DEFINITIONS,
} from "./tool-definitions";
import type { McpServerDeps, McpToolCallRecord, McpHandshakeRecord, McpRequestContext } from "./mcp-ports.types";
import { type JsonRpcId, type JsonRpcResponse, EnvelopeSchema, InitializeParams, ToolCallParams, isRecord, extractId, success, failure } from "./json-rpc";
import type { AllowanceNotice } from "@packages/domain/rate-limit";
import { withInternalTracking } from "@packages/web-shell";
import { type MeteredResult, fitOneMcpResponse, type McpToolEntry, toolError, initToolOutputs } from "./tool-result";
import { initSaveLinkTool, submittedSaveUrl } from "./tools/save-link.tool";
import { initSaveLinksTool } from "./tools/save-links.tool";
import { initReadlistTools, requestedSortOrder } from "./tools/readlist.tools";
import { initArticleReadTools } from "./tools/article-read.tools";
import { initArticleStatusTools } from "./tools/article-status.tools";
import { initHighlightTools } from "./tools/highlight.tools";

const GATE_OUTCOMES = {
	unverified: MCP_TOOL_OUTCOMES.accessCheckFailed,
} as const satisfies Record<Exclude<ToolAccess["state"], "ok">, McpToolOutcome>;

const WRITES_REFUSED_ON_FAILED_CHECK: ReadonlyMap<string, RefusalPhrases> = new Map<string, RefusalPhrases>([
	[SAVE_LINK_TOOL.name, SAVE_TOOL_PHRASES],
	[SAVE_LINKS_TOOL.name, SAVE_LINKS_PHRASES],
	[CREATE_READLIST_TOOL.name, SAVE_TOOL_PHRASES],
	[ADD_TO_READLIST_TOOL.name, SAVE_TOOL_PHRASES],
	[CREATE_HIGHLIGHT_TOOL.name, CREATE_HIGHLIGHT_PHRASES],
]);

const PAID_FEATURE_TOOLS: ReadonlyMap<string, PaidFeatureRefusals> = new Map<string, PaidFeatureRefusals>([
	[GET_RELATED_ARTICLES_LEGACY_NAME, RELATED_ARTICLES_REFUSALS],
]);

export interface McpServer {
	/** Handle one JSON-RPC message. Resolves to the response for a request, or
	 * `undefined` for a notification (which, per JSON-RPC, gets no reply). */
	handle: (
		message: unknown,
		context: McpRequestContext,
	) => Promise<JsonRpcResponse | undefined>;
}

export function initMcpServer(deps: McpServerDeps): McpServer {
	const outputs = initToolOutputs(deps);
	const { resolveReadlistIds, runListReadlistArticles, runListReadlists, runCreateReadlist, runAddToReadlist } = initReadlistTools(deps, outputs);
	const { runSaveLink } = initSaveLinkTool(deps, { ...outputs, resolveReadlistIds });
	const { runSaveLinks } = initSaveLinksTool(deps, outputs);
	const { runGetArticle, runGetArticleContent, runGetArticleSummary, runGetRelatedArticles } = initArticleReadTools(deps, outputs);
	const { runMarkAsRead, runMarkAsUnread, runGetArticleDeletionSteps } = initArticleStatusTools(deps, outputs);
	const { runFindQuotes, runListHighlights, runCreateHighlight } = initHighlightTools(deps, outputs);

	function initializeResult(): unknown {
		return {
			protocolVersion: MCP_PROTOCOL_VERSION,
			capabilities: { tools: { listChanged: false } },
			serverInfo: MCP_SERVER_INFO,
			instructions:
				"save_link adds a URL to the user's Readplace reading list; list_readlist_articles lists saved articles, each with an id you pass to get_article (metadata) and get_article_content (reader HTML). Each article's url opens its private Readplace reader view. A user can keep several readlists: list_readlists returns each one's opaque id and name, and readlist arguments take that id exactly as returned — never a name you inferred, never an id from another conversation. list_readlist_articles with no readlist lists every saved article once, combined across all the reader's readlists; pass a readlist id (including All) to list only that one. Pass readlists to save_link to file a new save into several at once. To save several links, such as the sources of an answer, call save_links once if it is listed, otherwise save_link for each. All receives every save, but an article removed from All can still belong to another readlist. add_to_readlist files an article that is already saved using either a readlist id or create_name, which reuses an existing name or creates it. create_readlist makes a new one under a name the user chooses. mark_as_read and mark_as_unread really change the readlist: mark_as_read takes one saved article out of the unread list while it stays saved, and mark_as_unread is its undo, so use them when the user has read the piece or asks you to — but a summary you produced is not the same as the user reading it, so never mark an article read just because you fetched or summarised it. Deleting is the one thing you cannot do: get_article_deletion_steps changes nothing and only returns instructions for the user to remove the article themselves in the Readplace app, because a stray delete costs them something they meant to read. list_highlights returns the user's highlights and notes for one article; create_highlight highlights a passage the user asks you to keep, quoted exactly from get_article_content, never one you chose yourself. Editing or deleting a highlight happens in the reader's Highlights rail in the Readplace app; get_article_deletion_steps is about whole articles. To show what backs a claim, read the saved source (ask before saving one), pick the passage and pass it to find_quotes if it is listed. If you read all of the text and no passage backs the claim, say none was found in the text Readplace saved. If a source has no text, or was too long to read in full, say it was not checked. Report allowance notices once per batch using the latest count for each allowance. Distinguish a last successful call from a refusal.",
		};
	}

	function toolsList(): unknown {
		return {
			tools: TOOL_DEFINITIONS.map((tool) => ({
				name: tool.name,
				title: tool.title,
				description: tool.description,
				inputSchema: tool.inputSchema,
				annotations: tool.annotations,
			})),
		};
	}

	/** Run one tool by name, or return `undefined` for an unknown name (which the
	 * caller turns into a JSON-RPC method error). Kept separate from the access
	 * gate and the JSON-RPC envelope so the gate wraps the dispatch rather than
	 * threading through every case. */
	const toolEntries: readonly McpToolEntry[] = [
		{ name: SAVE_LINK_TOOL.name, sortOrder: "not-recorded", run: runSaveLink },
		{ name: SAVE_LINKS_TOOL.name, sortOrder: "not-recorded", run: runSaveLinks },
		{ name: LIST_READLISTS_TOOL.name, sortOrder: "not-recorded", run: (_rawArgs, context) => runListReadlists(context) },
		{ name: LIST_READLIST_ARTICLES_TOOL.name, sortOrder: "recorded", run: runListReadlistArticles },
		{ name: LIST_READLIST_ARTICLES_LEGACY_NAME, sortOrder: "recorded", run: runListReadlistArticles },
		{ name: GET_ARTICLE_TOOL.name, sortOrder: "not-recorded", run: runGetArticle },
		{ name: GET_ARTICLE_CONTENT_TOOL.name, sortOrder: "not-recorded", run: runGetArticleContent },
		{ name: FIND_QUOTES_TOOL.name, sortOrder: "not-recorded", run: runFindQuotes },
		{ name: GET_ARTICLE_SUMMARY_LEGACY_NAME, sortOrder: "not-recorded", run: runGetArticleSummary },
		{ name: GET_RELATED_ARTICLES_LEGACY_NAME, sortOrder: "not-recorded", run: runGetRelatedArticles },
		{ name: CREATE_READLIST_TOOL.name, sortOrder: "not-recorded", run: runCreateReadlist },
		{ name: ADD_TO_READLIST_TOOL.name, sortOrder: "not-recorded", run: runAddToReadlist },
		{ name: MARK_AS_READ_TOOL.name, sortOrder: "not-recorded", run: runMarkAsRead },
		{ name: MARK_AS_UNREAD_TOOL.name, sortOrder: "not-recorded", run: runMarkAsUnread },
		{ name: GET_ARTICLE_DELETION_STEPS_TOOL.name, sortOrder: "not-recorded", run: () => runGetArticleDeletionSteps() },
		{ name: DELETE_ARTICLE_LEGACY_NAME, sortOrder: "not-recorded", run: () => runGetArticleDeletionSteps() },
		{ name: LIST_HIGHLIGHTS_TOOL.name, sortOrder: "not-recorded", run: runListHighlights },
		{ name: CREATE_HIGHLIGHT_TOOL.name, sortOrder: "not-recorded", run: runCreateHighlight },
	];
	const toolEntryByName = new Map(toolEntries.map((entry) => [entry.name, entry]));

	function guarded(failureMessage: string, record: () => void): void {
		try {
			record();
		} catch (error) {
			deps.logError(failureMessage, error instanceof Error ? error : undefined);
		}
	}

	function recordCall(call: McpToolCallRecord): void {
		guarded("MCP tool-call analytics failed", () => deps.recordToolCall(call));
	}

	function recordHandshake(handshake: McpHandshakeRecord): void {
		guarded("MCP handshake analytics failed", () => deps.recordHandshake(handshake));
	}

	function initializeRecord(params: unknown, context: McpRequestContext): McpHandshakeRecord {
		const declared = InitializeParams.parse(params);
		return {
			method: "initialize",
			userId: context.userId,
			oauthClientId: context.oauthClientId,
			clientProtocolVersion: declared.protocolVersion,
			clientName: declared.clientInfo.name,
			clientVersion: declared.clientInfo.version,
		};
	}

	async function handleToolsCall(
		id: JsonRpcId,
		params: unknown,
		context: McpRequestContext,
	): Promise<JsonRpcResponse> {
		const parsed = ToolCallParams.safeParse(params);
		if (!parsed.success) {
			recordCall({
				tool: UNKNOWN_MCP_TOOL,
				outcome: MCP_TOOL_OUTCOMES.invalidParams,
				userId: context.userId,
				oauthClientId: context.oauthClientId,
			});
			return failure(
				id,
				-32602,
				"Invalid params: expected { name, arguments }",
			);
		}

		let access: ToolAccess;
		try {
			access = await deps.resolveToolAccess(context.userId);
		} catch (error) {
			deps.logError(
				"MCP subscription access check failed",
				error instanceof Error ? error : undefined,
			);
			access = UNVERIFIED_ACCESS;
		}

		const rawArgs = parsed.data.arguments ?? {};
		const entry = toolEntryByName.get(parsed.data.name);
		const submittedUrl = submittedSaveUrl(parsed.data.name, rawArgs);
		const sortOrder = entry?.sortOrder === "recorded" ? requestedSortOrder(rawArgs) : undefined;
		const record = (outcome: McpToolOutcome, linkSaves?: McpToolCallRecord["linkSaves"]): void => {
			recordCall({
				tool: parsed.data.name,
				outcome,
				userId: context.userId,
				oauthClientId: context.oauthClientId,
				...(submittedUrl === undefined ? {} : { submittedUrl }),
				...(linkSaves === undefined ? {} : { linkSaves }),
				...(sortOrder === undefined ? {} : { sortOrder }),
			});
		};

		const refusalPhrases = WRITES_REFUSED_ON_FAILED_CHECK.get(parsed.data.name);
		if (access.state !== "ok" && refusalPhrases !== undefined) {
			record(GATE_OUTCOMES[access.state]);
			return success(id, toolError(toolRefusalMessage({ phrases: refusalPhrases })));
		}

		if (!entry) {
			record(MCP_TOOL_OUTCOMES.unknownTool);
			return failure(id, -32602, `Unknown tool: ${parsed.data.name}`);
		}

		const paidFeatureRefusals = PAID_FEATURE_TOOLS.get(parsed.data.name);
		if (paidFeatureRefusals !== undefined) {
			if (access.state !== "ok") {
				record(GATE_OUTCOMES[access.state]);
				return success(id, toolError(paidFeatureRefusals.checkFailed));
			}
			if (!access.paidFeatures) {
				record(MCP_TOOL_OUTCOMES.paywalled);
				return success(id, toolError(paidFeatureRefusals.paidOnly));
			}
		}

		let calls: AllowanceNotice | undefined;
		function respond({ saveNotice: saves, linkSaves: _linkSaves, ...result }: MeteredResult): JsonRpcResponse {
			if (!calls && !saves) return success(id, result);
			const lines: string[] = [];
			if (saves) lines.push(`New saves left today: ${saves.remaining}. Resets ${saves.resetsAt}.`);
			if (calls) lines.push(`Tool calls left today: ${calls.remaining}. Resets ${calls.resetsAt}.`);
			const allowances = { saves, calls };
			const exhausted = saves?.remaining === 0 || calls?.remaining === 0;
			const links: { title: string; href: string }[] = [];
			if (exhausted) {
				const href = new URL(withInternalTracking("/free-read-it-later-app", { source: "mcp", content: "daily-limits" }), deps.appOrigin).href;
				links.push({ title: "Plan limits", href });
				lines.push(`Plan limits: ${href}`);
			}
			function annotated(reply: MeteredResult): MeteredResult {
				const payload = isRecord(reply.structuredContent) ? reply.structuredContent : {};
				return {
					...reply,
					content: [...reply.content, { type: "text", text: lines.join(" ") }],
					structuredContent: { ...payload, allowances, ...(exhausted && { links }) },
				};
			}
			// The article can fit on its own but cross the response cap with the notice.
			const full = annotated(result);
			const fitted = fitOneMcpResponse(full);
			return success(id, fitted === full ? full : annotated(fitted));
		}
		if (access.state === "ok" && access.dailyLimited) {
			const allowance = await deps.claimRateLimitUnits({ bucket: "mcp-call", requested: 1, key: context.userId, rule: deps.mcpCallRule });
			calls = allowance.notice;
			if (!allowance.granted) {
				record(MCP_TOOL_OUTCOMES.dailyLimit);
				return respond(toolError("You've reached today's limit of tool calls. Try again tomorrow."));
			}
		}

		const result = await entry.run(rawArgs, context);

		record(result.isError ? MCP_TOOL_OUTCOMES.error : MCP_TOOL_OUTCOMES.ok, result.linkSaves);
		return respond(result);
	}

	return {
		handle: async (message, context) => {
			const parsed = EnvelopeSchema.safeParse(message);
			if (!parsed.success) {
				return failure(extractId(message), -32600, "Invalid Request");
			}

			// A JSON-RPC notification omits `id` entirely and never gets a reply;
			// a request (even one with `id: null`) does. Presence, not value, is
			// the discriminator.
			const isNotification = !(
				isRecord(message) && Object.hasOwn(message, "id")
			);
			if (isNotification) return undefined;

			const id = parsed.data.id ?? null;
			switch (parsed.data.method) {
				case "initialize":
					recordHandshake(initializeRecord(parsed.data.params, context));
					return success(id, initializeResult());
				case "ping":
					return success(id, {});
				case "tools/list":
					recordHandshake({
						method: "tools/list",
						userId: context.userId,
						oauthClientId: context.oauthClientId,
						toolCount: TOOL_DEFINITIONS.length,
						uaClient: context.uaClient,
					});
					return success(id, toolsList());
				case "tools/call":
					return handleToolsCall(id, parsed.data.params, context);
				default:
					return failure(id, -32601, `Method not found: ${parsed.data.method}`);
			}
		},
	};
}
