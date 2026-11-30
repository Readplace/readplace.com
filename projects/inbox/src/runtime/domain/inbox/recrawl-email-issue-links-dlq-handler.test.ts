import assert from "node:assert/strict";
import { Logger, noopLogger } from "@packages/logger";
import { type InboxEmailStore, InboxAddressSchema, LinkSweepIdSchema, MessageIdSchema } from "@packages/domain/inbox";
import { UserIdSchema } from "@packages/domain/user";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { initInMemoryInboxEmail } from "@packages/test-fixtures/providers/inbox-email";
import { buildSqsEvent } from "@packages/test-fixtures/sqs";
import { initRecrawlEmailIssueLinksDlqHandler } from "./recrawl-email-issue-links-dlq-handler";

const USER = UserIdSchema.parse("00000000000000000000000000000001");
const RAM = "2026-11-28T09:00:00.000Z#<issue@x>";
const ISSUE = { userId: USER, receivedAtMessageId: RAM };
const SWEEP = LinkSweepIdSchema.parse("11111111-1111-4111-8111-111111111111");
const OTHER_SWEEP = "22222222-2222-4222-8222-222222222222";
const NOW = "2026-11-29T10:00:00.000Z";

async function seedHeldSweep(emails: InboxEmailStore) {
	await emails.putEmail({
		...ISSUE,
		messageId: MessageIdSchema.parse("<issue@x>"),
		recipientAddress: InboxAddressSchema.parse("reader-abc123@read.place"),
		senderEmail: "news@example.com",
		subject: "Issue",
		status: "received",
		receivedAt: "2026-11-28T09:00:00.000Z",
		rawEmailS3Key: "raw/key",
		bodyS3Key: undefined,
		linkCounts: undefined,
	});
	assert.equal(
		await emails.claimLinkSweep({
			...ISSUE,
			sweepId: SWEEP,
			now: NOW,
			leaseUntil: "2026-11-29T10:45:00.000Z",
			cooldownCutoff: "2026-11-28T10:00:00.000Z",
		}),
		"claimed",
	);
}

function makeHandler(emails: InboxEmailStore) {
	const handler = initRecrawlEmailIssueLinksDlqHandler({
		releaseLinkSweep: emails.releaseLinkSweep,
		logger: Logger.from(noopLogger),
	});
	return async (body: string) => {
		const response = await handler(buildSqsEvent([{ messageId: "rec-1", body }]), buildLambdaContext(), () => {});
		assert(response);
		return response.batchItemFailures;
	};
}

const command = (sweepId: string) =>
	JSON.stringify({ detail: { ...ISSUE, sweepId, surface: "reader", unexpected: "ignored" } });

describe("initRecrawlEmailIssueLinksDlqHandler", () => {
	it("releases the dead-lettered sweep's lease without completing it", async () => {
		const emails = initInMemoryInboxEmail();
		await seedHeldSweep(emails);

		assert.deepEqual(await makeHandler(emails)(command(SWEEP)), []);

		const found = await emails.findLinkSweep(ISSUE);
		assert.equal(found?.sweep?.leaseUntil, undefined);
		assert.equal(found?.sweep?.completedAt, undefined);
	});

	it("leaves a newer sweep's lease alone", async () => {
		const emails = initInMemoryInboxEmail();
		await seedHeldSweep(emails);

		assert.deepEqual(await makeHandler(emails)(command(OTHER_SWEEP)), []);

		assert.equal((await emails.findLinkSweep(ISSUE))?.sweep?.leaseUntil, "2026-11-29T10:45:00.000Z");
	});

	it("acknowledges a record that does not identify a sweep", async () => {
		const emails = initInMemoryInboxEmail();

		assert.deepEqual(await makeHandler(emails)(JSON.stringify({ detail: { ...ISSUE } })), []);
	});

	it("retries a record whose release fails", async () => {
		const handler = initRecrawlEmailIssueLinksDlqHandler({
			releaseLinkSweep: async () => {
				throw new Error("dynamo unavailable");
			},
			logger: Logger.from(noopLogger),
		});

		const response = await handler(buildSqsEvent([{ messageId: "rec-1", body: command(SWEEP) }]), buildLambdaContext(), () => {});

		assert.deepEqual(response?.batchItemFailures, [{ itemIdentifier: "rec-1" }]);
	});
});
