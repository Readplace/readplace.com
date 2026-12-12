import { MinutesSchema } from "./article.schema";
import { readTimeMinutes } from "./displayable-read-time";

const withWords = (wordCount: number, minutes: number) => ({
	metadata: { title: "t", siteName: "s", excerpt: "e", wordCount },
	estimatedReadTime: MinutesSchema.parse(minutes),
});

describe("readTimeMinutes", () => {
	it("is the estimated minutes of a crawled article", () => {
		expect(readTimeMinutes(withWords(477, 3))).toBe(3);
	});

	it("is absent for an article whose crawl has not landed", () => {
		expect(readTimeMinutes(withWords(0, 1))).toBeUndefined();
	});
});
