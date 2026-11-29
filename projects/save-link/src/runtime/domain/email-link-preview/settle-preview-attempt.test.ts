import assert from "node:assert/strict";
import {
	formatEmailLinkOrdinal,
	type InboxEmailLinkStore,
	PreviewAttemptGenerationSchema,
	PreviewAttemptIdSchema,
	type PreviewAttemptResult,
} from "@packages/domain/inbox";
import { UserIdSchema } from "@packages/domain/user";
import type { PublishEvent } from "@packages/infra-components/runtime";
import { type Logger, noopLogger } from "@packages/logger";
import { initSettlePreviewAttempt } from "./settle-preview-attempt";

const ATTEMPT = {
	userId: UserIdSchema.parse("user-1"),
	receivedAtMessageId: "2026-11-29T10:00:00.000Z#msg-1",
	ordinal: formatEmailLinkOrdinal(3),
	generation: PreviewAttemptGenerationSchema.parse(2),
	attemptId: PreviewAttemptIdSchema.parse("6f1c1b7e-4a52-4c8e-9a51-1f8f0c2b6d11"),
};
const NOW = new Date("2026-11-29T10:05:00.000Z");

function createSettle(written: "settled" | "superseded") {
	const writes: Array<Parameters<InboxEmailLinkStore["settleLinkPreviewAttempt"]>[0]> = [];
	const published: Array<{ detailType: string; detail: unknown }> = [];
	const infos: unknown[][] = [];
	const logger: Logger = { ...noopLogger, info: (...args: unknown[]) => { infos.push(args); } };
	const publishEvent: PublishEvent = async (event, detail) => {
		published.push({ detailType: event.detailType, detail });
	};
	const settle = initSettlePreviewAttempt({
		settleLinkPreviewAttempt: async (input) => {
			writes.push(input);
			return written;
		},
		publishEvent,
		now: () => NOW,
		logger,
	});
	return { settle, writes, published, infos };
}

describe("settlePreviewAttempt", () => {
	const cases: Array<{ result: PreviewAttemptResult; outcome: string }> = [
		{ result: { kind: "resolved", destination: "https://publisher.example/story", metadata: undefined }, outcome: "resolved" },
		{ result: { kind: "unavailable", outcome: "not-found" }, outcome: "not-found" },
	];

	for (const { result, outcome } of cases) {
		it(`writes the ${outcome} outcome through the fenced write and publishes it`, async () => {
			const { settle, writes, published, infos } = createSettle("settled");
			assert.equal(await settle({ attempt: ATTEMPT, stage: "tier-1", result }), "settled");
			assert.deepEqual(writes, [{ attempt: ATTEMPT, settledAt: "2026-11-29T10:05:00.000Z", result }]);
			assert.deepEqual(published, [
				{ detailType: "EmailLinkPreviewAttemptSettled", detail: { ...ATTEMPT, stage: "tier-1", outcome } },
			]);
			assert.deepEqual(infos, [
				[
					"[EmailLinkPreview] attempt settled",
					{ receivedAtMessageId: ATTEMPT.receivedAtMessageId, ordinal: ATTEMPT.ordinal, generation: 2, attemptId: ATTEMPT.attemptId, stage: "tier-1", outcome },
				],
			]);
		});
	}

	it("logs and publishes nothing when a newer attempt superseded this one", async () => {
		const { settle, published, infos } = createSettle("superseded");
		assert.equal(await settle({ attempt: ATTEMPT, stage: "dead-letter", result: { kind: "unavailable", outcome: "retries-exhausted" } }), "superseded");
		assert.deepEqual(published, []);
		assert.deepEqual(infos, [
			[
				"[EmailLinkPreview] settle superseded",
				{ receivedAtMessageId: ATTEMPT.receivedAtMessageId, ordinal: ATTEMPT.ordinal, generation: 2, attemptId: ATTEMPT.attemptId, stage: "dead-letter", outcome: "retries-exhausted" },
			],
		]);
	});
});
