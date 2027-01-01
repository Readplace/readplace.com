import assert from "node:assert/strict";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { initCanonicalAliasStore, initFindSavedArticleForLink } from "@packages/article-store";
import type { DynamoDBDocumentClient } from "@packages/storage-client";
import { z } from "zod";
import { Logger, noopLogger } from "@packages/logger";
import { markCrawlExhausted } from "@packages/domain/article-aggregate";
import {
	MinutesSchema,
	ReaderArticleHashId,
	ReaderArticleHashIdSchema,
	articleDestinationUrl,
	articleDisplayMetadata,
	validateSaveableUrl,
	ANONYMOUS_VIEWER,
} from "@packages/domain/article";
import { saveableUrlFixture } from "@packages/test-fixtures";
import type { SavedArticle } from "@packages/domain/article";
import { UserIdSchema } from "@packages/domain/user";
import { DEFAULT_READLIST_SLUG, ReadlistSlugSchema } from "@packages/domain/readlist";
import {
	EmailLinksFilteredEvent,
	FileArticleIntoReadlistCommand,
	QueueEntryCreatedEvent,
	TierContentExtractedEvent,
	EmailOutputSavedToAllEvent,
	LinkQueueFailedEvent,
	LinkQueuedEvent,
} from "@packages/infra-components";
import type { PublishEvent } from "@packages/infra-components/runtime";
import type { RefreshIdentifiedArticleIfStale, ResolvedSaveIdentity } from "@packages/provider-contracts/article-freshness";
import type { DecideReadlistFit } from "@packages/readlist-fit";
import {
	WRAPPER_RESOLVE_BUDGETS,
	initFileRequestedArticleIntoReadlist,
	initPrepareArticleIdentity,
	initResolveCanonicalIdentity,
	initResolveSaveIdentity,
	initResolveWrapperTarget,
	initSubmitFreshness,
	initVerifyWrapperSource,
	neverResolveWrapperTarget,
	type ResolveWrapperTarget,
} from "@packages/save-article";
import { ArticlePurgedAfterRequest, type IdentityRow } from "@packages/provider-contracts/article-store";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-store";
import { initRecordingPublishEvent } from "@packages/test-fixtures/providers/events";
import { buildSqsEvent } from "@packages/test-fixtures/sqs";
import { initInMemoryInboxEmailLink } from "@packages/test-fixtures/providers/inbox-email";
import type {
	CrawlAndFinalizeArticle,
	CrawlAndFinalizeResult,
	FinalizedArticle,
} from "@packages/finalize-article";
import type { EmitSimpleCrawlUnsupported } from "../../dep-bundles/events";
import type { SQSEvent, SQSRecordAttributes } from "aws-lambda";
import { buildLambdaContext } from "@packages/test-fixtures/lambda-context";
import { initSubmitLinkCommandHandler, type SubmitSourceIdentity } from "./submit-link-command-handler";
import { SUBMIT_LINK_MAX_RECEIVE_COUNT } from "./max-receive-count";
import { initFileArticleIntoReadlistCommandHandler } from "../file-article-into-readlist/file-article-into-readlist-command-handler";
import { initAdmitTriagedMessage } from "../filter-email-links/triaged-message-admission";
import { initFilingsLeftToFile } from "../filter-email-links/filings-left-to-file";
import { initFilterEmailLinksHandler } from "../filter-email-links/filter-email-links-handler";

const userId = UserIdSchema.parse("00000000000000000000000000000001");
const articleId = ReaderArticleHashIdSchema.parse("0123456789abcdef0123456789abcdef");
const exampleUrl = saveableUrlFixture("https://example.com/post");
const exampleDestination = articleDestinationUrl({ url: exampleUrl, displayUrl: undefined });

const stubAttributes: SQSRecordAttributes = {
	ApproximateReceiveCount: "1",
	SentTimestamp: "1620000000000",
	SenderId: "TESTID",
	ApproximateFirstReceiveTimestamp: "1620000000001",
};

function createSqsEvent(
	details: Array<{
		url: string;
		userId?: string;
		rawHtml?: string;
		bookmarkCommitted?: true;
		recovery?: true;
		pendingCapture?: { mediaType: string; captureTrigger: string };
		provenance?: unknown;
		saveTrigger?: string;
		requestedAt?: string;
		personalPickAt?: string;
		readlist?: string;
		emailOutput?: { receivedAtMessageId: string; outputKey: string };
	}>,
	requestedAt = "2026-06-02T00:00:00Z",
): SQSEvent {
	return {
		Records: details.map((detail, index) => ({
			messageId: `msg-${index + 1}`,
			receiptHandle: `receipt-${index + 1}`,
			body: JSON.stringify({
				time: requestedAt,
				detail:
					detail.userId === undefined
						? { saveAttemptId: `attempt-${index + 1}`, ...detail }
						: { saveAttemptId: `attempt-${index + 1}`, provenance: { kind: "web" }, saveTrigger: "manual", readlist: "default", ...detail },
			}),
			attributes: stubAttributes,
			messageAttributes: {},
			md5OfBody: "",
			eventSource: "aws:sqs",
			eventSourceARN: "arn:aws:sqs:ap-southeast-2:123456789:SubmitLinkCommand",
			awsRegion: "ap-southeast-2",
		})),
	};
}

function makeSaved(overrides: Partial<SavedArticle> = {}): SavedArticle {
	return {
		id: articleId,
		userId,
		url: exampleUrl,
		destinationUrl: exampleDestination,
		metadata: articleDisplayMetadata({ url: exampleUrl, destinationUrl: exampleDestination, title: "", siteName: "", excerpt: "", wordCount: 0, imageUrl: undefined, publishedOn: undefined, viewer: ANONYMOUS_VIEWER, ownerUserId: undefined }),
		servedBody: { kind: "legacy" },
		estimatedReadTime: MinutesSchema.parse(0),
		status: "unread",
		savedAt: new Date("2026-06-01T00:00:00.000Z"),
		...overrides,
	};
}

const stubFinalizedArticle: FinalizedArticle = {
	html: "<p>Article content</p>",
	metadata: {
		title: "Test",
		siteName: "example.com",
		excerpt: "test",
		wordCount: 10,
		estimatedReadTime: 1,
		imageUrl: undefined,
	},
};

const fetchedResult: CrawlAndFinalizeResult = {
	status: "fetched",
	article: stubFinalizedArticle,
	evaluationHtml: stubFinalizedArticle.html,
	bodyHash: "a".repeat(64),
};

const rejectingEmitSimpleCrawlUnsupported: EmitSimpleCrawlUnsupported = async () => {
	throw new Error("emitSimpleCrawlUnsupported invoked unexpectedly");
};

type HandlerDeps = Parameters<typeof initSubmitLinkCommandHandler>[0];

function refreshAs(
	action: "new" | "skip",
	identityOf = (url: string): ResolvedSaveIdentity => ({ status: "resolved", url, originalUrl: url }),
): RefreshIdentifiedArticleIfStale {
	return async ({ url }) => ({ action, identity: identityOf(url) });
}

const fixedNow = () => new Date("2026-06-01T12:00:00.000Z");
const allocatedSavedAt = new Date("2026-06-01T12:00:00.777Z");

function createHandler(overrides: Partial<HandlerDeps> & Partial<SubmitSourceIdentity> = {}) {
	const {
		refreshArticleIfStale = refreshAs("new"),
		resolveOriginalUrl = async (url: string) => url,
		verifyWrapperSource = async ({ articleUrl, sourceUrl }) => ({ originalUrl: articleUrl, sourceUrl }),
		...handlerOverrides
	}: Partial<HandlerDeps> & Partial<SubmitSourceIdentity> = overrides;
	return initSubmitLinkCommandHandler({
		resolveWrapperTarget: neverResolveWrapperTarget,
		sourceIdentityFor: () => ({ refreshArticleIfStale, resolveOriginalUrl, verifyWrapperSource }),
		validateSaveableUrl,
		saveArticleAsRequested: jest.fn().mockResolvedValue({ saved: makeSaved(), createdUserArticle: true, wroteUserArticle: true, notFiledInto: [] }),
		allocateSavedAt: jest.fn().mockResolvedValue(allocatedSavedAt),
		saveReadlistArticleAsRequested: jest.fn().mockResolvedValue({ outcome: "saved", saved: makeSaved(), createdUserArticle: true, wroteUserArticle: true }),
		updateArticleStatusAcrossReadlists: jest.fn().mockResolvedValue(true),
		assignSavedArticleToReadlist: jest.fn().mockResolvedValue(undefined),
		resolveSubmitterStanding: async () => "may-save",
		recordInboxArticleQueued: jest.fn().mockResolvedValue(undefined),
		updateArticleStatus: jest.fn().mockResolvedValue(makeSaved({ status: "unread" })),
		markCrawlPending: jest.fn().mockResolvedValue({ kind: "marked" }),
		markSummaryPending: jest.fn().mockResolvedValue(undefined),
		publishUpdateFetchTimestamp: jest.fn().mockResolvedValue(undefined),
		pinContentSource: jest.fn().mockResolvedValue(undefined),
		delay: async () => {},
		crawlAndFinalizeArticle: (async () => fetchedResult) as CrawlAndFinalizeArticle,
		emitSimpleCrawlUnsupported: rejectingEmitSimpleCrawlUnsupported,
		stagePdf: async () => { throw new Error("stagePdf invoked unexpectedly"); },
		putTierSource: jest.fn().mockResolvedValue(undefined),
		updateFetchTimestamp: jest.fn().mockResolvedValue(undefined),
		transitionAndPersist: jest.fn().mockResolvedValue(undefined),
		markCrawlStage: jest.fn().mockResolvedValue(undefined),
		adoptCanonicalIdentity: jest.fn().mockResolvedValue(undefined),
		isSiteRuleUrl: () => false,
		publishEvent: initRecordingPublishEvent().publishEvent,
		now: fixedNow,
		logger: noopLogger,
		logParseError: jest.fn(),
		logCrawlOutcome: jest.fn(),
		readTierSnapshot: jest.fn().mockResolvedValue({
			tier0Status: "not_attempted",
			tier1Status: "not_attempted",
			pickedTier: "none",
		}),
		...handlerOverrides,
	});
}

/** The detail types published, in order — every accepted save emits LinkQueued,
 * so a test that cares about the crawl chain names what it expects beside it. */
function publishedDetailTypes(published: ReadonlyArray<{ detailType: string }>): string[] {
	return published.map((entry) => entry.detailType);
}

async function run(handler: ReturnType<typeof createHandler>, event: SQSEvent) {
	const response = await handler(event, buildLambdaContext(), () => undefined);
	if (!response) throw new Error("handler returned no response");
	return response;
}

