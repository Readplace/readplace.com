interface RailScrollDeps {
	document: Document;
	location: Pick<Location, "pathname">;
	narrow: Pick<MediaQueryList, "matches" | "addEventListener">;
	supportsPopover: () => boolean;
	showPopover: (panel: Element) => void;
	hidePopover: (panel: Element) => void;
	isOpen: (panel: Element) => boolean;
}

const RAIL_SELECTOR = ".reading-layout__rail";
const LAYOUT_SELECTOR = ".reading-layout";
const LAYOUT_PANEL_CLASS = "reading-layout--book-panel";
const PANEL_ID_ATTRIBUTE = "data-book-panel";
const PART_SELECTOR = ":scope > template[data-book-panel-part]";
const COPY_STATUS_SELECTOR = "[data-highlight-rail-copy-status]";
const JUMP_SELECTOR = "[data-highlight-jump]";
const RAIL_PANEL_CLASSES = ["book-panel", "popover--scrimmed"];

function isElement(target: unknown): target is Element {
	return typeof Reflect.get(Object(target), "closest") === "function";
}

function assert(condition: unknown, message: string): asserts condition {
	if (!condition) throw new Error(message);
}

function detailOf(event: Event): object {
	return Object(Reflect.get(event, "detail"));
}

function isInside(input: { node: Node; container: unknown }): boolean {
	for (let node: Node | null = input.node; node !== null; node = node.parentNode) {
		if (node === input.container) return true;
	}
	return false;
}

function answeredPathOf(detail: object): string {
	return new URL(String(Reflect.get(Object(Reflect.get(detail, "xhr")), "responseURL"))).pathname;
}

export function initRailScroll(deps: RailScrollDeps): void {
	const { document, location, narrow } = deps;
	let kept: { scrollTop: number; open: boolean } | undefined;
	let restoreRail: (() => void) | undefined;
	const findRail = (): Element | null => document.querySelector(RAIL_SELECTOR);

	const makePanel = (input: { rail: Element; id: string }): void => {
		const { rail, id } = input;
		const layout = rail.closest(LAYOUT_SELECTOR);
		assert(layout, "a book's rail sits in its reading layout");
		const copyStatus = document.querySelector(COPY_STATUS_SELECTOR);
		assert(copyStatus, "the reader page renders the rail copy status region");
		const parts = [...rail.querySelectorAll<HTMLTemplateElement>(PART_SELECTOR)].flatMap((template) => {
			const nodes = [...document.importNode(template.content, true).children];
			template.before(...nodes);
			return nodes;
		});
		const copyStatusPlace = document.createComment("");
		copyStatus.replaceWith(copyStatusPlace);
		rail.append(copyStatus);
		const attributes = {
			id,
			popover: "auto",
			role: "dialog",
			tabindex: "-1",
			"aria-labelledby": `${id}-title`,
		};
		for (const [name, value] of Object.entries(attributes)) rail.setAttribute(name, value);
		rail.classList.add(...RAIL_PANEL_CLASSES);
		layout.classList.add(LAYOUT_PANEL_CLASS);
		restoreRail = () => {
			if (deps.isOpen(rail)) deps.hidePopover(rail);
			for (const part of parts) part.remove();
			copyStatusPlace.replaceWith(copyStatus);
			for (const name of Object.keys(attributes)) rail.removeAttribute(name);
			rail.classList.remove(...RAIL_PANEL_CLASSES);
			layout.classList.remove(LAYOUT_PANEL_CLASS);
			restoreRail = undefined;
		};
	};

	const fitRail = (): void => {
		const rail = findRail();
		const id = rail?.getAttribute(PANEL_ID_ATTRIBUTE);
		if (!rail || !id || rail.hasAttribute("popover") || !narrow.matches || !deps.supportsPopover()) return;
		makePanel({ rail, id });
	};

	const reopen = (rail: Element): void => {
		document.querySelector<HTMLElement>(`button[popovertarget="${rail.id}"][aria-haspopup="dialog"]`)?.focus({ preventScroll: true });
		deps.showPopover(rail);
	};

	fitRail();

	narrow.addEventListener("change", () => {
		if (narrow.matches) fitRail();
		else restoreRail?.();
	});

	document.addEventListener("click", (event) => {
		if (!isElement(event.target) || event.target.closest(JUMP_SELECTOR) === null) return;
		const rail = findRail();
		if (rail !== null && deps.isOpen(rail)) deps.hidePopover(rail);
	});

	document.addEventListener("htmx:beforeSwap", (event) => {
		kept = undefined;
		const detail = detailOf(event);
		if (Reflect.get(detail, "shouldSwap") !== true) return;
		const rail = findRail();
		if (rail === null || !isInside({ node: rail, container: Reflect.get(detail, "target") })) return;
		if (answeredPathOf(detail) === location.pathname) kept = { scrollTop: rail.scrollTop, open: deps.isOpen(rail) };
	});

	document.addEventListener("htmx:afterSwap", () => {
		fitRail();
		if (kept === undefined) return;
		const rail = findRail();
		if (rail !== null) {
			if (kept.open && rail.hasAttribute("popover")) reopen(rail);
			rail.scrollTop = kept.scrollTop;
		}
		kept = undefined;
	});
}
