import { countReadingWords } from "./count-reading-words";

describe("countReadingWords", () => {
	it.each([
		["東京都は今日も雨です。", 7],
		["昨日、iPhoneを買った。\nとても良い。", 8],
		["Hello big world", 3],
		["Hello, world - again", 4],
		["한국어 문장 입니다", 3],
		["", 0],
		[" \n\t \n", 0],
	])("counts %j as %i", (text, expected) => {
		expect(countReadingWords(text)).toBe(expected);
	});
});
