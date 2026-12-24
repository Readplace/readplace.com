import assert from "node:assert/strict";
import { gmailStateSubkey } from "./gmail-state-subkey";

describe("gmailStateSubkey", () => {
	it("gives each purpose a key of its own", () => {
		const ownerKey = gmailStateSubkey({ secret: "state-secret", purpose: "connect-owner" });
		const verifierKey = gmailStateSubkey({ secret: "state-secret", purpose: "pkce-verifier" });

		assert.notEqual(ownerKey, verifierKey);
		assert.deepEqual([ownerKey, verifierKey].map((key) => Buffer.from(key, "base64url").byteLength), [32, 32]);
	});

	it("gives the same key for the same secret and purpose", () => {
		assert.equal(
			gmailStateSubkey({ secret: "state-secret", purpose: "connect-owner" }),
			gmailStateSubkey({ secret: "state-secret", purpose: "connect-owner" }),
		);
	});
});
