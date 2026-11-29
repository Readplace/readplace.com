import assert from "node:assert/strict";
import {
	EmailLinkOrdinalSchema,
	InboxAddressSchema,
	type InboxEmailEntry,
	LinkSweepIdSchema,
	MessageIdSchema,
} from "@packages/domain/inbox";
import { UserIdSchema } from "@packages/domain/user";
import { initInMemoryInboxEmail } from "./in-memory-inbox-email";

const owner = UserIdSchema.parse("00000000000000000000000000000001");
const otherUser = UserIdSchema.parse("00000000000000000000000000000002");

function makeEntry(overrides: Partial<InboxEmailEntry> = {}): InboxEmailEntry {
	return {
		userId: owner,
		receivedAtMessageId: "2026-06-23T00:00:00.000Z#<m-1@example.com>",
		messageId: MessageIdSchema.parse("<m-1@example.com>"),
		recipientAddress: InboxAddressSchema.parse("in-3f9a2c@read.place"),
		senderEmail: "news@example.com",
		subject: "Weekly digest",
		status: "received",
		receivedAt: "2026-06-23T00:00:00.000Z",
		rawEmailS3Key: "inbound/m-1",
		bodyS3Key: "content/m-1/content.html",
		linkCounts: undefined,
		...overrides,
	};
}

