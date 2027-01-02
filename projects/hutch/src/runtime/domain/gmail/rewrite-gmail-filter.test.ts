import assert from "node:assert/strict";
import { ForwardableSenderSchema, GMAIL_FILTER_QUERY_MAX_LENGTH, GmailAccountEmailSchema } from "@packages/domain/gmail";
import { InboxAddressSchema } from "@packages/domain/inbox";
import { UserIdSchema } from "@packages/domain/user";
import { Logger } from "@packages/logger";
import type { GmailFilter, GmailFilters } from "@packages/provider-contracts/gmail-filters";
import { initInMemoryGmailConnection } from "@packages/test-fixtures/providers/gmail-connection";
import { initInMemoryGmailFilters } from "@packages/test-fixtures/providers/gmail-filters";
import { initInMemoryGmailMapping } from "@packages/test-fixtures/providers/gmail-mapping";
import { initInMemoryInboxAddress } from "@packages/test-fixtures/providers/inbox-address";
import { AliasNameSchema, GMAIL_FORWARDING_ALIAS } from "@packages/domain/inbox";
import { initRewriteGmailFilter } from "./rewrite-gmail-filter";

const USER = UserIdSchema.parse("00000000000000000000000000000001");
const GATEWAY = InboxAddressSchema.parse("gmail-a7b2c9@read.place");
const ACCOUNT = GmailAccountEmailSchema.parse("reader@gmail.com");
const TLDR = ForwardableSenderSchema.parse("dan@tldr.tech");
const BREW = ForwardableSenderSchema.parse("crew@morningbrew.com");
const NOW = new Date("2026-08-27T00:00:00.000Z");

async function makeHarness(options: {
	gmail?: GmailFilters;
	seedFilters?: GmailFilter[];
	connected?: boolean;
	confirmed?: boolean;
	revoked?: boolean;
	accountKnown?: boolean;
	onFilter?: readonly (typeof TLDR)[];
} = {}) {
	const gmail = initInMemoryGmailFilters(options.seedFilters);
	const connections = initInMemoryGmailConnection({ now: () => NOW });
	const mappings = initInMemoryGmailMapping({ now: () => NOW });
	const addresses = initInMemoryInboxAddress({ now: () => NOW });

	if (options.connected !== false) {
		await connections.createConnection({
			userId: USER,
			gatewayAddress: GATEWAY,
		});
		if (options.accountKnown !== false) await connections.recordAccountEmail({ userId: USER, accountEmail: ACCOUNT });
		if (options.confirmed !== false) await connections.markForwardingConfirmed({ userId: USER });
		if (options.revoked === true) {
			await connections.markRevoked({ userId: USER, reason: "invalid-grant" });
		}
	}
	for (const sender of options.onFilter ?? [TLDR]) {
		await mappings.addSenderToFilter({ userId: USER, accountEmail: ACCOUNT, senderEmail: sender });
	}

	const logs: { message: string; data: unknown }[] = [];
	const capture = (...args: unknown[]) => {
		logs.push({ message: String(args[0]), data: args[1] });
	};
	const rewrite = initRewriteGmailFilter({
		filters: options.gmail ?? gmail.api,
		connections,
		mappings,
		addresses,
		now: () => NOW,
		logger: Logger.from({ info: capture, warn: capture, error: capture, debug: capture }),
	});

	return { rewrite, gmail, connections, mappings, addresses, logs };
}

function overCapSender(index: number) {
	return ForwardableSenderSchema.parse(`s${String(index).padStart(4, "0")}@example.com`);
}

function sendersExceedingQueryCap() {
	const perSenderQueryLength = overCapSender(1).length + " OR ".length;
	const count = Math.ceil(GMAIL_FILTER_QUERY_MAX_LENGTH / perSenderQueryLength) + 1;
	return Array.from({ length: count }, (_unused, index) => overCapSender(index + 1));
}

