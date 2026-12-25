import assert from "node:assert/strict";
import { SaveAttemptIdSchema } from "@packages/domain/article";
import { classifyRefusedClaim } from "./classify-refused-claim";

const CLAIM = { leg: "comprehensive" as const, hash: "hash-a", openedAttemptId: undefined };

function ledgerEntry(inputHash: string) {
	return {
		M: {
			inputHash: { S: inputHash },
			outcome: { S: '{"id":"c1","tier":"tier-1"}' },
			settledAt: { S: "2026-11-04T00:00:00.000Z" },
		},
	};
}

describe("classifyRefusedClaim", () => {
	it("answers deferred when the row carries the deferral marker, even with a matching ledger entry", () => {
		const result = classifyRefusedClaim(
			{
				meteredLegsDeferredSince: { S: "2026-11-04T00:00:00.000Z" },
				ledger_comprehensive: ledgerEntry("hash-a"),
			},
			CLAIM,
		);

		assert.deepEqual(result, { kind: "deferred" });
	});

	it("answers settled with the recorded outcome when the leg's entry has the same input hash", () => {
		const result = classifyRefusedClaim({ ledger_comprehensive: ledgerEntry("hash-a") }, CLAIM);

		assert.deepEqual(result, { kind: "settled", outcome: '{"id":"c1","tier":"tier-1"}' });
	});

	it("answers in-flight when the leg's entry was settled for a different input hash", () => {
		const result = classifyRefusedClaim({ ledger_comprehensive: ledgerEntry("hash-b") }, CLAIM);

		assert.deepEqual(result, { kind: "in-flight" });
	});

	it("answers in-flight when only another leg holds a matching entry", () => {
		const result = classifyRefusedClaim({ ledger_summary: ledgerEntry("hash-a") }, CLAIM);

		assert.deepEqual(result, { kind: "in-flight" });
	});

	describe("a leg only a reader opening the article may run", () => {
		const openedAttemptId = SaveAttemptIdSchema.parse("2026-11-04T10:00:00.000Z-opened");
		const ON_VIEW_CLAIM = { leg: "render-residential-on-view" as const, hash: "hash-a", openedAttemptId };

		it("answers deferred when no reader has opened the article", () => {
			assert.deepEqual(classifyRefusedClaim({ url: { S: "example.com/article" } }, ON_VIEW_CLAIM), { kind: "deferred" });
		});

		it("answers deferred when the reader's opening started another crawl", () => {
			const result = classifyRefusedClaim({ readerOpenedAttemptId: { S: "2026-11-04T09:00:00.000Z-earlier" } }, ON_VIEW_CLAIM);

			assert.deepEqual(result, { kind: "deferred" });
		});

		it("answers settled when the opening's own crawl already ran the leg for the same input", () => {
			const result = classifyRefusedClaim(
				{ readerOpenedAttemptId: { S: openedAttemptId }, "ledger_render-residential-on-view": ledgerEntry("hash-a") },
				ON_VIEW_CLAIM,
			);

			assert.deepEqual(result, { kind: "settled", outcome: '{"id":"c1","tier":"tier-1"}' });
		});

		it("answers in-flight when the opening's own crawl holds the leg", () => {
			assert.deepEqual(classifyRefusedClaim({ readerOpenedAttemptId: { S: openedAttemptId } }, ON_VIEW_CLAIM), { kind: "in-flight" });
		});
	});

	it("answers in-flight when the refusal returned no old item", () => {
		assert.deepEqual(classifyRefusedClaim(undefined, CLAIM), { kind: "in-flight" });
	});
});
