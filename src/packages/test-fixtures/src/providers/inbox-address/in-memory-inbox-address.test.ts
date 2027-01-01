import assert from "node:assert/strict";
import { ConditionalCheckFailedException } from "@packages/storage-client";
import { DEFAULT_READLIST_SLUG, ReadlistSlugSchema } from "@packages/domain/readlist";
import { UserIdSchema } from "@packages/domain/user";
import {
	AliasNameSchema,
	DELETED_ACCOUNT_INBOX_OWNER,
	INBOX_ADDRESS_MAX_PER_USER,
	InboxAddressLimitReachedError,
	InboxAddressSchema,
} from "@packages/domain/inbox";
import { initInMemoryInboxAddress } from "./in-memory-inbox-address";

const owner = UserIdSchema.parse("00000000000000000000000000000001");
const otherUser = UserIdSchema.parse("00000000000000000000000000000002");
const DOMAIN = "read.place";
const NAME = AliasNameSchema.parse("news");
const WORK = ReadlistSlugSchema.parse("a1b2c3d4");
const READING = ReadlistSlugSchema.parse("e5f6a7b8");

describe("initInMemoryInboxAddress", () => {
	it("creates an enabled address scoped to the owner", async () => {
		const store = initInMemoryInboxAddress({
			now: () => new Date("2026-06-23T00:00:00.000Z"),
		});

		const entry = await store.createAddress({ userId: owner, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" });

		expect(entry.address).toMatch(/^news-[0-9a-z]{6}@read\.place$/);
		expect(entry.userId).toBe(owner);
		expect(entry.name).toBe(NAME);
		expect(entry.createdAt).toBe("2026-06-23T00:00:00.000Z");
		expect(entry.disabledAt).toBeUndefined();
		expect(entry.readlist).toBeUndefined();
	});

	it("persists the chosen name and surfaces it through list and find", async () => {
		const store = initInMemoryInboxAddress({ now: () => new Date() });
		const created = await store.createAddress({ userId: owner, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" });

		const [listed] = await store.listAddressesByUserId(owner);
		const found = await store.findByAddress(created.address);

		expect(listed.name).toBe(NAME);
		assert(found, "expected the created address to resolve");
		expect(found.name).toBe(NAME);
	});

	it("lists only the requesting user's addresses", async () => {
		const store = initInMemoryInboxAddress({ now: () => new Date() });
		await store.createAddress({ userId: owner, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" });
		await store.createAddress({ userId: owner, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" });
		await store.createAddress({ userId: otherUser, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" });

		const ownerAddresses = await store.listAddressesByUserId(owner);
		const otherAddresses = await store.listAddressesByUserId(otherUser);

		expect(ownerAddresses).toHaveLength(2);
		expect(otherAddresses).toHaveLength(1);
	});

	it("creates an address already routed to a readlist", async () => {
		const store = initInMemoryInboxAddress({ now: () => new Date("2026-06-23T00:00:00.000Z") });

		const entry = await store.createRoutedAddress({
			userId: owner,
			domain: DOMAIN,
			name: NAME,
			purpose: "user-alias",
			deliveryMode: "issue",
			readlist: WORK,
		});

		expect(entry.readlist).toBe(WORK);
		expect(await store.findByAddress(entry.address)).toEqual(entry);
	});

	it("refuses a routed address once the user holds the per-user cap of live addresses", async () => {
		const store = initInMemoryInboxAddress({ now: () => new Date() });
		for (let i = 0; i < INBOX_ADDRESS_MAX_PER_USER; i++) {
			await store.createAddress({ userId: owner, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" });
		}

		await expect(
			store.createRoutedAddress({ userId: owner, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue", readlist: WORK }),
		).rejects.toThrow(InboxAddressLimitReachedError);
	});

	it("throws InboxAddressLimitReachedError once the user holds the per-user cap of live addresses", async () => {
		const store = initInMemoryInboxAddress({ now: () => new Date() });
		for (let i = 0; i < INBOX_ADDRESS_MAX_PER_USER; i++) {
			await store.createAddress({ userId: owner, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" });
		}

		await expect(store.createAddress({ userId: owner, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" })).rejects.toThrow(
			InboxAddressLimitReachedError,
		);
		// The cap is per-user: a different user is unaffected.
		await expect(
			store.createAddress({ userId: otherUser, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" }),
		).resolves.toBeDefined();
	});

	it("exempts an integration-minted address from the cap, so Gmail forwarding still connects at 25 aliases", async () => {
		const store = initInMemoryInboxAddress({ now: () => new Date() });
		for (let i = 0; i < INBOX_ADDRESS_MAX_PER_USER; i++) {
			await store.createAddress({ userId: owner, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" });
		}

		const gateway = await store.createAddress({
			userId: owner,
			domain: DOMAIN,
			name: NAME,
			purpose: "gmail-forwarding",
		});

		expect(gateway.purpose).toBe("gmail-forwarding");
	});

	it("counts Gmail-mapped inboxes toward the cap now that a named inbox consumes a slot", async () => {
		const store = initInMemoryInboxAddress({ now: () => new Date() });
		for (let i = 0; i < INBOX_ADDRESS_MAX_PER_USER; i++) {
			await store.createAddress({ userId: owner, domain: DOMAIN, name: NAME, purpose: "gmail-mapped" });
		}

		await expect(
			store.createAddress({ userId: owner, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" }),
		).rejects.toThrow(InboxAddressLimitReachedError);
	});

	it("frees a slot when a live address is disabled, since only live addresses count toward the cap", async () => {
		const store = initInMemoryInboxAddress({ now: () => new Date() });
		const first = await store.createAddress({ userId: owner, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" });
		for (let i = 1; i < INBOX_ADDRESS_MAX_PER_USER; i++) {
			await store.createAddress({ userId: owner, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" });
		}
		await expect(store.createAddress({ userId: owner, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" })).rejects.toThrow(
			InboxAddressLimitReachedError,
		);

		await store.disableAddress({ userId: owner, address: first.address });

		await expect(store.createAddress({ userId: owner, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" })).resolves.toBeDefined();
	});

	it("disables an owned address by stamping disabledAt", async () => {
		const store = initInMemoryInboxAddress({
			now: () => new Date("2026-06-23T12:00:00.000Z"),
		});
		const entry = await store.createAddress({ userId: owner, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" });

		await store.disableAddress({ userId: owner, address: entry.address });

		const [refreshed] = await store.listAddressesByUserId(owner);
		expect(refreshed.disabledAt).toBe("2026-06-23T12:00:00.000Z");
	});

	it("rejects a disable for an address that does not exist", async () => {
		const store = initInMemoryInboxAddress({ now: () => new Date() });
		const missing = InboxAddressSchema.parse("in-3f9a2c@read.place");

		await expect(
			store.disableAddress({ userId: owner, address: missing }),
		).rejects.toThrow(ConditionalCheckFailedException);

		expect(await store.listAddressesByUserId(owner)).toHaveLength(0);
	});

	it("rejects a disable requested by a non-owner", async () => {
		const store = initInMemoryInboxAddress({ now: () => new Date() });
		const entry = await store.createAddress({ userId: owner, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" });

		await expect(
			store.disableAddress({ userId: otherUser, address: entry.address }),
		).rejects.toThrow(ConditionalCheckFailedException);

		const [refreshed] = await store.listAddressesByUserId(owner);
		expect(refreshed.disabledAt).toBeUndefined();
	});

	it("resolves a created address to its owner via findByAddress", async () => {
		const store = initInMemoryInboxAddress({
			now: () => new Date("2026-06-23T00:00:00.000Z"),
		});
		const created = await store.createAddress({ userId: owner, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" });

		const found = await store.findByAddress(created.address);

		assert(found, "expected the created address to resolve");
		expect(found.userId).toBe(owner);
		expect(found.disabledAt).toBeUndefined();
	});

	it("returns undefined from findByAddress for an unknown address", async () => {
		const store = initInMemoryInboxAddress({ now: () => new Date() });
		const missing = InboxAddressSchema.parse("in-3f9a2c@read.place");

		expect(await store.findByAddress(missing)).toBeUndefined();
	});

	it("surfaces disabledAt through findByAddress for a disabled address", async () => {
		const store = initInMemoryInboxAddress({
			now: () => new Date("2026-06-23T12:00:00.000Z"),
		});
		const created = await store.createAddress({ userId: owner, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" });
		await store.disableAddress({ userId: owner, address: created.address });

		const found = await store.findByAddress(created.address);

		assert(found, "expected the disabled address to resolve");
		expect(found.disabledAt).toBe("2026-06-23T12:00:00.000Z");
	});

	it("enables an owned address by clearing disabledAt", async () => {
		const store = initInMemoryInboxAddress({
			now: () => new Date("2026-06-23T12:00:00.000Z"),
		});
		const entry = await store.createAddress({ userId: owner, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" });
		await store.disableAddress({ userId: owner, address: entry.address });

		await store.enableAddress({ userId: owner, address: entry.address });

		const [refreshed] = await store.listAddressesByUserId(owner);
		expect(refreshed.disabledAt).toBeUndefined();
	});

	it("rejects an enable for an address that does not exist", async () => {
		const store = initInMemoryInboxAddress({ now: () => new Date() });
		const missing = InboxAddressSchema.parse("in-3f9a2c@read.place");

		await expect(
			store.enableAddress({ userId: owner, address: missing }),
		).rejects.toThrow(ConditionalCheckFailedException);

		expect(await store.listAddressesByUserId(owner)).toHaveLength(0);
	});

	it("rejects an enable requested by a non-owner", async () => {
		const store = initInMemoryInboxAddress({ now: () => new Date() });
		const entry = await store.createAddress({ userId: owner, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" });
		await store.disableAddress({ userId: owner, address: entry.address });

		await expect(
			store.enableAddress({ userId: otherUser, address: entry.address }),
		).rejects.toThrow(ConditionalCheckFailedException);

		const [refreshed] = await store.listAddressesByUserId(owner);
		expect(refreshed.disabledAt).not.toBeUndefined();
	});

	describe("setAddressReadlist", () => {
		it("routes an owned address to a readlist and back to All", async () => {
			const store = initInMemoryInboxAddress({ now: () => new Date() });
			const entry = await store.createAddress({ userId: owner, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" });

			await store.setAddressReadlist({ userId: owner, address: entry.address, readlist: WORK });
			const routed = await store.findByAddress(entry.address);
			await store.setAddressReadlist({ userId: owner, address: entry.address, readlist: undefined });
			const unrouted = await store.findByAddress(entry.address);

			expect(routed?.readlist).toBe(WORK);
			expect(unrouted?.readlist).toBeUndefined();
		});

		it("rejects routing an address that does not exist", async () => {
			const store = initInMemoryInboxAddress({ now: () => new Date() });

			await expect(
				store.setAddressReadlist({
					userId: owner,
					address: InboxAddressSchema.parse("in-3f9a2c@read.place"),
					readlist: WORK,
				}),
			).rejects.toThrow(ConditionalCheckFailedException);
		});

		it("rejects routing requested by a non-owner", async () => {
			const store = initInMemoryInboxAddress({ now: () => new Date() });
			const entry = await store.createAddress({ userId: owner, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" });

			await expect(
				store.setAddressReadlist({ userId: otherUser, address: entry.address, readlist: WORK }),
			).rejects.toThrow(ConditionalCheckFailedException);

			expect((await store.findByAddress(entry.address))?.readlist).toBeUndefined();
		});
	});

	describe("setAddressDeliveryMode", () => {
		it("changes what an owned address saves", async () => {
			const store = initInMemoryInboxAddress({ now: () => new Date() });
			const entry = await store.createAddress({ userId: owner, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" });

			await store.setAddressDeliveryMode({ userId: owner, address: entry.address, deliveryMode: "both" });

			expect(entry.deliveryMode).toBe("issue");
			expect((await store.findByAddress(entry.address))?.deliveryMode).toBe("both");
		});

		it("rejects a change requested by a non-owner", async () => {
			const store = initInMemoryInboxAddress({ now: () => new Date() });
			const entry = await store.createAddress({ userId: owner, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" });

			await expect(
				store.setAddressDeliveryMode({ userId: otherUser, address: entry.address, deliveryMode: "links" }),
			).rejects.toThrow(ConditionalCheckFailedException);

			expect((await store.findByAddress(entry.address))?.deliveryMode).toBe("issue");
		});
	});

	describe("clearReadlistFromAddresses", () => {
		it("sends only the owner's addresses routed to that readlist back to All", async () => {
			const store = initInMemoryInboxAddress({ now: () => new Date() });
			const toWork = await store.createAddress({ userId: owner, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" });
			const toReading = await store.createAddress({ userId: owner, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" });
			const othersToWork = await store.createAddress({ userId: otherUser, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" });
			await store.setAddressReadlist({ userId: owner, address: toWork.address, readlist: WORK });
			await store.setAddressReadlist({ userId: owner, address: toReading.address, readlist: READING });
			await store.setAddressReadlist({ userId: otherUser, address: othersToWork.address, readlist: WORK });

			await store.clearReadlistFromAddresses({ userId: owner, readlist: WORK });

			expect((await store.findByAddress(toWork.address))?.readlist).toBeUndefined();
			expect((await store.findByAddress(toReading.address))?.readlist).toBe(READING);
			expect((await store.findByAddress(othersToWork.address))?.readlist).toBe(WORK);
		});
	});

	describe("tombstoneUserAddresses", () => {
		it("unlinks the owner's addresses to the reserved owner, keeps every row, and stamps disabledAt only when unset", async () => {
			let clock = new Date("2026-06-01T00:00:00.000Z");
			const store = initInMemoryInboxAddress({ now: () => clock });
			const live = await store.createAddress({ userId: owner, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" });
			const alreadyDisabled = await store.createAddress({ userId: owner, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" });
			await store.disableAddress({ userId: owner, address: alreadyDisabled.address });
			await store.setAddressReadlist({ userId: owner, address: live.address, readlist: WORK });
			const otherOwned = await store.createAddress({ userId: otherUser, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" });
			clock = new Date("2026-07-01T00:00:00.000Z");

			await store.tombstoneUserAddresses(owner);

			// The owner no longer resolves any address …
			expect(await store.listAddressesByUserId(owner)).toHaveLength(0);
			// … but each hash stays reserved under the sentinel owner, disabled.
			const liveRow = await store.findByAddress(live.address);
			assert(liveRow, "expected the tombstoned live address to survive");
			expect(liveRow.userId).toBe(DELETED_ACCOUNT_INBOX_OWNER);
			expect(liveRow.disabledAt).toBe("2026-07-01T00:00:00.000Z");
			expect(liveRow.readlist).toBeUndefined();
			expect(liveRow.deliveryMode).toBeUndefined();
			// An address disabled before deletion keeps its original disabledAt.
			const disabledRow = await store.findByAddress(alreadyDisabled.address);
			assert(disabledRow, "expected the tombstoned disabled address to survive");
			expect(disabledRow.userId).toBe(DELETED_ACCOUNT_INBOX_OWNER);
			expect(disabledRow.disabledAt).toBe("2026-06-01T00:00:00.000Z");
			// Another user's address is untouched.
			const [otherRow] = await store.listAddressesByUserId(otherUser);
			expect(otherRow.address).toBe(otherOwned.address);
			expect(otherRow.userId).toBe(otherUser);
			expect(otherRow.disabledAt).toBeUndefined();
		});
	});
	describe("readlist addresses", () => {
		it("mints one hidden, uncapped readlist address per readlist and reuses it for every later sender", async () => {
			const store = initInMemoryInboxAddress({ now: () => new Date("2026-09-30T00:00:00.000Z") });
			for (let i = 0; i < INBOX_ADDRESS_MAX_PER_USER; i++) {
				await store.createAddress({ userId: owner, domain: DOMAIN, name: NAME, purpose: "user-alias", deliveryMode: "issue" });
			}

			const minted = await store.getOrCreateReadlistAddress({ userId: owner, domain: DOMAIN, readlist: WORK });
			const reused = await store.getOrCreateReadlistAddress({ userId: owner, domain: DOMAIN, readlist: WORK });

			expect(minted.address).toMatch(/^gmail-[0-9a-z]{6}@read\.place$/);
			expect(minted).toEqual({
				address: minted.address,
				userId: owner,
				name: "gmail",
				token: minted.token,
				createdAt: "2026-09-30T00:00:00.000Z",
				disabledAt: undefined,
				purpose: "gmail-readlist",
				readlist: WORK,
			});
			expect(reused).toEqual(minted);
			expect(await store.findByAddress(minted.address)).toEqual(minted);
		});

		it("leaves the readlist unset on the All address", async () => {
			const store = initInMemoryInboxAddress({ now: () => new Date() });

			const all = await store.getOrCreateReadlistAddress({ userId: owner, domain: DOMAIN, readlist: DEFAULT_READLIST_SLUG });

			expect(all.purpose).toBe("gmail-readlist");
			expect(all.readlist).toBeUndefined();
			expect(await store.findReadlistAddress({ userId: owner, readlist: DEFAULT_READLIST_SLUG })).toEqual(all);
		});

		it("keeps readlists and users apart", async () => {
			const store = initInMemoryInboxAddress({ now: () => new Date() });

			const work = await store.getOrCreateReadlistAddress({ userId: owner, domain: DOMAIN, readlist: WORK });
			const reading = await store.getOrCreateReadlistAddress({ userId: owner, domain: DOMAIN, readlist: READING });
			const othersWork = await store.getOrCreateReadlistAddress({ userId: otherUser, domain: DOMAIN, readlist: WORK });

			expect(new Set([work.address, reading.address, othersWork.address]).size).toBe(3);
			expect(othersWork.userId).toBe(otherUser);
		});

		it("converges concurrent creations on one live address and disables the loser's row", async () => {
			const store = initInMemoryInboxAddress({ now: () => new Date() });

			const [first, second] = await Promise.all([
				store.getOrCreateReadlistAddress({ userId: owner, domain: DOMAIN, readlist: WORK }),
				store.getOrCreateReadlistAddress({ userId: owner, domain: DOMAIN, readlist: WORK }),
			]);

			expect(second).toEqual(first);
			const rows = await store.listAddressesByUserId(owner);
			expect(rows.map((row) => row.disabledAt === undefined).sort()).toEqual([false, true]);
			expect(rows.find((row) => row.disabledAt === undefined)?.address).toBe(first.address);
		});

		it("finds no readlist address before one is created", async () => {
			const store = initInMemoryInboxAddress({ now: () => new Date() });

			expect(await store.findReadlistAddress({ userId: owner, readlist: WORK })).toBeUndefined();
		});

		it("retires a readlist address by disabling it and freeing the readlist for a fresh address", async () => {
			const store = initInMemoryInboxAddress({ now: () => new Date("2026-09-30T00:00:00.000Z") });
			const retired = await store.getOrCreateReadlistAddress({ userId: owner, domain: DOMAIN, readlist: WORK });

			expect(await store.retireReadlistAddress({ userId: owner, readlist: WORK })).toBe(retired.address);

			expect((await store.findByAddress(retired.address))?.disabledAt).toBe("2026-09-30T00:00:00.000Z");
			expect(await store.findReadlistAddress({ userId: owner, readlist: WORK })).toBeUndefined();
			const fresh = await store.getOrCreateReadlistAddress({ userId: owner, domain: DOMAIN, readlist: WORK });
			expect((await store.listAddressesByUserId(owner)).map((row) => row.address)).toEqual([retired.address, fresh.address]);
			expect(await store.findReadlistAddress({ userId: owner, readlist: WORK })).toEqual(fresh);
		});

		it("retires nothing when the readlist never had an address", async () => {
			const store = initInMemoryInboxAddress({ now: () => new Date() });

			expect(await store.retireReadlistAddress({ userId: owner, readlist: WORK })).toBeUndefined();
		});

		it("deletes only the owner's readlist claims, leaving the address rows in place", async () => {
			const store = initInMemoryInboxAddress({ now: () => new Date() });
			const owned = await store.getOrCreateReadlistAddress({ userId: owner, domain: DOMAIN, readlist: WORK });
			const others = await store.getOrCreateReadlistAddress({ userId: otherUser, domain: DOMAIN, readlist: WORK });

			await store.deleteReadlistAddressClaims(owner);

			expect(await store.findReadlistAddress({ userId: owner, readlist: WORK })).toBeUndefined();
			expect(await store.findReadlistAddress({ userId: otherUser, readlist: WORK })).toEqual(others);
			expect(await store.findByAddress(owned.address)).toEqual(owned);
		});
	});
});
