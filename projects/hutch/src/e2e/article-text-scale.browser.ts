export interface SideRoom {
	selector: string;
	overflow: number;
}

export function scaleArticleText(scale: number): void {
	for (const main of document.querySelectorAll("main")) {
		main.style.setProperty("--article-text-scale", String(scale));
	}
}

export function fontSizesOf(selectors: readonly string[]): number[] {
	return selectors.map((selector) => {
		const [element, pseudo] = selector.split("::");
		const found = document.querySelector(element);
		if (!found) throw new Error(`"${selector}" must be on the page to be measured`);
		return Number.parseFloat(getComputedStyle(found, pseudo === undefined ? null : `::${pseudo}`).fontSize);
	});
}

export function sidewaysOverflowOf(selectors: readonly string[]): SideRoom[] {
	return selectors.map((selector) => {
		const found = document.querySelector(selector);
		if (!found) throw new Error(`"${selector}" must be on the page to be measured`);
		return { selector, overflow: Math.max(0, found.scrollWidth - found.clientWidth) };
	});
}
