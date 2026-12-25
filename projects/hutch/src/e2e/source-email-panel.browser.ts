import type { MeasuredBox } from "./page-measurements.browser";

export interface PanelPlacement {
	trigger: MeasuredBox;
	panel: MeasuredBox;
	viewport: { width: number; height: number };
	scrollsInside: boolean;
	widerThanItself: boolean;
}

export function measurePanelPlacement(input: { trigger: string; panel: string }): PanelPlacement {
	const [trigger, panel] = [input.trigger, input.panel].map((selector) => {
		const element = document.querySelector(selector);
		if (!element) throw new Error(`"${selector}" must be laid out to be measured`);
		return element;
	});
	const boxOf = (element: Element): MeasuredBox => {
		const { x, y, width, height } = element.getBoundingClientRect();
		return { x, y, width, height };
	};
	return {
		trigger: boxOf(trigger),
		panel: boxOf(panel),
		viewport: { width: document.documentElement.clientWidth, height: window.innerHeight },
		scrollsInside: panel.scrollHeight > panel.clientHeight,
		widerThanItself: panel.scrollWidth > panel.clientWidth,
	};
}

export function panelPartsMissedByAHit(panelSelector: string): string[] {
	const panel = document.querySelector(panelSelector);
	if (!panel) throw new Error(`"${panelSelector}" must be open to be hit`);
	const inset = 2;
	const missed: string[] = [];
	for (const part of panel.querySelectorAll("p, dt, dd, a")) {
		const box = part.getBoundingClientRect();
		const points = [
			[box.left + inset, box.top + inset],
			[box.right - inset, box.top + inset],
			[box.left + box.width / 2, box.top + box.height / 2],
			[box.left + inset, box.bottom - inset],
			[box.right - inset, box.bottom - inset],
		];
		for (const [x, y] of points) {
			const hit = document.elementFromPoint(x, y);
			if (!part.contains(hit)) missed.push(`${part.localName} "${part.textContent?.trim()}" at ${Math.round(x)},${Math.round(y)} hits ${hit?.localName ?? "nothing"}`);
		}
	}
	return missed;
}