describe("initSubmitLinkCommandHandler", () => {
	it.each([["text/html", "BookmarkHtmlCaptureBound"], ["application/pdf", "BookmarkPdfCaptureBound"]])(
		"binds staged %s to the verified destination under the original attempt", async (mediaType, detailType) => {
			const url = "https://link.mail.beehiiv.com/ss/c/u001.private";
			const { publishEvent, published } = initRecordingPublishEvent();
			const saveArticleAsRequested = jest.fn().mockResolvedValue({ saved: makeSaved(), createdUserArticle: true, wroteUserArticle: false, notFiledInto: [] });
			const handler = createHandler({
				refreshArticleIfStale: refreshAs("skip", () => ({ status: "resolved", url: exampleUrl, originalUrl: exampleUrl })),
				saveArticleAsRequested, publishEvent,
			});
			const response = await run(handler, createSqsEvent([{ url, userId, bookmarkCommitted: true, pendingCapture: { mediaType, captureTrigger: "manual" } }]));
			expect(response.batchItemFailures).toEqual([]);
			expect(published).toContainEqual({ detailType, detail: expect.objectContaining({ url: exampleUrl, pendingUrl: url, sourceUrl: url, saveAttemptId: "attempt-1" }) });
			expect(saveArticleAsRequested).toHaveBeenCalledTimes(1);
			expect(saveArticleAsRequested).toHaveBeenCalledWith(expect.objectContaining({ resolvingBookmark: expect.objectContaining({ submittedUrl: url }) }));
		},
	);

	it("retains the original as exhausted when the destination was removed after the tracker save", async () => {
		const url = "https://link.mail.beehiiv.com/ss/c/u001.removed";
		const saveArticleAsRequested = jest.fn()
			.mockRejectedValueOnce(new ArticlePurgedAfterRequest(exampleUrl))
			.mockResolvedValueOnce({ saved: makeSaved(), createdUserArticle: false, wroteUserArticle: false, notFiledInto: [] });
		const handler = createHandler({ saveArticleAsRequested,
			refreshArticleIfStale: refreshAs("skip", () => ({ status: "resolved", url: exampleUrl, originalUrl: exampleUrl })),
		});
		const personalPickAt = "2026-12-01T00:00:00.000Z";
		const event = createSqsEvent([{ url, userId, bookmarkCommitted: true, personalPickAt }]);
		expect((await run(handler, event)).batchItemFailures).toEqual([]);
		expect(saveArticleAsRequested).toHaveBeenLastCalledWith(expect.objectContaining({
			personalPick: { requestedAt: personalPickAt, attemptId: "attempt-1" },
			url, bookmark: { status: "exhausted", submittedUrl: url, attemptId: "attempt-1" },
		}));
		saveArticleAsRequested.mockRejectedValueOnce(new ArticlePurgedAfterRequest(exampleUrl)).mockRejectedValueOnce(new Error("storage offline"));
		expect((await run(handler, event)).batchItemFailures).toHaveLength(1);
	});

	it("does not re-create a deleted bookmark when a committed command is delivered late", async () => {
		const store = initInMemoryArticleStore();
		const { publishEvent, published } = initRecordingPublishEvent();
		const handler = createHandler({ saveArticleAsRequested: store.saveArticleAsRequested, publishEvent });
		const response = await run(handler, createSqsEvent([{ url: exampleUrl, userId, bookmarkCommitted: true }]));
		expect(response.batchItemFailures).toEqual([]);
		expect(published).toEqual([]);
		expect((await store.findArticlesByUser({ userId })).articles).toHaveLength(0);
	});

	it("retains a legacy email submission even if stored identity unexpectedly becomes unresolved", async () => {
		const store = initInMemoryArticleStore();
		const { publishEvent, published } = initRecordingPublishEvent();
		const handler = createHandler({
			refreshArticleIfStale: async () => ({ action: "unresolved", identity: { status: "unresolved", cause: "missing-original-evidence" } }),
			saveArticleAsRequested: store.saveArticleAsRequested, publishEvent,
		});
		const emailOutput = { outputKey: "link", receivedAtMessageId: "message" };
		const event = createSqsEvent([{ url: exampleUrl, userId, emailOutput }]);
		event.Records[0].attributes = { ...stubAttributes, ApproximateReceiveCount: String(SUBMIT_LINK_MAX_RECEIVE_COUNT) };
		expect((await run(handler, event)).batchItemFailures).toEqual([]);
		expect((await store.findArticlesByUser({ userId })).articles[0].bookmark?.status).toBe("exhausted");
		expect(published).toContainEqual(expect.objectContaining({ detail: { userId, ...emailOutput } }));
	});

	it.each([true, false])("deduplicates newsletter Substack saves while keeping the audio link (tracker first: %s)", async (trackerFirst) => {
		const tracker = "https://substack.com/redirect/2/synthetic-redirect";
		const headline = "https://newsletter.pragmaticengineer.com/p/example?token=synthetic-subscriber";
		const audio = `${headline}&play_audio=true`;
		const store = initInMemoryArticleStore();
		const requests: string[] = [];
		const { refreshArticleIfStale } = initSubmitFreshness({
			resolveSaveIdentity: initResolveSaveIdentity({
				validateUrl: validateSaveableUrl,
				findIdentityRow: store.findIdentityRow,
				claimAlias: store.claimAlias,
				resolveWrapperTarget: async (url) => {
					requests.push(url);
					return { url: `${headline}&r=reader` };
				},
				now: fixedNow,
			}),
			findArticleByUrl: store.findArticleByUrl,
			findArticleCrawlStatus: async () => ({ status: "ready" }),
			requestStaleCheck: async () => {},
		});
		const submit = createHandler({ refreshArticleIfStale, saveArticleAsRequested: store.saveArticleAsRequested, allocateSavedAt: store.allocateSavedAt });
		const order = trackerFirst ? [tracker, audio, headline] : [headline, audio, tracker];
		for (const url of [...order, tracker]) {
			const event = createSqsEvent([{ url, userId, provenance: { kind: "email", senderEmail: "letter@example.com" }, saveTrigger: "automatic" }]);
			expect((await run(submit, event)).batchItemFailures).toEqual([]);
		}
		const urls = [tracker, headline, audio];
		expect((await store.findQueueRowKeys({ userId, urls })).map(({ url }) => url).sort())
			.toEqual([headline, audio].map((url) => ArticleResourceUniqueId.parse(url).value).sort());
		expect(requests).toEqual([tracker]);
	});

	it("saves an oversized newsletter tracker at its destination and reuses the bounded alias on a repeated submission", async () => {
		const tracker = `https://link.mail.beehiiv.com/ss/c/u001.${"a".repeat(2800)}`;
		const destination = "https://publisher.example/article";
		const rows = new Map<string, Record<string, unknown>>();
		const storageKeys: string[] = [];
		const commandSchema = z.object({ input: z.object({
			Key: z.object({ url: z.string() }),
			UpdateExpression: z.string().optional(),
			ExpressionAttributeValues: z.record(z.string(), z.string()).optional(),
		}) });
		// The SDK's overloaded send signature requires this isolated fake assertion;
		// every command is parsed and checked before its alias read or write runs.
		const client = { send: async (command: unknown) => {
			const { input } = commandSchema.parse(command);
			const key = input.Key.url;
			assert(Buffer.byteLength(key, "utf8") <= 2048, "an alias operation must fit DynamoDB's partition key limit");
			storageKeys.push(key);
			if (input.UpdateExpression === undefined) return { Item: rows.get(key) };
			assert(input.UpdateExpression.startsWith("SET "), "the alias fake accepts only SET writes");
			const values = input.ExpressionAttributeValues;
			assert(values, "an alias write must carry its values");
			const row = { ...rows.get(key) };
			for (const assignment of input.UpdateExpression.slice(4).split(", ")) {
				const [field, value] = assignment.split(" = ");
				assert(field !== undefined && value !== undefined && values[value] !== undefined, "every alias assignment must name a value");
				row[field] = values[value];
			}
			rows.set(key, row);
			return {};
		} } as unknown as DynamoDBDocumentClient;
		const aliases = initCanonicalAliasStore({ client, tableName: "articles" });
		const store = initInMemoryArticleStore();
		const redirectRequests: string[] = [];
		const articleOperations: string[] = [];
		const recordArticle = (url: string) => {
			expect(url).toBe(destination);
			articleOperations.push(url);
		};
		const { refreshArticleIfStale } = initSubmitFreshness({
			resolveSaveIdentity: initResolveSaveIdentity({
				validateUrl: validateSaveableUrl,
				findIdentityRow: aliases.findIdentityRow,
				claimAlias: aliases.claimAlias,
				resolveWrapperTarget: async (url) => {
					redirectRequests.push(url);
					return { url: destination, contentSourceUrl: tracker };
				},
				now: fixedNow,
			}),
			findArticleByUrl: async (url) => { recordArticle(url); return store.findArticleByUrl(url); },
			findArticleCrawlStatus: async (url) => { recordArticle(url); return { status: "ready" }; },
			requestStaleCheck: async ({ url }) => { recordArticle(url); },
		});
		const { publishEvent, published } = initRecordingPublishEvent();
		const handler = createHandler({
			refreshArticleIfStale,
			saveArticleAsRequested: async (params) => { if (!params.bookmark) recordArticle(params.url); return store.saveArticleAsRequested(params); },
			saveReadlistArticleAsRequested: async (params) => { recordArticle(params.url); return store.saveReadlistArticleAsRequested(params); },
			allocateSavedAt: store.allocateSavedAt,
			markCrawlPending: async ({ url }) => { recordArticle(url); return { kind: "marked" }; },
			markSummaryPending: async ({ url }) => { recordArticle(url); },
			publishUpdateFetchTimestamp: async ({ url }) => { recordArticle(url); },
			crawlAndFinalizeArticle: async (params) => { recordArticle(params.url); return fetchedResult; },
			publishEvent,
		});
		const submission = createSqsEvent([{ url: tracker, userId, provenance: { kind: "email", senderEmail: "letter@example.com" }, saveTrigger: "automatic" }]);

		expect((await run(handler, submission)).batchItemFailures).toEqual([]);
		expect((await run(handler, submission)).batchItemFailures).toEqual([]);

		expect(redirectRequests).toEqual([tracker]);
		expect(await aliases.findIdentityRow(tracker)).toMatchObject({ kind: "alias", targetUrl: destination });
		expect(new Set(storageKeys).size).toBe(2);
		expect(new Set(articleOperations)).toEqual(new Set([destination]));
		expect(await store.findQueueRowKeys({ userId, urls: [destination] })).toEqual([
			{ userId, url: ArticleResourceUniqueId.parse(destination).value },
		]);
		expect(published.filter(({ detailType }) => detailType === LinkQueuedEvent.detailType).map(({ detail }) => detail)).toEqual([
			{ userId, url: tracker },
		]);
	});

	it("converges duplicate Gmail saves on one canonical membership in All and each accepted custom list", async () => {
		const store = initInMemoryArticleStore();
		const accepted = ReadlistSlugSchema.parse("engineering");
		const rejected = ReadlistSlugSchema.parse("travel");
		const unavailable = ReadlistSlugSchema.parse("finance");
		const canonical = "https://example.com/canonical";
		for (const slug of [accepted, rejected, unavailable]) {
			await store.createReadlistDefinition({ userId, slug, label: slug, createdAt: fixedNow() });
			await store.setSmartReadlistRule({ userId, slug, purpose: slug, effectiveAt: fixedNow() });
		}
		const submit = createHandler({
			saveArticleAsRequested: store.saveArticleAsRequested,
			allocateSavedAt: store.allocateSavedAt,
			updateArticleStatus: store.updateArticleStatus,
			saveReadlistArticleAsRequested: store.saveReadlistArticleAsRequested,
			updateArticleStatusAcrossReadlists: store.updateArticleStatusAcrossReadlists,
			assignSavedArticleToReadlist: store.assignSavedArticleToReadlist,
			refreshArticleIfStale: refreshAs("skip", () => ({ status: "resolved", url: canonical, originalUrl: canonical })),
		});
		const initial = createSqsEvent([{ url: exampleUrl, userId, provenance: { kind: "email", senderEmail: "letter@example.com" }, saveTrigger: "automatic" }]);
		expect((await run(submit, initial)).batchItemFailures).toEqual([]);
		expect((await run(submit, initial)).batchItemFailures).toEqual([]);
		await store.claimAlias({ aliasUrl: exampleUrl, targetOriginalUrl: canonical, now: fixedNow() });
		const fileIntoReadlist = initFileArticleIntoReadlistCommandHandler({
			findSavedArticleForLink: initFindSavedArticleForLink({
				resolveCanonicalIdentity: initResolveCanonicalIdentity({ findIdentityRow: store.findIdentityRow }),
				findArticleById: store.findArticleById,
			}),
			listReadlistDefinitions: store.listReadlistDefinitions,
			findHeldLink: store.findHeldLink,
			now: fixedNow,
			fileRequestedArticleIntoReadlist: initFileRequestedArticleIntoReadlist({
				...store,
				resolveCanonicalIdentity: initResolveCanonicalIdentity({ findIdentityRow: store.findIdentityRow }),
			}),
			publishEvent: async () => {},
			logger: noopLogger,
		});
		const terminal: unknown[] = [];
		const publishEvent: PublishEvent = async (event, detail) => {
			if (event.detailType === FileArticleIntoReadlistCommand.detailType) {
				const result = await run(fileIntoReadlist, buildSqsEvent([{ messageId: "file", body: JSON.stringify({ detail, time: fixedNow().toISOString() }) }]));
				expect(result.batchItemFailures).toEqual([]);
			}
			if (event.detailType === EmailLinksFilteredEvent.detailType) terminal.push(detail);
		};
		const decideReadlistFit: DecideReadlistFit = async ({ purpose, candidates }) => {
			if (purpose.keep === unavailable) throw new Error("Custom filtering unavailable");
			return {
				decisions: candidates.map(({ id }) => ({
					id,
					verdict: purpose.keep === accepted ? "keep" : "drop",
					reason: "Judged against this readlist's purpose",
				})),
				engine: "deepseek-flash",
				model: "deepseek-chat",
				usage: { inputTokens: 10, outputTokens: 10, reasoningTokens: 0 },
			};
		};
		const discardLines: Logger.Typed<unknown> = {
			info: () => {},
			error: () => {},
			warn: () => {},
			debug: () => {},
		};
		const inboxEmailLinks = initInMemoryInboxEmailLink();
		await inboxEmailLinks.putLinksMeta({
			userId,
			receivedAtMessageId: "2026-10-04#gmail-issue",
			meta: {
				truncated: false,
				extractionFailed: false,
				selectedReadlists: [accepted, rejected, unavailable].map((readlist) => ({ readlist, label: readlist })),
			},
		});
		const filter = initFilterEmailLinksHandler({
			listReadlistDefinitions: store.listReadlistDefinitions,
			listReadlistFitOverrides: store.listReadlistFitOverrides,
			admitTriagedMessage: initAdmitTriagedMessage({
				listLinksByEmail: inboxEmailLinks.listLinksByEmail,
				findSubscriptionByUserId: async () => undefined,
				now: fixedNow,
			}),
			filingsLeftToFile: initFilingsLeftToFile({
				listReadlistFitOverrides: store.listReadlistFitOverrides,
				findSavedArticleForLink: initFindSavedArticleForLink({
					resolveCanonicalIdentity: initResolveCanonicalIdentity({ findIdentityRow: store.findIdentityRow }),
					findArticleById: store.findArticleById,
				}),
				findReadlistRemoval: store.findReadlistRemoval,
				logger: noopLogger,
			}),
			decideReadlistFit,
			publishEvent,
			logger: noopLogger,
			fitDecidedLog: discardLines,
			deepseekCallFailedLog: discardLines,
			now: fixedNow,
		});
		const deliveries = buildSqsEvent([accepted, rejected, unavailable].map((readlist) => ({
			messageId: readlist,
			body: JSON.stringify({ detail: {
				scope: "email", userId, receivedAtMessageId: "2026-10-04#gmail-issue", readlist,
				senderEmail: "letter@example.com", subject: "Weekly articles",
				delivery: { channel: "gmail", receivedAtMessageId: "2026-10-04#gmail-issue" },
				links: [{ ordinal: "0000", url: exampleUrl, anchorText: "Story" }],
			}, time: fixedNow().toISOString() }),
		})));
		for (let attempt = 0; attempt < 2; attempt++) {
			const response = await filter(deliveries, buildLambdaContext(), () => {});
			expect(response?.batchItemFailures).toEqual([{ itemIdentifier: unavailable }]);
		}

		expect((await store.listUserSavesForUrl({ userId, url: canonical })).map((save) => save.readlist ?? DEFAULT_READLIST_SLUG).sort()).toEqual([DEFAULT_READLIST_SLUG, accepted].sort());
		expect(terminal.map((fact) => EmailLinksFilteredEvent.detailSchema.parse(fact).readlist)).toEqual([accepted, rejected, accepted, rejected]);
		expect(await store.listUserSavesForUrl({ userId, url: exampleUrl })).toEqual([]);
	});

	it("stub-saves a new URL, crawls tier-1 in-process, and emits TierContentExtractedEvent", async () => {
		const saveArticle = jest.fn().mockResolvedValue({ saved: makeSaved(), createdUserArticle: true, wroteUserArticle: true, notFiledInto: [] });
		const markCrawlPending = jest.fn().mockResolvedValue(undefined);
		const { publishEvent, published } = initRecordingPublishEvent();
		const putTierSource = jest.fn().mockResolvedValue(undefined);
		const handler = createHandler({ saveArticleAsRequested: saveArticle, markCrawlPending, publishEvent, putTierSource });

		const response = await run(handler, createSqsEvent([{ url: exampleUrl, userId }]));

		expect(response.batchItemFailures).toEqual([]);
		expect(saveArticle).toHaveBeenCalledWith(
			expect.objectContaining({ userId, url: exampleUrl, savedAt: allocatedSavedAt }),
		);
		expect(markCrawlPending).toHaveBeenCalledWith({ url: exampleUrl, measured: true, meteredLegs: "run" });
		expect(putTierSource).toHaveBeenCalledWith(
			expect.objectContaining({ url: exampleUrl, tier: "tier-1" }),
		);
		expect(published).toContainEqual({ detailType: TierContentExtractedEvent.detailType, detail: expect.objectContaining({
			url: exampleUrl,
			userId,
			liveAttempt: { outcome: "body" },
			extractedAt: fixedNow().toISOString(),
		}) });
	});

	describe("a link whose identity carries an archive capture", () => {
		const capture = "https://web.archive.org/web/20081203185222/https://example.com/post";
		const captureIdentity = (url: string): ResolvedSaveIdentity => ({ status: "resolved", originalUrl: url, sourceOriginalUrl: url, url, contentSourceUrl: capture });
		const withCapture = { refreshArticleIfStale: refreshAs("new", captureIdentity) };

		it("crawls the live page and the capture in-process, offering both to the content judge", async () => {
			const crawls: Parameters<CrawlAndFinalizeArticle>[0][] = [];
			const { publishEvent, published } = initRecordingPublishEvent();
			const putTierSource = jest.fn().mockResolvedValue(undefined);
			const handler = createHandler({
				...withCapture,
				crawlAndFinalizeArticle: async (params) => {
					crawls.push(params);
					return fetchedResult;
				},
				publishEvent,
				putTierSource,
			});

			const response = await run(handler, createSqsEvent([{ url: exampleUrl, userId }]));

			expect(response.batchItemFailures).toEqual([]);
			const writeContext = { url: exampleUrl, attemptId: "attempt-1" };
			expect(crawls).toEqual(expect.arrayContaining([{ url: exampleUrl, retainResponseBody: true, writeContext }, { url: exampleUrl, fetchUrl: capture, retainResponseBody: true, writeContext }]));
			expect(putTierSource.mock.calls.map(([params]) => params.tier)).toEqual(expect.arrayContaining(["tier-1", "tier-2"]));
			expect(published).toContainEqual({ detailType: TierContentExtractedEvent.detailType, detail: expect.objectContaining({
				url: exampleUrl,
				userId,
				extractedAt: fixedNow().toISOString(),
			}) });
		});

		it("hands the capture to the deferred crawl without a tier event when the live fetch is deferred, so the content judge runs once", async () => {
			const { publishEvent, published } = initRecordingPublishEvent();
			const emitSimpleCrawlUnsupported = jest.fn().mockResolvedValue(undefined);
			const handler = createHandler({
				...withCapture,
				publishEvent,
				emitSimpleCrawlUnsupported,
				crawlAndFinalizeArticle: (async (params) => params.fetchUrl === capture ? fetchedResult : { status: "blocked", httpStatus: 403 }) as CrawlAndFinalizeArticle,
			});

			const response = await run(handler, createSqsEvent([{ url: exampleUrl, userId }]));

			expect(response.batchItemFailures).toEqual([]);
			expect(emitSimpleCrawlUnsupported.mock.calls).toEqual([[expect.objectContaining({
				url: exampleUrl,
				unsupportedReason: "blocked",
				candidates: [{ id: expect.any(String), tier: "tier-2" }],
			})]]);
			expect(publishedDetailTypes(published)).toEqual(["LinkQueued", "QueueEntryCreated"]);
		});

		it("runs both candidates even for an existing original when an archive is submitted", async () => {
			const { publishEvent, published } = initRecordingPublishEvent();
			const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
			const handler = createHandler({
				refreshArticleIfStale: refreshAs("skip", captureIdentity),
				crawlAndFinalizeArticle: async () => ({ status: "failed", decision: undefined, reason: "crawl-failed" }),
				publishEvent,
				transitionAndPersist,
			});

			const response = await run(handler, createSqsEvent([{ url: exampleUrl, userId }]));

			expect(response.batchItemFailures).toEqual([]);
			expect(transitionAndPersist).not.toHaveBeenCalled();
			expect(published).toContainEqual({ detailType: TierContentExtractedEvent.detailType, detail: expect.objectContaining({ candidates: [], liveAttempt: { outcome: "no-body", failureReason: { kind: "fetch-failed" } } }) });
		});

		it.each([
			{ path: "capture", deps: withCapture },
			{ path: "plain tier-1", deps: {} },
		])("terminalises a $path storage failure as exhausted-retries on the last receive, so the row is not left pending once the record dead-letters", async ({ deps }) => {
			const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
			const handler = createHandler({
				...deps,
				transitionAndPersist,
				putTierSource: jest.fn().mockRejectedValue(new Error("S3 PutObject failed")),
			});
			const lastReceive = createSqsEvent([{ url: exampleUrl, userId }]);
			lastReceive.Records[0].attributes = { ...stubAttributes, ApproximateReceiveCount: String(SUBMIT_LINK_MAX_RECEIVE_COUNT) };

			const response = await run(handler, lastReceive);

			expect(response.batchItemFailures).toEqual([]);
			expect(transitionAndPersist).toHaveBeenCalledWith(markCrawlExhausted, {
				url: exampleUrl,
				input: { reason: { kind: "exhausted-retries", receiveCount: SUBMIT_LINK_MAX_RECEIVE_COUNT }, receiveCount: SUBMIT_LINK_MAX_RECEIVE_COUNT, saveAttemptId: "attempt-1" },
			});
		});
	});

	it("asks to resurface earlier saves for a newsletter link the reader tapped Save on, keyed on the alias target", async () => {
		const { publishEvent, published } = initRecordingPublishEvent();
		const handler = createHandler({
			publishEvent,
			refreshArticleIfStale: refreshAs("new", () => ({ status: "resolved", originalUrl: "https://example.com/canonical", url: "https://example.com/canonical" })),
		});

		await run(handler, createSqsEvent([{ url: exampleUrl, userId, provenance: { kind: "email", senderEmail: "news@example.com" }, saveTrigger: "manual" }]));

		expect(published).toContainEqual({ detailType: QueueEntryCreatedEvent.detailType, detail: {
			url: "https://example.com/canonical",
			userId,
		} });
	});

	it("asks nothing for a newsletter link the system saved on the reader's behalf", async () => {
		const { publishEvent, published } = initRecordingPublishEvent();
		const handler = createHandler({
			publishEvent,
			refreshArticleIfStale: refreshAs("new"),
		});

		await run(handler, createSqsEvent([{ url: exampleUrl, userId, provenance: { kind: "email", senderEmail: "news@example.com" }, saveTrigger: "automatic" }]));

		expect(publishedDetailTypes(published)).not.toContain("QueueEntryCreated");
	});

	it("marks an imported link as one the reader chose, though the import asks for it as an automatic save", async () => {
		const store = initInMemoryArticleStore();
		const handler = createHandler({
			saveArticleAsRequested: store.saveArticleAsRequested,
			updateArticleStatus: store.updateArticleStatus,
		});

		const response = await run(handler, createSqsEvent([{ url: exampleUrl, userId, provenance: { kind: "import" }, saveTrigger: "automatic" }]));

		expect(response.batchItemFailures).toEqual([]);
		expect(store.readHandPickedAt({ userId, url: exampleUrl })).toEqual(allocatedSavedAt);
	});

	it("asks nothing for a newsletter link already sitting in the reader's queue", async () => {
		const { publishEvent, published } = initRecordingPublishEvent();
		const handler = createHandler({
			publishEvent,
			saveArticleAsRequested: jest.fn().mockResolvedValue({ saved: makeSaved(), createdUserArticle: false, wroteUserArticle: true, notFiledInto: [] }),
		});

		await run(handler, createSqsEvent([{ url: exampleUrl, userId }]));

		expect(publishedDetailTypes(published)).toEqual([
			"LinkQueued",
			"TierContentExtracted",
		]);
	});

	it("attaches an existing article without re-crawling: 'skip' freshness bumps the row and emits only the accepted-save fact", async () => {
		const saveArticle = jest.fn().mockResolvedValue({ saved: makeSaved(), createdUserArticle: true, wroteUserArticle: true, notFiledInto: [] });
		const { publishEvent, published } = initRecordingPublishEvent();
		const crawlAndFinalizeArticle = jest.fn();
		const handler = createHandler({
			saveArticleAsRequested: saveArticle,
			publishEvent,
			refreshArticleIfStale: refreshAs("skip"),
			crawlAndFinalizeArticle: crawlAndFinalizeArticle as unknown as CrawlAndFinalizeArticle,
		});

		const response = await run(handler, createSqsEvent([{ url: exampleUrl, userId }]));

		expect(response.batchItemFailures).toEqual([]);
		expect(saveArticle).toHaveBeenCalledWith(
			expect.objectContaining({ userId, url: exampleUrl }),
		);
		expect(crawlAndFinalizeArticle).not.toHaveBeenCalled();
		expect(publishedDetailTypes(published)).toEqual(["LinkQueued", "QueueEntryCreated"]);
	});

	it("resurfaces a previously-read article back to unread, exactly like the queue save button", async () => {
		const updateArticleStatus = jest.fn().mockResolvedValue(makeSaved({ status: "unread" }));
		const handler = createHandler({
			saveArticleAsRequested: jest
				.fn()
				.mockResolvedValue({ saved: makeSaved({ status: "read", readAt: new Date("2026-06-10T00:00:00.000Z") }), createdUserArticle: true, wroteUserArticle: true, notFiledInto: [] }),
			updateArticleStatus,
			refreshArticleIfStale: refreshAs("skip"),
		});

		const response = await run(handler, createSqsEvent([{ url: exampleUrl, userId }]));

		expect(response.batchItemFailures).toEqual([]);
		expect(updateArticleStatus).toHaveBeenCalledWith(articleId, userId, "unread", expect.objectContaining({ readAt: new Date("2026-06-10T00:00:00.000Z") }));
	});

	it("completes the queue write and resurface before the tier-1 crawl starts", async () => {
		const order: string[] = [];
		const handler = createHandler({
			saveArticleAsRequested: jest.fn().mockImplementation(async () => {
				order.push("saveArticle");
				return { saved: makeSaved({ status: "read", readAt: new Date() }), createdUserArticle: true, wroteUserArticle: true, notFiledInto: [] };
			}),
			updateArticleStatus: jest.fn().mockImplementation(async () => {
				order.push("resurface");
				return makeSaved({ status: "unread" });
			}),
			crawlAndFinalizeArticle: (async () => {
				order.push("crawl");
				return fetchedResult;
			}) as CrawlAndFinalizeArticle,
		});

		await run(handler, createSqsEvent([{ url: exampleUrl, userId }]));

		expect(order).toEqual(["saveArticle", "resurface", "crawl"]);
	});

	it("fails the record when the message carries rawHtml — the tier-0 submit path has no handler yet", async () => {
		const handler = createHandler();

		const response = await run(
			handler,
			createSqsEvent([{ url: exampleUrl, userId, rawHtml: "<html></html>" }]),
		);

		expect(response.batchItemFailures).toEqual([{ itemIdentifier: "msg-1" }]);
	});

	it("fails the record when the message is anonymous — the /view submit path has no handler yet", async () => {
		const handler = createHandler();

		const response = await run(handler, createSqsEvent([{ url: exampleUrl }]));

		expect(response.batchItemFailures).toEqual([{ itemIdentifier: "msg-1" }]);
	});

	it("fails a pre-provenance record still in flight at deploy, rather than reading it as an anonymous submission", async () => {
		const saveArticle = jest.fn();
		const handler = createHandler({ saveArticleAsRequested: saveArticle });
		const event = createSqsEvent([{ url: exampleUrl }]);
		event.Records[0].body = JSON.stringify({ detail: { url: exampleUrl, userId } });

		const response = await run(handler, event);

		expect(response.batchItemFailures).toEqual([{ itemIdentifier: "msg-1" }]);
		expect(saveArticle).not.toHaveBeenCalled();
	});

	it("fails a pre-trigger record still in flight at deploy, so its dead letter re-offers the Save button", async () => {
		const saveArticle = jest.fn();
		const handler = createHandler({ saveArticleAsRequested: saveArticle });
		const event = createSqsEvent([{ url: exampleUrl }]);
		event.Records[0].body = JSON.stringify({
			detail: { saveAttemptId: "attempt-1", url: exampleUrl, userId, provenance: { kind: "web" }, readlist: "default" },
		});

		const response = await run(handler, event);

		expect(response.batchItemFailures).toEqual([{ itemIdentifier: "msg-1" }]);
		expect(saveArticle).not.toHaveBeenCalled();
	});

	it("fails a pre-readlist record still in flight at deploy, so its dead letter re-offers the Save button", async () => {
		const saveArticle = jest.fn();
		const handler = createHandler({ saveArticleAsRequested: saveArticle });
		const event = createSqsEvent([{ url: exampleUrl }]);
		event.Records[0].body = JSON.stringify({
			detail: { saveAttemptId: "attempt-1", url: exampleUrl, userId, provenance: { kind: "web" }, saveTrigger: "manual" },
		});

		const response = await run(handler, event);

		expect(response.batchItemFailures).toEqual([{ itemIdentifier: "msg-1" }]);
		expect(saveArticle).not.toHaveBeenCalled();
	});

	it("fails a record whose readlist is not a readlist id", async () => {
		const saveArticle = jest.fn();
		const handler = createHandler({ saveArticleAsRequested: saveArticle });

		const response = await run(
			handler,
			createSqsEvent([{ url: exampleUrl, userId, readlist: "Not A Slug" }]),
		);

		expect(response.batchItemFailures).toEqual([{ itemIdentifier: "msg-1" }]);
		expect(saveArticle).not.toHaveBeenCalled();
	});

	it("files the accepted save into the readlist the command names, after accepting it at All", async () => {
		const saved = makeSaved();
		const calls: string[] = [];
		const publishEvent = jest.fn(async (event: { detailType: string }) => {
			calls.push(event.detailType);
		});
		const saveReadlistArticleAsRequested = jest.fn(async () => {
			calls.push("filed");
			return { outcome: "saved" as const, saved, createdUserArticle: true, wroteUserArticle: true };
		});
		const handler = createHandler({
			publishEvent,
			saveReadlistArticleAsRequested,
			saveArticleAsRequested: jest.fn().mockResolvedValue({ saved, createdUserArticle: true, wroteUserArticle: true, notFiledInto: [] }),
		});

		const response = await run(
			handler,
			createSqsEvent([
				{
					url: exampleUrl,
					userId,
					provenance: { kind: "email", senderEmail: "news@example.com" },
					saveTrigger: "automatic",
					readlist: "a1b2c3d4",
				},
			]),
		);

		expect(response.batchItemFailures).toEqual([]);
		expect(saveReadlistArticleAsRequested).toHaveBeenCalledWith(
			expect.objectContaining({
				userId,
				readlist: "a1b2c3d4",
				url: saved.url,
				provenance: { kind: "email", senderEmail: "news@example.com" },
				requestedAt: new Date("2026-06-02T00:00:00Z"),
			}),
		);
		expect(calls.slice(0, calls.indexOf("filed") + 1)).toEqual([
			"LinkQueued",
			"filed",
		]);
	});

	it("confirms an email output in All after the save lands there and before filing or crawling", async () => {
		const calls: string[] = [];
		const publishEvent = jest.fn(async (event: { detailType: string }) => {
			calls.push(event.detailType);
		});
		const handler = createHandler({
			publishEvent,
			saveReadlistArticleAsRequested: jest.fn(async () => {
				calls.push("filed");
				throw new Error("custom readlist write failed");
			}),
		});
		const emailOutput = { receivedAtMessageId: "2026-10-27T00:00:00.000Z#<m@x>", outputKey: "link#0000" };

		const response = await run(
			handler,
			createSqsEvent([{ url: exampleUrl, userId, provenance: { kind: "email", senderEmail: "news@example.com" }, saveTrigger: "automatic", readlist: "a1b2c3d4", emailOutput }]),
		);

		expect(response.batchItemFailures).toEqual([{ itemIdentifier: "msg-1" }]);
		expect(calls).toEqual(["LinkQueued", "EmailOutputSavedToAll", "filed"]);
		expect(publishEvent).toHaveBeenCalledWith(EmailOutputSavedToAllEvent, { userId, ...emailOutput });
	});

	it("confirms an email output again when the same link is saved twice", async () => {
		const { publishEvent, published } = initRecordingPublishEvent();
		const handler = createHandler({ publishEvent });
		const emailOutput = { receivedAtMessageId: "2026-10-27T00:00:00.000Z#<m@x>", outputKey: "link#0000" };

		await run(handler, createSqsEvent([{ url: exampleUrl, userId, emailOutput }, { url: exampleUrl, userId, emailOutput }]));

		expect(publishedDetailTypes(published).filter((type) => type === "EmailOutputSavedToAll")).toHaveLength(2);
	});

	it("files nothing beyond All when the command names All", async () => {
		const saveReadlistArticleAsRequested = jest.fn();
		const handler = createHandler({ saveReadlistArticleAsRequested });

		const response = await run(handler, createSqsEvent([{ url: exampleUrl, userId }]));

		expect(response.batchItemFailures).toEqual([]);
		expect(saveReadlistArticleAsRequested).not.toHaveBeenCalled();
	});

	it("fails the record when filing into the readlist fails, so the retry files it", async () => {
		const handler = createHandler({
			saveReadlistArticleAsRequested: jest.fn().mockRejectedValue(new Error("dynamo unavailable")),
		});

		const response = await run(
			handler,
			createSqsEvent([{ url: exampleUrl, userId, readlist: "a1b2c3d4" }]),
		);

		expect(response.batchItemFailures).toEqual([{ itemIdentifier: "msg-1" }]);
	});

	it("keeps a private, reopenable card before the first fetch, after exhaustion and after late resolution", async () => {
		const url = "https://link.mail.beehiiv.com/ss/c/u001.synthetic";
		const store = initInMemoryArticleStore();
		const { publishEvent, published } = initRecordingPublishEvent();
		const handler = createHandler({
			refreshArticleIfStale: async () => {
				const { articles } = await store.findArticlesByUser({ userId });
				expect(articles).toHaveLength(1);
				expect(articles[0].bookmark?.status).toBe("pending");
				return { action: "unresolved", identity: { status: "unresolved", cause: "missing-original-evidence" } };
			},
			saveArticleAsRequested: store.saveArticleAsRequested,
			publishEvent,
		});
		const receive = createSqsEvent([{ url, userId }]);
		expect((await run(handler, receive)).batchItemFailures).toEqual([{ itemIdentifier: "msg-1" }]);
		const [card] = (await store.findArticlesByUser({ userId })).articles;
		expect(card.destinationUrl).toBe(url);
		expect(await store.findArticleByUrl(url)).toBeNull();
		expect(await store.findArticleUrlById(card.id)).toBeNull();
		expect(await store.findArticleById(card.id, UserIdSchema.parse("00000000000000000000000000000002"))).toBeNull();
		receive.Records[0].attributes = { ...stubAttributes, ApproximateReceiveCount: String(SUBMIT_LINK_MAX_RECEIVE_COUNT) };
		expect((await run(handler, receive)).batchItemFailures).toEqual([]);
		expect(await store.findArticleById(card.id, userId)).toMatchObject({ destinationUrl: url, bookmark: { status: "exhausted" } });
		expect(published).toEqual([{ detailType: LinkQueuedEvent.detailType, detail: { url, userId } }]);
		const retry = createHandler({
			refreshArticleIfStale: refreshAs("skip", () => ({ status: "resolved", url: exampleUrl, originalUrl: exampleUrl })),
			saveArticleAsRequested: store.saveArticleAsRequested,
		});
		expect((await run(retry, receive)).batchItemFailures).toEqual([]);
		expect((await store.findArticlesByUser({ userId })).articles).toHaveLength(1);
		expect(await store.findArticleById(card.id, userId)).toMatchObject({ url: exampleUrl, savedAt: card.savedAt });
	});

	it("spends one resolver lookup on a recovery of an exhausted card, keeps the card when it fails and reconciles it when it resolves", async () => {
		const url = "https://link.mail.beehiiv.com/ss/c/u001.recovered";
		const store = initInMemoryArticleStore();
		const unresolved = jest.fn(async () => ({ action: "unresolved" as const, identity: { status: "unresolved" as const, cause: "resolver-unavailable" as const } }));
		const exhaust = createSqsEvent([{ url, userId }]);
		exhaust.Records[0].attributes = { ...stubAttributes, ApproximateReceiveCount: String(SUBMIT_LINK_MAX_RECEIVE_COUNT) };
		await run(createHandler({ refreshArticleIfStale: unresolved, saveArticleAsRequested: store.saveArticleAsRequested }), exhaust);
		const [card] = (await store.findArticlesByUser({ userId })).articles;
		expect(card.bookmark?.status).toBe("exhausted");

		const { publishEvent, published } = initRecordingPublishEvent();
		const recovery = createSqsEvent([{ url, userId, bookmarkCommitted: true, recovery: true, saveTrigger: "automatic", requestedAt: card.savedAt.toISOString() }]);
		unresolved.mockClear();
		const failed = createHandler({ refreshArticleIfStale: unresolved, saveArticleAsRequested: store.saveArticleAsRequested, publishEvent });
		expect((await run(failed, recovery)).batchItemFailures).toEqual([]);
		expect(unresolved).toHaveBeenCalledTimes(1);
		expect(await store.findArticleById(card.id, userId)).toMatchObject({ destinationUrl: url, bookmark: { status: "exhausted" } });
		expect(published).toEqual([]);

		const resolved = createHandler({
			refreshArticleIfStale: refreshAs("skip", () => ({ status: "resolved", url: exampleUrl, originalUrl: exampleUrl })),
			saveArticleAsRequested: store.saveArticleAsRequested,
			publishEvent,
		});
		expect((await run(resolved, recovery)).batchItemFailures).toEqual([]);
		expect((await store.findArticlesByUser({ userId })).articles).toHaveLength(1);
		expect(await store.findArticleById(card.id, userId)).toMatchObject({ url: exampleUrl, savedAt: card.savedAt });
		expect(published.map(({ detailType }) => detailType)).not.toContain(LinkQueuedEvent.detailType);
	});

	it("logs a retry for an unresolved wrapper original at info, and its final receive at warn, never at error", async () => {
		const lines: { level: string; message: unknown }[] = [];
		const record = (level: string) => (...args: unknown[]) => {
			lines.push({ level, message: args[0] });
		};
		const logger: Logger = { ...noopLogger, info: record("info"), warn: record("warn"), error: record("error") };
		const handler = createHandler({
			refreshArticleIfStale: async () => ({ action: "unresolved", identity: { status: "unresolved", cause: "missing-original-evidence" } }),
			logger,
		});
		const receives = Array.from({ length: SUBMIT_LINK_MAX_RECEIVE_COUNT }, (_, index) => {
			const event = createSqsEvent([{ url: "https://archive.ph/abc", userId }]);
			event.Records[0].attributes = { ...stubAttributes, ApproximateReceiveCount: String(index + 1) };
			return event;
		});

		for (const event of receives) await run(handler, event);

		expect(lines.filter(({ message }) => String(message).includes("wrapper original unresolved"))).toEqual([
			...Array.from({ length: SUBMIT_LINK_MAX_RECEIVE_COUNT - 1 }, () => ({
				level: "info",
				message: "[SubmitLinkCommand] wrapper original unresolved — retrying",
			})),
			{ level: "warn", message: "[SubmitLinkCommand] wrapper original unresolved on the final receive — bookmark retained" },
		]);
		expect(lines.filter(({ level }) => level === "error")).toEqual([]);
	});

	it("fails the record for an unsaveable URL instead of stub-saving garbage", async () => {
		const saveArticle = jest.fn();
		const handler = createHandler({ saveArticleAsRequested: saveArticle });

		const response = await run(
			handler,
			createSqsEvent([{ url: "ftp://example.com/file", userId }]),
		);

		expect(response.batchItemFailures).toEqual([{ itemIdentifier: "msg-1" }]);
		expect(saveArticle).not.toHaveBeenCalled();
	});

	it("acks a tier-1-deferred crawl without emitting TierContentExtractedEvent — the comprehensive Lambda owns the next event", async () => {
		const { publishEvent, published } = initRecordingPublishEvent();
		const emitSimpleCrawlUnsupported = jest.fn().mockResolvedValue(undefined);
		const handler = createHandler({
			publishEvent,
			emitSimpleCrawlUnsupported,
			crawlAndFinalizeArticle: (async () => ({
				status: "unsupported",
				reason: "content-type application/pdf",
			})) as CrawlAndFinalizeArticle,
		});

		const response = await run(handler, createSqsEvent([{ url: exampleUrl, userId }]));

		expect(response.batchItemFailures).toEqual([]);
		expect(emitSimpleCrawlUnsupported).toHaveBeenCalledWith(expect.objectContaining({
			url: exampleUrl,
			userId,
			trigger: "save",
		}));
		expect(publishedDetailTypes(published)).toEqual(["LinkQueued", "QueueEntryCreated"]);
	});

	it("acks a tier-1-terminal crawl (origin no longer serves the page) without emitting a tier event", async () => {
		const { publishEvent, published } = initRecordingPublishEvent();
		const handler = createHandler({
			publishEvent,
			crawlAndFinalizeArticle: (async () => ({
				status: "not-found",
				httpStatus: 410,
			})) as CrawlAndFinalizeArticle,
		});

		const response = await run(handler, createSqsEvent([{ url: exampleUrl, userId }]));

		expect(response.batchItemFailures).toEqual([]);
		expect(publishedDetailTypes(published)).toEqual(["LinkQueued", "QueueEntryCreated"]);
	});

	it("defers an edge-blocked import (HTTP 403) to the render ladder and reports no batch failure", async () => {
		const emitSimpleCrawlUnsupported = jest.fn().mockResolvedValue(undefined);
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const { publishEvent, published } = initRecordingPublishEvent();
		const handler = createHandler({ emitSimpleCrawlUnsupported,
			transitionAndPersist,
			publishEvent,
			crawlAndFinalizeArticle: (async () => ({
				status: "blocked",
				httpStatus: 403,
			})) as CrawlAndFinalizeArticle,
		});

		const response = await run(handler, createSqsEvent([{ url: exampleUrl, userId }]));

		expect(response.batchItemFailures).toEqual([]);
		expect(emitSimpleCrawlUnsupported).toHaveBeenCalledWith(expect.objectContaining({ unsupportedReason: "blocked" }));
		expect(transitionAndPersist).not.toHaveBeenCalled();
		expect(publishedDetailTypes(published)).toEqual(["LinkQueued", "QueueEntryCreated"]);
	});

	it("terminalises the row as fetch-failed and acks the record when the tier-1 crawl throws a transport failure — a first receive is not an exhausted retry budget", async () => {
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const handler = createHandler({
			transitionAndPersist,
			crawlAndFinalizeArticle: (async () => ({
				status: "failed", decision: undefined,
				reason: "crawl-failed",
			})) as CrawlAndFinalizeArticle,
		});

		const response = await run(handler, createSqsEvent([{ url: exampleUrl, userId }]));

		expect(response.batchItemFailures).toEqual([]);
		expect(transitionAndPersist).toHaveBeenCalledWith(markCrawlExhausted, {
			url: exampleUrl,
			input: { reason: { kind: "fetch-failed" }, receiveCount: 1, saveAttemptId: "attempt-1" },
		});
	});

	it("preserves the parse-error detail the worker already wrote instead of clobbering it with a retry label", async () => {
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const handler = createHandler({
			transitionAndPersist,
			crawlAndFinalizeArticle: (async () => ({
				status: "failed", decision: undefined,
				reason: "Readability returned null",
			})) as CrawlAndFinalizeArticle,
		});

		const response = await run(handler, createSqsEvent([{ url: exampleUrl, userId }]));

		expect(response.batchItemFailures).toEqual([]);
		expect(transitionAndPersist).toHaveBeenLastCalledWith(markCrawlExhausted, {
			url: exampleUrl,
			input: {
				reason: { kind: "parse-error", detail: "Readability returned null" },
				receiveCount: 1,
				saveAttemptId: "attempt-1",
			},
		});
	});

	it("retries storage failure without relabeling it as a crawl failure", async () => {
		const transitionAndPersist = jest.fn().mockResolvedValue(undefined);
		const handler = createHandler({
			transitionAndPersist,
			putTierSource: jest.fn().mockRejectedValue(new Error("S3 PutObject failed")),
		});

		const response = await run(handler, createSqsEvent([{ url: exampleUrl, userId }]));

		expect(response.batchItemFailures).toEqual([{ itemIdentifier: "msg-1" }]);
		expect(transitionAndPersist).not.toHaveBeenCalled();
	});

	it("fails the record when the in-process terminalisation itself fails, so the row is not silently left pending", async () => {
		const handler = createHandler({
			transitionAndPersist: jest.fn().mockRejectedValue(new Error("DDB throttled")),
			crawlAndFinalizeArticle: (async () => ({
				status: "failed", decision: undefined,
				reason: "crawl-failed",
			})) as CrawlAndFinalizeArticle,
		});

		const response = await run(handler, createSqsEvent([{ url: exampleUrl, userId }]));

		expect(response.batchItemFailures).toEqual([{ itemIdentifier: "msg-1" }]);
	});

	it("processes the rest of the batch when one record fails", async () => {
		const handler = createHandler();

		const response = await run(
			handler,
			createSqsEvent([
				{ url: "not a url", userId },
				{ url: exampleUrl, userId },
			]),
		);

		expect(response.batchItemFailures).toEqual([{ itemIdentifier: "msg-1" }]);
	});

	it("fails the record when the body is not JSON", async () => {
		const handler = createHandler();
		const event = createSqsEvent([{ url: exampleUrl, userId }]);
		event.Records[0].body = "not json";

		const response = await run(handler, event);

		expect(response.batchItemFailures).toEqual([{ itemIdentifier: "msg-1" }]);
	});

	it("announces the accepted save with the submitted url, so a reader's saved-link view can match it", async () => {
		const { publishEvent, published } = initRecordingPublishEvent();
		const handler = createHandler({ publishEvent });

		await run(handler, createSqsEvent([{ url: exampleUrl, userId }]));

		const queued = published.find((entry) => entry.detailType === LinkQueuedEvent.detailType);
		expect(queued?.detail).toEqual({ url: exampleUrl, userId });
	});

	it("stamps the reader's first inbox article once for an email-provenance save", async () => {
		const recordInboxArticleQueued = jest.fn().mockResolvedValue(undefined);
		const handler = createHandler({ recordInboxArticleQueued });

		const response = await run(
			handler,
			createSqsEvent([
				{ url: exampleUrl, userId, provenance: { kind: "email", senderEmail: "letters@example.com" }, saveTrigger: "automatic" },
			]),
		);

		expect(response.batchItemFailures).toEqual([]);
		expect(recordInboxArticleQueued).toHaveBeenCalledTimes(1);
		expect(recordInboxArticleQueued).toHaveBeenCalledWith({ userId });
	});

	it.each([
		{ kind: "web" },
		{ kind: "client", clientName: "chrome" },
		{ kind: "import" },
		{ kind: "mcp", registeredName: "claude" },
	])("leaves the inbox stamp untouched for a $kind save", async (provenance) => {
		const recordInboxArticleQueued = jest.fn().mockResolvedValue(undefined);
		const handler = createHandler({ recordInboxArticleQueued });

		await run(handler, createSqsEvent([{ url: exampleUrl, userId, provenance }]));

		expect(recordInboxArticleQueued).not.toHaveBeenCalled();
	});

	it("stamps after the queue write and before the tier-1 crawl", async () => {
		const order: string[] = [];
		const handler = createHandler({
			saveArticleAsRequested: jest.fn().mockImplementation(async () => {
				order.push("saveArticle");
				return { saved: makeSaved(), createdUserArticle: true, wroteUserArticle: true, notFiledInto: [] };
			}),
			recordInboxArticleQueued: jest.fn().mockImplementation(async () => {
				order.push("stamp");
			}),
			crawlAndFinalizeArticle: (async () => {
				order.push("crawl");
				return fetchedResult;
			}) as CrawlAndFinalizeArticle,
		});

		await run(
			handler,
			createSqsEvent([
				{ url: exampleUrl, userId, provenance: { kind: "email", senderEmail: "letters@example.com" }, saveTrigger: "automatic" },
			]),
		);

		expect(order).toEqual(["saveArticle", "stamp", "crawl"]);
	});

	it("logs a warning, keeps the accepted save and still crawls when the inbox stamp throws", async () => {
		const crawlAndFinalizeArticle = jest.fn().mockResolvedValue(fetchedResult);
		const warnings: unknown[] = [];
		const handler = createHandler({
			recordInboxArticleQueued: jest.fn().mockRejectedValue(new Error("DDB throttled")),
			crawlAndFinalizeArticle: crawlAndFinalizeArticle as unknown as CrawlAndFinalizeArticle,
			logger: Logger.from({
				...noopLogger,
				warn: (message, context) => {
					warnings.push([message, context]);
				},
			}),
		});

		const response = await run(
			handler,
			createSqsEvent([
				{ url: exampleUrl, userId, provenance: { kind: "email", senderEmail: "letters@example.com" }, saveTrigger: "automatic" },
			]),
		);

		expect(response.batchItemFailures).toEqual([]);
		expect(crawlAndFinalizeArticle).toHaveBeenCalled();
		expect(warnings).toEqual([
			[
				"[SubmitLinkCommand] inbox onboarding stamp failed — continuing",
				{ url: exampleUrl, error: "Error: DDB throttled" },
			],
		]);
	});
});

