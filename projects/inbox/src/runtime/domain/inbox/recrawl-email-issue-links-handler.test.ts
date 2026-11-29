import assert from "node:assert/strict";
import { z } from "zod";
import { Logger, noopLogger } from "@packages/logger";
import {
	EmailLinkOrdinalSchema,
	type InboxEmailLinkStore,
	type InboxEmailStore,
	InboxAddressSchema,
	LINK_SWEEP_LEASE_MS,
	LinkSweepIdSchema,
	MessageIdSchema,
	PreviewAttemptGenerationSchema,
	PreviewAttemptIdSchema,
} from "@packages/domain/inbox";
import { UserIdSchema } from "@packages/domain/user";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { initInMemoryInboxEmail, initInMemoryInboxEmailLink } from "@packages/test-fixtures/providers/inbox-email";
import { buildSqsEvent } from "@packages/test-fixtures/sqs";
import { initRecrawlEmailIssueLinksHandler } from "./recrawl-email-issue-links-handler";

const USER = UserIdSchema.parse("00000000000000000000000000000001");
const RAM = "2026-11-28T09:00:00.000Z#<issue@x>";
const ISSUE = { userId: USER, receivedAtMessageId: RAM };
const SWEEP = LinkSweepIdSchema.parse("11111111-1111-4111-8111-111111111111");
const OTHER_SWEEP = LinkSweepIdSchema.parse("22222222-2222-4222-8222-222222222222");
const NEXT_SWEEP = LinkSweepIdSchema.parse("33333333-3333-4333-8333-333333333333");
const NOW = new Date("2026-11-29T10:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs).toISOString();
const TRACKER = "https://substack.com/redirect/abc123";
const DIRECT = "https://news.example.com/story";

const ordinalOf = (index: number) => EmailLinkOrdinalSchema.parse(String(index).padStart(4, "0"));

type Published = { detailType: string; detail: Record<string, unknown> };

type RowSeed = {
	index: number;
	url?: string;
	status?: "pending" | "crawled" | "failed";
	failureReason?: string;
};

async function seedLink(links: InboxEmailLinkStore, seed: RowSeed) {
	const status = seed.status ?? "failed";
	await links.putLink({
		...ISSUE,
		ordinal: ordinalOf(seed.index),
		url: seed.url ?? `${DIRECT}-${seed.index}`,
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
	if (status === "crawled") {
		await links.setLinkOutcome({
			...ISSUE,
			ordinal: ordinalOf(seed.index),
			outcome: { status: "crawled", title: "T", excerpt: "E", siteName: "S", imageUrl: undefined, resolvedUrl: undefined },
		});
	}
	if (status === "failed") {
		await links.setLinkOutcome({
			...ISSUE,
			ordinal: ordinalOf(seed.index),
			outcome: { status: "failed", failureReason: seed.failureReason ?? "blocked", resolvedUrl: undefined },
		});
	}
}

async function seedSkipped(links: InboxEmailLinkStore, index: number) {
	await links.putLink({
		...ISSUE,
		ordinal: ordinalOf(index),
		url: `${DIRECT}-${index}`,
		resolvedUrl: undefined,
		status: "skipped",
		title: undefined,
		excerpt: undefined,
		siteName: undefined,
		imageUrl: undefined,
		failureReason: undefined,
		skipReason: "llm-noise",
		anchorText: undefined,
	});
}

async function seedOtherAttempt(params: {
	links: InboxEmailLinkStore;
	index: number;
	claimedAt: string;
	leaseUntil: string;
	settle?: boolean;
}) {
	const { links, index, claimedAt, leaseUntil } = params;
	const attemptId = PreviewAttemptIdSchema.parse(`99999999-9999-4999-8999-${String(index).padStart(12, "0")}`);
	const claim = await links.claimLinkPreviewAttempt({
		...ISSUE,
		ordinal: ordinalOf(index),
		expectedGeneration: PreviewAttemptGenerationSchema.parse(0),
		expectedStatus: "failed",
		sweepId: OTHER_SWEEP,
		attemptId,
		claimedAt,
		leaseUntil,
		cooldownCutoff: at(-24 * HOUR),
	});
	assert(claim.kind === "claimed");
	if (params.settle) {
		await links.settleLinkPreviewAttempt({
			attempt: { ...ISSUE, ordinal: ordinalOf(index), generation: claim.generation, attemptId },
			settledAt: claimedAt,
			result: { kind: "unavailable", outcome: "blocked" },
		});
	}
}

async function seedEmail(emails: InboxEmailStore) {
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
}

async function claimSweep(emails: InboxEmailStore, sweepId = SWEEP) {
	return emails.claimLinkSweep({
		...ISSUE,
		sweepId,
		now: NOW.toISOString(),
		leaseUntil: at(HOUR),
		cooldownCutoff: at(-24 * HOUR),
	});
}

async function setupIssue(params: { rows?: RowSeed[]; meta?: boolean } = {}) {
	const emails = initInMemoryInboxEmail();
	const links = initInMemoryInboxEmailLink();
	await seedEmail(emails);
	assert.equal(await claimSweep(emails), "claimed");
	for (const row of params.rows ?? []) await seedLink(links, row);
	if (params.meta ?? true) {
		await links.putLinksMeta({ ...ISSUE, meta: { truncated: false, extractionFailed: false } });
	}
	return { emails, links };
}

function makeHandler(params: {
	emails: InboxEmailStore;
	links: InboxEmailLinkStore;
	paid?: boolean;
	failClaimedPublishes?: number;
	claimLinkPreviewAttempt?: InboxEmailLinkStore["claimLinkPreviewAttempt"];
	listLinksPage?: InboxEmailLinkStore["listLinksPage"];
}) {
	const { emails, links } = params;
	const published: Published[] = [];
	const visibilityChanges: number[] = [];
	let failuresLeft = params.failClaimedPublishes ?? 0;
	let attempts = 0;
	const handler = initRecrawlEmailIssueLinksHandler({
		findLinkSweep: emails.findLinkSweep,
		recordLinkSweepCursor: emails.recordLinkSweepCursor,
		completeLinkSweep: emails.completeLinkSweep,
		releaseLinkSweep: emails.releaseLinkSweep,
		findLinksMeta: links.findLinksMeta,
		listLinksPage: params.listLinksPage ?? links.listLinksPage,
		getLink: links.getLink,
		claimLinkPreviewAttempt: params.claimLinkPreviewAttempt ?? links.claimLinkPreviewAttempt,
		hasPreviewAccess: async (userId) => {
			assert.equal(userId, USER);
			return params.paid ?? true;
		},
		publishEvent: async (event, detail) => {
			if (event.detailType === "EmailLinkPreviewAttemptClaimed" && failuresLeft > 0) {
				failuresLeft -= 1;
				throw new Error("event bus unavailable");
			}
			published.push({ detailType: event.detailType, detail: z.record(z.string(), z.unknown()).parse(detail) });
		},
		newAttemptId: () => {
			attempts += 1;
			return PreviewAttemptIdSchema.parse(`00000000-0000-4000-8000-${String(attempts).padStart(12, "0")}`);
		},
		changeVisibility: async ({ visibilityTimeoutSeconds }) => {
			visibilityChanges.push(visibilityTimeoutSeconds);
		},
		random: () => 0.5,
		now: () => NOW,
		logger: Logger.from(noopLogger),
	});
	const run = async (receiveCount = 1, sweepId: string = SWEEP) => {
		const event = buildSqsEvent([
			{ messageId: "rec-1", body: JSON.stringify({ detail: { ...ISSUE, sweepId, surface: "reader" } }) },
		]);
		const records = event.Records.map((record) => ({
			...record,
			attributes: { ...record.attributes, ApproximateReceiveCount: String(receiveCount) },
		}));
		const response = await handler({ Records: records }, buildLambdaContext(), () => {});
		assert(response);
		return response.batchItemFailures.length === 0 ? "acknowledged" : "retried";
	};
	const claimedOrdinals = () =>
		published.filter((entry) => entry.detailType === "EmailLinkPreviewAttemptClaimed").map((entry) => entry.detail.ordinal);
	const swept = () => published.filter((entry) => entry.detailType === "EmailIssueLinksSwept").map((entry) => entry.detail);
	return { run, published, visibilityChanges, claimedOrdinals, swept };
}

const currentSweep = async (emails: InboxEmailStore) => (await emails.findLinkSweep(ISSUE))?.sweep;

describe("initRecrawlEmailIssueLinksHandler", () => {
	describe("fence and release", () => {
		it("acknowledges a command whose sweepId no longer holds the issue", async () => {
			const { emails, links } = await setupIssue({ rows: [{ index: 0 }] });
			const harness = makeHandler({ emails, links });

			assert.equal(await harness.run(1, OTHER_SWEEP), "acknowledged");

			assert.deepEqual(harness.published, []);
			assert.equal((await currentSweep(emails))?.leaseUntil, at(HOUR));
		});

		it("acknowledges a command whose sweep was already released", async () => {
			const { emails, links } = await setupIssue({ rows: [{ index: 0 }] });
			await emails.releaseLinkSweep({ ...ISSUE, sweepId: SWEEP });
			const harness = makeHandler({ emails, links });

			assert.equal(await harness.run(), "acknowledged");

			assert.deepEqual(harness.published, []);
		});

		const releases: { name: string; prepare: (emails: InboxEmailStore) => Promise<void>; paid: boolean }[] = [
			{ name: "a deleted email", prepare: (emails) => emails.deleteEmail(ISSUE), paid: true },
			{
				name: "a removed email",
				prepare: (emails) => emails.markEmailRemoved({ ...ISSUE, jobId: "job-1", at: NOW }),
				paid: true,
			},
			{ name: "a downgraded owner", prepare: async () => {}, paid: false },
		];
		for (const { name, prepare, paid } of releases) {
			it(`releases the sweep for ${name} without claiming`, async () => {
				const { emails, links } = await setupIssue({ rows: [{ index: 0 }] });
				await prepare(emails);
				const harness = makeHandler({ emails, links, paid });

				assert.equal(await harness.run(), "acknowledged");

				assert.deepEqual(harness.claimedOrdinals(), []);
				assert.deepEqual(harness.swept(), [{ ...ISSUE, sweepId: SWEEP, outcome: "released", claimed: 0 }]);
				const sweep = await currentSweep(emails);
				assert.equal(sweep?.leaseUntil, undefined);
				assert.equal(sweep?.completedAt, undefined);
			});
		}
	});

	describe("waiting on extraction", () => {
		it("retries before the extraction meta exists and sweeps once it lands", async () => {
			const { emails, links } = await setupIssue({ rows: [{ index: 0 }], meta: false });
			const harness = makeHandler({ emails, links });

			assert.equal(await harness.run(1), "retried");
			assert.deepEqual(harness.visibilityChanges, [60]);
			assert.deepEqual(harness.published, []);

			await links.putLinksMeta({ ...ISSUE, meta: { truncated: false, extractionFailed: false } });
			assert.equal(await harness.run(2), "acknowledged");

			assert.deepEqual(harness.claimedOrdinals(), ["0000"]);
			assert.deepEqual(harness.swept(), [{ ...ISSUE, sweepId: SWEEP, outcome: "completed", claimed: 1 }]);
			assert.equal((await currentSweep(emails))?.completedAt, NOW.toISOString());
		});

		it("waits until the extraction window is dispatched", async () => {
			const { emails, links } = await setupIssue({ rows: [{ index: 0 }], meta: false });
			await links.putLinksMeta({
				...ISSUE,
				meta: { truncated: true, extractionFailed: false, extractionWindow: { start: 0, end: 1 } },
			});
			const harness = makeHandler({ emails, links });

			assert.equal(await harness.run(1), "retried");
			await links.markWindowDispatched({ ...ISSUE, end: 1 });
			assert.equal(await harness.run(2), "acknowledged");

			assert.deepEqual(harness.claimedOrdinals(), ["0000"]);
		});

		it("ends the wait when extraction failed", async () => {
			const { emails, links } = await setupIssue({ rows: [{ index: 0 }], meta: false });
			await links.putLinksMeta({
				...ISSUE,
				meta: { truncated: true, extractionFailed: true, extractionWindow: { start: 0, end: 1 } },
			});
			const harness = makeHandler({ emails, links });

			assert.equal(await harness.run(), "acknowledged");

			assert.deepEqual(harness.claimedOrdinals(), ["0000"]);
		});

		it("releases without completing when the wait budget is spent, so a later claim succeeds", async () => {
			const { emails, links } = await setupIssue({ rows: [{ index: 0 }], meta: false });
			const harness = makeHandler({ emails, links });

			for (const receive of [1, 2, 3, 4, 5]) assert.equal(await harness.run(receive), "retried");
			assert.deepEqual(harness.visibilityChanges, [60, 120, 300, 600, 900]);
			assert.equal(await harness.run(6), "acknowledged");

			assert.deepEqual(harness.swept(), [{ ...ISSUE, sweepId: SWEEP, outcome: "released", claimed: 0 }]);
			const sweep = await currentSweep(emails);
			assert.equal(sweep?.leaseUntil, undefined);
			assert.equal(sweep?.completedAt, undefined);
			assert.equal(await claimSweep(emails, NEXT_SWEEP), "claimed");
		});
	});

	describe("waiting on import previews", () => {
		for (const failureReason of ["crawl-failed", "blocked"]) {
			it(`claims an import preview that settles ${failureReason} while the sweep waits`, async () => {
				const { emails, links } = await setupIssue({
					rows: [{ index: 0, status: "pending" }, { index: 1 }],
				});
				const harness = makeHandler({ emails, links });

				assert.equal(await harness.run(1), "retried");
				assert.deepEqual(harness.claimedOrdinals(), ["0001"]);
				assert.equal((await currentSweep(emails))?.cursor, undefined);

				await links.setLinkOutcome({
					...ISSUE,
					ordinal: ordinalOf(0),
					outcome: { status: "failed", failureReason, resolvedUrl: undefined },
				});
				assert.equal(await harness.run(2), "acknowledged");

				assert.deepEqual(harness.claimedOrdinals(), ["0001", "0000", "0001"]);
				assert.deepEqual(harness.swept(), [{ ...ISSUE, sweepId: SWEEP, outcome: "completed", claimed: 2 }]);
			});
		}

		it("keeps the cursor before the first import-pending row", async () => {
			const { emails, links } = await setupIssue({
				rows: [{ index: 0 }, { index: 1, status: "pending" }, { index: 2 }],
			});
			const harness = makeHandler({ emails, links });

			assert.equal(await harness.run(1), "retried");

			assert.equal((await currentSweep(emails))?.cursor, "0000");
			assert.equal((await currentSweep(emails))?.leaseUntil, at(LINK_SWEEP_LEASE_MS));
		});
	});

	describe("paging", () => {
		it("continues a large issue across receives until the last eligible row", async () => {
			const rows = Array.from({ length: 130 }, (_, index) => ({ index }));
			const { emails, links } = await setupIssue({ rows });
			const harness = makeHandler({ emails, links });

			assert.equal(await harness.run(1), "retried");
			assert.equal(harness.claimedOrdinals().length, 100);
			assert.equal((await currentSweep(emails))?.cursor, "0099");

			assert.equal(await harness.run(2), "acknowledged");

			const claimed = harness.claimedOrdinals();
			assert.equal(claimed.length, 130);
			assert.equal(new Set(claimed).size, 130);
			assert.equal(claimed[claimed.length - 1], "0129");
			assert.deepEqual(harness.swept(), [{ ...ISSUE, sweepId: SWEEP, outcome: "completed", claimed: 30 }]);
		});

		it("stops when the lease is lost between pages", async () => {
			const { emails, links } = await setupIssue({ rows: [{ index: 0 }] });
			const harness = makeHandler({
				emails,
				links,
				listLinksPage: async (input) => {
					await emails.releaseLinkSweep({ ...ISSUE, sweepId: SWEEP });
					return links.listLinksPage(input);
				},
			});

			assert.equal(await harness.run(), "acknowledged");

			assert.deepEqual(harness.swept(), []);
		});

		it("publishes no completion when the sweep was superseded before completing", async () => {
			const { emails, links } = await setupIssue();
			const harness = makeHandler({
				emails,
				links,
				listLinksPage: async (input) => {
					await emails.releaseLinkSweep({ ...ISSUE, sweepId: SWEEP });
					return links.listLinksPage(input);
				},
			});

			assert.equal(await harness.run(), "acknowledged");

			assert.deepEqual(harness.published, []);
			assert.equal((await currentSweep(emails))?.completedAt, undefined);
		});
	});

	describe("row classes", () => {
		it("claims only the rows that need a demand preview", async () => {
			const { emails, links } = await setupIssue({
				rows: [
					{ index: 1, status: "crawled" },
					{ index: 2, status: "crawled", url: TRACKER },
					{ index: 3, failureReason: "blocked" },
					{ index: 4, failureReason: "not-found" },
					{ index: 5 },
					{ index: 6 },
					{ index: 7 },
					{ index: 8 },
				],
			});
			await seedSkipped(links, 0);
			await seedOtherAttempt({ links, index: 5, claimedAt: at(-HOUR), leaseUntil: at(2 * HOUR) });
			await seedOtherAttempt({ links, index: 6, claimedAt: at(-HOUR), leaseUntil: at(2 * HOUR), settle: true });
			await seedOtherAttempt({ links, index: 7, claimedAt: at(-25 * HOUR), leaseUntil: at(-22 * HOUR), settle: true });
			await seedOtherAttempt({ links, index: 8, claimedAt: at(-4 * HOUR), leaseUntil: at(-HOUR) });
			const harness = makeHandler({ emails, links });

			assert.equal(await harness.run(), "acknowledged");

			assert.deepEqual(harness.claimedOrdinals(), ["0002", "0003", "0007", "0008"]);
			const generations = harness.published
				.filter((entry) => entry.detailType === "EmailLinkPreviewAttemptClaimed")
				.map((entry) => entry.detail.generation);
			assert.deepEqual(generations, [1, 1, 2, 2]);
			const reclaimed = await links.getLink({ ...ISSUE, ordinal: ordinalOf(8) });
			assert.equal(reclaimed?.previewAttempt?.sweepId, SWEEP);
			assert.equal(reclaimed?.previewAttempt?.leaseUntil, at(3 * HOUR));
			assert.deepEqual(harness.swept(), [{ ...ISSUE, sweepId: SWEEP, outcome: "completed", claimed: 4 }]);
		});
	});

	describe("races and ambiguous sends", () => {
		it("publishes nothing for a row another consumer claimed first", async () => {
			const { emails, links } = await setupIssue({ rows: [{ index: 0 }] });
			const harness = makeHandler({
				emails,
				links,
				claimLinkPreviewAttempt: async (input) => {
					await seedOtherAttempt({ links, index: 0, claimedAt: at(-HOUR), leaseUntil: at(2 * HOUR) });
					return links.claimLinkPreviewAttempt(input);
				},
			});

			assert.equal(await harness.run(), "acknowledged");

			assert.deepEqual(harness.claimedOrdinals(), []);
			assert.deepEqual(harness.swept(), [{ ...ISSUE, sweepId: SWEEP, outcome: "completed", claimed: 0 }]);
		});

		it("re-publishes the same identity after an ambiguous claim", async () => {
			const { emails, links } = await setupIssue({ rows: [{ index: 0 }] });
			const harness = makeHandler({
				emails,
				links,
				claimLinkPreviewAttempt: async (input) => {
					await links.claimLinkPreviewAttempt(input);
					return { kind: "lost" };
				},
			});

			assert.equal(await harness.run(), "acknowledged");

			const stored = await links.getLink({ ...ISSUE, ordinal: ordinalOf(0) });
			assert.deepEqual(harness.published[0].detail, {
				...ISSUE,
				ordinal: "0000",
				generation: stored?.previewAttempt?.generation,
				attemptId: stored?.previewAttempt?.attemptId,
			});
		});

		const quietLosses: { name: string; afterClaim: (input: Parameters<InboxEmailLinkStore["claimLinkPreviewAttempt"]>[0], links: InboxEmailLinkStore) => Promise<void> }[] = [
			{
				name: "its own attempt already settled",
				afterClaim: async (input, links) => {
					await links.settleLinkPreviewAttempt({
						attempt: { ...ISSUE, ordinal: input.ordinal, generation: PreviewAttemptGenerationSchema.parse(1), attemptId: input.attemptId },
						settledAt: NOW.toISOString(),
						result: { kind: "unavailable", outcome: "blocked" },
					});
				},
			},
			{ name: "the row deleted", afterClaim: (_input, links) => links.deleteAllLinksByUserId(USER, [RAM]) },
		];
		for (const { name, afterClaim } of quietLosses) {
			it(`publishes nothing after a lost claim with ${name}`, async () => {
				const { emails, links } = await setupIssue({ rows: [{ index: 0 }] });
				const harness = makeHandler({
					emails,
					links,
					claimLinkPreviewAttempt: async (input) => {
						await links.claimLinkPreviewAttempt(input);
						await afterClaim(input, links);
						return { kind: "lost" };
					},
				});

				assert.equal(await harness.run(), "acknowledged");

				assert.deepEqual(harness.claimedOrdinals(), []);
			});
		}

		it("re-publishes the same attemptId and generation when the first publish failed", async () => {
			const { emails, links } = await setupIssue({ rows: [{ index: 0 }] });
			const harness = makeHandler({ emails, links, failClaimedPublishes: 1 });

			assert.equal(await harness.run(1), "retried");
			assert.equal(harness.published.length, 0);
			const stored = await links.getLink({ ...ISSUE, ordinal: ordinalOf(0) });

			assert.equal(await harness.run(2), "acknowledged");

			assert.deepEqual(harness.published[0].detail, {
				...ISSUE,
				ordinal: "0000",
				generation: 1,
				attemptId: stored?.previewAttempt?.attemptId,
			});
			assert.equal(stored?.previewAttempt?.attemptId, "00000000-0000-4000-8000-000000000001");
			assert.deepEqual(harness.swept(), [{ ...ISSUE, sweepId: SWEEP, outcome: "completed", claimed: 1 }]);
		});
	});

	describe("cooldown", () => {
		it("does not claim a row settled within the cooldown", async () => {
			const { emails, links } = await setupIssue({ rows: [{ index: 0 }] });
			await seedOtherAttempt({ links, index: 0, claimedAt: at(-23 * HOUR), leaseUntil: at(-20 * HOUR), settle: true });
			const harness = makeHandler({ emails, links });

			assert.equal(await harness.run(), "acknowledged");

			assert.deepEqual(harness.claimedOrdinals(), []);
			assert.deepEqual(harness.swept(), [{ ...ISSUE, sweepId: SWEEP, outcome: "completed", claimed: 0 }]);
		});
	});
});
