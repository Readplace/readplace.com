import { readlistSortOptions, sortLabel } from "./readlist-sort";

describe("sortLabel", () => {
	it("names the descending order newest first", () => {
		expect(sortLabel("desc")).toBe("Newest first");
	});

	it("names the ascending order oldest first", () => {
		expect(sortLabel("asc")).toBe("Oldest first");
	});
});

describe("readlistSortOptions", () => {
	it("lists newest first before oldest first", () => {
		expect(readlistSortOptions()).toEqual([
			{ label: "Newest first", order: "desc" },
			{ label: "Oldest first", order: "asc" },
		]);
	});
});
