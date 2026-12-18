import assert from "node:assert";
import { newSaveAttemptId, type withNewSavePreparation } from "@packages/domain/article";
import { DEFAULT_READLIST_SLUG } from "@packages/domain/readlist";
import type { initFileArticleIntoReadlist, initSaveArticleAtReadlistTop } from "@packages/save-article";
import type { AppDependencies } from "../../server";
import { DailySaveLimitExceeded } from "@packages/provider-contracts/rate-limit";
import { committedSaveNotice, type ClaimDailySaves } from "../pages/readlist/daily-save-allowance";
import type { initResolveMcpSaveProvenance } from "../shared/save-provenance";
import type { McpServerDeps } from "./mcp-ports.types";
import type { initResolveReadlistMembership } from "./readlist-membership";
import type { initResolveSaveAccess } from "./save-access";

const dailySaveLimit = {
	ok: false,
	refused: "daily-save-limit",
	message: "You've reached today's limit for new saves. Links you already saved are still in your readlist.",
} as const;

export function initMcpSaveLink(
	deps: Pick<AppDependencies, "refreshArticleIfStale" | "logError" | "baseUrl" | "now"> & {
		resolveSaveAccess: ReturnType<typeof initResolveSaveAccess>;
		claimDailySaves: ClaimDailySaves;
		validateNewSaveUrl: ReturnType<typeof withNewSavePreparation>;
		resolveMcpSaveProvenance: ReturnType<typeof initResolveMcpSaveProvenance>;
		saveArticleAtReadlistTop: ReturnType<typeof initSaveArticleAtReadlistTop>;
		fileArticleIntoReadlist: ReturnType<typeof initFileArticleIntoReadlist>;
		resolveReadlistMembership: ReturnType<typeof initResolveReadlistMembership>;
	},
): McpServerDeps["saveLink"] {
	const {
		resolveSaveAccess,
		claimDailySaves,
		validateNewSaveUrl,
		resolveMcpSaveProvenance,
		saveArticleAtReadlistTop,
		fileArticleIntoReadlist,
		resolveReadlistMembership,
	} = deps;
	return async ({ userId, url, readlists, oauthClientId }) => {
		const personalPickAt = deps.now().toISOString();
		const access = await resolveSaveAccess(userId);
		if (!access.allowed) {
			return { ok: false, message: access.message };
		}
		const validation = validateNewSaveUrl(url);
		if (validation.status === "ERROR") {
			return { ok: false, message: validation.error.message };
		}
		const claim = await claimDailySaves({ userId, urls: [validation.url] });
		const allowance = claim.notice && { notice: claim.notice };
		if (claim.refused.length > 0) return { ...dailySaveLimit, ...allowance };
		try {
			const freshness = await deps.refreshArticleIfStale({ url: validation.url, requester: { account: userId } });
			const provenance = await resolveMcpSaveProvenance(oauthClientId);
			const saveAttemptId = newSaveAttemptId();
			const { saved, createdUserArticle } = await saveArticleAtReadlistTop({
				dailySaveCharge: claim.charges?.get(validation.url),
				saveAttemptId,
				userId,
				url: validation.url,
				freshness,
				...(freshness.action === "unresolved" ? { readlists } : {}),
				provenance,
				personalPickAt,
				saveTrigger: "manual",
			});
			for (const readlist of readlists) {
				if (freshness.action === "unresolved" || readlist === DEFAULT_READLIST_SLUG) continue;
				await fileArticleIntoReadlist({ userId, readlist, article: saved, provenance });
			}
			const membership = await resolveReadlistMembership({ userId, urls: [saved.url] });
			const filedInto = membership.get(saved.url);
			assert(filedInto, "a saved article must have readlist membership");
			const notice = committedSaveNotice(claim, Number(createdUserArticle));
			return {
				...(notice && { notice }),
				ok: true,
				id: saved.id.value,
				title: saved.metadata.title,
				filedInto,
			};
		} catch (error) {
			if (error instanceof DailySaveLimitExceeded) return { ...dailySaveLimit, ...allowance };
			deps.logError(
				"MCP save_link failed",
				error instanceof Error ? error : undefined,
			);
			return {
				ok: false,
				message: `Could not save the link — something went wrong on Readplace's side. Try again in a moment, or save it from your readlist at ${deps.baseUrl}/queue.`,
			};
		}
	};
}
