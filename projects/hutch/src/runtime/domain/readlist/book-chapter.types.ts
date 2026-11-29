import type { ArticleBody, ArticleDestinationUrl } from "@packages/domain/article";
import type { GeneratedSummary } from "@packages/provider-contracts/article-summary";

export interface ArticleFrontMatter {
	title: string;
	siteName: string;
	sourceUrl: ArticleDestinationUrl;
	excerpt: string;
	summary: GeneratedSummary | undefined;
}

export type BookChapter = ArticleFrontMatter & { articleUrl: string; contentHtml: ArticleBody };
