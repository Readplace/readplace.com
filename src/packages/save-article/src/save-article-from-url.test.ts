import assert from "node:assert/strict";
import { ReaderArticleHashIdSchema, SaveAttemptIdSchema, articleDestinationUrl, articleDisplayMetadata, ANONYMOUS_VIEWER, validateSaveableUrl, type SaveableUrl } from "@packages/domain/article";
import { MinutesSchema } from "@packages/domain/article";
import type { SaveProvenance, SaveTrigger, SavedArticle } from "@packages/domain/article";
import { UserIdSchema } from "@packages/domain/user";
import type { MeteredLegsMode } from "@packages/provider-contracts/article-crawl";
import {
	initSaveArticleFromUrl,
	type SaveArticleFromUrlDependencies,
} from "./save-article-from-url";

function saveable(value: string): SaveableUrl {
	const result = validateSaveableUrl(value);
	assert(result.status === "SUCCESS");
	return result.url;
}

const userId = UserIdSchema.parse("00000000000000000000000000000001");
const articleId = ReaderArticleHashIdSchema.parse("0123456789abcdef0123456789abcdef");
const exampleUrl = saveable("https://example.com/post");
const destination = articleDestinationUrl({ url: exampleUrl, displayUrl: undefined });
const provenance: SaveProvenance = { kind: "web" };
const saveTrigger: SaveTrigger = "manual";
const saveAttemptId = SaveAttemptIdSchema.parse("save-attempt");
const operationSavedAt = new Date("2026-08-01T10:00:00.000Z");
const gmailUrl = saveable("https://mail.google.com/mail/u/0/");
const ownIdentity = { status: "resolved" as const, url: exampleUrl, originalUrl: exampleUrl };
const canonicalIdentity = { status: "resolved" as const, url: "https://example.com/canonical", originalUrl: "https://example.com/canonical" };

function makeSaved(overrides: Partial<SavedArticle> = {}): SavedArticle {
	return {
		id: articleId,
		userId,
		url: exampleUrl,
		destinationUrl: destination,
		metadata: articleDisplayMetadata({ url: exampleUrl, destinationUrl: destination, title: "", siteName: "", excerpt: "", wordCount: 0, imageUrl: undefined, publishedOn: undefined, viewer: ANONYMOUS_VIEWER, ownerUserId: undefined }),
		servedBody: { kind: "legacy" },
		estimatedReadTime: MinutesSchema.parse(0),
		status: "unread",
		savedAt: new Date(),
		...overrides,
	};
}

interface CallTracker {
	saved: SavedArticle;
	calls: {
		markCrawlPending: number;
		markSummaryPending: number;
		publishUpdateFetchTimestamp: number;
		publishLinkSaved: number;
		publishLinkQueued: number;
		publishQueueEntryCreated: number;
		updateArticleStatusUnread: number;
		pinContentSource: number;
	};
	queueEntryCreated: Array<{ url: string; userId: string }>;
	crawlPendingMarks: Array<{ url: string; measured: boolean; meteredLegs: MeteredLegsMode }>;
	deps: SaveArticleFromUrlDependencies;
}

function makeTracker(savedOverride?: SavedArticle): CallTracker {
	const saved = savedOverride ?? makeSaved();
	const queueEntryCreated: Array<{ url: string; userId: string }> = [];
	const crawlPendingMarks: Array<{ url: string; measured: boolean; meteredLegs: MeteredLegsMode }> = [];
	const calls = {
		markCrawlPending: 0,
		markSummaryPending: 0,
		publishUpdateFetchTimestamp: 0,
		publishLinkSaved: 0,
		publishLinkQueued: 0,
		publishQueueEntryCreated: 0,
		updateArticleStatusUnread: 0,
		pinContentSource: 0,
	};
	const deps: SaveArticleFromUrlDependencies = {
		saveArticle: async () => ({ saved, createdUserArticle: true, wroteUserArticle: true, notFiledInto: [] }),
		updateArticleStatus: async (_id, _u, status) => {
			if (status === "unread") calls.updateArticleStatusUnread += 1;
			return { ...saved, status, readAt: undefined };
		},
		markCrawlPending: async (params) => {
			calls.markCrawlPending += 1;
			crawlPendingMarks.push(params);
			return { kind: "marked" };
		},
		markSummaryPending: async () => {
			calls.markSummaryPending += 1;
		},
		publishUpdateFetchTimestamp: async () => {
			calls.publishUpdateFetchTimestamp += 1;
		},
		publishLinkSaved: async () => {
			calls.publishLinkSaved += 1;
		},
		publishLinkQueued: async () => {
			calls.publishLinkQueued += 1;
		},
		publishQueueEntryCreated: async (params) => {
			calls.publishQueueEntryCreated += 1;
			queueEntryCreated.push({ url: params.url, userId: params.userId });
		},
		pinContentSource: async () => {
			calls.pinContentSource += 1;
		},
	};
	return { saved, calls, queueEntryCreated, crawlPendingMarks, deps };
}

