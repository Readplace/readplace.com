import assert from "node:assert/strict";
import type { SaveProvenance } from "@packages/domain/article";
import { isAddedByReadplace, isIntentionalSave, NOT_INTENTIONAL_SAVE_KINDS } from "./intentional-save";

const EVERY_KIND: { [Kind in SaveProvenance["kind"]]: { provenance: Extract<SaveProvenance, { kind: Kind }>; intentional: boolean } } = {
	web: { provenance: { kind: "web" }, intentional: true },
	client: { provenance: { kind: "client", clientName: "chrome-extension" }, intentional: true },
	mcp: { provenance: { kind: "mcp", registeredName: "Claude" }, intentional: true },
	email: { provenance: { kind: "email", senderEmail: "news@example.com" }, intentional: false },
	import: { provenance: { kind: "import" }, intentional: false },
	upload: { provenance: { kind: "upload" }, intentional: true },
	"founder-seed": { provenance: { kind: "founder-seed" }, intentional: false },
	"hn-suggestion": {
		provenance: { kind: "hn-suggestion", campaignId: "c-1", snapshotAt: "2026-06-01T00:00:00.000Z", hnItemId: 1, rank: 1 },
		intentional: false,
	},
};

describe("isIntentionalSave", () => {
	it.each(Object.entries(EVERY_KIND))("classifies a %s save", (_kind, { provenance, intentional }) => {
		assert.equal(isIntentionalSave({ provenance }), intentional);
	});

	it("counts a save with no provenance as intentional", () => {
		assert.equal(isIntentionalSave({}), true);
	});
});

describe("NOT_INTENTIONAL_SAVE_KINDS", () => {
	it("names exactly the four kinds the reader did not choose", () => {
		assert.deepEqual([...NOT_INTENTIONAL_SAVE_KINDS].sort(), ["email", "founder-seed", "hn-suggestion", "import"]);
	});
});

describe("isAddedByReadplace", () => {
	it("names only the saves Readplace put in the library itself", () => {
		const added = Object.values(EVERY_KIND)
			.filter(({ provenance }) => isAddedByReadplace({ provenance }))
			.map(({ provenance }) => provenance.kind);
		assert.deepEqual(added.sort(), ["founder-seed", "hn-suggestion"]);
	});

	it("leaves a save with no provenance to the reader", () => {
		assert.equal(isAddedByReadplace({}), false);
	});
});