describe("initInMemoryInboxEmail", () => {
	it("stores then gets an email by its composite key", async () => {
		const store = initInMemoryInboxEmail();
		const entry = makeEntry();

		expect(await store.putEmail(entry)).toBe("stored");
		const found = await store.getEmail({
			userId: owner,
			receivedAtMessageId: entry.receivedAtMessageId,
		});

		assert(found, "expected the stored email to resolve");
		expect(found.subject).toBe("Weekly digest");
	});

	it("reports a redelivery of the same sort key as a duplicate without overwriting", async () => {
		const store = initInMemoryInboxEmail();
		const entry = makeEntry();

		await store.putEmail(entry);
		expect(await store.putEmail({ ...entry, subject: "Tampered" })).toBe("duplicate");

		const found = await store.getEmail({
			userId: owner,
			receivedAtMessageId: entry.receivedAtMessageId,
		});
		assert(found);
		expect(found.subject).toBe("Weekly digest");
	});

	it("lists only the owner's emails, newest first", async () => {
		const store = initInMemoryInboxEmail();
		await store.putEmail(
			makeEntry({
				messageId: MessageIdSchema.parse("<older@x>"),
				receivedAtMessageId: "2026-06-23T08:00:00.000Z#<older@x>",
				subject: "Older",
			}),
		);
		await store.putEmail(
			makeEntry({
				messageId: MessageIdSchema.parse("<newer@x>"),
				receivedAtMessageId: "2026-06-23T09:00:00.000Z#<newer@x>",
				subject: "Newer",
			}),
		);
		await store.putEmail(
			makeEntry({
				userId: otherUser,
				messageId: MessageIdSchema.parse("<other@x>"),
				receivedAtMessageId: "2026-06-23T10:00:00.000Z#<other@x>",
				subject: "Other user",
			}),
		);

		const ownerEmails = await store.listEmailsByUserId({
			userId: owner,
			cursor: undefined,
			pageSize: 20,
		});

		expect(ownerEmails.emails.map((e) => e.subject)).toEqual(["Newer", "Older"]);
		expect(ownerEmails).toMatchObject({ hasNewer: false, hasOlder: false });
	});

	it("walks older pages from a cursor and back newer to the top", async () => {
		const store = initInMemoryInboxEmail();
		for (const hour of ["08", "09", "10"]) {
			await store.putEmail(
				makeEntry({
					messageId: MessageIdSchema.parse(`<m-${hour}@x>`),
					receivedAtMessageId: `2026-06-23T${hour}:00:00.000Z#<m-${hour}@x>`,
					subject: `At ${hour}`,
				}),
			);
		}

		const pageOne = await store.listEmailsByUserId({
			userId: owner,
			cursor: undefined,
			pageSize: 2,
		});
		expect(pageOne.emails.map((e) => e.subject)).toEqual(["At 10", "At 09"]);
		expect(pageOne).toMatchObject({ hasNewer: false, hasOlder: true });

		const older = await store.listEmailsByUserId({
			userId: owner,
			cursor: {
				direction: "older",
				receivedAtMessageId: pageOne.emails[1].receivedAtMessageId,
			},
			pageSize: 2,
		});
		expect(older.emails.map((e) => e.subject)).toEqual(["At 08"]);
		expect(older).toMatchObject({ hasNewer: true, hasOlder: false });

		const newer = await store.listEmailsByUserId({
			userId: owner,
			cursor: {
				direction: "newer",
				receivedAtMessageId: older.emails[0].receivedAtMessageId,
			},
			pageSize: 2,
		});
		expect(newer.emails.map((e) => e.subject)).toEqual(["At 10", "At 09"]);
		expect(newer).toMatchObject({ hasNewer: false, hasOlder: true });
	});

	it("takes the newer rows adjacent to the cursor when more than a page exist", async () => {
		const store = initInMemoryInboxEmail();
		for (const hour of ["07", "08", "09", "10"]) {
			await store.putEmail(
				makeEntry({
					messageId: MessageIdSchema.parse(`<m-${hour}@x>`),
					receivedAtMessageId: `2026-06-23T${hour}:00:00.000Z#<m-${hour}@x>`,
					subject: `At ${hour}`,
				}),
			);
		}

		const result = await store.listEmailsByUserId({
			userId: owner,
			cursor: {
				direction: "newer",
				receivedAtMessageId: "2026-06-23T07:00:00.000Z#<m-07@x>",
			},
			pageSize: 1,
		});

		expect(result.emails.map((e) => e.subject)).toEqual(["At 08"]);
		expect(result).toMatchObject({ hasNewer: true, hasOlder: true });
	});

	it("returns an empty page past the oldest email", async () => {
		const store = initInMemoryInboxEmail();
		const entry = makeEntry();
		await store.putEmail(entry);

		const result = await store.listEmailsByUserId({
			userId: owner,
			cursor: {
				direction: "older",
				receivedAtMessageId: entry.receivedAtMessageId,
			},
			pageSize: 2,
		});

		expect(result.emails).toEqual([]);
		expect(result).toMatchObject({ hasNewer: true, hasOlder: false });
	});

	it("rejects a cursor with an empty boundary row", async () => {
		const store = initInMemoryInboxEmail();

		await expect(
			store.listEmailsByUserId({
				userId: owner,
				cursor: { direction: "older", receivedAtMessageId: "" },
				pageSize: 2,
			}),
		).rejects.toThrow("cursor must name a boundary row");
	});

	it("returns undefined for an unknown email", async () => {
		const store = initInMemoryInboxEmail();

		expect(
			await store.getEmail({ userId: owner, receivedAtMessageId: "missing" }),
		).toBeUndefined();
	});

	describe("setEmailLinkCounts", () => {
		it("adds a continuation once and leaves any already-counted links intact", async () => {
			const store = initInMemoryInboxEmail();
			const email = makeEntry();
			await store.putEmail(email);
			const key = { userId: owner, receivedAtMessageId: email.receivedAtMessageId };
			const first = { ...key, window: { start: 0, end: 300 }, linkCounts: { kept: 288, skipped: 12, truncated: true } };
			const next = { ...key, window: { start: 300, end: 301 }, linkCounts: { kept: 1, skipped: 0, truncated: false } };
			await store.setEmailLinkCounts(first);
			await store.setEmailLinkCounts(next);
			await store.setEmailLinkCounts(next);
			expect((await store.getEmail(key))?.linkCounts).toEqual({ kept: 289, skipped: 12, truncated: false });
		});
		it("stamps counts readable on the stored row", async () => {
			const store = initInMemoryInboxEmail();
			const entry = makeEntry();
			await store.putEmail(entry);

			await store.setEmailLinkCounts({
				userId: owner,
				receivedAtMessageId: entry.receivedAtMessageId,
				linkCounts: { kept: 2, skipped: 1, truncated: false },
			});

			const found = await store.getEmail({
				userId: owner,
				receivedAtMessageId: entry.receivedAtMessageId,
			});
			assert(found, "expected the stored email to resolve");
			expect(found.linkCounts).toEqual({ kept: 2, skipped: 1, truncated: false });
		});

		it("keeps the counts when the email row is redelivered as a duplicate", async () => {
			const store = initInMemoryInboxEmail();
			const entry = makeEntry();
			await store.putEmail(entry);
			await store.setEmailLinkCounts({
				userId: owner,
				receivedAtMessageId: entry.receivedAtMessageId,
				linkCounts: { kept: 1, skipped: 0, truncated: false },
			});

			expect(await store.putEmail(entry)).toBe("duplicate");

			const found = await store.getEmail({
				userId: owner,
				receivedAtMessageId: entry.receivedAtMessageId,
			});
			assert(found, "expected the stored email to resolve");
			expect(found.linkCounts).toEqual({ kept: 1, skipped: 0, truncated: false });
		});

		it("rejects counts for a missing email row", async () => {
			const store = initInMemoryInboxEmail();

			await expect(
				store.setEmailLinkCounts({
					userId: owner,
					receivedAtMessageId: "missing",
					linkCounts: { kept: 0, skipped: 0, truncated: false },
				}),
			).rejects.toThrow("setEmailLinkCounts requires an existing email row");
		});
	});

	describe("moveLinkCountToKept", () => {
		it("moves one link from skipped to kept", async () => {
			const store = initInMemoryInboxEmail();
			const entry = makeEntry({ linkCounts: { kept: 2, skipped: 3, truncated: true } });
			await store.putEmail(entry);

			await store.moveLinkCountToKept({ userId: owner, receivedAtMessageId: entry.receivedAtMessageId });

			const found = await store.getEmail({ userId: owner, receivedAtMessageId: entry.receivedAtMessageId });
			expect(found?.linkCounts).toEqual({ kept: 3, skipped: 2, truncated: true });
		});

		it("rejects an email whose links were never counted", async () => {
			const store = initInMemoryInboxEmail();
			const entry = makeEntry();
			await store.putEmail(entry);

			await expect(
				store.moveLinkCountToKept({ userId: owner, receivedAtMessageId: entry.receivedAtMessageId }),
			).rejects.toThrow("moveLinkCountToKept requires counted links");
		});
	});

	describe("listDeletionReferencesByUserId", () => {
		it("returns the owner's raw and body S3 keys and message ids without deleting", async () => {
			const store = initInMemoryInboxEmail();
			await store.putEmail(
				makeEntry({
					receivedAtMessageId: "2026-06-23T09:00:00.000Z#<a@x>",
					rawEmailS3Key: "inbound/a",
					bodyS3Key: "content/a/content.html",
				}),
			);
			await store.putEmail(
				makeEntry({
					receivedAtMessageId: "2026-06-23T08:00:00.000Z#<b@x>",
					status: "rejected",
					rawEmailS3Key: "inbound/b",
					bodyS3Key: undefined,
				}),
			);

			const refs = await store.listDeletionReferencesByUserId(owner);

			expect(refs.receivedAtMessageIds).toEqual([
				"2026-06-23T09:00:00.000Z#<a@x>",
				"2026-06-23T08:00:00.000Z#<b@x>",
			]);
			expect(refs.rawEmailS3Keys).toEqual(["inbound/a", "inbound/b"]);
			expect(refs.bodyS3Keys).toEqual(["content/a/content.html"]);
			// The read pass leaves every row in place so a redrive re-derives the keys.
			const remaining = await store.listEmailsByUserId({
				userId: owner,
				cursor: undefined,
				pageSize: 20,
			});
			expect(remaining.emails).toHaveLength(2);
		});

		it("scopes the references to the owner, ignoring another user's emails", async () => {
			const store = initInMemoryInboxEmail();
			await store.putEmail(makeEntry({ rawEmailS3Key: "inbound/owner" }));
			await store.putEmail(
				makeEntry({
					userId: otherUser,
					receivedAtMessageId: "2026-06-23T10:00:00.000Z#<other@x>",
					rawEmailS3Key: "inbound/other",
				}),
			);

			const refs = await store.listDeletionReferencesByUserId(owner);

			expect(refs.rawEmailS3Keys).toEqual(["inbound/owner"]);
		});

		it("returns empty lists for a user with no emails", async () => {
			const store = initInMemoryInboxEmail();

			expect(await store.listDeletionReferencesByUserId(owner)).toEqual({
				receivedAtMessageIds: [],
				rawEmailS3Keys: [],
				bodyS3Keys: [],
				emailImageS3KeyPrefixes: [],
			});
		});
	});

	describe("deleteAllEmailsByUserId", () => {
		it("deletes every email the owner owns", async () => {
			const store = initInMemoryInboxEmail();
			await store.putEmail(
				makeEntry({ receivedAtMessageId: "2026-06-23T09:00:00.000Z#<a@x>" }),
			);
			await store.putEmail(
				makeEntry({ receivedAtMessageId: "2026-06-23T08:00:00.000Z#<b@x>" }),
			);

			await store.deleteAllEmailsByUserId(owner);

			const remaining = await store.listEmailsByUserId({
				userId: owner,
				cursor: undefined,
				pageSize: 20,
			});
			expect(remaining.emails).toHaveLength(0);
		});

		it("leaves another user's emails intact", async () => {
			const store = initInMemoryInboxEmail();
			await store.putEmail(makeEntry());
			await store.putEmail(
				makeEntry({
					userId: otherUser,
					receivedAtMessageId: "2026-06-23T10:00:00.000Z#<other@x>",
				}),
			);

			await store.deleteAllEmailsByUserId(owner);

			const ownerRemaining = await store.listEmailsByUserId({
				userId: owner,
				cursor: undefined,
				pageSize: 20,
			});
			const otherRemaining = await store.listEmailsByUserId({
				userId: otherUser,
				cursor: undefined,
				pageSize: 20,
			});
			expect(ownerRemaining.emails).toHaveLength(0);
			expect(otherRemaining.emails).toHaveLength(1);
		});

		it("is a no-op for a user with no emails", async () => {
			const store = initInMemoryInboxEmail();

			await store.deleteAllEmailsByUserId(owner);

			const remaining = await store.listEmailsByUserId({
				userId: owner,
				cursor: undefined,
				pageSize: 20,
			});
			expect(remaining.emails).toHaveLength(0);
		});
	});
	it("finds the owner's received rows that carry a Message-ID, whichever inbox they arrived at", async () => {
		const store = initInMemoryInboxEmail();
		const forwarded = makeEntry({ receivedAtMessageId: "2026-06-23T00:00:00.000Z#<m-1@example.com>" });
		const imported = makeEntry({
			receivedAtMessageId: "2026-06-24T00:00:00.000Z#<m-1@example.com>",
			recipientAddress: InboxAddressSchema.parse("gmail-a7b2c9@read.place"),
			senderEmail: "News <news@example.com>",
		});
		await store.putEmail(forwarded);
		await store.putEmail(imported);
		await store.putEmail(makeEntry({ receivedAtMessageId: "2026-06-25T00:00:00.000Z#<m-1@example.com>", status: "rejected", bodyS3Key: undefined }));
		await store.putEmail(makeEntry({ receivedAtMessageId: "2026-06-26T00:00:00.000Z#<m-2@example.com>", messageId: MessageIdSchema.parse("<m-2@example.com>") }));
		await store.putEmail(makeEntry({ userId: otherUser }));

		const found = await store.findReceivedByMessageId({ userId: owner, messageId: MessageIdSchema.parse("<m-1@example.com>") });

		expect(found).toEqual([
			{ receivedAtMessageId: forwarded.receivedAtMessageId, senderEmail: "news@example.com" },
			{ receivedAtMessageId: imported.receivedAtMessageId, senderEmail: "News <news@example.com>" },
		]);
	});

	it("hides a removed email from the listings, shows its removal by key, and brings it back when cleared", async () => {
		const store = initInMemoryInboxEmail();
		const entry = makeEntry();
		const key = { userId: owner, receivedAtMessageId: entry.receivedAtMessageId };
		await store.putEmail(entry);

		await store.markEmailRemoved({ ...key, jobId: "job-1", at: new Date("2026-12-01T00:00:00.000Z") });
		await store.markEmailRemoved({ ...key, jobId: "job-2", at: new Date("2026-12-02T00:00:00.000Z") });
		await store.markEmailRemoved({ userId: owner, receivedAtMessageId: "absent", jobId: "job-1", at: new Date() });

		expect((await store.listEmailsByUserId({ userId: owner, cursor: undefined, pageSize: 5 })).emails).toEqual([]);
		expect(await store.listReceivedSenders(owner)).toEqual([]);
		expect((await store.getEmail(key))?.removedAt).toBe("2026-12-01T00:00:00.000Z");
		const pages: unknown[] = [];
		await store.forEachRemovableEmailPage({ userId: owner, onPage: async (emails) => void pages.push(emails) });
		expect(pages).toEqual([
			[
				{
					receivedAtMessageId: entry.receivedAtMessageId,
					senderEmail: entry.senderEmail,
					receivedAt: entry.receivedAt,
					rawEmailS3Key: entry.rawEmailS3Key,
					bodyS3Key: entry.bodyS3Key,
					removal: { removedAt: new Date("2026-12-01T00:00:00.000Z"), jobId: "job-1" },
				},
			],
		]);

		await store.clearEmailRemoval(key);
		expect((await store.listEmailsByUserId({ userId: owner, cursor: undefined, pageSize: 5 })).emails).toEqual([entry]);

		await store.deleteEmail(key);
		expect(await store.getEmail(key)).toBeUndefined();
	});
});

