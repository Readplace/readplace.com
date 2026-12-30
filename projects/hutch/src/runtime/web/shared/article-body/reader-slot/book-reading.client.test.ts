import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { initBookReading } from "../table-of-contents/table-of-contents.client";

function page(n: number): string {
	return `<div data-book-page="${n}" data-book-revision="alpha" data-book-href="/view?section=${n}"><h2 id="ch-${n}">Chapter</h2></div>`;
}

const ONE = `<nav id="table-of-contents"><a class="table-of-contents__link" href="/view?section=2#ch-2">Two</a><a class="table-of-contents__link" href="/view?section=3#ch-3">Three</a></nav>
<div class="article-body__content">${page(1)}</div><span data-book-continue></span>`;

function setup(html: string, state: object = { htmx: true }) {
	const { window } = new JSDOM(html, { url: "https://example.org/view" });
	const { document, history } = window;
	history.replaceState(state, "");
	const requests: Element[] = [];
	const scrollTo = jest.fn();
	const frames: FrameRequestCallback[] = [];
	const tops = new Map<Element, number>();
	const place = (selector: string, top: number) => {
		const el = document.querySelector(selector);
		assert(el);
		tops.set(el, top);
		Object.defineProperty(el, "getBoundingClientRect", { value: () => ({ top: tops.get(el) }), configurable: true });
	};
	const scroll = () => {
		window.dispatchEvent(new window.Event("scroll"));
		window.dispatchEvent(new window.Event("scroll"));
		for (const frame of frames.splice(0)) frame(0);
	};
	const beforeSwap = () => document.body.dispatchEvent(new window.Event("htmx:beforeSwap"));
	const afterSwap = () => document.body.dispatchEvent(new window.Event("htmx:afterSwap"));
	const settle = () => document.body.dispatchEvent(new window.Event("htmx:afterSettle"));
	const show = () => window.dispatchEvent(new window.Event("pageshow"));
	const start = () => initBookReading({
		document, window: {
			history, scrollTo, innerHeight: 800, scrollY: 100,
			addEventListener: window.addEventListener.bind(window),
			requestAnimationFrame: (callback) => frames.push(callback),
		},
		requestNext: (element) => requests.push(element),
	});
	return { window, document, history, place, start, requests, scrollTo, show, scroll, beforeSwap, afterSwap, settle };
}

it("loads once near the next link, keeps the current URL until the boundary and follows a reader scrolling back", () => {
	const app = setup(ONE);
	app.place("[data-book-continue]", 5000);
	app.start();
	app.show();
	expect(app.requests).toHaveLength(0);
	app.place("[data-book-continue]", 2100);
	app.scroll();
	app.settle();
	expect(app.requests).toHaveLength(1);
	const content = app.document.querySelector(".article-body__content");
	assert(content);
	content.insertAdjacentHTML("beforeend", page(2));
	app.requests[0].remove();
	app.place('[data-book-page="2"]', 2000);
	app.settle();
	expect(app.window.location.search).toBe("");
	expect(Array.from(app.document.links, (link) => link.getAttribute("href"))).toEqual(["#ch-2", "/view?section=3#ch-3"]);
	app.place('[data-book-page="2"]', -200);
	app.scroll();
	expect(app.window.location.search).toBe("?section=2");
	expect(app.history.state).toMatchObject({ htmx: true, book: { offset: 200, revision: "alpha", page: "2" } });
	app.place('[data-book-page="2"]', -400);
	app.window.dispatchEvent(new app.window.Event("scrollend"));
	expect(app.history.state.book.offset).toBe(400);
	expect(app.history.scrollRestoration).toBe("manual");
	app.place('[data-book-page="2"]', 500);
	app.scroll();
	expect(app.window.location.search).toBe("?section=1");
	expect(app.history.length).toBe(1);
});

it("restores a reload relative to the same section and ignores a different version", () => {
	for (const revision of ["alpha", "other"]) {
		const app = setup(ONE, { book: { offset: 214, revision, page: "1" } });
		app.place("[data-book-page]", 30);
		app.start();
		app.show();
		if (revision === "alpha") expect(app.scrollTo).toHaveBeenCalledWith({ top: 344, behavior: "instant" });
		else expect(app.scrollTo).not.toHaveBeenCalled();
	}
});

