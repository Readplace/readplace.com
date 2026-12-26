export interface MeasuredBox {
	x: number;
	y: number;
	width: number;
	height: number;
}

export function measureBoxes(selectors: readonly string[]): MeasuredBox[] {
	return selectors.map((selector) => {
		const element = document.querySelector(selector);
		if (!element) throw new Error(`"${selector}" must be laid out to be measured`);
		const { x, y, width, height } = element.getBoundingClientRect();
		return { x, y, width, height };
	});
}

export function measureContentBox(selector: string): MeasuredBox {
	const element = document.querySelector(selector);
	if (!element) throw new Error(`"${selector}" must be laid out to be measured`);
	const box = element.getBoundingClientRect();
	const style = getComputedStyle(element);
	const inset = (side: "top" | "right" | "bottom" | "left") =>
		Number.parseFloat(style.getPropertyValue(`border-${side}-width`)) +
		Number.parseFloat(style.getPropertyValue(`padding-${side}`));
	return {
		x: box.x + inset("left"),
		y: box.y + inset("top"),
		width: box.width - inset("left") - inset("right"),
		height: box.height - inset("top") - inset("bottom"),
	};
}

export interface TextFit {
	needed: number;
	painted: number;
	height: number;
}

export function measureTextFit(selector: string): TextFit {
	const element = document.querySelector(selector);
	if (!element) throw new Error(`"${selector}" must be laid out to be measured`);
	return { needed: element.scrollWidth, painted: element.clientWidth, height: element.getBoundingClientRect().height };
}

export function resolveColourTokens(tokens: readonly string[]): string[] {
	const probe = document.createElement("span");
	document.body.append(probe);
	const colours = tokens.map((token) => {
		probe.style.color = `var(${token})`;
		return getComputedStyle(probe).color;
	});
	probe.remove();
	return colours;
}

export function pageOverflowsSideways(): boolean {
	return document.documentElement.scrollWidth > document.documentElement.clientWidth;
}

export function wordsSplitAcrossLines(selector: string): string[] {
	return [...document.querySelectorAll(selector)].flatMap((element) =>
		[...element.childNodes].flatMap((node) =>
			node instanceof Text
				? [...node.data.matchAll(/\S+/g)].flatMap(({ 0: word, index }) => {
						const range = document.createRange();
						range.setStart(node, index);
						range.setEnd(node, index + word.length);
						return new Set([...range.getClientRects()].map(({ top }) => top)).size > 1 ? [word] : [];
					})
				: [],
		),
	);
}

export function neutraliseVolatileChrome(input: {
	volatile: readonly string[];
	times: readonly string[];
}): void {
	for (const selector of input.volatile) document.querySelector(selector)?.remove();
	const times = document.querySelectorAll(".readlist-article__time");
	for (const [index, time] of times.entries()) {
		time.textContent = input.times[index] ?? "";
	}
}
