import assert from "node:assert/strict";
import { UserIdSchema } from "../user";
import {
	addressCapReached,
	countLiveCappedAddresses,
	isLiveAddress,
	isCappedAddress,
} from "./inbox-address.live";
import {
	AliasNameSchema,
	buildInboxAddress,
	DEFAULT_INBOX_ADDRESS_PURPOSE,
	generateInboxToken,
	INBOX_ADDRESS_MAX_PER_USER,
	type InboxAddressPurpose,
} from "./inbox-address.schema";
import type { InboxAddressEntry } from "./inbox-address.types";

const NAME = AliasNameSchema.parse("news");
const DISABLED_AT = "2026-01-02T00:00:00.000Z";

function makeEntry(
	input: { disabledAt?: string; purpose?: InboxAddressPurpose } = {},
): InboxAddressEntry {
	const token = generateInboxToken();
	return {
		address: buildInboxAddress({ name: NAME, token, domain: "read.place" }),
		userId: UserIdSchema.parse("user-1"),
		name: NAME,
		token,
		createdAt: "2026-01-01T00:00:00.000Z",
		disabledAt: input.disabledAt,
		purpose: input.purpose ?? DEFAULT_INBOX_ADDRESS_PURPOSE,
		readlist: undefined,
		deliveryMode: undefined,
	};
}

function liveUserAliases(count: number): InboxAddressEntry[] {
	return Array.from({ length: count }, () => makeEntry());
}

describe("isLiveAddress", () => {
	it("treats an address with no disabledAt stamp as live", () => {
		assert.equal(isLiveAddress(makeEntry()), true);
	});

	it("treats a disabled address as not live", () => {
		assert.equal(isLiveAddress(makeEntry({ disabledAt: DISABLED_AT })), false);
	});
});

describe("isCappedAddress", () => {
	it("includes user aliases and named Gmail inboxes", () => {
		assert.equal(isCappedAddress(makeEntry()), true);
		assert.equal(isCappedAddress(makeEntry({ purpose: "gmail-mapped" })), true);
	});

	it("exempts the Gmail gateway address", () => {
		assert.equal(isCappedAddress(makeEntry({ purpose: "gmail-forwarding" })), false);
	});

	it("exempts a hidden Gmail readlist address", () => {
		assert.equal(isCappedAddress(makeEntry({ purpose: "gmail-readlist" })), false);
	});
});

describe("countLiveCappedAddresses", () => {
	it("counts every live address except the Gmail gateway and readlist addresses", () => {
		const entries = [
			makeEntry(),
			makeEntry({ purpose: "gmail-forwarding" }),
			makeEntry({ purpose: "gmail-readlist" }),
			makeEntry({ purpose: "gmail-mapped" }),
			makeEntry({ disabledAt: DISABLED_AT }),
		];
		assert.equal(countLiveCappedAddresses(entries), 2);
	});

	it("returns zero when the user holds only the exempt gateway", () => {
		assert.equal(countLiveCappedAddresses([makeEntry({ purpose: "gmail-forwarding" })]), 0);
	});
});

describe("addressCapReached", () => {
	it("reaches the cap for a user alias once the user holds the maximum live capped addresses", () => {
		const owned = liveUserAliases(INBOX_ADDRESS_MAX_PER_USER);
		assert.equal(addressCapReached({ purpose: "user-alias", owned }), true);
	});

	it("leaves room for a user alias when one of the cap-worth of rows is disabled", () => {
		const owned = [
			...liveUserAliases(INBOX_ADDRESS_MAX_PER_USER - 1),
			makeEntry({ disabledAt: DISABLED_AT }),
		];
		assert.equal(addressCapReached({ purpose: "user-alias", owned }), false);
	});

	it("never caps the Gmail gateway address, even when the cap is full", () => {
		const owned = liveUserAliases(INBOX_ADDRESS_MAX_PER_USER);
		assert.equal(addressCapReached({ purpose: "gmail-forwarding", owned }), false);
	});

	it("never caps a Gmail readlist address, even when the cap is full", () => {
		const owned = liveUserAliases(INBOX_ADDRESS_MAX_PER_USER);
		assert.equal(addressCapReached({ purpose: "gmail-readlist", owned }), false);
	});

	it("leaves room for a user alias when the user holds many readlist addresses", () => {
		const owned = [
			...liveUserAliases(INBOX_ADDRESS_MAX_PER_USER - 1),
			...Array.from({ length: INBOX_ADDRESS_MAX_PER_USER }, () => makeEntry({ purpose: "gmail-readlist" })),
		];
		assert.equal(addressCapReached({ purpose: "user-alias", owned }), false);
	});

	it("caps a Gmail-mapped inbox once the cap is full, since it now counts", () => {
		const owned = liveUserAliases(INBOX_ADDRESS_MAX_PER_USER);
		assert.equal(addressCapReached({ purpose: "gmail-mapped", owned }), true);
	});

	it("counts a Gmail-mapped row toward the cap alongside user aliases", () => {
		const owned = [
			...liveUserAliases(INBOX_ADDRESS_MAX_PER_USER - 1),
			makeEntry({ purpose: "gmail-mapped" }),
		];
		assert.equal(addressCapReached({ purpose: "user-alias", owned }), true);
	});
});
