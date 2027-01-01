import { DEFAULT_READLIST_SLUG } from "@packages/domain/readlist";
import { shownReadlistName } from "./built-in-readlists";

describe("shownReadlistName", () => {
	it("names the first readlist from the reader's language, not from its stored label", () => {
		expect(shownReadlistName({ slug: DEFAULT_READLIST_SLUG, label: "stored" })).toBe("All");
	});

	it("shows a reader's own readlist under the name they gave it", () => {
		expect(shownReadlistName({ slug: "work", label: "Work" })).toBe("Work");
	});
});
