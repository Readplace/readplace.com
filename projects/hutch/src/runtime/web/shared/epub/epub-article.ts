import { type ItemMedia, offersEpubDownload } from "@packages/domain/article";
import { parseEmailIssueArticleUrl } from "@packages/domain/inbox";

export function isEpubArticle(article: {
	url: string;
	purgedAt?: Date;
	media?: Pick<ItemMedia, "kind">;
}): boolean {
	return (
		article.purgedAt === undefined &&
		parseEmailIssueArticleUrl(article.url) === undefined &&
		offersEpubDownload(article)
	);
}