describe("initSubmitLinkCommandHandler — a twitter.com link from an email", () => {
	const TWEET_ON_TWITTER = "https://twitter.com/jack/status/20";
	const TWEET_ON_X = "https://x.com/jack/status/20";

	it("checks freshness, saves, crawls and announces the x.com article", async () => {
		const refreshArticleIfStale = jest.fn(refreshAs("new"));
		const saveArticle = jest.fn().mockResolvedValue({ saved: makeSaved(), createdUserArticle: true, wroteUserArticle: true, notFiledInto: [] });
		const crawled: string[] = [];
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async (params) => {
			crawled.push(params.url);
			return fetchedResult;
		};
		const { publishEvent, published } = initRecordingPublishEvent();
		const handler = createHandler({ refreshArticleIfStale, saveArticleAsRequested: saveArticle, crawlAndFinalizeArticle, publishEvent });

		const response = await run(handler, createSqsEvent([{ url: TWEET_ON_TWITTER, userId, provenance: { kind: "email", senderEmail: "news@example.com" }, saveTrigger: "automatic" }]));

		expect(response.batchItemFailures).toEqual([]);
		expect(refreshArticleIfStale).toHaveBeenCalledWith({ url: TWEET_ON_X, requester: { account: userId } });
		expect(saveArticle).toHaveBeenCalledWith(expect.objectContaining({ url: TWEET_ON_X }));
		expect(crawled).toEqual([TWEET_ON_X]);
		expect(published).toEqual([
			{ detailType: LinkQueuedEvent.detailType, detail: expect.objectContaining({ url: TWEET_ON_X }) },
			{ detailType: TierContentExtractedEvent.detailType, detail: expect.objectContaining({ url: TWEET_ON_X }) },
		]);
	});

	it("leaves a twitter.com subdomain link as it was emailed", async () => {
		const saveArticle = jest.fn().mockResolvedValue({ saved: makeSaved(), createdUserArticle: true, wroteUserArticle: true, notFiledInto: [] });
		const handler = createHandler({ saveArticleAsRequested: saveArticle });

		await run(handler, createSqsEvent([{ url: "https://mobile.twitter.com/jack/status/20", userId }]));

		expect(saveArticle).toHaveBeenCalledWith(expect.objectContaining({ url: "https://mobile.twitter.com/jack/status/20" }));
	});
});

