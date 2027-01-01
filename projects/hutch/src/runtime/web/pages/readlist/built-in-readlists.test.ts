import assert from "node:assert/strict";
import { DEFAULT_READLIST_SLUG } from "@packages/domain/readlist";
import { shownReadlistName } from "./built-in-readlists";

describe("shownReadlistName", () => {
	it("names the first readlist from the translations, whatever label it was stored under", () => {
		assert.equal(shownReadlistName({ slug: DEFAULT_READLIST_SLUG, label: "stored" }), "All");
	});

	it("keeps the name a reader gave their own readlist", () => {
		assert.equal(shownReadlistName({ slug: "work", label: "Work" }), "Work");
	});
});
