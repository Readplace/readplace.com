import { z } from "zod";
import { parseEmailIssueArticleUrl } from "../inbox/email-issue-url";
import { projectEmailIssueHtml } from "../inbox/project-email-issue";
import type { UserId } from "../user";
import { isNonArticleHost } from "./non-article-host";
import { mayReadItem, type Viewer } from "./private-item-access";

const ArticleBodySchema = z.string().brand<"ArticleBody">();
export type ArticleBody = z.infer<typeof ArticleBodySchema>;

export type StoredArticleBody =
	| { readonly kind: "article"; readonly body: ArticleBody }
	| { readonly kind: "missing" }
	| { readonly kind: "not-an-article" };

export function storedArticleBody(stored: {
	url: string;
	html: string | undefined;
	viewer: Viewer;
	ownerUserId: UserId | undefined;
}): StoredArticleBody {
	if (isNonArticleHost(stored.url)) return { kind: "not-an-article" };
	if (!mayReadItem(stored)) return { kind: "not-an-article" };
	if (!stored.html) return { kind: "missing" };
	const html = parseEmailIssueArticleUrl(stored.url) === undefined ? stored.html : projectEmailIssueHtml(stored.html);
	return { kind: "article", body: ArticleBodySchema.parse(html) };
}
