import { foldForSearch } from "./fold-for-search";

describe("foldForSearch", () => {
	it("folds every UTF-16 unit to one unit: its base letter, in lower case", () => {
		const units = Array.from({ length: 0x10000 }, (_, code) => String.fromCharCode(code));

		const misfolded = units.filter((unit) => foldForSearch(unit) !== unit.normalize("NFD").charAt(0).toLowerCase());

		expect(misfolded).toEqual([]);
	});

	it.each([
		{ name: "an upper-case run beside an accented letter", text: "THE CAF\u00c9 OPENS", folded: "the cafe opens" },
		{ name: "a letter followed by a combining mark", text: "Cafe\u0301", folded: "cafe\u0301" },
		{ name: "a surrogate pair, even one that has a lower case", text: "A\ud83d\ude00B \ud801\udc00", folded: "a\ud83d\ude00b \ud801\udc00" },
		{ name: "a lone surrogate", text: "X\ud83dY", folded: "x\ud83dy" },
		{ name: "a dotted capital I", text: "\u0130STANBUL", folded: "istanbul" },
		{ name: "a Greek word that ends in a capital sigma", text: "\u039f\u0394\u039f\u03a3", folded: "\u03bf\u03b4\u03bf\u03c3" },
		{ name: "a full-width capital", text: "\uff21bc", folded: "\uff41bc" },
	])("keeps the length of a text holding $name", ({ text, folded }) => {
		expect(foldForSearch(text)).toBe(folded);
		expect(folded).toHaveLength(text.length);
	});
});
