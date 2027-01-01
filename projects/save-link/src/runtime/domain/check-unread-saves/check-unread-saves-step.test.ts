import assert from "node:assert/strict";
import type { DeepseekCallFailedLogLine } from "@packages/ai-message";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { MinutesSchema, type SaveProvenance } from "@packages/domain/article";
import {
	DEFAULT_READLIST_SLUG,
	ReadlistSlugSchema,
	UnreadCheckRunIdSchema,
	type UnreadCheckState,
	unreadCheckDay,
} from "@packages/domain/readlist";
import { UserIdSchema } from "@packages/domain/user";
import { type Logger, noopLogger } from "@packages/logger";
import type {
	AcceptedSmartFiling,
	FindArticleById,
	RecordSmartMatchRevision,
	RecordUnreadCheckStep,
} from "@packages/provider-contracts/article-store";
import type { SubscriptionRecord } from "@packages/provider-contracts/subscription-providers";
import type { DecideReadlistFit, ReadlistFitVerdict } from "@packages/readlist-fit";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-store";
import { initDecideSmartMatch } from "../match-smart-readlists/decide-smart-match";
import { initSettleSmartMatch } from "../match-smart-readlists/settle-smart-match";
import type { SmartReadlistMatchDecidedLine } from "../match-smart-readlists/smart-readlist-match-log-lines.types";
import { type CheckUnreadSavesMessage, initCheckUnreadSavesStep } from "./check-unread-saves-step";
import { initFindArticlesToCheck } from "./find-articles-to-check";

const USER = UserIdSchema.parse("00000000000000000000000000000001");
const WORK = ReadlistSlugSchema.parse("work");
const RUN = UnreadCheckRunIdSchema.parse("11111111-1111-4111-8111-111111111111");
const EARLIER_RUN = UnreadCheckRunIdSchema.parse("22222222-2222-4222-8222-222222222222");
const PRESSED_AT = new Date("2026-12-01T10:00:00.000Z");
const YESTERDAY = new Date("2026-11-30T10:00:00.000Z");
const FIRST_SAVED_AT = new Date("2026-11-01T08:00:00.000Z");
const FIRST_MESSAGE: CheckUnreadSavesMessage = { userId: USER, runId: RUN, generation: 0 };
const RECEIPT = { messageId: "rec-1", receiveCount: 2 };
const FREE: SubscriptionRecord = {
	userId: USER,
	provider: "stripe",
	status: "cancelled",
	createdAt: YESTERDAY.toISOString(),
	updatedAt: YESTERDAY.toISOString(),
};

function daysLater(days: number): Date {
	return new Date(FIRST_SAVED_AT.getTime() + days * 86_400_000);
}

function urls(count: number, prefix = "ask"): string[] {
	return Array.from({ length: count }, (_, index) => `https://example.com/${prefix}-${index}`);
}

function storedKeyOf(url: string): string {
	return ArticleResourceUniqueId.parse(url).value;
}

function providerError(status: number): Error {
	return Object.assign(new Error(`status ${status}`), { status });
}

function captureLines<T>() {
	const lines: T[] = [];
	const write = (line: T) => {
		lines.push(line);
	};
	const log: Logger.Typed<T> = { info: write, error: write, warn: write, debug: write };
	return { lines, log };
}