describe("initSubmitLinkCommandHandler — an Amazon title link from an email", () => {
	const TITLE = "https://www.amazon.com.au/Fundamentals-Software-Architecture-Neal-Ford/dp/1492043451";
	const BARE = "https://www.amazon.com.au/dp/1492043451";

	it("checks freshness, saves, crawls and announces the bare product article", async () => {
		const refreshArticleIfStale = jest.fn(refreshAs("new"));
		const saveArticle = jest.fn().mockResolvedValue({ saved: makeSaved(), createdUserArticle: true, wroteUserArticle: true, notFiledInto: [] });
		const crawled: string[] = [];
		const crawlAndFinalizeArticle: CrawlAndFinalizeArticle = async (params) => {
			crawled.push(params.url);
			return fetchedResult;
		};
		const { publishEvent, published } = initRecordingPublishEvent();
		const handler = createHandler({ refreshArticleIfStale, saveArticleAsRequested: saveArticle, crawlAndFinalizeArticle, publishEvent });

		const response = await run(handler, createSqsEvent([{ url: TITLE, userId, provenance: { kind: "email", senderEmail: "news@example.com" }, saveTrigger: "automatic" }]));

		expect(response.batchItemFailures).toEqual([]);
		expect(refreshArticleIfStale).toHaveBeenCalledWith({ url: BARE, requester: { account: userId } });
		expect(saveArticle).toHaveBeenCalledWith(expect.objectContaining({ url: BARE }));
		expect(crawled).toEqual([BARE]);
		expect(published).toEqual([
			{ detailType: LinkQueuedEvent.detailType, detail: expect.objectContaining({ url: BARE }) },
			{ detailType: TierContentExtractedEvent.detailType, detail: expect.objectContaining({ url: BARE }) },
		]);
	});
});

