import assert from "node:assert/strict";
import {
	PROVENANCE_KINDS_KEPT_AGAINST_AUTOMATIC_SAVE,
	SaveProvenanceSchema,
	emailProvenance,
	keepsProvenanceAgainstAutomaticSave,
	qualifiesForHandPicked,
	type SaveProvenance,
} from "./save-provenance";

describe("SaveProvenanceSchema", () => {
	it("round-trips every kind, so no stored row can fail the read path it is parsed on", () => {
		const stored: SaveProvenance[] = [
			{ kind: "web" },
			{ kind: "client", clientName: "chrome" },
			{ kind: "email", senderEmail: "news@example.com" },
			{ kind: "import" },
			{ kind: "upload" },
			{ kind: "mcp", registeredName: "Claude" },
		];

		assert.deepEqual(stored.map((value) => SaveProvenanceSchema.parse(value)), stored);
	});

	it("keeps reading a client row whose name has left the registry", () => {
		assert.deepEqual(SaveProvenanceSchema.parse({ kind: "client", clientName: "netscape" }), {
			kind: "client",
			clientName: "netscape",
		});
	});
});

describe("keepsProvenanceAgainstAutomaticSave", () => {
	it("keeps every kind a reader chose, and a row stamped before provenance existed", () => {
		assert.deepEqual(PROVENANCE_KINDS_KEPT_AGAINST_AUTOMATIC_SAVE, ["web", "client", "import", "upload", "mcp"]);
		assert.equal(keepsProvenanceAgainstAutomaticSave(undefined), true);
		assert.equal(keepsProvenanceAgainstAutomaticSave("mcp"), true);
	});

	it("lets an automatic save restamp an email, seed or suggestion row", () => {
		assert.equal(keepsProvenanceAgainstAutomaticSave("email"), false);
		assert.equal(keepsProvenanceAgainstAutomaticSave("founder-seed"), false);
		assert.equal(keepsProvenanceAgainstAutomaticSave("hn-suggestion"), false);
	});
});

describe("Hand Picked sources", () => {
	it("includes the five recorded sources", () => {
		expect(qualifiesForHandPicked({ kind: "web" })).toBe(true);
		for (const clientName of ["chrome", "firefox", "iphone", "android"]) {
			expect(qualifiesForHandPicked({ kind: "client", clientName })).toBe(true);
		}
	});
	it("leaves other sources for explicit decisions", () => {
		expect(qualifiesForHandPicked(undefined)).toBe(false);
		expect(qualifiesForHandPicked({ kind: "import" })).toBe(false);
		expect(qualifiesForHandPicked({ kind: "client", clientName: "Chrome" })).toBe(false);
	});
});

describe("emailProvenance", () => {
	it("survives the stored row's parse with the email it came from, leaving out what else the caller held", () => {
		const delivery = { channel: "gmail", receivedAtMessageId: "2026-12-11T22:26:31.530Z#<issue@example.com>" } as const;
		const command = { senderEmail: "news@example.com", delivery, subject: "Digest", senderName: "Example News" };
		assert.deepEqual(SaveProvenanceSchema.parse(emailProvenance(command)), {
			kind: "email",
			senderEmail: "news@example.com",
			delivery,
			subject: "Digest",
		});
	});

	it("keeps a blank subject as the email had it", () => {
		const delivery = { channel: "gmail", receivedAtMessageId: "2026-12-11T22:26:31.530Z#<issue@example.com>" } as const;
		assert.deepEqual(SaveProvenanceSchema.parse(emailProvenance({ senderEmail: "news@example.com", delivery, subject: " " })), {
			kind: "email",
			senderEmail: "news@example.com",
			delivery,
			subject: " ",
		});
	});
});