async function makeHarness(
	opts: {
		answer?: (url: string) => ReadlistFitVerdict | Promise<ReadlistFitVerdict>;
		pending?: string[];
		subscription?: SubscriptionRecord;
		recordStep?: (real: RecordUnreadCheckStep) => RecordUnreadCheckStep;
		recordRevision?: (real: RecordSmartMatchRevision) => RecordSmartMatchRevision;
		findArticle?: (real: FindArticleById) => FindArticleById;
	} = {},
) {
	const store = initInMemoryArticleStore();
	await store.createReadlistDefinition({ userId: USER, slug: WORK, label: "Work", createdAt: PRESSED_AT });
	const setPurpose = async (purpose: string) => {
		const rule = await store.setSmartReadlistRule({ userId: USER, slug: WORK, purpose, effectiveAt: PRESSED_AT });
		assert(rule.kind === "set");
		return rule.revision;
	};
	const revision = await setPurpose("Engineering practice.");
	const asked: string[] = [];
	const decideReadlistFit: DecideReadlistFit = async ({ candidates }) => {
		const [candidate] = candidates;
		assert(candidate);
		asked.push(candidate.url);
		const verdict = await (opts.answer ?? (() => "keep"))(candidate.url);
		return {
			decisions: [{ id: "0000", verdict, reason: "A reason." }],
			engine: "deepseek-flash",
			model: "deepseek-chat",
			usage: { inputTokens: 900, outputTokens: 400, reasoningTokens: 300 },
		};
	};
	const recordSmartMatchRevision = (opts.recordRevision ?? ((real) => real))(store.recordSmartMatchRevision);
	const decided = captureLines<SmartReadlistMatchDecidedLine>();
	const callFailed = captureLines<DeepseekCallFailedLogLine>();
	const infos: unknown[][] = [];
	const errors: unknown[][] = [];
	const logger: Logger = {
		...noopLogger,
		info: (...args: unknown[]) => {
			infos.push(args);
		},
		error: (...args: unknown[]) => {
			errors.push(args);
		},
	};
	const acceptedFilings = new Map<string, AcceptedSmartFiling>();
	const steps: CheckUnreadSavesMessage[] = [];
	const ended: { userId: string; runId: string; state: UnreadCheckState }[] = [];
	const { runStep, stopRun } = initCheckUnreadSavesStep({
		...initFindArticlesToCheck({
			findUnreadSaves: store.findUnreadSaves,
			findReadlistStandings: store.findReadlistStandings,
			findArticleCrawlStatuses: async (crawled) =>
				new Map(
					crawled.map((url) => [
						url,
						opts.pending?.includes(url)
							? { status: "pending" as const, startedAt: PRESSED_AT.toISOString() }
							: { status: "ready" as const },
					]),
				),
		}),
		...initSettleSmartMatch({
			fileSmartReadlistMatch: async (params) => {
				acceptedFilings.set(params.url, params.filing);
				return store.fileSmartReadlistMatch(params);
			},
			completeSmartReadlistFiling: store.completeSmartReadlistFiling,
			recordSmartMatchRevision,
			logger: noopLogger,
			decisionLog: decided.log,
			logPrefix: "[check-unread-saves]",
		}),
		decideSmartMatch: initDecideSmartMatch({ listReadlistFitOverrides: async () => [], decideReadlistFit }),
		findUnreadCheck: store.findUnreadCheck,
		recordUnreadCheckStep: (opts.recordStep ?? ((real) => real))(store.recordUnreadCheckStep),
		stopUnreadCheck: store.stopUnreadCheck,
		findSubscriptionByUserId: async () => opts.subscription,
		listReadlistDefinitions: store.listReadlistDefinitions,
		findArticleById: (opts.findArticle ?? ((real) => real))(store.findArticleById),
		recordSmartMatchRevision,
		publishStep: async (message) => {
			steps.push(message);
		},
		publishEnded: async (fact) => {
			ended.push(fact);
		},
		logger,
		deepseekCallFailedLog: callFailed.log,
		now: () => PRESSED_AT,
	});
	const save = async (url: string, savedAt = FIRST_SAVED_AT, provenance: SaveProvenance = { kind: "web" }) => {
		await store.saveArticle({
			userId: USER,
			url,
			metadata: { title: "A private title", siteName: "Blog", excerpt: "An excerpt.", wordCount: 900 },
			estimatedReadTime: MinutesSchema.parse(4),
			provenance,
			savedAt,
			saveTrigger: "manual",
		});
	};
	const press = async (runId = RUN, pressedAt = PRESSED_AT) => {
		const claim = await store.startUnreadCheck({ userId: USER, runId, readlist: WORK, revision, pressedAt });
		assert.equal(claim.outcome, "started");
	};
	const spend = async (checksUsed: number, at: Date) => {
		await press(EARLIER_RUN, at);
		await store.recordUnreadCheckStep({
			userId: USER,
			runId: EARLIER_RUN,
			generation: 0,
			at,
			step: { state: "done", leftOut: 0, checked: 0, added: 0, unchecked: 0, checksDay: unreadCheckDay(at), checksUsed },
		});
	};
	const check = async () => {
		const row = await store.findUnreadCheck({ userId: USER });
		assert(row);
		return row;
	};
	const runToTheEnd = async (from = FIRST_MESSAGE) => {
		let message: CheckUnreadSavesMessage | undefined = from;
		while (message) {
			const publishedBefore = steps.length;
			await runStep(message, RECEIPT);
			message = steps[publishedBefore];
		}
		return check();
	};
	const filed = (url: string) => store.findReadlistFiling({ userId: USER, readlist: WORK, url });
	const markedAt = async (url: string) => {
		const markers = await store.findSmartMatchRevisions({ userId: USER, storedKey: storedKeyOf(url) });
		assert(markers.kind === "in-all");
		return markers.revisions.get(WORK);
	};
	return {
		store, revision, setPurpose, runStep, stopRun, save, press, spend, check, runToTheEnd, filed, markedAt,
		acceptedFilings, asked, infos, errors, steps, ended, decidedLines: decided.lines, callFailedLines: callFailed.lines,
	};
}

