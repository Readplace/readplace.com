import assert from "node:assert";

/** What invoking the operation does. An `appOnly` operation exists
 * so an assistant can answer the request, but it changes nothing: the user
 * performs it in the Readplace app. */
export type McpOperationEffect = "save" | "read" | "update" | "appOnly";

interface McpOperationShape {
	readonly name: string;
	readonly title: string;
	readonly description: string;
	readonly summary: string;
	readonly effect: McpOperationEffect;
}

const ARTICLE_LINK_GUIDANCE =
	"Saved-article results expose `url` for the user's private Readplace reader. Always link `url` when showing or recommending an article.";

/**
 * The Readplace MCP operation vocabulary: the one list every agent-facing
 * surface reads from — the MCP server's `tools/list`, the connection guide, and
 * the machine-readable docs an assistant fetches before it connects.
 *
 * `description` is what an agent reads over the wire and is a published
 * contract; `summary` is the one-line phrasing the guide and the docs render.
 */
export const MCP_OPERATIONS = [
	{
		name: "save_link",
		title: "Save a link to Readplace",
		description:
			"Save a web page (article, blog post, or PDF) to the user's Readplace reading list so they can read it later. The page's title, excerpt, and reader view are fetched in the background after saving. A successful save returns its private reader URL. Pass `readlists` — ids from list_readlists — to file the save into those readlists as well as All. " +
			ARTICLE_LINK_GUIDANCE,
		summary:
			"saves a URL to the user's readlist; the title, excerpt, and clean reader view fill in moments later.",
		effect: "save",
	},
	{
		name: "save_links",
		title: "Save several links to Readplace",
		description:
			"Save several web pages to the user's Readplace reading list in one call. Use it when the user asks to save several links, such as the sources of an answer. Pass `urls` in the order the answer cites them; the first ends at the top. One result per link, in the same order: saved, already saved, or not saved and why. Tell the user which links were not saved. Name each source as your answer does: a new link's title can be a placeholder until its page loads. If no result comes back, send the same list again: nothing is saved twice. " +
			ARTICLE_LINK_GUIDANCE,
		summary:
			"saves several links in one call, such as the sources of an answer, with a result for each one.",
		effect: "save",
	},
	{
		name: "list_readlists",
		title: "List the user's readlists",
		description:
			"List the user's Readplace readlists. Each entry carries an opaque `id` and the `name` the user gave it, and the first is All, the built-in readlist that receives every save. An article removed from All can still belong to another readlist. Pass an `id` to list_readlist_articles to list only that readlist, to save_link to file a new save into it, or to add_to_readlist to file an article that is already saved. Read the id from here rather than deriving one from a name.",
		summary: "lists the user's readlists, each with the opaque id every other tool takes.",
		effect: "read",
	},
	{
		name: "list_readlist_articles",
		title: "List saved articles",
		description:
			"List the pages the user has saved to their Readplace reading list. With no `readlist`, returns every saved page once, combined across every readlist the user owns — a page filed into several readlists appears a single time. Pass a `readlist` id from list_readlists — including All, the built-in readlist that receives every save — to list only that one. Optionally filter to unread or already-read items. Each item includes an `id` you can pass to get_article or get_article_content, and the readlists it sits in. Use `limit` and the `nextCursor` from a previous result to page through a long list. " +
			ARTICLE_LINK_GUIDANCE,
		summary:
			"lists what the user has saved, unique across every readlist by default, or narrowed to one readlist (including All), filtered to unread or already-read.",
		effect: "read",
	},
	{
		name: "get_article",
		title: "Get a saved article",
		description:
			"Return the full metadata (title, site, excerpt, word count, estimated read time, status, saved/read dates, and the readlists it sits in) for one saved article, looked up by the id from a list_readlist_articles result. " +
			ARTICLE_LINK_GUIDANCE,
		summary: "returns one saved article's details, including the readlists it sits in.",
		effect: "read",
	},
	{
		name: "get_article_content",
		title: "Get a saved article's reader view",
		description:
			"Return the cleaned, readable HTML of one saved article, looked up by id. If the reader view is still being fetched, reports that it is not ready yet rather than failing. Use get_article when the user wants a link to open: its `url` opens the private Readplace reader.",
		summary: "returns one saved article's clean reader text.",
		effect: "read",
	},
	{
		name: "find_quotes",
		title: "Find quotes in a saved article",
		description:
			"Find quotes in the saved text of one article. Use it when the user asks what in a source backs a claim, or whether it does. First read it with get_article_content, pick the passage behind each claim yourself, and send the passages copied exactly. If the source contradicts a claim, pick that passage and tell the user it says the opposite. One result per quote, in the same order: the passage from the saved text, or not found. It compares words only and does not judge whether a passage supports a claim, so tell the user that you picked the passages. If a quote is not found, copy the passage again, once, and never show the user a quote that was not found. It saves nothing; if the user asks to keep a passage, use create_highlight. " +
			ARTICLE_LINK_GUIDANCE,
		summary:
			"finds quoted words in the saved text of one article, or says they are not there.",
		effect: "read",
	},
	{
		name: "create_readlist",
		title: "Create a readlist",
		description:
			"Create a readlist in the user's Readplace account under a name they choose, and return its opaque id for the other tools. A name a readlist already carries returns that readlist rather than making a second one, so calling this twice with the same name is safe. A user can keep a limited number of named readlists beside All; past that, creating one is refused and nothing changes.",
		summary: "creates a readlist under a name the user chooses and returns its id.",
		effect: "update",
	},
	{
		name: "add_to_readlist",
		title: "Add a saved article to a readlist",
		description:
			"File one already-saved article into one of the user's readlists, looked up by the id from a list_readlist_articles result. Pass either `readlist` — an id from list_readlists — or `create_name`, a name to file it under, which is created when no readlist carries it yet and reused when one does. Pass exactly one of the two. The article stays everywhere it already is; this adds it, it does not move it. " +
			ARTICLE_LINK_GUIDANCE,
		summary:
			"files one saved article into a readlist, named by id or by a name it reuses or creates.",
		effect: "update",
	},
	{
		name: "mark_as_read",
		title: "Mark a saved article read",
		description:
			"Mark one saved article read in the user's Readplace readlist, looked up by the id from a list_readlist_articles result. The article stays in the readlist and leaves the unread list. An article the user filed into more than one readlist is marked read in every one of them, not just the first. Marking an already-read article read again changes nothing. Do this when the user has read the piece or asks you to — a summary you produced is not the same as the user reading it. " +
			ARTICLE_LINK_GUIDANCE,
		summary:
			"marks one saved article read in every readlist it is on; it stays in the readlist and leaves the unread list.",
		effect: "update",
	},
	{
		name: "mark_as_unread",
		title: "Mark a saved article unread",
		description:
			"Mark one saved article unread in the user's Readplace readlist, looked up by the id from a list_readlist_articles result. It returns to the unread list and its read date is cleared, in every readlist the user filed it into. This is the undo for mark_as_read. " +
			ARTICLE_LINK_GUIDANCE,
		summary:
			"marks one saved article unread again in every readlist it is on; the undo for mark_as_read.",
		effect: "update",
	},
	{
		name: "get_article_deletion_steps",
		title: "Get the steps to delete a saved article in the Readplace app",
		description:
			"Return the steps for the user to delete a saved article themselves in the Readplace app, with a link to their readlist. Use this when the user asks you to delete or remove a saved article. Calling it changes nothing: deleting is done by the user in the app, never by the assistant.",
		summary: "answers with a note pointing the user to the app; deleting stays in Readplace.",
		effect: "appOnly",
	},
	{
		name: "list_highlights",
		title: "List highlights in a saved article",
		description:
			"List the user's highlights and notes in one saved article, by the id from list_readlist_articles, in reading order. A highlight whose passage is gone from the current version is listed as not found. " +
			ARTICLE_LINK_GUIDANCE,
		summary: "returns the user's highlights and notes in one saved article.",
		effect: "read",
	},
	{
		name: "create_highlight",
		title: "Highlight a passage in a saved article",
		description:
			"Highlight a passage in one saved article by quoting it exactly as get_article_content shows it, optionally with a note. Pass text_before only when the quote appears more than once. A quote that is not in the article is refused and nothing is saved. A quote that overlaps or touches one of the user's highlights extends that highlight and adds the note to it; the result says merged and carries its new id. " +
			ARTICLE_LINK_GUIDANCE,
		summary:
			"highlights a quoted passage in one saved article, with an optional note.",
		effect: "update",
	},
] as const satisfies readonly McpOperationShape[];

export type McpOperation = (typeof MCP_OPERATIONS)[number];
export type McpOperationName = McpOperation["name"];

/** The public metadata an MCP client sees in `tools/list`. The server pairs it
 * with the operation's input schema and annotations. */
export function mcpOperationMetadata(name: McpOperationName): {
	name: McpOperationName;
	title: string;
	description: string;
} {
	const operation = MCP_OPERATIONS.find((candidate) => candidate.name === name);
	assert(operation, `Unknown MCP operation: ${name}`);
	return {
		name: operation.name,
		title: operation.title,
		description: operation.description,
	};
}

export function mcpOperationsWithEffect(
	effect: McpOperationEffect,
): readonly McpOperation[] {
	return MCP_OPERATIONS.filter((operation) => operation.effect === effect);
}
