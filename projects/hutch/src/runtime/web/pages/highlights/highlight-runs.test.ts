import { type Highlight, HighlightIdSchema, ReaderArticleHashId } from "@packages/domain/article";
import { type ArticleDetails, highlightRuns, newestFirst } from "./highlight-runs";

function highlight(input: { exact: string; highlightOf: string; createdAt: string; orderKey: number }): Highlight {
	const createdAt = new Date(input.createdAt);
	return {
		highlightId: HighlightIdSchema.parse(crypto.randomUUID()),
		highlightOf: input.highlightOf,
		exact: input.exact,
		prefix: "",
		suffix: "",
		start: input.orderKey,
		end: input.orderKey + input.exact.length,
		anchoredContentHash: "hash",
		anchorState: "anchored",
		orderKey: input.orderKey,
		createdAt,
		updatedAt: createdAt,
		anchorRevision: 1,
	};
}

function detailsOf(highlightOf: string): ArticleDetails {
	return {
		article: { id: ReaderArticleHashId.from(`https://${highlightOf}`), title: highlightOf, site: "example.com", wordCount: 900 },
		contentHash: "hash",
	};
}

const HARBOUR = "example.com/harbour";
const LIGHTHOUSE = "example.com/lighthouse";

const ARTICLES = new Map([HARBOUR, LIGHTHOUSE].map((key) => [key, detailsOf(key)]));

function quotesByRun(highlights: readonly Highlight[], articles: ReadonlyMap<string, ArticleDetails>) {
	return highlightRuns({ highlights: newestFirst(highlights), articles }).map((run) => ({
		title: run.article.title,
		quotes: run.highlights.map(({ shown }) => shown.quote),
	}));
}

describe("highlightRuns", () => {
	it("lists newest first and keeps the parts of one selection in reading order", () => {
		const oldest = highlight({ exact: "oldest", highlightOf: HARBOUR, createdAt: "2026-11-01T00:00:00.000Z", orderKey: 5 });
		const secondPart = highlight({ exact: "second part", highlightOf: LIGHTHOUSE, createdAt: "2026-11-02T00:00:00.000Z", orderKey: 20 });
		const firstPart = highlight({ exact: "first part", highlightOf: LIGHTHOUSE, createdAt: "2026-11-02T00:00:00.000Z", orderKey: 10 });
		const newest = highlight({ exact: "newest", highlightOf: HARBOUR, createdAt: "2026-11-03T00:00:00.000Z", orderKey: 1 });

		expect(quotesByRun([oldest, secondPart, newest, firstPart], ARTICLES)).toEqual([
			{ title: HARBOUR, quotes: ["newest"] },
			{ title: LIGHTHOUSE, quotes: ["first part", "second part"] },
			{ title: HARBOUR, quotes: ["oldest"] },
		]);
	});

	it("orders highlights of two articles made at the same time by article", () => {
		const at = "2026-11-02T00:00:00.000Z";
		const lighthouse = highlight({ exact: "lighthouse", highlightOf: LIGHTHOUSE, createdAt: at, orderKey: 1 });
		const harbour = highlight({ exact: "harbour", highlightOf: HARBOUR, createdAt: at, orderKey: 9 });

		expect(quotesByRun([lighthouse, harbour], ARTICLES)).toEqual([
			{ title: HARBOUR, quotes: ["harbour"] },
			{ title: LIGHTHOUSE, quotes: ["lighthouse"] },
		]);
	});

	it("skips the highlights of an article that has no stored details", () => {
		const known = highlight({ exact: "known", highlightOf: HARBOUR, createdAt: "2026-11-01T00:00:00.000Z", orderKey: 1 });
		const unknown = highlight({ exact: "unknown", highlightOf: "example.com/gone", createdAt: "2026-11-02T00:00:00.000Z", orderKey: 1 });

		expect(quotesByRun([known, unknown], ARTICLES)).toEqual([{ title: HARBOUR, quotes: ["known"] }]);
	});
});