describe("initSubmitLinkCommandHandler — the per-save log line", () => {
	const trackerUrl = "https://substack.com/redirect/abc-123?j=xyz";

	it.each([
		{
			identity: "its own url",
			refreshArticleIfStale: refreshAs("new"),
			contentSource: false,
		},
		{
			identity: "a newsletter tracker as its content source",
			refreshArticleIfStale: refreshAs("new", (url): ResolvedSaveIdentity => ({ status: "resolved", url, originalUrl: url, contentSourceUrl: trackerUrl, sourceOriginalUrl: url })),
			contentSource: true,
		},
	])("logs the trigger, freshness, deferral mode and refused stamp of an automatic save keyed on $identity", async ({ refreshArticleIfStale, contentSource }) => {
		const saves: unknown[] = [];
		const handler = createHandler({
			refreshArticleIfStale,
			markCrawlPending: jest.fn().mockResolvedValue({ kind: "refused", crawlStatus: "pending", carriedMarker: false }),
			logger: Logger.from({
				...noopLogger,
				info: (message, context) => {
					if (message === "[SubmitLinkCommand] saved") saves.push(context);
				},
			}),
		});

		await run(handler, createSqsEvent([{ url: exampleUrl, userId, provenance: { kind: "email", senderEmail: "news@example.com" }, saveTrigger: "automatic" }]));

		expect(saves).toEqual([
			{
				url: exampleUrl,
				saveTrigger: "automatic",
				freshness: "new",
				meteredLegs: "deferred",
				contentSource,
				crawlPending: { kind: "refused", crawlStatus: "pending", carriedMarker: false },
			},
		]);
	});
});

