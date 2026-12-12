import { MinutesSchema } from "@packages/domain/article";
import { displayableReadTime, readTimeLabel } from "./displayable-read-time";

const withWords = (wordCount: number, minutes: number) => ({
	metadata: { title: "t", siteName: "s", excerpt: "e", wordCount },
	estimatedReadTime: MinutesSchema.parse(minutes),
});

describe("displayableReadTime", () => {
	it("labels a crawled article with its rounded-up minutes", () => {
		expect(displayableReadTime(withWords(477, 3))).toEqual({
			value: "3",
			label: "3 min read",
		});
	});

	it("labels an article of an hour or more in hours and minutes", () => {
		expect(displayableReadTime(withWords(769_398, 3233))).toEqual({
			value: "3233",
			label: "53h 53m read",
		});
	});

	it("is absent for an article whose crawl has not landed", () => {
		expect(displayableReadTime(withWords(0, 1))).toBeUndefined();
	});
});

describe("readTimeLabel", () => {
	it.each([
		[45, "45 min read"],
		[59, "59 min read"],
		[60, "1h read"],
		[120, "2h read"],
		[61, "1h 1m read"],
		[580, "9h 40m read"],
	])("labels %i minutes as %s", (minutes, expected) => {
		expect(readTimeLabel(MinutesSchema.parse(minutes))).toBe(expected);
	});
});
