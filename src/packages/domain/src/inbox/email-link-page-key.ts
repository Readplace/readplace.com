import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";

const NATIONBUILDER_EMAIL_TOKEN = /^[0-9a-f]{40}$/i;
const NATIONBUILDER_CLICK_COUNTER = /^\d+$/;

function isNationBuilderEmailLink(params: URLSearchParams): boolean {
	return (
		NATIONBUILDER_EMAIL_TOKEN.test(params.get("e") ?? "") &&
		params.get("utm_medium") === "email" &&
		NATIONBUILDER_CLICK_COUNTER.test(params.get("n") ?? "")
	);
}

export function emailLinkPageKey(url: string): string {
	const page = new URL(url);
	if (isNationBuilderEmailLink(page.searchParams)) page.searchParams.delete("n");
	return ArticleResourceUniqueId.parse(page.href).value;
}