describe("initRewriteGmailFilter", () => {
	it("writes the filter, reads it back, and records it on the connection", async () => {
		const { rewrite, gmail, connections } = await makeHarness({ onFilter: [TLDR, BREW] });

		const result = await rewrite({ userId: USER });

		assert.deepEqual(result, { ok: true, filterCount: 1, senderCount: 2 });
		assert.deepEqual(gmail.created, [
			{ query: "from:(crew@morningbrew.com OR dan@tldr.tech)", forwardTo: GATEWAY },
		]);
		const connection = await connections.findConnectionByUserId(USER);
		assert.equal(connection?.filterCount, 1);
		assert.equal(connection?.filterSenderCount, 2);
	});

	it("creates the replacement before deleting the filter it supersedes", async () => {
		const { rewrite, gmail } = await makeHarness({
			seedFilters: [{ id: "f-old", query: "from:(dan@tldr.tech)", forwardTo: GATEWAY }],
			onFilter: [TLDR, BREW],
		});

		await rewrite({ userId: USER });

		assert.deepEqual(gmail.deleted, ["f-old"]);
		assert.deepEqual(
			[...gmail.store.values()].map((filter) => filter.query),
			["from:(crew@morningbrew.com OR dan@tldr.tech)"],
		);
	});

	it("logs the replaced filter by id without leaking the query or its senders", async () => {
		const { rewrite, logs } = await makeHarness({
			seedFilters: [{ id: "f-old", query: "from:(dan@tldr.tech)", forwardTo: GATEWAY }],
			onFilter: [TLDR, BREW],
		});

		await rewrite({ userId: USER });

		for (const line of logs) {
			const serialized = JSON.stringify(line);
			assert.equal(serialized.includes("from:("), false);
			assert.equal(serialized.includes("dan@tldr.tech"), false);
			assert.equal(serialized.includes("crew@morningbrew.com"), false);
		}
		const replaced = logs.find(
			(line) => line.message === "[rewrite-gmail-filter] replaced filter",
		);
		assert(replaced, "the replacement path logs a replaced-filter line");
		assert.equal(JSON.stringify(replaced.data).includes("f-old"), true);
		assert.equal(JSON.stringify(replaced.data).includes(USER), true);
	});

	it("leaves a filter alone when it already carries the query the senders produce", async () => {
		const { rewrite, gmail, connections } = await makeHarness({
			seedFilters: [{ id: "f-live", query: "from:(dan@tldr.tech)", forwardTo: GATEWAY }],
		});

		const result = await rewrite({ userId: USER });

		assert.deepEqual(result, { ok: true, filterCount: 1, senderCount: 1 });
		assert.deepEqual(gmail.created, []);
		assert.deepEqual(gmail.deleted, []);
		assert.equal((await connections.findConnectionByUserId(USER))?.filterCount, 1);
	});

	it("reads an owned filter back before deciding it is live", async () => {
		const gmail = initInMemoryGmailFilters([
			{ id: "f-live", query: "from:(dan@tldr.tech)", forwardTo: GATEWAY },
			{ id: "f-theirs", query: "from:(boss@work.com)", forwardTo: "them@work.com" },
			{ id: "f-label", query: "from:(boss@work.com)", forwardTo: undefined },
		]);
		const readIds: string[] = [];
		const { rewrite } = await makeHarness({
			gmail: {
				...gmail.api,
				getFilter: async (input) => {
					readIds.push(input.filterId);
					return gmail.api.getFilter(input);
				},
			},
		});

		const result = await rewrite({ userId: USER });

		assert.deepEqual(result, { ok: true, filterCount: 1, senderCount: 1 });
		assert.deepEqual(readIds, ["f-live"]);
		assert.deepEqual(gmail.created, []);
		assert.deepEqual(gmail.deleted, []);
	});

	it("collapses a duplicate pair back to exactly one filter", async () => {
		const { rewrite, gmail } = await makeHarness({
			seedFilters: [
				{ id: "f-a", query: "from:(dan@tldr.tech)", forwardTo: GATEWAY },
				{ id: "f-b", query: "from:(dan@tldr.tech)", forwardTo: GATEWAY },
			],
		});

		await rewrite({ userId: USER });

		assert.deepEqual(gmail.deleted, ["f-a", "f-b"]);
		assert.equal(gmail.store.size, 1);
	});

	it("never touches a filter that forwards somewhere else", async () => {
		const { rewrite, gmail } = await makeHarness({
			seedFilters: [{ id: "f-theirs", query: "from:(boss@work.com)", forwardTo: "them@work.com" }],
		});

		await rewrite({ userId: USER });

		assert.deepEqual(gmail.deleted, []);
		assert.equal(gmail.store.size, 2);
	});

	it("removes the filter entirely once the last sender is gone", async () => {
		const { rewrite, gmail, connections, mappings } = await makeHarness({
			seedFilters: [{ id: "f-live", query: "from:(dan@tldr.tech)", forwardTo: GATEWAY }],
		});
		await mappings.removeMapping({ userId: USER, accountEmail: ACCOUNT, senderEmail: TLDR });

		const result = await rewrite({ userId: USER });

		assert.deepEqual(result, { ok: true, filterCount: 0, senderCount: 0 });
		assert.deepEqual(gmail.deleted, ["f-live"]);
		const connection = await connections.findConnectionByUserId(USER);
		assert.equal(connection?.filterCount, undefined);
	});

	it("does not write a filter for a sender given a destination but never added to the filter", async () => {
		const { rewrite, gmail, mappings } = await makeHarness({ onFilter: [] });
		await mappings.mapSenderToAddress({ userId: USER, accountEmail: ACCOUNT, senderEmail: TLDR, mappedAddresses: [GATEWAY], deliveryMode: "links" });

		assert.deepEqual(await rewrite({ userId: USER }), { ok: true, filterCount: 0, senderCount: 0 });
		assert.deepEqual(gmail.created, []);
	});

	it("forwards only the connected Gmail account's senders, leaving another account's kept mappings out", async () => {
		const { rewrite, gmail, mappings } = await makeHarness({ onFilter: [TLDR] });
		await mappings.addSenderToFilter({ userId: USER, accountEmail: GmailAccountEmailSchema.parse("reader@work.example"), senderEmail: BREW });

		await rewrite({ userId: USER });

		assert.deepEqual(gmail.created, [{ query: "from:(dan@tldr.tech)", forwardTo: GATEWAY }]);
	});

	it("forwards nothing for a connection whose Gmail account was never recorded", async () => {
		const { rewrite, gmail } = await makeHarness({ accountKnown: false, onFilter: [TLDR] });

		assert.deepEqual(await rewrite({ userId: USER }), { ok: true, filterCount: 0, senderCount: 0 });
		assert.deepEqual(gmail.created, []);
	});

	it("refuses to write a query longer than Gmail accepts and says why", async () => {
		const { rewrite, gmail, connections } = await makeHarness({
			onFilter: sendersExceedingQueryCap(),
		});

		const result = await rewrite({ userId: USER });

		assert.deepEqual(result, {
			ok: false,
			reason: "query-too-long",
			forwardTo: GATEWAY,
			senderCount: sendersExceedingQueryCap().length,
			senderCapacity: 48,
		});
		assert.deepEqual(gmail.created, []);
		const connection = await connections.findConnectionByUserId(USER);
		assert.deepEqual(connection?.lastFilterError, {
			code: "query-too-long",
			forwardTo: GATEWAY,
			senderCount: sendersExceedingQueryCap().length,
			senderCapacity: 48,
			at: NOW.toISOString(),
		});
	});

	it("deletes the filter Gmail silently rewrote and records the mismatch", async () => {
		const gmail = initInMemoryGmailFilters();
		const { rewrite, connections } = await makeHarness({
			gmail: {
				...gmail.api,
				getFilter: async ({ filterId }) => ({
					ok: true,
					value: { id: filterId, query: "from:(truncated", forwardTo: GATEWAY },
				}),
			},
		});

		const result = await rewrite({ userId: USER });

		assert.equal(result.ok === false && result.reason, "rejected");
		assert.deepEqual(gmail.deleted, ["f-101"]);
		const connection = await connections.findConnectionByUserId(USER);
		const error = connection?.lastFilterError;
		assert(error?.code === "rejected");
		assert.equal(error.message, "Gmail stored a different query than the one sent (from:(truncated)");
	});

	it("names the missing query when Gmail reads the filter back with none", async () => {
		const gmail = initInMemoryGmailFilters();
		const { rewrite, connections } = await makeHarness({
			gmail: {
				...gmail.api,
				getFilter: async ({ filterId }) => ({
					ok: true,
					value: { id: filterId, query: undefined, forwardTo: GATEWAY },
				}),
			},
		});

		await rewrite({ userId: USER });

		const connection = await connections.findConnectionByUserId(USER);
		const error = connection?.lastFilterError;
		assert(error?.code === "rejected");
		assert.equal(error.message, "Gmail stored a different query than the one sent (none)");
	});

	it("reports a user who never connected Gmail", async () => {
		const { rewrite } = await makeHarness({ connected: false });

		assert.deepEqual(await rewrite({ userId: USER }), { ok: false, reason: "not-connected" });
	});

	it("reports a connection whose grant is already gone", async () => {
		const { rewrite } = await makeHarness({ revoked: true });

		assert.deepEqual(await rewrite({ userId: USER }), { ok: false, reason: "reauth-required" });
	});

	it("reports a connection whose forwarding address Google has not confirmed", async () => {
		const { rewrite } = await makeHarness({ confirmed: false });

		assert.deepEqual(await rewrite({ userId: USER }), { ok: false, reason: "not-confirmed" });
	});

	it("marks the connection revoked when Gmail refuses the grant", async () => {
		const gmail = initInMemoryGmailFilters();
		const { rewrite, connections } = await makeHarness({
			gmail: { ...gmail.api, listFilters: async () => ({ ok: false, reason: "reauth-required" }) },
		});

		const result = await rewrite({ userId: USER });

		assert.deepEqual(result, { ok: false, reason: "reauth-required" });
		assert.equal((await connections.findConnectionByUserId(USER))?.revokedReason, "invalid-grant");
	});

	it("passes a Gmail outage back for redrive without recording an error", async () => {
		const gmail = initInMemoryGmailFilters();
		const { rewrite, connections } = await makeHarness({
			gmail: {
				...gmail.api,
				listFilters: async () => ({ ok: false, reason: "unavailable", status: 503 }),
			},
		});

		const result = await rewrite({ userId: USER });

		assert.deepEqual(result, { ok: false, reason: "unavailable", status: 503 });
		assert.equal((await connections.findConnectionByUserId(USER))?.lastFilterError, undefined);
	});

	it("records why Gmail refused to create the filter", async () => {
		const gmail = initInMemoryGmailFilters();
		const { rewrite, connections } = await makeHarness({
			gmail: {
				...gmail.api,
				createForwardingFilter: async () => ({
					ok: false,
					reason: "rejected",
					status: 400,
					message: "Unrecognized forwarding address",
				}),
			},
		});

		const result = await rewrite({ userId: USER });

		assert.deepEqual(result, {
			ok: false,
			reason: "rejected",
			message: "Unrecognized forwarding address",
		});
		const error = (await connections.findConnectionByUserId(USER))?.lastFilterError;
		assert(error?.code === "rejected");
		assert.equal(error.message, "Unrecognized forwarding address");
	});

	it("stops when the filter it just wrote cannot be read back", async () => {
		const gmail = initInMemoryGmailFilters();
		const { rewrite } = await makeHarness({
			gmail: {
				...gmail.api,
				getFilter: async () => ({ ok: false, reason: "unavailable", status: 500 }),
			},
		});

		assert.deepEqual(await rewrite({ userId: USER }), {
			ok: false,
			reason: "unavailable",
			status: 500,
		});
	});

	it("stops and records why when an owned filter cannot be read back", async () => {
		const gmail = initInMemoryGmailFilters([
			{ id: "f-live", query: "from:(dan@tldr.tech)", forwardTo: GATEWAY },
		]);
		const { rewrite, connections } = await makeHarness({
			gmail: {
				...gmail.api,
				getFilter: async () => ({
					ok: false,
					reason: "rejected",
					status: 404,
					message: "Requested entity was not found.",
				}),
			},
		});

		const result = await rewrite({ userId: USER });

		assert.deepEqual(result, { ok: false, reason: "rejected", message: "Requested entity was not found." });
		assert.deepEqual(gmail.created, []);
		assert.deepEqual(gmail.deleted, []);
		const error = (await connections.findConnectionByUserId(USER))?.lastFilterError;
		assert(error?.code === "rejected");
		assert.equal(error.message, "Requested entity was not found.");
	});

	it("passes an outage reading an owned filter back for redrive without touching any filter", async () => {
		const gmail = initInMemoryGmailFilters([
			{ id: "f-old", query: "from:(old@example.com)", forwardTo: GATEWAY },
		]);
		const { rewrite, connections } = await makeHarness({
			gmail: {
				...gmail.api,
				getFilter: async () => ({ ok: false, reason: "unavailable", status: 503 }),
			},
		});

		assert.deepEqual(await rewrite({ userId: USER }), { ok: false, reason: "unavailable", status: 503 });
		assert.deepEqual(gmail.created, []);
		assert.deepEqual(gmail.deleted, []);
		assert.equal((await connections.findConnectionByUserId(USER))?.lastFilterError, undefined);
	});

	it("stops when the superseded filter cannot be deleted", async () => {
		const gmail = initInMemoryGmailFilters([
			{ id: "f-old", query: "from:(old@example.com)", forwardTo: GATEWAY },
		]);
		const { rewrite } = await makeHarness({
			gmail: {
				...gmail.api,
				deleteFilter: async () => ({ ok: false, reason: "unavailable", status: 500 }),
			},
		});

		assert.deepEqual(await rewrite({ userId: USER }), {
			ok: false,
			reason: "unavailable",
			status: 500,
		});
	});

	it("stops when the last filter cannot be removed after the last sender goes", async () => {
		const gmail = initInMemoryGmailFilters([
			{ id: "f-live", query: "from:(dan@tldr.tech)", forwardTo: GATEWAY },
		]);
		const { rewrite, mappings } = await makeHarness({
			gmail: {
				...gmail.api,
				deleteFilter: async () => ({ ok: false, reason: "unavailable", status: 500 }),
			},
		});
		await mappings.removeMapping({ userId: USER, accountEmail: ACCOUNT, senderEmail: TLDR });

		assert.deepEqual(await rewrite({ userId: USER }), {
			ok: false,
			reason: "unavailable",
			status: 500,
		});
	});

	it("forwards every mapped sender through the gateway", async () => {
		const { rewrite, gmail, addresses, mappings } = await makeHarness({ onFilter: [TLDR] });
		const tech = await addresses.createAddress({
			userId: USER,
			domain: "read.place",
			name: AliasNameSchema.parse("tech"),
			purpose: "gmail-mapped",
		});
		const news = await addresses.createAddress({
			userId: USER,
			domain: "read.place",
			name: AliasNameSchema.parse("news"),
			purpose: "gmail-mapped",
		});
		await mappings.addSenderToFilter({ userId: USER, accountEmail: ACCOUNT, senderEmail: BREW });
		await mappings.mapSenderToAddress({ userId: USER, accountEmail: ACCOUNT, senderEmail: TLDR, mappedAddresses: [tech.address], deliveryMode: "links" });
		await mappings.mapSenderToAddress({ userId: USER, accountEmail: ACCOUNT, senderEmail: BREW, mappedAddresses: [news.address], deliveryMode: "links" });

		const result = await rewrite({ userId: USER });

		assert(result.ok);
		assert.equal(result.filterCount, 1);
		assert.equal(result.senderCount, 2);
		assert.deepEqual(gmail.created, [
			{ query: "from:(crew@morningbrew.com OR dan@tldr.tech)", forwardTo: GATEWAY },
		]);
	});

	it("replaces a stale filter that forwards to an earlier, retired gateway", async () => {
		const { rewrite, gmail, addresses } = await makeHarness({ onFilter: [TLDR] });
		const earlier = await addresses.createAddress({
			userId: USER,
			domain: "read.place",
			name: GMAIL_FORWARDING_ALIAS,
			purpose: "gmail-forwarding",
		});
		await addresses.disableAddress({ userId: USER, address: earlier.address });
		gmail.store.set("f-earlier", {
			id: "f-earlier",
			query: "from:(dan@tldr.tech)",
			forwardTo: earlier.address,
		});

		const result = await rewrite({ userId: USER });

		assert.deepEqual(result, { ok: true, filterCount: 1, senderCount: 1 });
		assert.deepEqual(gmail.created, [{ query: "from:(dan@tldr.tech)", forwardTo: GATEWAY }]);
		assert.deepEqual(gmail.deleted, ["f-earlier"]);
	});

	it("leaves alone a filter the reader made to their save-by-email address", async () => {
		const { rewrite, gmail, addresses } = await makeHarness({ onFilter: [TLDR] });
		const saveByEmail = await addresses.createAddress({
			userId: USER,
			domain: "read.place",
			name: AliasNameSchema.parse("reading"),
			purpose: "user-alias",
			deliveryMode: "links",
		});
		const readersFilter = { id: "f-reader", query: "from:(boss@work.com)", forwardTo: saveByEmail.address };
		gmail.store.set(readersFilter.id, readersFilter);

		const result = await rewrite({ userId: USER });

		assert.deepEqual(result, { ok: true, filterCount: 1, senderCount: 1 });
		assert.deepEqual(gmail.deleted, []);
		assert.deepEqual(gmail.created, [{ query: "from:(dan@tldr.tech)", forwardTo: GATEWAY }]);
		assert.deepEqual(gmail.store.get(readersFilter.id), readersFilter);
	});

	it("leaves alone a filter forwarding to a mapped inbox", async () => {
		const { rewrite, gmail, addresses } = await makeHarness({ onFilter: [TLDR] });
		const tech = await addresses.createAddress({
			userId: USER,
			domain: "read.place",
			name: AliasNameSchema.parse("tech"),
			purpose: "gmail-mapped",
		});
		const mappedFilter = { id: "f-tech", query: "from:(editor@weekly.example)", forwardTo: tech.address };
		gmail.store.set(mappedFilter.id, mappedFilter);

		const result = await rewrite({ userId: USER });

		assert.deepEqual(result, { ok: true, filterCount: 1, senderCount: 1 });
		assert.deepEqual(gmail.deleted, []);
		assert.deepEqual(gmail.created, [{ query: "from:(dan@tldr.tech)", forwardTo: GATEWAY }]);
		assert.deepEqual(gmail.store.get(mappedFilter.id), mappedFilter);
	});
});