describe("a redelivered save", () => {
	const finalReceive = (event: SQSEvent): SQSEvent => {
		event.Records[0].attributes = { ...stubAttributes, ApproximateReceiveCount: String(SUBMIT_LINK_MAX_RECEIVE_COUNT) };
		return event;
	};
	const collectWarnings = () => {
		const warnings: unknown[][] = [];
		const logger: Logger = {
			...noopLogger,
			warn: (...args: unknown[]) => {
				warnings.push(args);
			},
		};
		return { warnings, logger };
	};
	const refusalContext = (reason: string, receiveCount: number) => ({
		messageId: "msg-1",
		reason,
		requestedAt: "2026-06-02T00:00:00.000Z",
		receiveCount,
		saveAttemptId: "attempt-1",
		userId,
	});

	it("refuses a save for an erased account on the final receive, logs it without the url and writes nothing", async () => {
		const { warnings, logger } = collectWarnings();
		const { publishEvent, published } = initRecordingPublishEvent();
		const saveArticleAsRequested = jest.fn();
		const handler = createHandler({ resolveSubmitterStanding: async () => "account-gone", publishEvent, saveArticleAsRequested, logger });

		const response = await run(handler, finalReceive(createSqsEvent([{ url: exampleUrl, userId }])));

		expect(response.batchItemFailures).toEqual([]);
		expect(saveArticleAsRequested).not.toHaveBeenCalled();
		expect(published).toEqual([]);
		expect(warnings).toEqual([["[SubmitLinkCommand] save refused", refusalContext("account-gone", SUBMIT_LINK_MAX_RECEIVE_COUNT)]]);
	});

	it("retries a save whose account is not visible yet on an earlier receive", async () => {
		const { publishEvent, published } = initRecordingPublishEvent();
		const handler = createHandler({ resolveSubmitterStanding: async () => "account-gone", publishEvent });

		const response = await run(handler, createSqsEvent([{ url: exampleUrl, userId }]));

		expect(response.batchItemFailures).toEqual([{ itemIdentifier: "msg-1" }]);
		expect(published).toEqual([]);
	});

	it("refuses a save requested before the purge and does not crawl", async () => {
		const { warnings, logger } = collectWarnings();
		const { publishEvent, published } = initRecordingPublishEvent();
		const crawlAndFinalizeArticle = jest.fn();
		const handler = createHandler({
			saveArticleAsRequested: jest.fn().mockRejectedValue(new ArticlePurgedAfterRequest(exampleUrl)),
			crawlAndFinalizeArticle,
			publishEvent,
			logger,
		});

		const response = await run(handler, createSqsEvent([{ url: exampleUrl, userId }]));

		expect(response.batchItemFailures).toEqual([]);
		expect(crawlAndFinalizeArticle).not.toHaveBeenCalled();
		expect(published).toEqual([
			{ detailType: LinkQueueFailedEvent.detailType, detail: { url: exampleUrl, userId, reason: "purged-after-request", receiveCount: 1 } },
		]);
		expect(warnings).toEqual([["[SubmitLinkCommand] save refused", { ...refusalContext("purged-after-request", 1), url: exampleUrl }]]);
	});

	it("refuses when the purge lands between the save and the filing", async () => {
		const { publishEvent, published } = initRecordingPublishEvent();
		const handler = createHandler({
			saveReadlistArticleAsRequested: jest.fn().mockRejectedValue(new ArticlePurgedAfterRequest(exampleUrl)),
			publishEvent,
		});

		const response = await run(handler, createSqsEvent([{ url: exampleUrl, userId, readlist: "a1b2c3d4" }]));

		expect(response.batchItemFailures).toEqual([]);
		expect(publishedDetailTypes(published).at(-1)).toBe("LinkQueueFailed");
		expect(published.at(-1)).toEqual({
			detailType: LinkQueueFailedEvent.detailType,
			detail: { url: exampleUrl, userId, reason: "purged-after-request", receiveCount: 1 },
		});
	});

	it("files a save that stayed read into the readlist as read, from All, at a fresh position", async () => {
		const saved = makeSaved({ status: "read" });
		const assignSavedArticleToReadlist = jest.fn().mockResolvedValue(undefined);
		const saveReadlistArticleAsRequested = jest.fn();
		const handler = createHandler({
			saveArticleAsRequested: jest.fn().mockResolvedValue({ saved, createdUserArticle: false, wroteUserArticle: false, notFiledInto: [] }),
			assignSavedArticleToReadlist,
			saveReadlistArticleAsRequested,
		});

		const response = await run(handler, createSqsEvent([{ url: exampleUrl, userId, readlist: "a1b2c3d4" }]));

		expect(response.batchItemFailures).toEqual([]);
		expect(saveReadlistArticleAsRequested).not.toHaveBeenCalled();
		expect(assignSavedArticleToReadlist).toHaveBeenCalledWith({
			userId,
			readlist: "a1b2c3d4",
			from: DEFAULT_READLIST_SLUG,
			url: saved.url,
			savedAt: allocatedSavedAt,
		});
	});

	it("fences the All save with the time the save was requested", async () => {
		const saveArticleAsRequested = jest.fn().mockResolvedValue({ saved: makeSaved(), createdUserArticle: true, wroteUserArticle: true, notFiledInto: [] });
		const handler = createHandler({ saveArticleAsRequested });

		await run(handler, createSqsEvent([{ url: exampleUrl, userId }], "2026-06-03T04:05:06Z"));

		expect(saveArticleAsRequested).toHaveBeenCalledWith(expect.objectContaining({ requestedAt: new Date("2026-06-03T04:05:06Z") }));
	});

	it("keeps the original request time for a delayed email article", async () => {
		const saveArticleAsRequested = jest.fn().mockResolvedValue({ saved: makeSaved(), createdUserArticle: true, wroteUserArticle: true, notFiledInto: [] });
		const handler = createHandler({ saveArticleAsRequested });
		const requestedAt = "2026-06-02T04:05:06.000Z";
		await run(handler, createSqsEvent([{ url: exampleUrl, userId, requestedAt, saveTrigger: "automatic" }], "2026-06-03T04:05:06Z"));
		expect(saveArticleAsRequested).toHaveBeenCalledWith(expect.objectContaining({ requestedAt: new Date(requestedAt) }));
	});

	it("rethrows any other save failure without a refusal", async () => {
		const { warnings, logger } = collectWarnings();
		const { publishEvent, published } = initRecordingPublishEvent();
		const handler = createHandler({
			saveArticleAsRequested: jest.fn().mockRejectedValue(new Error("dynamo unavailable")),
			publishEvent,
			logger,
		});

		const response = await run(handler, createSqsEvent([{ url: exampleUrl, userId }]));

		expect(response.batchItemFailures).toEqual([{ itemIdentifier: "msg-1" }]);
		expect(publishedDetailTypes(published)).not.toContain("LinkQueueFailed");
		expect(warnings.filter(([message]) => message === "[SubmitLinkCommand] save refused")).toEqual([]);
	});
});

