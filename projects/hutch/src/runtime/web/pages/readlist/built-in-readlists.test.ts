import { DEFAULT_READLIST_SLUG } from "@packages/domain/readlist";
import { shownReadlistName } from "./built-in-readlists";

describe("shownReadlistName", () => {
	it("names the readlist that receives every save from the copy, not from its stored label", () => {
		expect(shownReadlistName({ slug: DEFAULT_READLIST_SLUG, label: "stored" })).toBe("All");
	});

	it("keeps the name a reader gave their own readlist", () => {
		expect(shownReadlistName({ slug: "work", label: "Work" })).toBe("Work");
	});
});
