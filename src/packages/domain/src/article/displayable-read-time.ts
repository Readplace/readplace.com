import type { Minutes } from "./article.types";

export interface DisplayableReadTime {
	value: string;
	label: string;
}

export function readTimeLabel(minutes: Minutes): string {
	const hours = Math.floor(minutes / 60);
	const rest = minutes % 60;
	if (hours === 0) return `${rest} min read`;
	if (rest === 0) return `${hours}h read`;
	return `${hours}h ${rest}m read`;
}

export function displayableReadTime(
	article: { metadata: { wordCount: number }; estimatedReadTime: Minutes },
): DisplayableReadTime | undefined {
	if (article.metadata.wordCount <= 0) {
		return undefined;
	}
	return {
		value: String(article.estimatedReadTime),
		label: readTimeLabel(article.estimatedReadTime),
	};
}
