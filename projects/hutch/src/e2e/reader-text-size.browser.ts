export interface TextMetrics {
	text: number;
	title: number;
	titleLineHeight: number;
	table: string;
	label: string;
}

export function textMetricsOf(selectors: { text: string; title: string; table: string; cell: string }): TextMetrics {
	const styleOf = (selector: string, pseudo?: string) => {
		const element = document.querySelector(selector);
		if (!element) throw new Error(`"${selector}" must be on the page to be measured`);
		return getComputedStyle(element, pseudo);
	};
	return {
		text: Number.parseFloat(styleOf(selectors.text).fontSize),
		title: Number.parseFloat(styleOf(selectors.title).fontSize),
		titleLineHeight: Number.parseFloat(styleOf(selectors.title).lineHeight),
		table: styleOf(selectors.table).display,
		label: styleOf(selectors.cell, "::before").content,
	};
}

export function scrollToShareOf(input: { selector: string; share: number }): void {
	const element = document.querySelector(input.selector);
	if (!element) throw new Error(`"${input.selector}" must be on the page to scroll to`);
	const edge = Number.parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop);
	const box = element.getBoundingClientRect();
	window.scrollBy({ top: box.top + input.share * box.height - edge, behavior: "instant" });
}

export function shareAboveEdge(selector: string): number {
	const element = document.querySelector(selector);
	if (!element) throw new Error(`"${selector}" must be on the page to be measured`);
	const edge = Number.parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop);
	const box = element.getBoundingClientRect();
	return (edge - box.top) / box.height;
}