describe("saveArticleFromUrl", () => {
	it("primes the crawl + summary pipeline on a 'new' freshness verdict", async () => {
		const tracker = makeTracker();

		await initSaveArticleFromUrl(tracker.deps)({
			userId,
			url: exampleUrl,
			provenance,
			saveTrigger,
			savedAt: operationSavedAt, saveAttemptId,
			freshness: { action: "new", identity: ownIdentity },
		});

		expect(tracker.calls).toEqual({
			markCrawlPending: 1,
			markSummaryPending: 1,
			publishUpdateFetchTimestamp: 1,
			publishLinkSaved: 1,
			publishLinkQueued: 1,
			publishQueueEntryCreated: 1,
			updateArticleStatusUnread: 0,
			pinContentSource: 0,
		});
	});

	it("saves the bookmark and primes nothing when the link's host can never hold an article", async () => {
		const tracker = makeTracker();

		const result = await initSaveArticleFromUrl(tracker.deps)({
			userId,
			url: gmailUrl,
			provenance,
			saveTrigger,
			savedAt: operationSavedAt, saveAttemptId,
			freshness: { action: "new", identity: { status: "resolved", url: gmailUrl, originalUrl: gmailUrl } },
		});

		expect(result.createdUserArticle).toBe(true);
		expect(tracker.calls).toEqual({
			markCrawlPending: 0,
			markSummaryPending: 0,
			publishUpdateFetchTimestamp: 0,
			publishLinkSaved: 0,
			publishLinkQueued: 1,
			publishQueueEntryCreated: 1,
			updateArticleStatusUnread: 0,
			pinContentSource: 0,
		});
	});

	it("re-marks a gated save unread when the reader had already read that bookmark", async () => {
		const tracker = makeTracker(makeSaved({ status: "read", readAt: operationSavedAt }));

		const result = await initSaveArticleFromUrl(tracker.deps)({
			userId,
			url: gmailUrl,
			provenance,
			saveTrigger,
			savedAt: operationSavedAt, saveAttemptId,
			freshness: { action: "new", identity: { status: "resolved", url: gmailUrl, originalUrl: gmailUrl } },
		});

		expect(result.saved.status).toBe("unread");
		expect(tracker.calls.updateArticleStatusUnread).toBe(1);
		expect(tracker.calls.publishLinkSaved).toBe(0);
	});

	it.each<SaveTrigger>(["manual", "automatic"])("passes a %s save's trigger to the user-row write", async (trigger) => {
		const tracker = makeTracker();
		const triggers: SaveTrigger[] = [];
		const deps: SaveArticleFromUrlDependencies = {
			...tracker.deps,
			saveArticle: async (p) => {
				triggers.push(p.saveTrigger);
				return { saved: tracker.saved, createdUserArticle: true, wroteUserArticle: true, notFiledInto: [] };
			},
		};

		await initSaveArticleFromUrl(deps)({ userId, url: exampleUrl, provenance, saveTrigger: trigger, savedAt: operationSavedAt, saveAttemptId, freshness: { action: "new", identity: ownIdentity } });

		expect(triggers).toEqual([trigger]);
	});

	it("carries the originating request identity into an individual save", async () => {
		const tracker = makeTracker();
		const saveArticle = jest.fn(tracker.deps.saveArticle);
		const personalPickAt = "2026-03-03T01:00:00.000Z";
		await initSaveArticleFromUrl({ ...tracker.deps, saveArticle })({
			userId, url: exampleUrl, provenance, saveTrigger: "manual", savedAt: operationSavedAt,
			saveAttemptId, personalPickAt, freshness: { action: "new", identity: ownIdentity },
		});
		expect(saveArticle.mock.calls[0]?.[0].personalPick).toEqual({ requestedAt: personalPickAt, attemptId: saveAttemptId });
	});

	it("requests the pick for a bulk save that carries one", async () => {
		const tracker = makeTracker();
		const saveArticle = jest.fn(tracker.deps.saveArticle);
		const personalPickAt = operationSavedAt.toISOString();
		await initSaveArticleFromUrl({ ...tracker.deps, saveArticle })({
			userId, url: exampleUrl, provenance, saveTrigger: "manual", bulkSave: true, personalPickAt, savedAt: operationSavedAt,
			saveAttemptId, freshness: { action: "new", identity: ownIdentity },
		});
		expect(saveArticle.mock.calls[0]?.[0]).toMatchObject({ bulkSave: true });
		expect(saveArticle.mock.calls[0]?.[0].personalPick).toEqual({ requestedAt: personalPickAt, attemptId: saveAttemptId });
	});

	it("writes an import commit's row as a reader's choice while still deferring its metered legs", async () => {
		const tracker = makeTracker();
		const triggers: SaveTrigger[] = [];
		const deps: SaveArticleFromUrlDependencies = {
			...tracker.deps,
			saveArticle: async (p) => {
				triggers.push(p.saveTrigger);
				return { saved: tracker.saved, createdUserArticle: true, wroteUserArticle: true, notFiledInto: [] };
			},
		};

		const result = await initSaveArticleFromUrl(deps)({ userId, url: exampleUrl, provenance: { kind: "import" }, saveTrigger: "automatic", savedAt: operationSavedAt, saveAttemptId, freshness: { action: "new", identity: ownIdentity } });

		expect(triggers).toEqual(["manual"]);
		expect(result.meteredLegs).toBe("deferred");
		expect(result.resurfacedFromRead).toBe(false);
	});

	it("keys the save + crawl + link-saved on the alias target when the URL resolves to a different identity", async () => {
		const tracker = makeTracker();
		const keyedOn: string[] = [];
		const deps: SaveArticleFromUrlDependencies = {
			...tracker.deps,
			saveArticle: async (p) => {
				keyedOn.push(`saveArticle:${p.url}`);
				return { saved: tracker.saved, createdUserArticle: true, wroteUserArticle: true, notFiledInto: [] };
			},
			markCrawlPending: async ({ url }) => {
				keyedOn.push(`markCrawlPending:${url}`);
				return { kind: "marked" };
			},
			publishLinkSaved: async ({ url }) => {
				keyedOn.push(`publishLinkSaved:${url}`);
			},
		};

		await initSaveArticleFromUrl(deps)({ userId, url: exampleUrl, provenance, saveTrigger, savedAt: operationSavedAt, saveAttemptId, freshness: { action: "new", identity: canonicalIdentity } });

		expect(keyedOn).toEqual([
			"saveArticle:https://example.com/canonical",
			"markCrawlPending:https://example.com/canonical",
			"publishLinkSaved:https://example.com/canonical",
		]);
	});

	it("asks to resurface earlier saves against the alias target, not the submitted URL", async () => {
		const tracker = makeTracker();
		const deps: SaveArticleFromUrlDependencies = {
			...tracker.deps,
		};

		await initSaveArticleFromUrl(deps)({ userId, url: exampleUrl, provenance, saveTrigger, savedAt: operationSavedAt, saveAttemptId, freshness: { action: "new", identity: canonicalIdentity } });

		expect(tracker.queueEntryCreated).toEqual([
			{ url: "https://example.com/canonical", userId },
		]);
	});

	it("asks nothing when the save landed on a row the reader already had", async () => {
		const tracker = makeTracker();
		const deps: SaveArticleFromUrlDependencies = {
			...tracker.deps,
			saveArticle: async () => ({ saved: tracker.saved, createdUserArticle: false, wroteUserArticle: true, notFiledInto: [] }),
		};

		await initSaveArticleFromUrl(deps)({ userId, url: exampleUrl, provenance, saveTrigger, savedAt: operationSavedAt, saveAttemptId, freshness: { action: "new", identity: ownIdentity } });

		expect(tracker.queueEntryCreated).toEqual([]);
		expect(tracker.crawlPendingMarks).toEqual([{ url: exampleUrl, measured: false, meteredLegs: "run" }]);
	});

	it("asks nothing when a tapped save lands on the row an automatic save created", async () => {
		const tracker = makeTracker();
		const deps: SaveArticleFromUrlDependencies = {
			...tracker.deps,
			saveArticle: async () => ({ saved: tracker.saved, createdUserArticle: false, wroteUserArticle: true, notFiledInto: [] }),
		};

		await initSaveArticleFromUrl(deps)({ userId, url: exampleUrl, provenance, saveTrigger: "manual", savedAt: operationSavedAt, saveAttemptId, freshness: { action: "new", identity: ownIdentity } });

		expect(tracker.queueEntryCreated).toEqual([]);
		expect(tracker.calls.publishLinkQueued).toBe(1);
	});

	describe("precomputes related passes only for a link a person picked", () => {
		const provenances: SaveProvenance[] = [
			{ kind: "web" },
			{ kind: "client", clientName: "hutch-chrome-extension" },
			{ kind: "email", senderEmail: "letter@example.com" },
			{ kind: "mcp", registeredName: "claude" },
			{ kind: "import" },
		];
		const triggers: { saveTrigger: SaveTrigger; asks: number; measured: boolean; meteredLegs: MeteredLegsMode }[] = [
			{ saveTrigger: "manual", asks: 1, measured: true, meteredLegs: "run" },
			{ saveTrigger: "automatic", asks: 0, measured: false, meteredLegs: "deferred" },
		];

		it.each(provenances.flatMap((saveProvenance) => triggers.map((trigger) => ({ saveProvenance, ...trigger }))))(
			"asks $asks time(s) for a $saveTrigger $saveProvenance.kind save, and marks the crawl pending with measured=$measured and meteredLegs=$meteredLegs",
			async ({ saveProvenance, saveTrigger: trigger, asks, measured, meteredLegs }) => {
				const tracker = makeTracker();

				await initSaveArticleFromUrl(tracker.deps)({
					userId,
					url: exampleUrl,
					provenance: saveProvenance,
					saveTrigger: trigger,
					savedAt: operationSavedAt, saveAttemptId,
					freshness: { action: "new", identity: ownIdentity },
				});

				expect(tracker.calls.publishQueueEntryCreated).toBe(asks);
				expect(tracker.crawlPendingMarks).toEqual([{ url: exampleUrl, measured, meteredLegs }]);
			},
		);
	});

	it("announces the accepted save before asking to resurface earlier ones", async () => {
		const tracker = makeTracker();
		const order: string[] = [];
		const deps: SaveArticleFromUrlDependencies = {
			...tracker.deps,
			publishLinkQueued: async () => {
				order.push("link-queued");
			},
			publishQueueEntryCreated: async () => {
				order.push("queue-entry-created");
			},
		};

		await initSaveArticleFromUrl(deps)({ userId, url: exampleUrl, provenance, saveTrigger, savedAt: operationSavedAt, saveAttemptId, freshness: { action: "new", identity: ownIdentity } });

		expect(order).toEqual(["link-queued", "queue-entry-created"]);
	});

	it("publishes a link saved event when 'refreshed' has fresh content", async () => {
		const tracker = makeTracker();

		await initSaveArticleFromUrl(tracker.deps)({
			userId,
			url: exampleUrl,
			provenance,
			saveTrigger,
			savedAt: operationSavedAt, saveAttemptId,
			freshness: {
				action: "refreshed",
				identity: ownIdentity,
				article: {
					ok: true,
					article: {
						title: "t",
						siteName: "s",
						excerpt: "e",
						wordCount: 100,
						content: "<p>hi</p>",
					},
					coverage: [],
				},
			},
		});

		expect(tracker.calls.markSummaryPending).toBe(1);
		expect(tracker.calls.publishLinkSaved).toBe(1);
		expect(tracker.calls.markCrawlPending).toBe(0);
	});

	it("does not publish on 'refreshed' verdicts whose article has no content", async () => {
		const tracker = makeTracker();

		await initSaveArticleFromUrl(tracker.deps)({
			userId,
			url: exampleUrl,
			provenance,
			saveTrigger,
			savedAt: operationSavedAt, saveAttemptId,
			freshness: {
				action: "refreshed",
				identity: ownIdentity,
				article: {
					ok: true,
					article: {
						title: "t",
						siteName: "s",
						excerpt: "e",
						wordCount: 0,
						content: "",
					},
					coverage: [],
				},
			},
		});

		expect(tracker.calls.publishLinkSaved).toBe(0);
		expect(tracker.calls.markSummaryPending).toBe(0);
	});

	it("does not publish or re-prime on 'skip' or 'unchanged' verdicts", async () => {
		const tracker = makeTracker();

		await initSaveArticleFromUrl(tracker.deps)({
			userId,
			url: exampleUrl,
			provenance,
			saveTrigger,
			savedAt: operationSavedAt, saveAttemptId,
			freshness: { action: "skip", identity: ownIdentity },
		});

		expect(tracker.calls.publishLinkSaved).toBe(0);
		expect(tracker.calls.markCrawlPending).toBe(0);
	});

	it("announces the accepted save on a 'skip' verdict, where no link-saved fires", async () => {
		const tracker = makeTracker();

		await initSaveArticleFromUrl(tracker.deps)({
			userId,
			url: exampleUrl,
			provenance,
			saveTrigger,
			savedAt: operationSavedAt, saveAttemptId,
			freshness: { action: "skip", identity: ownIdentity },
		});

		expect(tracker.calls.publishLinkQueued).toBe(1);
	});

	it("announces the accepted save with the submitted URL, not the alias target", async () => {
		const tracker = makeTracker();
		const queued: string[] = [];
		const deps: SaveArticleFromUrlDependencies = {
			...tracker.deps,
			publishLinkQueued: async ({ url }) => {
				queued.push(url);
			},
		};

		await initSaveArticleFromUrl(deps)({ userId, url: exampleUrl, provenance, saveTrigger, savedAt: operationSavedAt, saveAttemptId, freshness: { action: "new", identity: canonicalIdentity } });

		expect(queued).toEqual([exampleUrl]);
	});

	it.each([
		{ label: "a 'new' verdict", freshness: { action: "new" as const, identity: ownIdentity } },
		{ label: "a 'skip' verdict", freshness: { action: "skip" as const, identity: ownIdentity } },
	])("reports the store's queue-entry verdict through $label", async ({ freshness }) => {
		const tracker = makeTracker();
		const deps: SaveArticleFromUrlDependencies = {
			...tracker.deps,
			saveArticle: async () => ({ saved: tracker.saved, createdUserArticle: false, wroteUserArticle: true, notFiledInto: [] }),
		};

		const result = await initSaveArticleFromUrl(deps)({ userId, url: exampleUrl, provenance, saveTrigger, savedAt: operationSavedAt, saveAttemptId, freshness });

		expect(result.createdUserArticle).toBe(false);
	});

	it.each([
		{ label: "a 'new' verdict", freshness: { action: "new" as const, identity: ownIdentity } },
		{ label: "a 'skip' verdict", freshness: { action: "skip" as const, identity: ownIdentity } },
	])("hands the operation's savedAt to the store verbatim on $label", async ({ freshness }) => {
		const tracker = makeTracker();
		const storeSavedAt: Date[] = [];
		const deps: SaveArticleFromUrlDependencies = {
			...tracker.deps,
			saveArticle: async (p) => {
				storeSavedAt.push(p.savedAt);
				return { saved: tracker.saved, createdUserArticle: true, wroteUserArticle: true, notFiledInto: [] };
			},
		};

		await initSaveArticleFromUrl(deps)({ userId, url: exampleUrl, provenance, saveTrigger, savedAt: operationSavedAt, saveAttemptId, freshness });

		expect(storeSavedAt).toEqual([operationSavedAt]);
	});

	it("keeps the read time when an automatic delivery finds a read article", async () => {
		const tracker = makeTracker(makeSaved({ status: "read", readAt: operationSavedAt }));
		const result = await initSaveArticleFromUrl(tracker.deps)({
			userId, url: exampleUrl, provenance: { kind: "email", senderEmail: "news@example.com" },
			saveTrigger: "automatic", savedAt: operationSavedAt, saveAttemptId,
			freshness: { action: "skip", identity: ownIdentity },
		});
		expect(tracker.calls.updateArticleStatusUnread).toBe(0);
		expect(result.saved.readAt).toEqual(operationSavedAt);
		expect(result.saved.status).toBe("read");
		expect(result.resurfacedFromRead).toBe(false);
	});

	it("flips a previously-read article back to unread after a re-save", async () => {
		const previouslyRead = makeSaved({ status: "read", readAt: new Date() });
		const tracker = makeTracker(previouslyRead);

		const result = await initSaveArticleFromUrl(tracker.deps)({
			userId,
			url: exampleUrl,
			provenance,
			saveTrigger,
			savedAt: operationSavedAt, saveAttemptId,
			freshness: { action: "new", identity: ownIdentity },
		});

		expect(tracker.calls.updateArticleStatusUnread).toBe(1);
		expect(result.saved.status).toBe("unread");
		expect(result.saved.readAt).toBeUndefined();
		expect(result.resurfacedFromRead).toBe(true);
	});

	it("returns the reader's later state when the saved snapshot changed before resurfacing", async () => {
		const previous = makeSaved({ status: "read", readAt: operationSavedAt, statusRevision: 2 });
		const later = { ...previous, readAt: new Date(operationSavedAt.getTime() + 1000), statusRevision: 4 };
		const tracker = makeTracker(previous);
		const updateArticleStatus = jest.fn().mockResolvedValue(later);
		const result = await initSaveArticleFromUrl({ ...tracker.deps, updateArticleStatus })({
			userId, url: exampleUrl, provenance, saveTrigger, savedAt: operationSavedAt, saveAttemptId,
			freshness: { action: "skip", identity: ownIdentity },
		});
		expect(updateArticleStatus).toHaveBeenCalledWith(previous.id, userId, "unread", {
			savedAt: previous.savedAt, readAt: previous.readAt, statusRevision: 2,
		});
		expect(result.saved).toEqual(later);
		expect(result.resurfacedFromRead).toBe(false);
	});

	it("leaves a deleted article out of the resurfaced count and forwards bulk request time independently of picks", async () => {
		const previous = makeSaved({ status: "read", readAt: operationSavedAt });
		const tracker = makeTracker(previous);
		const saveArticle = jest.fn(tracker.deps.saveArticle);
		const result = await initSaveArticleFromUrl({ ...tracker.deps, saveArticle, updateArticleStatus: async () => null })({
			userId, url: exampleUrl, provenance, saveTrigger, requestedAt: operationSavedAt.toISOString(), bulkSave: true,
			savedAt: operationSavedAt, saveAttemptId, freshness: { action: "skip", identity: ownIdentity },
		});
		expect(saveArticle.mock.calls[0]?.[0].requestedAt).toEqual(operationSavedAt);
		expect(saveArticle.mock.calls[0]?.[0].personalPick).toBeUndefined();
		expect(result.resurfacedFromRead).toBe(false);
	});

	it("reports no resurfacing when the re-saved row was still unread", async () => {
		const tracker = makeTracker();
		const deps: SaveArticleFromUrlDependencies = {
			...tracker.deps,
			saveArticle: async () => ({ saved: tracker.saved, createdUserArticle: false, wroteUserArticle: true, notFiledInto: [] }),
		};

		const result = await initSaveArticleFromUrl(deps)({
			userId,
			url: exampleUrl,
			provenance,
			saveTrigger,
			savedAt: operationSavedAt, saveAttemptId,
			freshness: { action: "skip", identity: ownIdentity },
		});

		expect(result.resurfacedFromRead).toBe(false);
	});

	it.each([
		{ label: "a 'new' verdict", freshness: { action: "new" as const, identity: ownIdentity } },
		{ label: "a 'skip' verdict", freshness: { action: "skip" as const, identity: ownIdentity } },
	])("leaves a newer save's read status alone when this save lost the position race, on $label", async ({ freshness }) => {
		const newerReadRow = makeSaved({ status: "read", readAt: new Date() });
		const tracker = makeTracker(newerReadRow);
		const deps: SaveArticleFromUrlDependencies = {
			...tracker.deps,
			saveArticle: async () => ({ saved: newerReadRow, createdUserArticle: false, wroteUserArticle: false, notFiledInto: [] }),
		};

		const result = await initSaveArticleFromUrl(deps)({
			userId,
			url: exampleUrl,
			provenance,
			saveTrigger,
			savedAt: operationSavedAt, saveAttemptId,
			freshness,
		});

		expect(tracker.calls.updateArticleStatusUnread).toBe(0);
		expect(result.saved.status).toBe("read");
		expect(result.resurfacedFromRead).toBe(false);
	});

	describe("an identity that carries a content source (an archive capture keyed on its original)", () => {
		const snapshot = "https://web.archive.org/web/20081203185222/https://example.com/post";
		const snapshotIdentity = { ...ownIdentity, contentSourceUrl: snapshot, sourceOriginalUrl: exampleUrl };

		it("pins the snapshot right after the row is written and before the crawl is primed", async () => {
			const tracker = makeTracker();
			const order: string[] = [];
			const deps: SaveArticleFromUrlDependencies = {
				...tracker.deps,
				saveArticle: async (p) => {
					order.push(`saveArticle:${p.url}`);
					return { saved: tracker.saved, createdUserArticle: true, wroteUserArticle: true, notFiledInto: [] };
				},
				pinContentSource: async ({ articleUrl, contentSourceUrl }) => {
					order.push(`pinContentSource:${articleUrl}→${contentSourceUrl}`);
				},
				markCrawlPending: async ({ url }) => {
					order.push(`markCrawlPending:${url}`);
					return { kind: "marked" };
				},
			};

			await initSaveArticleFromUrl(deps)({ userId, url: exampleUrl, provenance, saveTrigger, savedAt: operationSavedAt, saveAttemptId, freshness: { action: "new", identity: snapshotIdentity } });

			expect(order).toEqual([
				`saveArticle:${exampleUrl}`,
				`pinContentSource:${exampleUrl}→${snapshot}`,
				`markCrawlPending:${exampleUrl}`,
			]);
		});

		it.each([
			{ saveTrigger: "automatic" as const },
			{ saveTrigger: "manual" as const },
		])("runs the metered legs for a $saveTrigger save that carries a capture", async ({ saveTrigger: trigger }) => {
			const tracker = makeTracker();

			await initSaveArticleFromUrl(tracker.deps)({ userId, url: exampleUrl, provenance, saveTrigger: trigger, savedAt: operationSavedAt, saveAttemptId, freshness: { action: "new", identity: snapshotIdentity } });

			expect(tracker.crawlPendingMarks).toEqual([{ url: exampleUrl, measured: trigger === "manual", meteredLegs: "run" }]);
		});

		it("asks for the snapshot to be crawled as a content candidate after priming the live crawl", async () => {
			const tracker = makeTracker();
			const linkSaves: Array<{ url: string; captureUrl?: string }> = [];
			const deps: SaveArticleFromUrlDependencies = {
				...tracker.deps,
				publishLinkSaved: async ({ url, captureUrl }) => {
					linkSaves.push({ url, captureUrl });
				},
			};

			await initSaveArticleFromUrl(deps)({ userId, url: exampleUrl, provenance, saveTrigger, savedAt: operationSavedAt, saveAttemptId, freshness: { action: "new", identity: snapshotIdentity } });

			expect(linkSaves).toEqual([
				{ url: exampleUrl, captureUrl: snapshot },
			]);
		});

		it.each([
			{ label: "a 'skip' verdict", freshness: { action: "skip" as const, identity: ownIdentity } },
			{ label: "an 'unchanged' verdict", freshness: { action: "unchanged" as const, identity: ownIdentity } },
		])("records the snapshot and offers it to the content judge on $label, without re-priming the live crawl", async ({ freshness }) => {
			const tracker = makeTracker();
			const pinned: Array<{ articleUrl: string; contentSourceUrl: string }> = [];
			const linkSaves: Array<{ url: string; captureUrl?: string }> = [];
			const deps: SaveArticleFromUrlDependencies = {
				...tracker.deps,
				pinContentSource: async (params) => {
					pinned.push(params);
				},
				publishLinkSaved: async ({ url, captureUrl }) => {
					linkSaves.push({ url, captureUrl });
				},
			};

			await initSaveArticleFromUrl(deps)({ userId, url: exampleUrl, provenance, saveTrigger, savedAt: operationSavedAt, saveAttemptId, freshness: { ...freshness, identity: snapshotIdentity } });

			expect(pinned).toEqual([{ articleUrl: exampleUrl, contentSourceUrl: snapshot, sourceOriginalUrl: exampleUrl }]);
			expect(linkSaves).toEqual([{ url: exampleUrl, captureUrl: snapshot }]);
			expect(tracker.calls.markCrawlPending).toBe(0);
		});
	});

	it.each([
		{ label: "a new article", freshness: { action: "new" as const, identity: ownIdentity } },
		{ label: "an existing article", freshness: { action: "skip" as const, identity: ownIdentity } },
	])("offers a tracker body to the content judge for $label without pinning it as the article's source", async ({ freshness }) => {
		const trackerUrl = "https://javascriptweekly.com/link/100000/rss";
		const tracker = makeTracker();
		const linkSaves: Array<{ url: string; captureUrl?: string; sourceOriginalUrl?: string }> = [];
		const deps: SaveArticleFromUrlDependencies = {
			...tracker.deps,
			publishLinkSaved: async ({ url, captureUrl, sourceOriginalUrl }) => {
				linkSaves.push({ url, captureUrl, sourceOriginalUrl });
			},
		};

		await initSaveArticleFromUrl(deps)({ userId, url: exampleUrl, provenance, saveTrigger, savedAt: operationSavedAt, saveAttemptId, freshness: { ...freshness, identity: { ...ownIdentity, contentSourceUrl: trackerUrl, sourceOriginalUrl: exampleUrl } } });

		expect(tracker.calls.pinContentSource).toBe(0);
		expect(linkSaves).toEqual([{ url: exampleUrl, captureUrl: trackerUrl, sourceOriginalUrl: exampleUrl }]);
	});

	it.each([
		{ saveTrigger: "automatic" as const, meteredLegs: "deferred" as const },
		{ saveTrigger: "manual" as const, meteredLegs: "run" as const },
	])("marks the crawl pending with meteredLegs=$meteredLegs for a $saveTrigger save whose content source is a tracker, still handing the tracker to the crawl", async ({ saveTrigger: trigger, meteredLegs }) => {
		const trackerUrl = "https://substack.com/redirect/abc-123?j=xyz";
		const tracker = makeTracker();
		const linkSaves: Array<{ url: string; captureUrl?: string }> = [];
		const deps: SaveArticleFromUrlDependencies = {
			...tracker.deps,
			publishLinkSaved: async ({ url, captureUrl }) => {
				linkSaves.push({ url, captureUrl });
			},
		};

		await initSaveArticleFromUrl(deps)({ userId, url: exampleUrl, provenance, saveTrigger: trigger, savedAt: operationSavedAt, saveAttemptId, freshness: { action: "new", identity: { ...ownIdentity, contentSourceUrl: trackerUrl, sourceOriginalUrl: exampleUrl } } });

		expect(tracker.crawlPendingMarks).toEqual([{ url: exampleUrl, measured: trigger === "manual", meteredLegs }]);
		expect(linkSaves).toEqual([{ url: exampleUrl, captureUrl: trackerUrl }]);
	});

	it("pins nothing when the identity carries no content source", async () => {
		const tracker = makeTracker();

		await initSaveArticleFromUrl(tracker.deps)({ userId, url: exampleUrl, provenance, saveTrigger, savedAt: operationSavedAt, saveAttemptId, freshness: { action: "new", identity: ownIdentity } });

		expect(tracker.calls.pinContentSource).toBe(0);
	});

	it("reports the metered-legs mode and the crawl-pending mark of a 'new' save", async () => {
		const tracker = makeTracker();
		const deps: SaveArticleFromUrlDependencies = {
			...tracker.deps,
			markCrawlPending: async () => ({ kind: "refused", crawlStatus: "pending", carriedMarker: false }),
		};

		const result = await initSaveArticleFromUrl(deps)({ userId, url: exampleUrl, provenance, saveTrigger: "automatic", savedAt: operationSavedAt, saveAttemptId, freshness: { action: "new", identity: ownIdentity } });

		expect(result.meteredLegs).toBe("deferred");
		expect(result.crawlPending).toEqual({ kind: "refused", crawlStatus: "pending", carriedMarker: false });
	});

	it.each([
		{ branch: "a 'skip' verdict", url: exampleUrl, freshness: { action: "skip" as const, identity: ownIdentity } },
		{
			branch: "a re-crawl of the content source",
			url: exampleUrl,
			freshness: { action: "skip" as const, identity: { ...ownIdentity, contentSourceUrl: "https://substack.com/redirect/abc-123?j=xyz", sourceOriginalUrl: exampleUrl } },
		},
		{ branch: "a host that can never hold an article", url: gmailUrl, freshness: { action: "new" as const, identity: { status: "resolved" as const, url: gmailUrl, originalUrl: gmailUrl } } },
	])("reports the crawl-pending stamp as not attempted on $branch", async ({ url, freshness }) => {
		const tracker = makeTracker();

		const result = await initSaveArticleFromUrl(tracker.deps)({ userId, url, provenance, saveTrigger: "automatic", savedAt: operationSavedAt, saveAttemptId, freshness });

		expect(tracker.calls.markCrawlPending).toBe(0);
		expect(result.meteredLegs).toBe("deferred");
		expect(result.crawlPending).toEqual({ kind: "not-attempted" });
	});
});

