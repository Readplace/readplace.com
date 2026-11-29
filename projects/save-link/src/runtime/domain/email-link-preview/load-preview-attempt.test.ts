import assert from "node:assert/strict";
import { formatEmailLinkOrdinal, IMPORT_PREVIEW_GENERATION, LinkSweepIdSchema, PreviewAttemptGenerationSchema, PreviewAttemptIdSchema } from "@packages/domain/inbox";
import { UserIdSchema } from "@packages/domain/user";
import { initInMemoryInboxEmailLink } from "@packages/test-fixtures/providers/inbox-email";
import { initLoadPreviewAttempt } from "./load-preview-attempt";

const USER = UserIdSchema.parse("user-1");
const MESSAGE = "2026-11-29T10:00:00.000Z#msg-1";
const ORDINAL = formatEmailLinkOrdinal(3);
const ATTEMPT = PreviewAttemptIdSchema.parse("6f1c1b7e-4a52-4c8e-9a51-1f8f0c2b6d11");
const OTHER_ATTEMPT = "0b9a3c55-8f2e-4d6a-b7c1-2e4f6a8b0c13";
const SWEEP = LinkSweepIdSchema.parse("3d2c1b0a-9f8e-4d7c-8b6a-5f4e3d2c1b0a");

async function storeWithClaimedLink() {
	const store = initInMemoryInboxEmailLink();
	await store.putLink({
		userId: USER,
		receivedAtMessageId: MESSAGE,
		ordinal: ORDINAL,
		url: "https://publisher.example/story",
		resolvedUrl: undefined,
		status: "pending",
		title: undefined,
		excerpt: undefined,
		siteName: undefined,
		imageUrl: undefined,
		failureReason: undefined,
		skipReason: undefined,
		anchorText: undefined,
	});
	await store.failPendingLink({ userId: USER, receivedAtMessageId: MESSAGE, ordinal: ORDINAL, failureReason: "crawl-failed" });
	await store.claimLinkPreviewAttempt({
		userId: USER,
		receivedAtMessageId: MESSAGE,
		ordinal: ORDINAL,
		expectedGeneration: IMPORT_PREVIEW_GENERATION,
		expectedStatus: "failed",
		sweepId: SWEEP,
		attemptId: ATTEMPT,
		claimedAt: "2026-11-29T10:00:00.000Z",
		leaseUntil: "2026-11-29T13:00:00.000Z",
		cooldownCutoff: "2026-11-29T09:00:00.000Z",
	});
	return store;
}

const ids = (overrides: { generation?: number; attemptId?: string; ordinal?: string } = {}) => ({
	userId: USER,
	receivedAtMessageId: MESSAGE,
	ordinal: overrides.ordinal ?? ORDINAL,
	generation: overrides.generation ?? 1,
	attemptId: overrides.attemptId ?? ATTEMPT,
});

describe("loadPreviewAttempt", () => {
	it("returns the link while it holds this attempt in flight", async () => {
		const store = await storeWithClaimedLink();
		const loaded = await initLoadPreviewAttempt({ getLink: store.getLink })(ids());
		assert.equal(loaded.kind, "current");
		assert(loaded.kind === "current");
		assert.equal(loaded.link.url, "https://publisher.example/story");
		assert.deepEqual(loaded.attempt, { userId: USER, receivedAtMessageId: MESSAGE, ordinal: ORDINAL, generation: 1, attemptId: ATTEMPT });
	});

	const staleCases: Array<{ name: string; ids: ReturnType<typeof ids>; settle: boolean }> = [
		{ name: "another generation", ids: ids({ generation: 2 }), settle: false },
		{ name: "another attempt id", ids: ids({ attemptId: OTHER_ATTEMPT }), settle: false },
		{ name: "a missing row", ids: ids({ ordinal: formatEmailLinkOrdinal(9) }), settle: false },
		{ name: "a settled attempt", ids: ids(), settle: true },
	];

	for (const staleCase of staleCases) {
		it(`reads stale for ${staleCase.name}`, async () => {
			const store = await storeWithClaimedLink();
			if (staleCase.settle) {
				await store.settleLinkPreviewAttempt({
					attempt: { userId: USER, receivedAtMessageId: MESSAGE, ordinal: ORDINAL, generation: PreviewAttemptGenerationSchema.parse(1), attemptId: ATTEMPT },
					settledAt: "2026-11-29T10:05:00.000Z",
					result: { kind: "unavailable", outcome: "crawl-failed" },
				});
			}
			const loaded = await initLoadPreviewAttempt({ getLink: store.getLink })(staleCase.ids);
			assert.equal(loaded.kind, "stale");
		});
	}
});