describe("a redelivered save against the stored rows", () => {
	const beforeRequest = new Date("2026-06-01T00:00:00.000Z");
	const afterRequest = new Date("2026-06-03T00:00:00.000Z");
	const custom = ReadlistSlugSchema.parse("a1b2c3d4");
	const id = ReaderArticleHashId.from(exampleUrl);
	const seed = {
		userId,
		url: exampleUrl,
		metadata: { title: "Post", siteName: "example.com", excerpt: "", wordCount: 10 },
		estimatedReadTime: MinutesSchema.parse(1),
		provenance: { kind: "web" } as const,
		saveTrigger: "manual" as const,
	};

	function storeHandler(store: ReturnType<typeof initInMemoryArticleStore>, overrides: Partial<HandlerDeps> & Partial<SubmitSourceIdentity> = {}) {
		return createHandler({
			saveArticleAsRequested: store.saveArticleAsRequested,
			allocateSavedAt: store.allocateSavedAt,
			updateArticleStatus: store.updateArticleStatus,
			saveReadlistArticleAsRequested: store.saveReadlistArticleAsRequested,
			updateArticleStatusAcrossReadlists: store.updateArticleStatusAcrossReadlists,
			assignSavedArticleToReadlist: store.assignSavedArticleToReadlist,
			...overrides,
		});
	}

	async function readerStore() {
		const store = initInMemoryArticleStore();
		await store.createReadlistDefinition({ userId, slug: custom, label: "Work", createdAt: beforeRequest });
		return store;
	}

	const allRow = (store: ReturnType<typeof initInMemoryArticleStore>) => store.findArticleById(id, userId);
	const customRow = (store: ReturnType<typeof initInMemoryArticleStore>) =>
		store.findReadlistArticleById({ id, userId, readlist: custom });

	async function seedPurged(at: Date) {
		const store = await readerStore();
		await store.saveArticle({ ...seed, userId: UserIdSchema.parse("00000000000000000000000000000002"), savedAt: beforeRequest });
		await store.setPurgedAt({ url: exampleUrl, at });
		return store;
	}

	it.each([
		{ name: "before the purge", purgedAt: new Date("2026-06-02T00:00:01.000Z") },
		{ name: "in the same second as the purge", purgedAt: new Date("2026-06-02T00:00:00.500Z") },
	])("refuses a save requested $name", async ({ purgedAt }) => {
		const store = await seedPurged(purgedAt);
		const { publishEvent, published } = initRecordingPublishEvent();
		const crawlAndFinalizeArticle = jest.fn();

		const response = await run(storeHandler(store, { publishEvent, crawlAndFinalizeArticle }), createSqsEvent([{ url: exampleUrl, userId }]));

		expect(response.batchItemFailures).toEqual([]);
		expect((await store.findArticleByUrl(exampleUrl))?.purgedAt).toEqual(purgedAt);
		expect(await allRow(store)).toBeNull();
		expect(published).toEqual([
			{ detailType: LinkQueueFailedEvent.detailType, detail: { url: exampleUrl, userId, reason: "purged-after-request", receiveCount: 1 } },
		]);
		expect(crawlAndFinalizeArticle).not.toHaveBeenCalled();
	});

	it("revives a URL purged before the save was requested", async () => {
		const store = await seedPurged(new Date("2026-06-01T23:59:59.000Z"));

		const response = await run(storeHandler(store), createSqsEvent([{ url: exampleUrl, userId }]));

		expect(response.batchItemFailures).toEqual([]);
		expect((await store.findArticleByUrl(exampleUrl))?.purgedAt).toBeUndefined();
		expect(await allRow(store)).not.toBeNull();
	});

	it("leaves the row alone when the same message runs twice", async () => {
		const store = await readerStore();
		const { publishEvent, published } = initRecordingPublishEvent();
		const handler = storeHandler(store, { publishEvent });
		const event = createSqsEvent([{ url: exampleUrl, userId }]);

		await run(handler, event);
		const first = await allRow(store);
		await run(handler, event);

		const second = await allRow(store);
		expect(second?.savedAt).toEqual(first?.savedAt);
		expect(second?.status).toBe(first?.status);
		expect(publishedDetailTypes(published).filter((type) => type === "QueueEntryCreated")).toHaveLength(1);
	});

	it("keeps a later save's position", async () => {
		const store = await readerStore();
		await store.saveArticle({ ...seed, savedAt: afterRequest });

		await run(storeHandler(store), createSqsEvent([{ url: exampleUrl, userId }]));

		expect((await allRow(store))?.savedAt).toEqual(afterRequest);
	});

	it("keeps a read article read when it was read after the request", async () => {
		const store = await readerStore();
		await store.saveArticle({ ...seed, savedAt: beforeRequest });
		await store.updateArticleStatus(id, userId, "read");
		const read = await allRow(store);

		await run(storeHandler(store), createSqsEvent([{ url: exampleUrl, userId }]));

		const after = await allRow(store);
		expect(after?.status).toBe("read");
		expect(after?.readAt).toEqual(read?.readAt);
		expect(after?.savedAt).toEqual(beforeRequest);
	});

	it("keeps a reader's later read when a pick reaches EventBridge after the read", async () => {
		const store = await readerStore();
		await store.saveArticle({ ...seed, savedAt: beforeRequest });
		await store.updateArticleStatus(id, userId, "read");
		const read = await allRow(store);
		assert(read?.readAt);
		const pick = new Date(read.readAt.getTime() - 1_000);
		const published = new Date(read.readAt.getTime() + 1_000);

		await run(storeHandler(store), createSqsEvent([{ url: exampleUrl, userId, personalPickAt: pick.toISOString() }], published.toISOString()));

		const after = await allRow(store);
		expect(after?.personalPickedAt?.getTime()).toBeGreaterThanOrEqual(read.readAt.getTime());
		expect(after?.status).toBe("read");
		expect(after?.readAt).toEqual(read.readAt);
		expect(after?.savedAt).toEqual(beforeRequest);
	});

	it("refuses an earlier bulk request published after a reader deleted the save", async () => {
		const store = await readerStore();
		await store.saveArticle({ ...seed, savedAt: beforeRequest });
		await store.deleteArticle(id, userId);
		const { publishEvent, published } = initRecordingPublishEvent();
		await run(storeHandler(store, { publishEvent }), createSqsEvent([{
			url: exampleUrl, userId, provenance: { kind: "import" }, saveTrigger: "automatic", requestedAt: beforeRequest.toISOString(),
		}], "2099-01-01T00:00:00Z"));
		expect(await allRow(store)).toBeNull();
		expect(publishedDetailTypes(published)).toEqual(["LinkQueueFailed"]);
	});

	it("resurfaces an article read before the request", async () => {
		const store = await readerStore();
		await store.saveArticle({ ...seed, savedAt: beforeRequest });
		await store.updateArticleStatus(id, userId, "read");

		await run(storeHandler(store), createSqsEvent([{ url: exampleUrl, userId }], "2099-01-01T00:00:00Z"));

		const after = await allRow(store);
		expect(after?.status).toBe("unread");
		expect(after?.savedAt.getTime()).toBeGreaterThan(beforeRequest.getTime());
	});

	it("files both readlists when one save sends two messages in one second", async () => {
		const store = await readerStore();
		const handler = storeHandler(store);

		await run(handler, createSqsEvent([{ url: exampleUrl, userId }]));
		await run(handler, createSqsEvent([{ url: exampleUrl, userId, readlist: custom }]));

		expect(await allRow(store)).not.toBeNull();
		expect(await customRow(store)).not.toBeNull();
	});

	it("keeps a custom readlist's position on a stale message", async () => {
		const store = await readerStore();
		await store.saveArticle({ ...seed, savedAt: afterRequest });
		await store.saveReadlistArticle({ ...seed, readlist: custom, savedAt: afterRequest });

		await run(storeHandler(store), createSqsEvent([{ url: exampleUrl, userId, readlist: custom }]));

		expect((await allRow(store))?.savedAt).toEqual(afterRequest);
		expect((await customRow(store))?.savedAt).toEqual(afterRequest);
	});

	it("keeps a custom readlist row read when it was read after the request", async () => {
		const store = await readerStore();
		await store.saveArticle({ ...seed, savedAt: afterRequest });
		await store.saveReadlistArticle({ ...seed, readlist: custom, savedAt: beforeRequest });
		await store.setReadlistArticleStatus({ id, userId, readlist: custom, status: "read" });
		const read = await customRow(store);

		await run(storeHandler(store), createSqsEvent([{ url: exampleUrl, userId, readlist: custom }]));

		const after = await customRow(store);
		expect(after?.status).toBe("read");
		expect(after?.readAt).toEqual(read?.readAt);
		expect(after?.savedAt).toEqual(beforeRequest);
		expect((await allRow(store))?.status).toBe("unread");
	});

	it("files a lost filing when All was overtaken", async () => {
		const store = await readerStore();
		await store.saveArticle({ ...seed, savedAt: afterRequest });

		await run(storeHandler(store), createSqsEvent([{ url: exampleUrl, userId, readlist: custom }]));

		expect((await allRow(store))?.savedAt).toEqual(afterRequest);
		expect((await customRow(store))?.status).toBe("unread");
	});

	it("files a lost filing as read when the reader read it after the request", async () => {
		const store = await readerStore();
		await store.saveArticle({ ...seed, savedAt: beforeRequest });
		await store.updateArticleStatus(id, userId, "read");
		const all = await allRow(store);

		await run(storeHandler(store), createSqsEvent([{ url: exampleUrl, userId, readlist: custom }]));

		expect(await allRow(store)).toEqual(all);
		const filed = await customRow(store);
		expect(filed?.status).toBe("read");
		expect(filed?.readAt).toEqual(all?.readAt);
	});

	it("leaves an older custom row in place when All stays read", async () => {
		const store = await readerStore();
		await store.saveArticle({ ...seed, savedAt: beforeRequest });
		await store.updateArticleStatus(id, userId, "read");
		await store.saveReadlistArticle({ ...seed, readlist: custom, savedAt: beforeRequest });
		const all = await allRow(store);

		await run(storeHandler(store), createSqsEvent([{ url: exampleUrl, userId, readlist: custom }]));

		expect(await allRow(store)).toEqual(all);
		const kept = await customRow(store);
		expect(kept?.status).toBe("unread");
		expect(kept?.savedAt).toEqual(beforeRequest);
	});

	it("leaves a refused Gmail output unacknowledged", async () => {
		const emailOutput = { receivedAtMessageId: "2026-10-27T00:00:00.000Z#<m@x>", outputKey: "link#0000" };
		const { publishEvent, published } = initRecordingPublishEvent();
		await run(
			storeHandler(await seedPurged(new Date("2026-06-02T00:00:01.000Z")), { publishEvent }),
			createSqsEvent([{ url: exampleUrl, userId, emailOutput }]),
		);

		expect(published).toEqual([
			{ detailType: LinkQueueFailedEvent.detailType, detail: { url: exampleUrl, userId, reason: "purged-after-request", receiveCount: 1 } },
		]);
	});

	it.each([
		{ save: "a link still being resolved", url: "https://link.mail.beehiiv.com/ss/c/u001.closing", gone: false },
		{ save: "a link still being resolved", url: "https://link.mail.beehiiv.com/ss/c/u001.deleted", gone: true },
		{ save: "a resolved link", url: exampleUrl, gone: false },
		{ save: "a resolved link", url: exampleUrl, gone: true },
	])("keeps $save in All when its readlist is being deleted (already deleted: $gone)", async ({ url, gone }) => {
		const store = await readerStore();
		await store.closeReadlistDefinition({ userId, slug: custom, deletingAt: beforeRequest });
		if (gone) await store.deleteReadlistDefinition({ userId, slug: custom });
		const event = createSqsEvent([{ url, userId, readlist: custom }]);
		if (url !== exampleUrl) {
			const unresolved = storeHandler(store, {
				refreshArticleIfStale: async () => ({ action: "unresolved", identity: { status: "unresolved", cause: "resolver-unavailable" } }),
			});
			for (const receive of ["1", String(SUBMIT_LINK_MAX_RECEIVE_COUNT)]) {
				event.Records[0].attributes = { ...stubAttributes, ApproximateReceiveCount: receive };
				await run(unresolved, event);
				expect((await store.findArticlesByUser({ userId })).articles.map((article) => article.destinationUrl)).toEqual([url]);
				expect((await store.findReadlistArticles({ userId, readlist: custom })).articles).toEqual([]);
			}
		}

		const response = await run(storeHandler(store, {
			refreshArticleIfStale: refreshAs("skip", () => ({ status: "resolved", url: exampleUrl, originalUrl: exampleUrl })),
		}), event);

		expect(response.batchItemFailures).toEqual([]);
		expect((await store.findArticlesByUser({ userId })).articles.map((article) => article.url)).toEqual([exampleUrl]);
		expect((await store.findReadlistArticles({ userId, readlist: custom })).articles).toEqual([]);
	});
});

