import type { Minutes } from "./article.types";

export interface DisplayableReadTime {
	value: string;
	label: string;
}

export function readTimeMinutes(article: {
	metadata: { wordCount: number };
	estimatedReadTime: Minutes;
}): Minutes | undefined {
	if (article.metadata.wordCount <= 0) {
		return undefined;
	}
	return article.estimatedReadTime;
}
