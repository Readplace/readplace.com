interface RailScrollDeps {
	document: Document;
	location: Pick<Location, "pathname">;
}

const RAIL_SELECTOR = ".reading-layout__rail";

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
	const { document, location } = deps;
	let kept: number | undefined;
	const findRail = (): Element | null => document.querySelector(RAIL_SELECTOR);

	document.addEventListener("htmx:beforeSwap", (event) => {
		kept = undefined;
		const detail = detailOf(event);
		if (Reflect.get(detail, "shouldSwap") !== true) return;
		const rail = findRail();
		if (rail === null || !isInside({ node: rail, container: Reflect.get(detail, "target") })) return;
		if (answeredPathOf(detail) === location.pathname) kept = rail.scrollTop;
	});

	document.addEventListener("htmx:afterSwap", () => {
		if (kept === undefined) return;
		const rail = findRail();
		if (rail !== null) rail.scrollTop = kept;
		kept = undefined;
	});
}