describe("initSubmitLinkCommandHandler — a newsletter tracker behind a Cloudflare challenge", () => {
	const tracker = "https://link.mail.beehiiv.com/ss/c/u001.TOKEN/4vf/TOKEN/h101/h001.TOKEN";
	const destination = "https://publisher.example/article";

	function challengedTracker() {
		const unlocked: string[] = [];
		const resolveWrapperTarget = initResolveWrapperTarget({
			fetchRedirectHop: async () => { throw new Error("a tracker must not take a plain redirect hop"); },
			fetchTrackerHop: async () => ({ response: new Response(null, { status: 403, headers: { "cf-mitigated": "challenge" } }), pageTarget: undefined }),
			resolveChallengedTracker: async (url) => {
				unlocked.push(url);
				return { kind: "navigated", url: destination, status: 200 };
			},
			resolveAppleNewsStoryUrl: async () => { throw new Error("a tracker must not read an Apple News shell"); },
			headers: {},
			...WRAPPER_RESOLVE_BUDGETS,
			logger: noopLogger,
		});
		return { resolveWrapperTarget, unlocked };
	}

	const findIdentityRow = async (url: string): Promise<IdentityRow> => url === destination ? { kind: "article", originalUrl: destination } : { kind: "absent" };

	function sourceIdentityFor(resolveWrapperTarget: ResolveWrapperTarget) {
		const prepareArticleIdentity = initPrepareArticleIdentity({
			findIdentityRow,
			resolveWrapperTarget,
			repairWrapperIdentity: async () => { throw new Error("a direct destination must not repair identity"); },
		});
		const { refreshArticleIfStale } = initSubmitFreshness({
			resolveSaveIdentity: initResolveSaveIdentity({ validateUrl: validateSaveableUrl, findIdentityRow, claimAlias: async () => {}, resolveWrapperTarget, now: fixedNow }),
			findArticleByUrl: async () => null,
			findArticleCrawlStatus: async () => undefined,
			requestStaleCheck: async () => {},
		});
		return {
			refreshArticleIfStale,
			verifyWrapperSource: initVerifyWrapperSource({ findIdentityRow, resolveWrapperTarget }),
			resolveOriginalUrl: async (url: string) => {
				const identity = await prepareArticleIdentity(url);
				assert(identity.status === "resolved", "the destination resolves to itself");
				return identity.originalUrl;
			},
		};
	}

	it("pays the Web Unlocker once for the save identity and the source verification together", async () => {
		const { resolveWrapperTarget, unlocked } = challengedTracker();
		const { publishEvent, published } = initRecordingPublishEvent();
		const handler = createHandler({ resolveWrapperTarget, sourceIdentityFor, publishEvent });

		const response = await run(handler, createSqsEvent([{ url: tracker, userId, provenance: { kind: "email", senderEmail: "letter@example.com" }, saveTrigger: "automatic" }]));

		expect(response.batchItemFailures).toEqual([]);
		expect(published.find(({ detailType }) => detailType === TierContentExtractedEvent.detailType)?.detail).toMatchObject({ url: destination, candidates: [{ tier: "tier-1" }, { tier: "tier-2" }] });
		expect(unlocked).toEqual([tracker]);
	});

	it("pays once for each save of the same tracker, since a resolution answers only the save that made it", async () => {
		const { resolveWrapperTarget, unlocked } = challengedTracker();
		const handler = createHandler({ resolveWrapperTarget, sourceIdentityFor });
		const save = { url: tracker, userId, provenance: { kind: "email", senderEmail: "letter@example.com" }, saveTrigger: "automatic" };

		expect((await run(handler, createSqsEvent([save, save]))).batchItemFailures).toEqual([]);

		expect(unlocked).toEqual([tracker, tracker]);
	});
});
