import { articleWords } from "./article-words";

describe("articleWords", () => {
	it("keeps each folded word once, with its punctuation", () => {
		expect(articleWords("The Café’s wall.\nThe café's\u00a0WALL, and\tthe wall.")).toBe("the\ncafe's\nwall.\nwall,\nand");
	});

	it("holds no word for a text of spaces alone", () => {
		expect(articleWords(" \n ")).toBe("");
	});
});