describe("issue link sweeps", () => {
	const key = { userId: owner, receivedAtMessageId: "2026-06-23T00:00:00.000Z#<m-1@example.com>" };
	const SWEEP_ID = LinkSweepIdSchema.parse("0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d");
	const NEXT_SWEEP_ID = LinkSweepIdSchema.parse("1a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d");
	const claim = {
		...key,
		sweepId: SWEEP_ID,
		now: "2026-11-29T00:00:00.000Z",
		leaseUntil: "2026-11-29T00:45:00.000Z",
		cooldownCutoff: "2026-11-28T00:00:00.000Z",
	};
	const cursor = EmailLinkOrdinalSchema.parse("0024");

	async function storedEmail() {
		const store = initInMemoryInboxEmail();
		await store.putEmail(makeEntry());
		return store;
	}

	it("reads a never-swept email as unswept, and nothing for a missing one", async () => {
		expect(await (await storedEmail()).findLinkSweep(key)).toEqual({ removed: false, sweep: undefined });
		expect(await initInMemoryInboxEmail().findLinkSweep(key)).toBeUndefined();
	});

	it("never claims a sweep on a missing or removed email", async () => {
		const store = await storedEmail();
		await store.markEmailRemoved({ ...key, jobId: "job-1", at: new Date("2026-11-28T00:00:00.000Z") });

		expect(await initInMemoryInboxEmail().claimLinkSweep(claim)).toBe("not-claimed");
		expect(await store.claimLinkSweep(claim)).toBe("not-claimed");
		expect(await store.findLinkSweep(key)).toEqual({ removed: true, sweep: undefined });
	});

	it("loses a racing claim while the lease is live, and wins once it expired", async () => {
		const store = await storedEmail();

		expect(await store.claimLinkSweep(claim)).toBe("claimed");
		expect(await store.claimLinkSweep({ ...claim, sweepId: NEXT_SWEEP_ID, now: claim.leaseUntil })).toBe("not-claimed");
		expect(await store.claimLinkSweep({ ...claim, sweepId: NEXT_SWEEP_ID, now: "2026-11-29T00:45:00.001Z", leaseUntil: "2026-11-29T01:30:00.001Z" })).toBe("claimed");
		expect((await store.findLinkSweep(key))?.sweep).toEqual({ sweepId: NEXT_SWEEP_ID, leaseUntil: "2026-11-29T01:30:00.001Z", completedAt: undefined, cursor: undefined });
		expect(await store.recordLinkSweepCursor({ ...key, sweepId: SWEEP_ID, cursor, leaseUntil: "2026-11-29T02:00:00.000Z" })).toBe("superseded");
	});

	it("records the cursor, then completes, holding the next claim through the cooldown", async () => {
		const store = await storedEmail();
		await store.claimLinkSweep(claim);

		expect(await store.recordLinkSweepCursor({ ...key, sweepId: SWEEP_ID, cursor, leaseUntil: "2026-11-29T01:00:00.000Z" })).toBe("recorded");
		expect((await store.findLinkSweep(key))?.sweep).toEqual({ sweepId: SWEEP_ID, leaseUntil: "2026-11-29T01:00:00.000Z", completedAt: undefined, cursor });
		expect(await store.completeLinkSweep({ ...key, sweepId: SWEEP_ID, completedAt: "2026-11-29T00:10:00.000Z" })).toBe("completed");
		expect((await store.findLinkSweep(key))?.sweep).toEqual({ sweepId: SWEEP_ID, leaseUntil: undefined, completedAt: "2026-11-29T00:10:00.000Z", cursor: undefined });
		expect(await store.completeLinkSweep({ ...key, sweepId: SWEEP_ID, completedAt: "2026-11-29T00:11:00.000Z" })).toBe("superseded");

		const later = { ...claim, sweepId: NEXT_SWEEP_ID, now: "2026-11-30T00:10:00.000Z", leaseUntil: "2026-11-30T00:55:00.000Z" };
		expect(await store.claimLinkSweep({ ...later, cooldownCutoff: "2026-11-29T00:10:00.000Z" })).toBe("not-claimed");
		expect(await store.claimLinkSweep({ ...later, cooldownCutoff: "2026-11-29T00:10:00.001Z" })).toBe("claimed");
		expect((await store.findLinkSweep(key))?.sweep).toMatchObject({ sweepId: NEXT_SWEEP_ID, completedAt: "2026-11-29T00:10:00.000Z" });
	});

	it("releases a held sweep without a completion, so it can be claimed again at once", async () => {
		const store = await storedEmail();
		await store.claimLinkSweep(claim);
		await store.recordLinkSweepCursor({ ...key, sweepId: SWEEP_ID, cursor, leaseUntil: "2026-11-29T01:00:00.000Z" });

		expect(await store.releaseLinkSweep({ ...key, sweepId: NEXT_SWEEP_ID })).toBe("superseded");
		expect(await store.releaseLinkSweep({ ...key, sweepId: SWEEP_ID })).toBe("released");
		expect((await store.findLinkSweep(key))?.sweep).toEqual({ sweepId: SWEEP_ID, leaseUntil: undefined, completedAt: undefined, cursor: undefined });
		expect(await store.releaseLinkSweep({ ...key, sweepId: SWEEP_ID })).toBe("superseded");
		expect(await store.claimLinkSweep({ ...claim, sweepId: NEXT_SWEEP_ID })).toBe("claimed");
	});

	it("writes nothing for a sweep whose email was deleted", async () => {
		const store = await storedEmail();
		await store.claimLinkSweep(claim);
		await store.deleteEmail(key);

		expect(await store.findLinkSweep(key)).toBeUndefined();
		expect(await store.recordLinkSweepCursor({ ...key, sweepId: SWEEP_ID, cursor, leaseUntil: "2026-11-29T01:00:00.000Z" })).toBe("superseded");
		expect(await store.completeLinkSweep({ ...key, sweepId: SWEEP_ID, completedAt: "2026-11-29T00:10:00.000Z" })).toBe("superseded");
		expect(await store.releaseLinkSweep({ ...key, sweepId: SWEEP_ID })).toBe("superseded");
	});
});
