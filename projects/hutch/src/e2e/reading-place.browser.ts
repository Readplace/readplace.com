export function blockTopFromEdge(selector: string): number {
	const element = document.querySelector(selector);
	if (!element) throw new Error(`"${selector}" must be on the page to be measured`);
	const edge = Number.parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop);
	return element.getBoundingClientRect().top - edge;
}

export function focusOrder(selector: string): { focused: boolean; outline: string } {
	const element = document.querySelector(selector);
	if (!element) throw new Error(`"${selector}" must be on the page to hold the focus`);
	return { focused: document.activeElement === element, outline: getComputedStyle(element).outlineStyle };
}