describe("save before resolution", () => {
	const url = saveable("https://link.mail.beehiiv.com/ss/c/u001.private-token");
	const input = { userId, url, saveAttemptId, savedAt: operationSavedAt, provenance, saveTrigger,
		freshness: { action: "unresolved", identity: { status: "unresolved", cause: "missing-original-evidence" } } } as const;

	it("passes the charge to storage for both private and identified saves", async () => {
		const { deps } = makeTracker();
		const dailySaveCharge = { rule: { limit: 1, windowSeconds: 86_400 }, windowStartSeconds: 86_400, retryAfterSeconds: 100 };
		const saveArticle = jest.fn(deps.saveArticle);
		const save = initSaveArticleFromUrl({ ...deps, saveArticle });
		await save({ ...input, dailySaveCharge });
		await save({ ...input, url: exampleUrl, dailySaveCharge, freshness: { action: "skip", identity: ownIdentity } });
		expect(saveArticle).toHaveBeenNthCalledWith(1, expect.objectContaining({ url, dailySaveCharge }));
		expect(saveArticle).toHaveBeenNthCalledWith(2, expect.objectContaining({ url: exampleUrl, dailySaveCharge }));
	});

	it("waits for durable admission before dispatch and never reports an uncommitted save", async () => {
		const { deps, calls } = makeTracker();
		const publishSubmitLink = jest.fn();
		const save = initSaveArticleFromUrl({ ...deps, publishSubmitLink,
			saveArticle: async () => { throw new Error("write failed"); },
		});
		await expect(save(input)).rejects.toThrow("write failed");
		expect(publishSubmitLink).not.toHaveBeenCalled();
		expect(calls.publishLinkQueued).toBe(0);
	});

	it("stores a retryable submission in the same write and skips duplicate dispatch", async () => {
		const { deps, calls, saved } = makeTracker();
		const publishSubmitLink = jest.fn();
		const saveArticle = jest.fn(async () => ({ saved, createdUserArticle: true, wroteUserArticle: true, notFiledInto: [], dispatchStored: true as const }));
		const result = await initSaveArticleFromUrl({ ...deps, saveArticle, publishSubmitLink })({
			...input, provenance: { kind: "import" }, saveTrigger: "automatic", personalPickAt: operationSavedAt.toISOString(),
		});
		expect(saveArticle).toHaveBeenCalledWith(expect.objectContaining({
			bookmark: { submittedUrl: url, attemptId: saveAttemptId, status: "pending" }, bulkSave: true,
			submission: expect.objectContaining({ bookmarkCommitted: true, url, userId, saveAttemptId }),
		}));
		expect(result.saved).toBe(saved);
		expect(result.meteredLegs).toBe("deferred");
		expect(publishSubmitLink).not.toHaveBeenCalled();
		expect(calls.publishLinkQueued).toBe(1);
		expect(calls.publishLinkSaved).toBe(0);
	});

	it.each([new Error("bus unavailable"), "offline"])("retains the receipt when a post-save notification fails (%s)", async (error) => {
		const { deps, saved } = makeTracker();
		const logError = jest.fn();
		const failed = async () => { throw error; };
		const result = await initSaveArticleFromUrl({ ...deps, logError, publishSubmitLink: failed, publishLinkQueued: failed })({
			...input, requestedAt: operationSavedAt.toISOString(), personalPickAt: operationSavedAt.toISOString(),
			personalPickGesture: { requestedAt: operationSavedAt.toISOString(), attemptId: saveAttemptId },
		});
		expect(logError).toHaveBeenCalledTimes(2);
		expect(result.saved).toBe(saved);
		expect(result.crawlPending).toEqual({ kind: "not-attempted" });
	});

	it("dispatches a pending attachment while leaving the position unchanged", async () => {
		const { deps, saved } = makeTracker();
		const publishSubmitLink = jest.fn();
		await initSaveArticleFromUrl({ ...deps, publishSubmitLink, saveArticle: async () => ({
			saved, createdUserArticle: false, wroteUserArticle: false, notFiledInto: [], dispatchStored: false,
		}) })(input);
		expect(publishSubmitLink).toHaveBeenCalledTimes(1);
	});

	it("does not resubmit an older attempt when another save won", async () => {
		const { deps, saved } = makeTracker();
		const publishSubmitLink = jest.fn();
		await initSaveArticleFromUrl({ ...deps, publishSubmitLink, saveArticle: async () => ({ saved, createdUserArticle: false, wroteUserArticle: false, notFiledInto: [] }) })(input);
		expect(publishSubmitLink).not.toHaveBeenCalled();
	});
});

it("keeps a committed direct save if stale checks or notifications fail, while a worker can retry", async () => {
	const { deps, saved } = makeTracker();
	const logError = jest.fn();
	const failure = new Error("stale dispatch down");
	const afterSave = async () => { throw failure; };
	const input = { userId, url: exampleUrl, saveAttemptId, savedAt: operationSavedAt, provenance, saveTrigger,
		freshness: { action: "skip", identity: ownIdentity, afterSave } } as const;
	const notify = jest.fn().mockRejectedValue("failed");
	const result = await initSaveArticleFromUrl({ ...deps, logError, publishLinkQueued: notify, publishQueueEntryCreated: notify })(input);
	expect(result.saved).toBe(saved);
	expect(logError).toHaveBeenCalledTimes(3);
	await expect(initSaveArticleFromUrl(deps)(input)).rejects.toThrow(failure);
});
