import {
	type Highlight,
	HighlightIdSchema,
	ReaderArticleHashId,
	type StoredHighlightState,
} from "@packages/domain/article";
import { type ReadlistSlug, ReadlistSlugSchema } from "@packages/domain/readlist";
import type { HighlightRun } from "./highlight-runs";
import { toAllHighlightsViewModel } from "./all-highlights.view-model";

const pageHref = (input: { path: string; content: string }): string =>
	`${input.path}${input.path.includes("?") ? "&" : "?"}utm_source=highlights-page&utm_medium=internal&utm_content=${input.content}`;

const ARTICLE_ID = ReaderArticleHashId.from("https://example.com/lighthouse");
const HIGHLIGHT_ID = HighlightIdSchema.parse("6f1c1b52-3f43-4d0e-9a55-0a3a3f0c9d11");

const STORED: Highlight = {
	highlightId: HIGHLIGHT_ID,
	highlightOf: "example.com/lighthouse",
	exact: "the reader's words",
	prefix: "",
	suffix: "",
	start: 0,
	end: 18,
	anchoredContentHash: "hash",
	anchorState: "anchored",
	orderKey: 0,
	createdAt: new Date("2026-11-07T00:00:00.000Z"),
	updatedAt: new Date("2026-11-07T00:00:00.000Z"),
	anchorRevision: 1,
};

function runOf(input: { shown: readonly StoredHighlightState[]; readlist?: ReadlistSlug; wordCount?: number }): HighlightRun {
	return {
		article: { id: ARTICLE_ID, title: "Lighthouse", site: "example.com", wordCount: input.wordCount ?? 900, readlist: input.readlist },
		highlights: input.shown.map((shown) => ({ highlight: STORED, shown })),
	};
}

function highlightsIn(run: HighlightRun) {
	const vm = toAllHighlightsViewModel({ runs: [run], total: run.highlights.length, page: 1, totalPages: 1 });
	return vm.runs.flatMap((listed) => listed.highlights);
}

const ANCHORED: StoredHighlightState = { state: "anchored", quote: "words", edited: false };

const jumpHref = (query: string): string =>
	`/queue/${ARTICLE_ID.value}/view?${query}utm_source=highlights-page&utm_medium=internal&utm_content=jump#highlight-${HIGHLIGHT_ID}`;

describe("toAllHighlightsViewModel", () => {
	it("links first, last and one either side", () => {
		const { pager } = toAllHighlightsViewModel({ runs: [], total: 125, page: 4, totalPages: 7 });

		expect(pager.pages.map((page) => page.label)).toEqual(["1", "…", "3", "4", "5", "…", "7"]);
		expect(pager.pages.filter((page) => page.isCurrent).map((page) => page.label)).toEqual(["4"]);
		expect(pager.pages.filter((page) => page.number === 1 || page.number === 3).map((page) => page.href)).toEqual([
			pageHref({ path: "/highlights", content: "page-1" }),
			pageHref({ path: "/highlights?page=3", content: "page-3" }),
		]);
		expect(pager.previousHref).toBe(pageHref({ path: "/highlights?page=3", content: "previous" }));
		expect(pager.nextHref).toBe(pageHref({ path: "/highlights?page=5", content: "next" }));
	});

	it("links nothing before the first page or after the last", () => {
		const first = toAllHighlightsViewModel({ runs: [], total: 21, page: 1, totalPages: 2 }).pager;
		const last = toAllHighlightsViewModel({ runs: [], total: 21, page: 2, totalPages: 2 }).pager;

		expect({ previous: first.previousHref, next: first.nextHref }).toEqual({
			previous: undefined,
			next: pageHref({ path: "/highlights?page=2", content: "next" }),
		});
		expect({ previous: last.previousHref, next: last.nextHref }).toEqual({
			previous: pageHref({ path: "/highlights", content: "previous" }),
			next: undefined,
		});
	});

	it("gives a Jump and the cut to placed, moved and edited highlights only", () => {
		const listed = highlightsIn(
			runOf({
				shown: [
					ANCHORED,
					{ state: "moved", quote: "words", edited: false },
					{ state: "anchored", quote: "new words", edited: true },
					{ state: "orphaned", quote: "words", edited: false },
					{ state: "pending", quote: "words", edited: false },
				],
			}),
		);

		const cut = "highlights-page__highlight--cut";
		const whole = "highlights-page__highlight--whole";
		expect(listed.map((highlight) => ({ state: highlight.state, jump: highlight.jumpHref, cut: highlight.cutClass }))).toEqual([
			{ state: "anchored", jump: jumpHref(""), cut },
			{ state: "moved", jump: jumpHref(""), cut },
			{ state: "anchored", jump: jumpHref(""), cut },
			{ state: "orphaned", jump: "", cut: whole },
			{ state: "pending", jump: "", cut: whole },
		]);
	});

	it("names the readlist in Jump only for an article outside the default readlist", () => {
		const inDefault = runOf({ shown: [ANCHORED] });
		const inNamed = runOf({ shown: [ANCHORED], readlist: ReadlistSlugSchema.parse("research") });

		expect([inDefault, inNamed].flatMap(highlightsIn).map((highlight) => highlight.jumpHref)).toEqual([
			jumpHref(""),
			jumpHref("queue=research&"),
		]);
	});

	it("names the highlight in Jump from 100,000 words", () => {
		const long = runOf({ shown: [ANCHORED], wordCount: 99_999 });
		const book = runOf({ shown: [ANCHORED], wordCount: 100_000 });

		expect([long, book].flatMap(highlightsIn).map((highlight) => highlight.jumpHref)).toEqual([
			jumpHref(""),
			jumpHref(`highlight=${HIGHLIGHT_ID}&`),
		]);
	});
});
