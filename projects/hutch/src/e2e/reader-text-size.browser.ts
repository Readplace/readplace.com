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
