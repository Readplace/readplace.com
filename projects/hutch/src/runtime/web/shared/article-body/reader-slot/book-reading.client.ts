interface BookReadingDeps {
	document: Document;
	window: Pick<Window, "history" | "requestAnimationFrame" | "scrollTo" | "scrollY" | "innerHeight" | "addEventListener">;
	requestNext: (element: Element) => void;
}

const PAGE_SELECTOR = ".article-body__content > [data-book-page]";

function localizeChapters(document: Document): void {
	const remote = document.querySelectorAll<HTMLAnchorElement>(
		'#table-of-contents .table-of-contents__link:not([href^="#"]), .highlights-rail__jump:not([href^="#"])',
	);
	for (const link of remote) {
		const id = decodeURIComponent(link.hash.slice(1));
		if (!document.getElementById(id)?.closest("[data-book-page]")) continue;
		// The old link already has a boosted navigation handler. Its replacement
		// is a plain fragment link, just like the first chapter's link.
		const local = document.importNode(link, true);
		local.setAttribute("href", `#${id}`);
		link.replaceWith(local);
	}
}

export function initBookReading(deps: BookReadingDeps): void {
	const { document, window } = deps;
	const { history } = window;
	let pages: HTMLElement[] = [];
	let active: HTMLElement | undefined;
	let trigger: Element | null = null;
	let tops = new Map<string | undefined, number>();
	const requested = new WeakSet<Element>();
	let settling = false;

	function remember(page: HTMLElement): void {
		const book = { revision: page.dataset.bookRevision, page: page.dataset.bookPage, offset: -page.getBoundingClientRect().top };
		history.scrollRestoration = "manual";
		history.replaceState({ ...history.state, book }, "", page === active ? undefined : page.dataset.bookHref);
		active = page;
	}

	function sync(): void {
		const current = pages.find((page) => page.getBoundingClientRect().top <= 80) ?? pages.at(-1);
		if (current && current !== active) remember(current);
		if (!settling && trigger && !requested.has(trigger) && trigger.getBoundingClientRect().top < 3 * window.innerHeight) {
			requested.add(trigger);
			deps.requestNext(trigger);
		}
	}

	function readPages(): void {
		pages = Array.from(document.querySelectorAll<HTMLElement>(PAGE_SELECTOR)).reverse();
		if (active && !active.isConnected) history.scrollRestoration = "auto";
		if (!active?.isConnected) active = pages.at(-1);
		trigger = document.querySelector("[data-book-continue]");
		if (pages.length > 1) localizeChapters(document);
	}

	function keepPlace(): void {
		if (!active || active.isConnected) return;
		readPages();
		for (const page of pages) {
			const top = tops.get(page.dataset.bookHref);
			if (top === undefined) continue;
			window.scrollTo({ top: window.scrollY + page.getBoundingClientRect().top - top, behavior: "instant" });
			active = undefined;
			remember(page);
			return;
		}
	}

	let pending = false;
	window.addEventListener("scroll", () => {
		if (!active || pending) return;
		pending = true;
		window.requestAnimationFrame(() => {
			pending = false;
			sync();
		});
	}, { passive: true });
	// A reloaded page starts with one section. The browser's absolute scroll
	// position may include many earlier sections which are no longer in the DOM.
	window.addEventListener("scrollend", () => {
		if (active?.isConnected) remember(active);
	});
	window.addEventListener("pageshow", () => {
		const book = history.state?.book;
		readPages();
		if (active && book?.revision === active.dataset.bookRevision && book.page === active.dataset.bookPage) {
			window.scrollTo({ top: window.scrollY + active.getBoundingClientRect().top + book.offset, behavior: "instant" });
		}
		sync();
	});
	document.body.addEventListener("htmx:beforeSwap", () => {
		tops = new Map(pages.map((page) => [page.dataset.bookHref, page.getBoundingClientRect().top]));
	});
	document.body.addEventListener("htmx:afterSwap", () => {
		settling = true;
		keepPlace();
	});
	document.body.addEventListener("htmx:afterSettle", () => {
		settling = false;
		readPages();
		sync();
	});
}
