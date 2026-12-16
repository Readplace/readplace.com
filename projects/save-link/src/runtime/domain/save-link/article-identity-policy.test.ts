import assert from "node:assert/strict";
import { SaveAttemptIdSchema } from "@packages/article-state-types";
import { markCrawlExhausted } from "@packages/domain/article-aggregate";
import { noopLogger } from "@packages/logger";
import type { SaveIdentityUnresolvedCause } from "@packages/provider-contracts/article-freshness";
import {
	ArticleIdentityObsoleteError,
	ArticleIdentityRetryableError,
	ArticleIdentityUnresolvedError,
	IDENTITY_POLICY_BY_CAUSE,
	settlesArticleIdentityRefusals,
	verifiedArticleIdentity,
} from "./article-identity-policy";
import { ClassifiedCrawlError } from "./save-link-work";

const URL = "https://archive.ph/Ab1cD";
const saveAttemptId = SaveAttemptIdSchema.parse("attempt-1");
const record = (receiveCount: number) => ({ messageId: "msg-1", receiveCount, body: "{}" });

function harness(params: { maxReceiveCount: number; error: unknown }) {
	const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
	const warn = jest.fn();
	const info = jest.fn();
	const handle = settlesArticleIdentityRefusals(
		{ transitionAndPersist, logger: { ...noopLogger, warn, info }, logPrefix: "[Test]", maxReceiveCount: params.maxReceiveCount },
		async () => {
			throw params.error;
		},
	);
	return { handle, transitionAndPersist, warn, info };
}

describe("verifiedArticleIdentity", () => {
	it("passes a verified identity through", () => {
		const identity = { status: "resolved", url: URL, originalUrl: "https://publisher.example/a" } as const;
		assert.equal(verifiedArticleIdentity({ url: URL, identity }), identity);
	});

	it.each<{ cause: SaveIdentityUnresolvedCause; error: new (...args: never[]) => Error }>([
		{ cause: "missing-original-evidence", error: ArticleIdentityUnresolvedError },
		{ cause: "invalid-identity", error: ArticleIdentityUnresolvedError },
		{ cause: "resolver-unavailable", error: ArticleIdentityRetryableError },
		{ cause: "identity-conflict", error: ArticleIdentityRetryableError },
		{ cause: "article-missing", error: ArticleIdentityObsoleteError },
	])("refuses an identity unresolved by $cause with the policy's error", ({ cause, error }) => {
		assert.throws(() => verifiedArticleIdentity({ url: URL, identity: { status: "unresolved", cause } }), error);
	});

	it("names a policy for every unresolved cause", () => {
		assert.deepEqual(Object.keys(IDENTITY_POLICY_BY_CAUSE).sort(), [
			"article-missing",
			"identity-conflict",
			"invalid-identity",
			"missing-original-evidence",
			"resolver-unavailable",
		]);
	});

	it("classifies missing original evidence as a crawl failure carrying its cause", () => {
		const error = new ArticleIdentityUnresolvedError({ url: URL, cause: "missing-original-evidence" });
		assert.ok(error instanceof ClassifiedCrawlError);
		assert.deepEqual(error.crawlFailureReason, { kind: "identity-unresolved", cause: "missing-original-evidence" });
	});
});

describe("settlesArticleIdentityRefusals", () => {
	it("settles missing original evidence on the first receive, at WARN, without failing the record", async () => {
		const h = harness({ maxReceiveCount: 3, error: new ArticleIdentityUnresolvedError({ url: URL, cause: "missing-original-evidence" }) });

		await h.handle({ url: URL, saveAttemptId }, record(1));

		expect(h.transitionAndPersist).toHaveBeenCalledWith(markCrawlExhausted, {
			url: URL,
			input: { reason: { kind: "identity-unresolved", cause: "missing-original-evidence" }, receiveCount: 1, saveAttemptId },
		});
		expect(h.warn).toHaveBeenCalledWith("[Test] article identity unresolved — settling the attempt", expect.objectContaining({ cause: "missing-original-evidence" }));
	});

	it("leaves a temporary resolver failure to the queue's retry budget before its final receive", async () => {
		const error = new ArticleIdentityRetryableError({ url: URL, cause: "resolver-unavailable" });
		const h = harness({ maxReceiveCount: 3, error });

		await expect(h.handle({ url: URL, saveAttemptId }, record(2))).rejects.toBe(error);
		expect(h.transitionAndPersist).not.toHaveBeenCalled();
	});

	it("settles a temporary resolver failure with its own cause on the final receive", async () => {
		const h = harness({ maxReceiveCount: 3, error: new ArticleIdentityRetryableError({ url: URL, cause: "resolver-unavailable" }) });

		await h.handle({ url: URL, saveAttemptId }, record(3));

		expect(h.transitionAndPersist).toHaveBeenCalledWith(markCrawlExhausted, {
			url: URL,
			input: { reason: { kind: "identity-unresolved", cause: "resolver-unavailable" }, receiveCount: 3, saveAttemptId },
		});
	});

	it("acknowledges work for an article that no longer exists without writing", async () => {
		const h = harness({ maxReceiveCount: 3, error: new ArticleIdentityObsoleteError({ url: URL }) });

		await h.handle({ url: URL, saveAttemptId }, record(1));

		expect(h.transitionAndPersist).not.toHaveBeenCalled();
		expect(h.info).toHaveBeenCalledWith("[Test] article no longer exists — acknowledging obsolete work", { url: URL });
	});

	it("rethrows an unexpected failure so the queue's failure handling still applies", async () => {
		const error = new Error("DynamoDB throttled");
		const h = harness({ maxReceiveCount: 1, error });

		await expect(h.handle({ url: URL, saveAttemptId }, record(1))).rejects.toBe(error);
		expect(h.transitionAndPersist).not.toHaveBeenCalled();
	});

	it("runs the work untouched when it succeeds", async () => {
		const transitionAndPersist = jest.fn();
		const work = jest.fn().mockResolvedValue(undefined);
		const handle = settlesArticleIdentityRefusals({ transitionAndPersist, logger: noopLogger, logPrefix: "[Test]", maxReceiveCount: 1 }, work);

		await handle({ url: URL, saveAttemptId }, record(1));

		expect(work).toHaveBeenCalledWith({ url: URL, saveAttemptId }, record(1));
		expect(transitionAndPersist).not.toHaveBeenCalled();
	});
});