describe("runStep", () => {
	it("counts first, then files what fits", async () => {
		const asks = urls(25);
		const fits = asks.filter((_, index) => index % 2 === 0);
		const crawling = "https://example.com/crawling";
		const harness = await makeHarness({
			answer: (url) => (fits.includes(url) ? "keep" : "drop"),
			pending: [crawling],
		});
		for (const [index, url] of asks.entries()) await harness.save(url, daysLater(index));
		await harness.save(crawling, daysLater(3));
		await harness.save("https://mail.google.com/mail/u/0/", daysLater(4));
		await harness.save("https://example.com/newsletter", daysLater(5), { kind: "email", senderEmail: "news@example.com" });
		await harness.save("https://example.com/judged", daysLater(6));
		await harness.store.recordSmartMatchRevision({
			userId: USER,
			storedKey: "example.com/judged",
			readlist: WORK,
			revision: harness.revision,
		});
		await harness.press();

		await harness.runStep(FIRST_MESSAGE, RECEIPT);

		assert.deepEqual(harness.asked, []);
		const counted = await harness.check();
		assert.deepEqual([counted.state, counted.total, counted.leftOut, counted.checked], ["running", 27, 1, 0]);
		assert.deepEqual(harness.steps, [{ ...FIRST_MESSAGE, generation: 1 }]);

		const { state, total, leftOut, checked, added, unchecked, checksUsed, checksDay } = await harness.runToTheEnd({
			...FIRST_MESSAGE,
			generation: 1,
		});

		assert.deepEqual(
			{ state, total, leftOut, checked, added, unchecked, checksUsed, checksDay },
			{ state: "done", total: 27, leftOut: 1, checked: 26, added: 13, unchecked: 1, checksUsed: 25, checksDay: unreadCheckDay(PRESSED_AT) },
		);
		assert.deepEqual(harness.steps.map(({ generation }) => generation), [1, 2, 3]);
		assert.deepEqual([...harness.asked].sort(), [...asks].sort());
		for (const [index, url] of asks.entries()) {
			assert.deepEqual((await harness.filed(url))?.savedAt, fits.includes(url) ? daysLater(index) : undefined);
			assert.equal(await harness.markedAt(url), harness.revision);
		}
		assert.deepEqual(
			harness.acceptedFilings,
			new Map(
				fits.map((url) => {
					const savedAt = daysLater(asks.indexOf(url));
					return [url, { revision: harness.revision, requestedAt: savedAt, rowSavedAt: savedAt, sharedSavedAt: savedAt }];
				}),
			),
		);
		assert.equal(await harness.markedAt("https://mail.google.com/mail/u/0/"), harness.revision);
		assert.equal(await harness.markedAt(crawling), undefined);
		assert.deepEqual(harness.ended, [{ userId: USER, runId: RUN, state: "done" }]);
		assert.deepEqual(new Set(harness.decidedLines.map(({ source }) => source)), new Set(["unread-check"]));
		assert.deepEqual(harness.infos, [
			[
				"[check-unread-saves] check ended",
				{ userId: USER, runId: RUN, readlist: WORK, state: "done", total: 27, leftOut: 1, checked: 26, added: 13, unchecked: 1 },
			],
		]);
		assert.deepEqual(harness.errors, []);
	});

	it("asks about ten articles in a step and goes on from the last one taken", async () => {
		const harness = await makeHarness();
		for (const [index, url] of urls(11).entries()) await harness.save(url, daysLater(index));
		await harness.press();
		await harness.runStep(FIRST_MESSAGE, RECEIPT);

		await harness.runStep({ ...FIRST_MESSAGE, generation: 1 }, RECEIPT);

		assert.equal(harness.asked.length, 10);
		assert.deepEqual((await harness.check()).cursor, { savedAt: daysLater(1).toISOString(), url: "example.com/ask-1" });
	});

	it("goes on with the next page after a page without anything to ask", async () => {
		const harness = await makeHarness();
		for (const [index, url] of urls(201, "crawling").entries()) {
			await harness.save(url, new Date(FIRST_SAVED_AT.getTime() + index), { kind: "email", senderEmail: "news@example.com" });
		}
		await harness.press();

		const { state, leftOut } = await harness.runToTheEnd();

		assert.deepEqual({ state, leftOut }, { state: "done", leftOut: 201 });
		assert.deepEqual(harness.steps.map(({ generation }) => generation), [1, 2]);
	});

	for (const [toAsk, state] of [[2, "limit"], [1, "done"]] as const) {
		it(`ends at the day's limit only when an article still needs the model: ${toAsk} to ask gives ${state}`, async () => {
			const harness = await makeHarness();
			for (const [index, url] of urls(toAsk).entries()) await harness.save(url, daysLater(index));
			await harness.spend(999, PRESSED_AT);
			await harness.press();

			const row = await harness.runToTheEnd();

			assert.deepEqual([row.state, row.checked, row.checksUsed], [state, 1, 1000]);
			assert.deepEqual(harness.ended, [{ userId: USER, runId: RUN, state }]);
		});
	}

	it("ends at the limit before the first article when the day is already used up", async () => {
		const harness = await makeHarness();
		await harness.save("https://example.com/ask");
		await harness.spend(1000, PRESSED_AT);
		await harness.press();

		const row = await harness.runToTheEnd();

		assert.deepEqual([row.state, row.checked, row.checksUsed, row.cursor], ["limit", 0, 1000, undefined]);
		assert.deepEqual(harness.asked, []);
	});

	it("starts the count again on a new day", async () => {
		const harness = await makeHarness();
		for (const [index, url] of urls(12).entries()) await harness.save(url, daysLater(index));
		await harness.spend(995, YESTERDAY);
		await harness.press();

		const { state, checksUsed, checksDay } = await harness.runToTheEnd();

		assert.deepEqual({ state, checksUsed, checksDay }, { state: "done", checksUsed: 12, checksDay: unreadCheckDay(PRESSED_AT) });
	});

	for (const { name, status, asks, checked } of [
		{ name: "a 503 beside a keep", status: 503, asks: ["https://example.com/fails", "https://example.com/fits"], checked: 1 },
		{ name: "a 400 alone", status: 400, asks: ["https://example.com/fails"], checked: 0 },
	]) {
		it(`goes on when one call fails: ${name}`, async () => {
			const harness = await makeHarness({
				answer: (url) => {
					if (url === "https://example.com/fails") throw providerError(status);
					return "keep";
				},
			});
			for (const url of asks) await harness.save(url);
			await harness.press();

			const row = await harness.runToTheEnd();

			assert.deepEqual([row.state, row.checked, row.added, row.unchecked], ["done", checked, checked, 1]);
			assert.equal(await harness.markedAt("https://example.com/fails"), undefined);
			assert.deepEqual(
				harness.callFailedLines.map(({ feature, status: logged, messageId, receiveCount, userId, readlist }) => ({
					feature, status: logged, messageId, receiveCount, userId, readlist,
				})),
				[{ feature: "check-unread-saves", status, ...RECEIPT, userId: USER, readlist: WORK }],
			);
			assert.deepEqual(harness.errors, []);
		});
	}

	it("goes on when an ask fails for a reason that is not the provider's", async () => {
		const failure = new Error("boom");
		const harness = await makeHarness({
			answer: () => {
				throw failure;
			},
		});
		await harness.save("https://example.com/ask");
		await harness.press();

		const row = await harness.runToTheEnd();

		assert.deepEqual([row.state, row.checked, row.unchecked], ["done", 0, 1]);
		assert.deepEqual(harness.callFailedLines, []);
		assert.deepEqual(harness.errors, [
			["[check-unread-saves] article not checked", { userId: USER, runId: RUN, readlist: WORK, ...RECEIPT, error: failure }],
		]);
	});

	it("writes nothing when no call is answered", async () => {
		const harness = await makeHarness({
			answer: () => {
				throw providerError(503);
			},
		});
		for (const url of urls(3)) await harness.save(url);
		await harness.save("https://mail.google.com/mail/u/0/");
		await harness.press();
		await harness.runStep(FIRST_MESSAGE, RECEIPT);
		const before = await harness.check();

		await assert.rejects(
			harness.runStep({ ...FIRST_MESSAGE, generation: 1 }, RECEIPT),
			{ message: "[check-unread-saves] the model answered none of the step's 3 calls" },
		);

		assert.deepEqual(await harness.check(), before);
		assert.equal(await harness.markedAt("https://mail.google.com/mail/u/0/"), undefined);
		assert.equal(harness.steps.length, 1);
		assert.deepEqual(harness.ended, []);
		assert.equal(harness.callFailedLines.length, 3);
	});

	it("files nothing twice when a step is repeated", async () => {
		let failsNext = false;
		const harness = await makeHarness({
			recordStep: (real) => async (params) => {
				if (failsNext) {
					failsNext = false;
					throw new Error("the write failed");
				}
				return real(params);
			},
		});
		await harness.save("https://example.com/fits");
		await harness.press();
		await harness.runStep(FIRST_MESSAGE, RECEIPT);
		failsNext = true;
		const second = { ...FIRST_MESSAGE, generation: 1 };
		await assert.rejects(harness.runStep(second, RECEIPT), /the write failed/);

		await harness.runStep(second, RECEIPT);

		assert.deepEqual(harness.asked, ["https://example.com/fits"]);
		assert.equal(harness.decidedLines.length, 1);
		assert.equal((await harness.check()).state, "done");
		assert.deepEqual(harness.ended, [{ userId: USER, runId: RUN, state: "done" }]);
	});

	it("completes a half-filed article without asking, and passes one it cannot read", async () => {
		const harness = await makeHarness({
			findArticle: (real) => async (id, userId) => {
				const article = await real(id, userId);
				return article?.url.endsWith("/gone") ? null : article;
			},
		});
		for (const name of ["half-filed", "gone"]) {
			const url = `https://example.com/${name}`;
			await harness.save(url);
			const filed = await harness.store.fileSmartReadlistMatch({
				userId: USER,
				readlist: WORK,
				url,
				provenance: { kind: "web" },
				landsAs: { status: "unread" },
				filing: { revision: harness.revision, requestedAt: FIRST_SAVED_AT, rowSavedAt: FIRST_SAVED_AT, sharedSavedAt: FIRST_SAVED_AT },
			});
			assert.equal(filed.outcome, "filed");
		}
		await harness.press();

		const row = await harness.runToTheEnd();

		assert.deepEqual([row.state, row.checked, row.added, row.unchecked], ["done", 1, 1, 1]);
		assert.deepEqual(harness.asked, []);
		assert.deepEqual((await harness.filed("https://example.com/half-filed"))?.savedAt, FIRST_SAVED_AT);
		assert.equal(harness.errors.length, 1);
	});

	it("goes on when an article cannot be marked", async () => {
		const harness = await makeHarness({
			recordRevision: (real) => async (params) => {
				if (params.storedKey.startsWith("mail.google.com")) throw new Error("no write");
				return real(params);
			},
		});
		await harness.save("https://mail.google.com/mail/u/0/");
		await harness.save("https://example.com/fits");
		await harness.press();

		const row = await harness.runToTheEnd();

		assert.deepEqual([row.state, row.checked, row.added, row.unchecked], ["done", 1, 1, 1]);
		assert.equal(harness.errors.length, 1);
	});

	it("keeps out an article removed with a bulk action while a slower delivery still asks about it", async () => {
		const url = "https://example.com/fits";
		const second = { ...FIRST_MESSAGE, generation: 1 };
		const harness = await makeHarness({
			answer: async (): Promise<ReadlistFitVerdict> => {
				if (harness.asked.length > 1) return "keep";
				await harness.runStep(second, RECEIPT);
				assert(await harness.filed(url));
				assert(harness.store.holdBulkArticle(USER, url, PRESSED_AT, WORK));
				return "keep";
			},
		});
		await harness.save(url);
		await harness.press();
		await harness.runStep(FIRST_MESSAGE, RECEIPT);

		await harness.runStep(second, RECEIPT);

		assert.deepEqual(harness.asked, [url, url]);
		assert.equal(await harness.filed(url), undefined);
	});

	it("keeps out an article removed from the readlist while a bulk action held it out of All", async () => {
		const url = "https://example.com/fits";
		const harness = await makeHarness();
		await harness.save(url);
		await harness.store.assignSavedArticleToReadlist({
			userId: USER, url, from: DEFAULT_READLIST_SLUG, readlist: WORK, savedAt: FIRST_SAVED_AT,
		});
		const undo = harness.store.holdBulkArticle(USER, url, YESTERDAY);
		assert(undo);
		assert.equal(await harness.store.deleteReadlistArticleByUrl({ userId: USER, readlist: WORK, url }), true);
		assert.equal(undo(), true);
		await harness.press();

		const row = await harness.runToTheEnd();

		assert.deepEqual([row.state, row.added], ["done", 0]);
		assert.deepEqual(harness.asked, []);
		assert.equal(await harness.filed(url), undefined);
	});

	it("does not count an article the reader filed during its check as added", async () => {
		const url = "https://example.com/fits";
		const harness = await makeHarness({
			answer: async (): Promise<ReadlistFitVerdict> => {
				await harness.store.assignSavedArticleToReadlist({
					userId: USER, url, from: DEFAULT_READLIST_SLUG, readlist: WORK, savedAt: PRESSED_AT,
				});
				return "keep";
			},
		});
		await harness.save(url);
		await harness.press();

		const row = await harness.runToTheEnd();

		assert.deepEqual([row.checked, row.added, row.unchecked], [1, 0, 0]);
	});

	for (const state of ["running", "stopped"] as const) {
		it(`publishes again after a lost publish: ${state}`, async () => {
			const harness = await makeHarness();
			await harness.save("https://example.com/ask");
			await harness.press();
			await harness.runStep(FIRST_MESSAGE, RECEIPT);
			if (state === "stopped") await harness.stopRun(FIRST_MESSAGE);

			await harness.runStep(FIRST_MESSAGE, RECEIPT);

			assert.deepEqual(harness.steps, [{ ...FIRST_MESSAGE, generation: 1 }, { ...FIRST_MESSAGE, generation: 1 }]);
			assert.equal((await harness.check()).generation, 1);
			assert.equal((await harness.runToTheEnd({ ...FIRST_MESSAGE, generation: 1 })).state, "done");
		});
	}

	it("resumes a stopped check from the message it stopped at", async () => {
		const harness = await makeHarness();
		await harness.press();
		await harness.stopRun(FIRST_MESSAGE);

		await harness.runStep(FIRST_MESSAGE, RECEIPT);

		assert.equal((await harness.check()).state, "running");
	});

	it("drops a message of another or ended run, or another generation", async () => {
		const harness = await makeHarness();
		await harness.runStep(FIRST_MESSAGE, RECEIPT);
		assert.equal(await harness.store.findUnreadCheck({ userId: USER }), undefined);

		await harness.save("https://example.com/ask");
		await harness.press();
		await harness.runStep({ ...FIRST_MESSAGE, runId: EARLIER_RUN }, RECEIPT);
		await harness.runStep({ ...FIRST_MESSAGE, generation: 1 }, RECEIPT);
		assert.equal((await harness.check()).generation, 0);

		await harness.runToTheEnd();
		const done = await harness.check();
		for (const generation of [0, 1, 2]) await harness.runStep({ ...FIRST_MESSAGE, generation }, RECEIPT);

		await harness.spend(1000, PRESSED_AT);
		await harness.press();
		await harness.save("https://example.com/ask-again");
		assert.equal((await harness.runToTheEnd()).state, "limit");
		await harness.runStep({ ...FIRST_MESSAGE, generation: 1 }, RECEIPT);

		assert.equal(done.state, "done");
		assert.deepEqual(harness.steps.map(({ generation }) => generation), [1, 1]);
		assert.deepEqual(harness.ended.map(({ state }) => state), ["done", "limit"]);
		assert.deepEqual(harness.asked, ["https://example.com/ask"]);
	});

	it("publishes nothing when another delivery wrote the step first", async () => {
		const harness = await makeHarness({ recordStep: () => async () => ({ outcome: "stale" }) });
		await harness.press();

		await harness.runStep(FIRST_MESSAGE, RECEIPT);

		assert.deepEqual([harness.steps, harness.ended, harness.infos], [[], [], []]);
	});

	it("stops when the plan is free", async () => {
		const harness = await makeHarness({ subscription: FREE });
		await harness.press();

		await harness.runStep(FIRST_MESSAGE, RECEIPT);

		assert.equal((await harness.check()).state, "stopped");
		assert.deepEqual(harness.ended, [{ userId: USER, runId: RUN, state: "stopped" }]);
	});

	it("stops when the readlist is gone, not Smart or edited, and keeps the counts", async () => {
		const changes: ((harness: Awaited<ReturnType<typeof makeHarness>>) => Promise<unknown>)[] = [
			({ store }) => store.deleteReadlistDefinition({ userId: USER, slug: WORK }),
			({ store }) => store.turnOffSmartReadlistMatching({ userId: USER, slug: WORK }),
			({ setPurpose }) => setPurpose("Something else."),
		];
		for (const change of changes) {
			const harness = await makeHarness();
			for (const [index, url] of urls(11).entries()) await harness.save(url, daysLater(index));
			await harness.press();
			await harness.runStep(FIRST_MESSAGE, RECEIPT);
			await harness.runStep({ ...FIRST_MESSAGE, generation: 1 }, RECEIPT);
			await change(harness);

			const row = await harness.runToTheEnd({ ...FIRST_MESSAGE, generation: 2 });

			assert.deepEqual([row.state, row.total, row.checked, row.added, row.checksUsed], ["stopped", 11, 10, 10, 10]);
			assert.equal(harness.asked.length, 10);
			assert.deepEqual(harness.ended, [{ userId: USER, runId: RUN, state: "stopped" }]);
		}
	});
});

describe("stopRun", () => {
	it("a stop publishes one ended fact, a stale stop none", async () => {
		const harness = await makeHarness();
		await harness.press();

		await harness.stopRun(FIRST_MESSAGE);
		await harness.stopRun(FIRST_MESSAGE);

		assert.equal((await harness.check()).state, "stopped");
		assert.deepEqual(harness.ended, [{ userId: USER, runId: RUN, state: "stopped" }]);
		assert.deepEqual(harness.infos, [["[check-unread-saves] check stopped", { ...FIRST_MESSAGE, state: "stopped" }]]);
	});
});
