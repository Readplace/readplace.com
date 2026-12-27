import type { AuthenticatedUserId } from "@packages/domain/user";
import type { AppDependencies } from "../../server";
import type { McpServerDeps } from "./mcp-ports.types";
import { initMcpSaveLink } from "./mcp-save-link";
import { initMcpSaveLinks } from "./mcp-save-links";
import { initRecordMcpHandshake, initRecordMcpToolCall } from "./mcp-analytics";
import { initMcpArticleOperations } from "./article-operations";
import type { initMcpReadlistOperations } from "./readlist-operations";
import type { initMcpHighlightOperations } from "./highlight-operations";

interface AccessDenied {
	readonly status: "access_denied";
	readonly message: string;
}

export function mcpServerDependenciesFrom(
	deps: Pick<AppDependencies, "now" | "logError" | "findReadlistArticles" | "findArticlesByUser" | "findArticlesAcrossReadlists" | "readArticleContent" | "findArticleCrawlStatus" | "findGeneratedSummary" | "findRelatedArticles" | "updateArticleStatusAcrossReadlists" | "recordEngagementActivity" | "refreshArticleIfStale" | "findSavedUrls" | "allocateSavedAtSequence" | "baseUrl" | "claimRateLimitUnits" | "rateLimitRules">,
	built: {
		appOrigin: McpServerDeps["appOrigin"];
		resolveToolAccess: McpServerDeps["resolveToolAccess"];
		readlistOperations: ReturnType<typeof initMcpReadlistOperations>;
		highlightOperations: ReturnType<typeof initMcpHighlightOperations>;
		recordUngatedAnalyticsEvent: Parameters<typeof initRecordMcpToolCall>[0]["recordUngatedAnalyticsEvent"];
		resolveOwnedArticle: Parameters<typeof initMcpArticleOperations>[0]["resolveOwnedArticle"];
	} & Pick<
		Parameters<typeof initMcpSaveLink>[0],
		"resolveSaveAccess" | "claimDailySaves" | "validateNewSaveUrl" | "resolveMcpSaveProvenance" | "saveArticleAtReadlistTop" | "fileArticleIntoReadlist" | "resolveReadlistMembership"
	> & Pick<Parameters<typeof initMcpSaveLinks>[0], "saveArticleFromUrlWithoutActivity">,
): McpServerDeps {
	const {
		appOrigin,
		resolveToolAccess,
		readlistOperations,
		highlightOperations,
		resolveSaveAccess,
		claimDailySaves,
		recordUngatedAnalyticsEvent,
		validateNewSaveUrl,
		resolveMcpSaveProvenance,
		saveArticleAtReadlistTop,
		saveArticleFromUrlWithoutActivity,
		fileArticleIntoReadlist,
		resolveReadlistMembership,
		resolveOwnedArticle,
	} = built;
	function gated<Params extends { userId: AuthenticatedUserId }, Result>(
		op: (params: Params) => Promise<Result>,
	): (params: Params) => Promise<Result | AccessDenied> {
		return async (params) => {
			const access = await resolveSaveAccess(params.userId);
			if (!access.allowed) return { status: "access_denied", message: access.message };
			return op(params);
		};
	}
	return {
		appOrigin,
		resolveToolAccess,
		claimRateLimitUnits: deps.claimRateLimitUnits,
		mcpCallRule: deps.rateLimitRules.mcpCall,
		listReadlists: readlistOperations.listReadlists,
		createReadlist: gated(readlistOperations.createReadlist),
		addToReadlist: gated(readlistOperations.addToReadlist),
		recordToolCall: initRecordMcpToolCall({
			recordUngatedAnalyticsEvent,
			now: deps.now,
		}),
		recordHandshake: initRecordMcpHandshake({
			recordUngatedAnalyticsEvent,
			now: deps.now,
		}),
		logError: deps.logError,
		findQuotes: highlightOperations.findQuotes,
		listHighlights: highlightOperations.listHighlights,
		createHighlight: gated(highlightOperations.createHighlight),
		saveLink: initMcpSaveLink({
			now: deps.now,
			resolveSaveAccess,
			claimDailySaves,
			validateNewSaveUrl,
			refreshArticleIfStale: deps.refreshArticleIfStale,
			resolveMcpSaveProvenance,
			saveArticleAtReadlistTop,
			fileArticleIntoReadlist,
			resolveReadlistMembership,
			logError: deps.logError,
			baseUrl: deps.baseUrl,
		}),
		saveLinks: initMcpSaveLinks({
			now: deps.now,
			resolveSaveAccess,
			validateNewSaveUrl,
			refreshArticleIfStale: deps.refreshArticleIfStale,
			findSavedUrls: deps.findSavedUrls,
			claimDailySaves,
			resolveMcpSaveProvenance,
			allocateSavedAtSequence: deps.allocateSavedAtSequence,
			saveArticleFromUrlWithoutActivity,
			recordEngagementActivity: deps.recordEngagementActivity,
			logError: deps.logError,
		}),
		...initMcpArticleOperations({
			resolveOwnedArticle,
			resolveReadlistMembership,
			findReadlistArticles: deps.findReadlistArticles,
			findArticlesByUser: deps.findArticlesByUser,
			findArticlesAcrossReadlists: deps.findArticlesAcrossReadlists,
			readArticleContent: deps.readArticleContent,
			findArticleCrawlStatus: deps.findArticleCrawlStatus,
			findGeneratedSummary: deps.findGeneratedSummary,
			findRelatedArticles: deps.findRelatedArticles,
			updateArticleStatusAcrossReadlists: deps.updateArticleStatusAcrossReadlists,
			recordEngagementActivity: deps.recordEngagementActivity,
			now: deps.now,
		}),
	};
}
