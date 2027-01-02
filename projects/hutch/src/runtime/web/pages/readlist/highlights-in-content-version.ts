import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import type { Highlight, SavedArticle } from "@packages/domain/article";
import type { UserId } from "@packages/domain/user";
import type { LogError } from "@packages/logger";
import type { ListArticleHighlights } from "@packages/provider-contracts/highlights";
import { type BuiltInOAuthClientId, isBuiltInOAuthClientId } from "@packages/supported-clients";

const COPY_HOLDS_HIGHLIGHTS_BY_OAUTH_ID = {
	"hutch-chrome-extension": false,
	"hutch-firefox-extension": false,
	"ios-app": false,
	"android-app": false,
	"obsidian-plugin": true,
} as const satisfies Record<BuiltInOAuthClientId, boolean>;

function copyHoldsHighlights(oauthClientId: string | undefined): boolean {
	if (oauthClientId === undefined || !isBuiltInOAuthClientId(oauthClientId)) return false;
	return COPY_HOLDS_HIGHLIGHTS_BY_OAUTH_ID[oauthClientId];
}

export async function loadHighlightsInContentVersion(
	deps: { listArticleHighlights: ListArticleHighlights; logError: LogError },
	input: { oauthClientId: string | undefined; userId: UserId; articles: readonly SavedArticle[] },
): Promise<ReadonlyMap<string, readonly Highlight[]>> {
	if (!copyHoldsHighlights(input.oauthClientId)) return new Map();
	const highlightsOf = async (article: SavedArticle): Promise<readonly Highlight[]> => {
		try {
			return await deps.listArticleHighlights({
				userId: input.userId,
				url: ArticleResourceUniqueId.parse(article.url).value,
			});
		} catch (error) {
			deps.logError(
				"Failed to load an article's highlights for its listed version",
				error instanceof Error ? error : undefined,
			);
			return [];
		}
	};
	return new Map(
		await Promise.all(
			input.articles
				.filter((article) => article.bookmark === undefined)
				.map(async (article) => [article.url, await highlightsOf(article)] as const),
		),
	);
}