it("arms a reader swapped in from the queue and stops when it leaves", () => {
	const app = setup("<main></main>");
	app.start();
	app.show();
	app.scroll();
	app.document.body.innerHTML = ONE;
	app.settle();
	expect(app.requests).toHaveLength(1);
	app.document.body.innerHTML = "<main></main>";
	app.settle();
	app.scroll();
	app.window.dispatchEvent(new app.window.Event("scrollend"));
	expect(app.history.state).toEqual({ htmx: true });
});

describe("when a save swaps the reader", () => {
	function readingSection3() {
		const app = setup(ONE);
		app.start();
		app.show();
		const content = app.document.querySelector(".article-body__content");
		assert(content);
		content.insertAdjacentHTML("beforeend", page(2) + page(3));
		app.place('[data-book-page="1"]', -9000);
		app.place('[data-book-page="2"]', -5000);
		app.place('[data-book-page="3"]', -640);
		app.settle();
		app.scroll();
		app.beforeSwap();
		return app;
	}

	it("keeps the reader at the same place in the section they were reading, before the page settles", () => {
		const app = readingSection3();
		app.document.body.innerHTML = `<div class="article-body__content">${page(3)}</div>`;
		app.place('[data-book-page="3"]', 210);
		app.afterSwap();

		expect(app.scrollTo.mock.calls).toEqual([[{ top: 950, behavior: "instant" }]]);
	});

	it("follows a mark that starts in the next section with the address of that section", () => {
		const app = setup(ONE);
		app.start();
		app.show();
		const content = app.document.querySelector(".article-body__content");
		assert(content);
		content.insertAdjacentHTML("beforeend", page(2));
		app.place('[data-book-page="1"]', -4000);
		app.place('[data-book-page="2"]', 300);
		app.settle();
		app.beforeSwap();
		app.document.body.innerHTML = `<div class="article-body__content">${page(2)}</div>`;
		app.place('[data-book-page="2"]', 700);
		app.afterSwap();

		expect(app.scrollTo.mock.calls).toEqual([[{ top: 500, behavior: "instant" }]]);
		expect(app.window.location.search).toBe("?section=2");
		expect(app.history.scrollRestoration).toBe("manual");
	});

	it("names the section on the page when the reader scrolls before the page settles", () => {
		const app = setup(ONE);
		app.start();
		app.show();
		const content = app.document.querySelector(".article-body__content");
		assert(content);
		content.insertAdjacentHTML("beforeend", page(2) + page(3));
		app.place('[data-book-page="1"]', -4000);
		app.place('[data-book-page="2"]', -300);
		app.place('[data-book-page="3"]', 5000);
		app.settle();
		app.beforeSwap();
		app.document.body.innerHTML = `<div class="article-body__content">${page(2)}</div>`;
		app.place('[data-book-page="2"]', -300);
		app.afterSwap();
		app.scroll();

		expect(app.window.location.search).toBe("?section=2");
	});

	it("asks for the next section of a swapped-in reader only once the page settles", () => {
		const app = readingSection3();
		app.requests.length = 0;
		app.document.body.innerHTML = `<div class="article-body__content">${page(3)}</div><span data-book-continue></span>`;
		app.place('[data-book-page="3"]', 210);
		app.place("[data-book-continue]", 900);
		app.afterSwap();
		app.scroll();
		const beforeSettle = app.requests.length;
		app.settle();

		expect({ beforeSettle, afterSettle: app.requests }).toEqual({
			beforeSettle: 0,
			afterSettle: [app.document.querySelector("[data-book-continue]")],
		});
	});

	it("leaves the scroll to the page when a link opens a section the reader had not loaded", () => {
		const app = readingSection3();
		app.document.body.innerHTML = `<div class="article-body__content">${page(9)}</div>`;
		app.afterSwap();

		expect(app.scrollTo.mock.calls).toEqual([]);
	});

	it("leaves the scroll alone on a page without a book", () => {
		const app = setup("<main></main>");
		app.start();
		app.show();
		app.beforeSwap();
		app.document.body.innerHTML = `<div class="article-body__content">${page(1)}</div>`;
		app.afterSwap();

		expect(app.scrollTo.mock.calls).toEqual([]);
	});

	it("leaves the scroll alone when the next section is appended", () => {
		const app = readingSection3();
		const content = app.document.querySelector(".article-body__content");
		assert(content);
		content.insertAdjacentHTML("beforeend", page(4));
		app.afterSwap();

		expect(app.scrollTo.mock.calls).toEqual([]);
	});
});
