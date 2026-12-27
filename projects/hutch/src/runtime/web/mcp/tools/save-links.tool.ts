import type { McpRequestContext, McpServerDeps, SaveLinkOutcome } from "../mcp-ports.types";
import { SAVE_LINKS_MAX_URLS, SAVE_LINKS_TOOL, SaveLinksArgs } from "../tool-definitions";
import { type MeteredResult, type ToolOutputs, data, toolError } from "../tool-result";

const BAD_LIST = `save_links takes \`urls\`, a list of 1 to ${SAVE_LINKS_MAX_URLS} links. Nothing was saved. Send a longer list in parts, the last part first.`;

const HELD = {
	saved: "Saved",
	already_saved: "Already saved, now at the top and unread:",
} as const;

const NOT_SAVED = {
	invalid_link: "Not saved: Readplace can't save this address. It saves public http and https links only.",
	daily_limit: "Not saved: you've reached today's limit for new saves.",
} as const;

const FAILED = "May not be saved: something went wrong on Readplace's side. Send this link again.";

const LOADING = "New links load in the background. Most are ready to read within 2 minutes.";

function headline({ held, total, alreadyThere }: { held: number; total: number; alreadyThere: number }): string {
	const saved = `Saved ${held} of ${total} ${total === 1 ? "link" : "links"} to your Readplace readlist.`;
	if (alreadyThere === 0) return saved;
	return `${saved} ${alreadyThere} of them ${alreadyThere === 1 ? "was" : "were"} already there.`;
}

export function initSaveLinksTool(
	deps: Pick<McpServerDeps, "saveLinks">,
	{ privateArticleUrl, unexpectedFailure }: Pick<ToolOutputs, "privateArticleUrl" | "unexpectedFailure">,
) {
	function replyFor(outcome: SaveLinkOutcome) {
		if (outcome.status === "failed") return { line: FAILED, result: outcome };
		if (outcome.status === "not_saved") return { line: NOT_SAVED[outcome.reason], result: outcome };
		const url = privateArticleUrl({ articleId: outcome.id });
		return { line: `${HELD[outcome.status]} "${outcome.title || url}". Read in Readplace: ${url}`, result: { ...outcome, url } };
	}

	async function runSaveLinks(rawArgs: unknown, context: McpRequestContext): Promise<MeteredResult> {
		const args = SaveLinksArgs.safeParse(rawArgs);
		if (!args.success) return toolError(BAD_LIST);
		try {
			const answer = await deps.saveLinks({
				userId: context.userId,
				urls: args.data.urls,
				oauthClientId: context.oauthClientId,
			});
			if (!answer.ok) return toolError(answer.message);
			const { links, notice } = answer;
			const outcomes = links.map(({ outcome }) => outcome);
			if (outcomes.some((outcome) => outcome.status === "not_saved" && outcome.reason === "daily_limit")) context.recordSaveRefused();

			const replies = outcomes.map(replyFor);
			const held = outcomes.filter((outcome) => "id" in outcome).length;
			const alreadyThere = links.filter(({ repeat, outcome }) => !repeat && outcome.status === "already_saved").length;
			const lines = [
				headline({ held, total: links.length, alreadyThere }),
				...replies.map(({ line }, index) => `${index + 1}. ${line}`),
				...(outcomes.some(({ status }) => status === "saved") ? [LOADING] : []),
			];
			return {
				...data(lines.join("\n"), { results: replies.map(({ result }, index) => ({ position: index + 1, ...result })) }),
				...(held === 0 && { isError: true }),
				...(notice && { saveNotice: notice }),
				linkSaves: links.flatMap(({ url, repeat, outcome }) => (repeat ? [] : [{ url, saved: "id" in outcome }])),
			};
		} catch (error) {
			return unexpectedFailure(SAVE_LINKS_TOOL.name, error, "save the links");
		}
	}

	return { runSaveLinks };
}
