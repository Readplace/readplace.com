import assert from "node:assert/strict";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { PreviewAttemptIdSchema } from "@packages/domain/inbox";
import { previewLedgerKey } from "./preview-ledger-key";

describe("previewLedgerKey", () => {
	it("keys the attempt on a reserved host that parses as an article resource", () => {
		const attemptId = PreviewAttemptIdSchema.parse("6f1c1b7e-4a52-4c8e-9a51-1f8f0c2b6d11");
		assert.equal(
			ArticleResourceUniqueId.parse(previewLedgerKey(attemptId)).value,
			"email-link-preview.invalid/6f1c1b7e-4a52-4c8e-9a51-1f8f0c2b6d11",
		);
	});
});
