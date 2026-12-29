export interface BookPanelState {
	open: boolean;
	scrollY: number;
	openPopovers: number;
	rows: number;
	sections: number;
	moreSections: boolean;
	nextReadShown: boolean;
	reportUnderTextShown: boolean;
}

export function readBookPanel(): BookPanelState {
	const shown = (selector: string) =>
		Array.from(document.querySelectorAll(selector)).some((element) => element.getClientRects().length > 0);
	return {
		open: document.querySelector("#book-panel:popover-open") !== null,
		scrollY: Math.round(window.scrollY),
		openPopovers: document.querySelectorAll(":popover-open").length,
		rows: document.querySelectorAll(".highlights-rail__row").length,
		sections: document.querySelectorAll("[data-book-page]").length,
		moreSections: document.querySelector("[data-book-continue]") !== null,
		nextReadShown: shown(".next-read"),
		reportUnderTextShown: shown(".article-body__report"),
	};
}

export function scrollToOffset(offset: number): void {
	window.scrollTo({ top: offset, behavior: "instant" });
}

export function scrollToSelection(): void {
	const selected = window.getSelection()?.getRangeAt(0).startContainer.parentElement;
	if (!selected) throw new Error("scrollToSelection needs a selected passage");
	selected.scrollIntoView({ block: "start", behavior: "instant" });
}

export function scrollToEnd(): void {
	window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
}

export interface ToolbarFit {
	overflow: number;
	overlaps: boolean;
	tallest: number;
	tappable: boolean;
}

export function measureToolbarFit(): ToolbarFit {
	const toolbar = document.querySelector(".article-body__toolbar");
	const opener = document.querySelector(".article-body__book-panel-open");
	if (!toolbar || !opener) throw new Error("a book's reader renders its toolbar and panel button");
	const boxes = Array.from(document.querySelectorAll(".article-body__actions--top > *"), (element) =>
		element.getBoundingClientRect(),
	)
		.filter((box) => box.width > 0)
		.sort((a, b) => a.left - b.left);
	const bounds = toolbar.getBoundingClientRect();
	const button = opener.getBoundingClientRect();
	const hit = document.elementFromPoint(button.x + button.width / 2, button.y + button.height / 2);
	return {
		overflow: Math.max(
			...boxes.map((box) => box.right - bounds.right),
			...boxes.map((box) => bounds.left - box.left),
			document.documentElement.scrollWidth - window.innerWidth,
		),
		overlaps: boxes.slice(1).some((box, index) => box.left < boxes[index].right - 0.5),
		tallest: Math.max(...boxes.map((box) => box.height)),
		tappable: hit !== null && opener.contains(hit),
	};
}

export interface JumpLanding {
	markTop: number;
	toolbarBottom: number;
}

export function measureJump(exact: string): JumpLanding {
	const toolbar = document.querySelector(".article-body__toolbar");
	const mark = Array.from(document.querySelectorAll(".article-body__content mark")).find(
		(element) => element.textContent === exact,
	);
	if (!toolbar || !mark) throw new Error(`the reader marks "${exact}" under its toolbar`);
	return { markTop: mark.getBoundingClientRect().top, toolbarBottom: toolbar.getBoundingClientRect().bottom };
}

export function listenAsTheAndroidApp(attribute: string): void {
	Object.assign(window, {
		ReadplaceReader: {
			postMessage(json: string): void {
				const root = document.documentElement;
				root.setAttribute(attribute, `${root.getAttribute(attribute) ?? ""}${JSON.parse(json).type} `);
			},
		},
	});
}

export function pressBackInTheAndroidApp(): void {
	document.dispatchEvent(new Event("readplace-book-panel-back"));
}

export interface TapPoint {
	x: number;
	y: number;
	hit: boolean;
}

export async function tapPointAfterTwoFrames(selector: string): Promise<TapPoint> {
	await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
	const target = document.querySelector(selector);
	if (!target) throw new Error(`${selector} is in the page`);
	const box = target.getBoundingClientRect();
	const x = box.x + box.width / 2;
	const y = box.y + box.height / 2;
	const hit = document.elementFromPoint(x, y);
	return { x, y, hit: hit !== null && target.contains(hit) };
}
