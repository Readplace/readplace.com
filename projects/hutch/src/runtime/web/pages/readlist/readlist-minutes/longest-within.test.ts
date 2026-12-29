import { ReaderArticleHashId } from "@packages/domain/article";
import { longestWithin, MINUTES_TO_SPARE } from "./longest-within";

describe("longestWithin", () => {
	it.each(MINUTES_TO_SPARE)("keeps an article of exactly %d minutes and drops one that takes a minute more", (limit) => {
		const savedAt = new Date("2026-03-01T00:00:00.000Z");
		const over = { id: ReaderArticleHashId.fromHash("a".repeat(32)), savedAt, minutes: limit + 1 };
		const exact = { id: ReaderArticleHashId.fromHash("b".repeat(32)), savedAt, minutes: limit };

		expect(longestWithin({ limit, candidates: [over, exact] })).toEqual([exact]);
	});

	it("returns every article that fits, longest first", () => {
		const savedAt = new Date("2026-03-01T00:00:00.000Z");
		const candidates = [
			{ id: ReaderArticleHashId.fromHash("a".repeat(32)), savedAt, minutes: 5 },
			{ id: ReaderArticleHashId.fromHash("b".repeat(32)), savedAt, minutes: 20 },
			{ id: ReaderArticleHashId.fromHash("c".repeat(32)), savedAt, minutes: 12 },
		];

		expect(longestWithin({ limit: 20, candidates }).map((article) => article.minutes)).toEqual([20, 12, 5]);
	});

	it("puts the earlier save first when two take the same minutes", () => {
		const later = { id: ReaderArticleHashId.fromHash("a".repeat(32)), savedAt: new Date("2026-03-02T00:00:00.000Z"), minutes: 12 };
		const earlier = { id: ReaderArticleHashId.fromHash("b".repeat(32)), savedAt: new Date("2026-03-01T00:00:00.000Z"), minutes: 12 };

		expect(longestWithin({ limit: 20, candidates: [later, earlier] })).toEqual([earlier, later]);
	});

	it("orders by id when the minutes and the save time are the same", () => {
		const savedAt = new Date("2026-03-01T00:00:00.000Z");
		const a = { id: ReaderArticleHashId.fromHash("a".repeat(32)), savedAt, minutes: 12 };
		const b = { id: ReaderArticleHashId.fromHash("b".repeat(32)), savedAt, minutes: 12 };

		expect(longestWithin({ limit: 20, candidates: [b, a] })).toEqual([a, b]);
		expect(longestWithin({ limit: 20, candidates: [a, b] })).toEqual([a, b]);
	});

	it("returns nothing when every article takes longer", () => {
		const savedAt = new Date("2026-03-01T00:00:00.000Z");
		const candidates = [
			{ id: ReaderArticleHashId.fromHash("a".repeat(32)), savedAt, minutes: 11 },
			{ id: ReaderArticleHashId.fromHash("b".repeat(32)), savedAt, minutes: 40 },
		];

		expect(longestWithin({ limit: 10, candidates })).toEqual([]);
	});
});
