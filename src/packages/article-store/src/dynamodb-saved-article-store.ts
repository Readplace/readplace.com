import { initCommitMembership } from "./dynamodb-commit-membership";
import { initSavedBookmarkStore } from "./dynamodb-saved-bookmark";
import { activeHandPickedRevision, handPickedRolloutCheck } from "./hand-picked-rollout";
import { decisionFence, pickedFields, readDecisionMarker, prepareCanonicalRestore } from "./personal-membership";
import { UNKNOWN_ORIGIN_FILTER } from "./unknown-origin-filter";
import { NEWSLETTER_SAVE_FILTER } from "./newsletter-save-filter";
import { findSavedMemberships, initMembershipForUrl } from "./dynamodb-queue-row-keys";
import {
	type CancellationReason,
	type DynamoDBDocumentClient,
	assembleRowUpdate,
	assertItem,
	batchGetFromTable,
	defineDynamoTable,
	dynamoField,
	forEachQueryPage,
	TransactionCanceledException,
	TransactGetCommand,
	TransactWriteCommand,
	transactIfConditions,
	transactWithConflictRetry,
	withoutUndefinedAttributes,
	writeIfCondition,
} from "@packages/storage-client";
import { toEventInstant } from "@packages/domain/event-envelope";
import { initFindReadlistRemoval, initRecordReadlistRemoval, readlistRemovedAtAttribute } from "./readlist-removal-marker";
import { initFindSmartMatchRevisions, initRecordSmartMatchRevision } from "./smart-match-revision-marker";
import { readlistRowWrite } from "./readlist-row-write";
import { initCompleteSmartReadlistFiling, initFileSmartReadlistMatch } from "./smart-readlist-filing";
import { EnclosureSchema, PRIVATE_ITEM_HOST } from "@packages/media-contracts";
import { z } from "zod";
import { VerificationFields, isUnverifiedWrapperContent } from "./verified-content";
import { ServedBodyFields, servedBodyOf } from "./served-body";
import type { ArticleDiscoveryQuery, ArticleStatus, GeneratedContentAccess, Highlight, SaveProvenance, SaveTrigger, SavedArticle, SearchableText } from "@packages/domain/article";
import {
	qualifiesForHandPicked,
	bookmarkId,
	bookmarkKeyForId,
	calculateReadTime,
	SavedBookmarkSchema,
	stubMetadataFor,
	nextPersonalDecision,
	personalReadlistPartition,
	personalReadlistOrder,
	MinutesSchema,
	ArticleStatusSchema,
	PROVENANCE_KINDS_KEPT_AGAINST_AUTOMATIC_SAVE,
	SaveProvenanceSchema,
	SuggestionAttributionSchema,
	articleDestinationUrl,
	articleDisplayMetadata,
	discoveryCandidateOf,
	foundOnlyInText,
	discoveryNeedsArticle,
	groupHighlightsByArticle,
	isSavedFromSelectedSender,
	matchesArticleDiscovery,
	matchesSavedAtRanges,
	searchableTextOf,
	storedArticleWords,
	searchMatchesOf,
	shownSummary,
	ANONYMOUS_VIEWER,
	viewerFor,
} from "@packages/domain/article";
import type { FindPersonalLibrary } from "@packages/provider-contracts/engagement-starter";
import { DEFAULT_READLIST_SLUG, type ReadlistSlug } from "@packages/domain/readlist";
import { emailIssueKeyPrefix } from "@packages/domain/inbox";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { StoredCrawlVersionSchema, normalizeCrawlVersion } from "./crawl-version-log";
import { CONTENT_BEARING_COLUMNS } from "./tombstone-article";
import { ItemMediaSchema, ReaderArticleHashId, ReaderArticleHashIdSchema } from "@packages/domain/article";
import type { Logger } from "@packages/logger";
import { UserIdSchema } from "@packages/domain/user";
import type { UserId } from "@packages/domain/user";
import assert from "node:assert";
import { setTimeout as delay } from "node:timers/promises";
import type {
	AllocateSavedAt,
	AllocateSavedAtSequence,
	AssignSavedArticleToReadlist,
	AssignToReadlistOutcome,
	MoveReadlistArticles,
	BumpArticleSavedAt,
	FindSavedUrls,
	ChangePersonalPick,
	ReadPersonalDecision,
	CountArticlesQuery,
	CountArticlesByUser,
	CountReadlistArticles,
	DeleteAllUserArticles,
	DeleteArticle,
	DeleteReadlistArticle,
	FileIntoLiveReadlist,
	RecordEmailSender,
	FileSmartReadlistMatch,
	CompleteSmartReadlistFiling,
	FindReadlistFiling,
	FindReadlistRemoval,
	FindSmartMatchRevisions,
	RecordSmartMatchRevision,
	PurgeReadlistArticle,
	ListUserArticleUrls,
	ListUserSavesForUrl,
	CountSmartReadlistArticles,
	ListUserSavesForUrls,
	FindArticleById,
	FindArticleByUrl,
	FindArticleCrawlVersions,
	FindArticleFreshness,
	FindArticleUrlById,
	FindArticlesAcrossReadlists,
	FindArticlesByUser,
	FindArticlesQuery,
	FindArticlesResult,
	FindReadlistArticleById,
	FindReadlistArticles,
	FindSearchableText,
	FindUnreadSavesForDigest,
	MarkArticleViewed,
	MarkReadlistArticleViewed,
	MarkReaderReadyEmailSent,
	MarkSavesInWeeklyBook,
	DigestEmailFilter,
	MarkOcrPagesHeld,
	MarkRelatedDismissed,
	MarkSummaryToggled,
	SaveArticle,
	SaveArticleGlobally,
	SaveArticleParams,
	SaveReadlistArticle,
	SortField,
	SortOrder,
	UpdateArticleStatus,
	UpdateArticleStatusAcrossReadlists,
} from "@packages/provider-contracts/article-store";
import {
	ArticlePurgedAfterRequest,
	DigestPageCursorSchema,
	type ContentProvider,
	type SaveArticleAsRequested,
	type SaveReadlistArticleAsRequested,
} from "@packages/provider-contracts/article-store";
import {
	BULK_ARTICLE_JOB_PREFIX, CANONICAL_REMOVAL_PREFIX,
	canonicalRemovalKey,
	READLIST_FIT_OVERRIDE_KEY_PREFIX,
	decodeUserArticlePartition,
	fitsUserArticleSortKey,
	partitionFor,
	readlistDefinitionKey,
	readlistOpenCheck,
	readlistDefinitionsRevisionKey,
	readlistPartitionValue,
	removedLinksPartition,
	savedLinksJobKey,
} from "./user-readlist-partition";
import { listOwnedReadlistSlugs } from "./readlist-definition-rows";
import { ArticleSummaryRow, storedSummaryOf } from "./dynamodb-generated-summary";
import { initDynamoDbHighlights } from "./dynamodb-highlights";

const ArticleContentRow = z.object({
	content: dynamoField(z.string()),
	...VerificationFields,
});

const ArticleFreshnessRow = z.object({
	etag: dynamoField(z.string()),
	lastModified: dynamoField(z.string()),
	contentFetchedAt: dynamoField(z.string()),
});

const ArticleCrawlVersionsRow = z.object({
	crawlVersions: dynamoField(z.array(StoredCrawlVersionSchema)),
});

const ArticleRow = z.object({
	...ServedBodyFields,
	url: z.string(),
	routeId: ReaderArticleHashIdSchema,
	originalUrl: z.string(),
	title: z.string(),
	siteName: z.string(),
	excerpt: z.string(),
	wordCount: z.number(),
	imageUrl: dynamoField(z.string()),
	publishedOn: dynamoField(z.string()),
	content: dynamoField(z.string()),
	estimatedReadTime: MinutesSchema,
	savedAt: dynamoField(z.string()),
	readerAvailableAt: dynamoField(z.string()),
	contentFetchedAt: dynamoField(z.string()),
	ownerUserId: dynamoField(UserIdSchema),
	media: dynamoField(ItemMediaSchema),
	processingNotice: dynamoField(z.string()),
	enclosure: dynamoField(EnclosureSchema),
});
/** Every ArticleRow attribute except `content`, derived so the list stays in sync with the schema. */
const ArticleMetadataFields = ArticleRow.omit({ content: true }).keyof().options;

const StoredArticleRow = z.looseObject({
	url: z.string(),
	canonicalContentHash: dynamoField(z.string()),
	searchWords: dynamoField(z.instanceof(Uint8Array)),
	searchWordsHash: dynamoField(z.string()),
});

const SearchedTextFields = [...new Set([...ArticleSummaryRow.keyof().options, ...StoredArticleRow.keyof().options])];

const WordSearchFields = [...new Set([...ArticleMetadataFields, ...SearchedTextFields])];

const UnverifiedArticleRow = ArticleRow.extend({
	routeId: dynamoField(ReaderArticleHashIdSchema),
	originalUrl: dynamoField(z.string()),
});

/** Keyed per user so every user's cursor lands on its own url-index partition,
 * and shaped so no normalized article id can collide: ArticleResourceUniqueId
 * only keeps a colon inside a numeric host:port, never before a path. */
function saveCursorUrl(userId: UserId): string {
	return `readplace:save-cursor/${userId}`;
}

const SaveCursorRow = z.object({
	savedAtCursorMs: z.number(),
});

const MOVE_BATCH_ROWS = 49;
const RECENT_SAVE_WINDOW_MS = 15_000;
const RECENT_RESOLUTION_WINDOW_MS = 5 * 60_000;

const BookmarkRow = z.looseObject({ bookmarkTarget: z.string().optional() });

const DigestPageKey = z.record(z.string(), z.unknown());

const UserArticleRow = z.object({
	bookmark: dynamoField(SavedBookmarkSchema),
	personalOrder: dynamoField(z.string()),
	statusRevision: dynamoField(z.number().int()),
	restoredAt: dynamoField(z.string()),
	bulkSave: dynamoField(z.literal(true)),
	personalPickedAt: dynamoField(z.string()),
	personalScope: dynamoField(z.string()),
	personalUnreadOrderAt: dynamoField(z.string()),
	personalInferenceRevision: dynamoField(z.string()),
	personalDecision: dynamoField(z.string()),
	userId: UserIdSchema,
	url: z.string(),
	status: ArticleStatusSchema,
	savedAt: z.string(),
	readAt: dynamoField(z.string()),
	/* Reader-ready notification columns. All optional via dynamoField: legacy
	 * rows and never-opened rows simply lack them. */
	viewedAt: dynamoField(z.string()),
	emailSentAt: dynamoField(z.string()),
	weeklyBookAt: dynamoField(z.string()),
	/* Latest TL;DR open/close toggle, last-write-wins. Optional via dynamoField:
	 * legacy rows and never-toggled rows simply lack them. */
	lastSummaryOpenedAt: dynamoField(z.string()),
	lastSummaryClosedAt: dynamoField(z.string()),
	provenance: dynamoField(SaveProvenanceSchema),
	emailSenders: dynamoField(z.set(z.string())),
	suggestionAttribution: dynamoField(SuggestionAttributionSchema),
	relatedDismissedAt: dynamoField(z.string()),
	relatedDismissedSuggestionId: dynamoField(ReaderArticleHashIdSchema),
	ocrPagesHold: dynamoField(z.object({ pages: z.number(), pagesLeft: z.number(), retryAt: z.string() })),
});

function digestIndexKeyOfLast(rows: z.infer<typeof UserArticleRow>[]): Record<string, unknown> {
	const last = rows.at(-1);
	assert(last, "a digest page cut at its limit keeps at least one row");
	return { userId: last.userId, url: last.url, savedAt: last.savedAt };
}

function toOptionalDate(value: string | undefined): Date | undefined {
	return value ? new Date(value) : undefined;
}

const PROTECTED_USER_ROW_VALUES: Record<string, string> = Object.fromEntries(
	PROVENANCE_KINDS_KEPT_AGAINST_AUTOMATIC_SAVE.map((kind, index) => [`:keptKind${index}`, kind]),
);

const PROTECTED_USER_ROW = `(attribute_exists(savedAt) AND (attribute_exists(personalPickedAt) OR attribute_exists(handPickedAt) OR attribute_not_exists(provenance) OR provenance.#kind IN (${Object.keys(PROTECTED_USER_ROW_VALUES).join(", ")})))`;

const ExistingUserRow = z.object({
	personalPickedAt: z.object({ S: z.string() }).optional(),
	handPickedAt: z.object({ S: z.string() }).optional(),
	provenance: z.object({ M: z.object({ kind: z.object({ S: z.string() }).optional() }) }).optional(),
});

function isProtectedAgainstAutomaticSave(oldItem: Record<string, unknown>): boolean {
	const { personalPickedAt, handPickedAt, provenance } = ExistingUserRow.parse(oldItem);
	if (personalPickedAt !== undefined || handPickedAt !== undefined || provenance === undefined) return true;
	return PROVENANCE_KINDS_KEPT_AGAINST_AUTOMATIC_SAVE.some((kind) => kind === provenance.M.kind?.S);
}

const PERSONAL_PROVENANCE_FILTER =
	"(attribute_not_exists(provenance.#kind) OR (provenance.#kind <> :suggestion AND provenance.#kind <> :seed))";

function digestRowFilter(params: { emailFilter: DigestEmailFilter; userId: UserId }): {
	expression: string;
	names: Record<string, string>;
	values: Record<string, string>;
} {
	const { emailFilter, userId } = params;
	switch (emailFilter.kind) {
		case "not-emailed-before":
			return {
				expression: " AND (attribute_not_exists(emailSentAt) OR emailSentAt = :sendInstant)",
				names: {},
				values: { ":sendInstant": emailFilter.sendInstant.toISOString() },
			};
		case "not-in-weekly-book":
			return {
				expression: " AND attribute_not_exists(weeklyBookAt) AND NOT begins_with(#url, :issuePrefix)",
				names: { "#url": "url" },
				values: { ":issuePrefix": emailIssueKeyPrefix(userId) },
			};
		case "any":
			return { expression: "", names: {}, values: {} };
	}
}

function membershipId(row: z.infer<typeof UserArticleRow>, userId: UserId) {
	return row.bookmark ? bookmarkId(userId, row.bookmark.submittedUrl) : ReaderArticleHashId.fromResourceUniqueId(row.url);
}

function privateArticle(row: z.infer<typeof UserArticleRow>, userId: UserId) {
	assert(row.bookmark, "a private save must contain its submitted URL");
	const originalUrl = row.bookmark.submittedUrl;
	return ArticleRow.parse({
		url: row.url,
		routeId: bookmarkId(userId, originalUrl).value,
		originalUrl,
		...stubMetadataFor(new URL(originalUrl).hostname),
		wordCount: 0,
		estimatedReadTime: calculateReadTime(0),
	});
}

export function savedBookmarkFromRow(row: unknown, userId: UserId): SavedArticle {
	const membership = UserArticleRow.parse(row);
	return toSavedArticle(privateArticle(membership, userId), { ...membership, userId });
}

function toSavedArticle(
	article: z.infer<typeof ArticleRow>,
	userArticle: z.infer<typeof UserArticleRow>,
): SavedArticle {
	const destinationUrl = articleDestinationUrl({ url: article.originalUrl, displayUrl: article.displayUrl });
	return {
		id: article.routeId,
		...(userArticle.bookmark ? { bookmark: userArticle.bookmark } : {}),
		userId: userArticle.userId,
		url: article.originalUrl,
		destinationUrl,
		metadata: articleDisplayMetadata({
			url: article.originalUrl,
			destinationUrl,
			title: article.title,
			siteName: article.siteName,
			excerpt: article.excerpt,
			wordCount: article.wordCount,
			imageUrl: article.imageUrl,
			publishedOn: article.publishedOn,
			viewer: viewerFor(userArticle.userId),
			ownerUserId: article.ownerUserId,
		}),
		content: isUnverifiedWrapperContent(article) ? undefined : article.content,
		servedBody: servedBodyOf(article),
		estimatedReadTime: article.estimatedReadTime,
		status: userArticle.status,
		savedAt: new Date(userArticle.savedAt),
		...(userArticle.bulkSave ? { bulkSave: true as const } : {}),
		lastSummaryOpenedAt: toOptionalDate(userArticle.lastSummaryOpenedAt),
		lastSummaryClosedAt: toOptionalDate(userArticle.lastSummaryClosedAt),
		restoredAt: toOptionalDate(userArticle.restoredAt),
		statusRevision: userArticle.statusRevision,
		personalDecision: userArticle.personalDecision,
		personalPickedAt: toOptionalDate(userArticle.personalPickedAt),
		...(userArticle.personalScope === personalReadlistPartition(userArticle.userId, "uncertain", userArticle.status) ? { personalReviewPending: true as const } : {}),
		readAt: toOptionalDate(userArticle.readAt),
		viewedAt: toOptionalDate(userArticle.viewedAt),
		contentFetchedAt: toOptionalDate(article.contentFetchedAt),
		provenance: userArticle.provenance,
		...(userArticle.emailSenders?.size ? { emailSenders: [...userArticle.emailSenders].sort() } : {}),
		suggestionAttribution: userArticle.suggestionAttribution,
		relatedDismissedAt: toOptionalDate(userArticle.relatedDismissedAt),
		relatedDismissedSuggestionId: userArticle.relatedDismissedSuggestionId,
		media: article.media,
		processingNotice: article.processingNotice,
		ownerUserId: article.ownerUserId,
		enclosure: article.enclosure,
		ocrPagesHold: userArticle.ocrPagesHold && { ...userArticle.ocrPagesHold, retryAt: new Date(userArticle.ocrPagesHold.retryAt) },
	};
}

function storedTextOf(source: {
	article: SavedArticle;
	stored: z.infer<typeof StoredArticleRow> | undefined;
	userId: UserId;
	highlights: readonly Highlight[];
	generatedContent: GeneratedContentAccess;
}): SearchableText {
	const { article, stored, userId, highlights, generatedContent } = source;
	const viewer = viewerFor(userId);
	return searchableTextOf({
		article,
		highlights,
		summary: shownSummary({ url: article.url, viewer, generatedContent, ...storedSummaryOf(stored) }),
		words: storedArticleWords({
			url: article.url,
			words: stored?.searchWords,
			wordsHash: stored?.searchWordsHash,
			canonicalContentHash: stored?.canonicalContentHash,
			wordCount: article.metadata.wordCount,
			servedBody: article.servedBody,
			viewer,
			ownerUserId: article.ownerUserId,
		}),
	});
}

interface DiscoveredArticles {
	found: { article: SavedArticle; text: SearchableText }[];
	textMatches: number;
	terms: readonly string[];
	fetchedShared: number;
}

export function initDynamoDbSavedArticleStore(deps: {
	client: DynamoDBDocumentClient;
	tableName: string;
	userArticlesTableName: string;
	rateLimitsTableName?: string;
	logger: Logger;
	now: () => Date;
}): {
	readPersonalDecision: ReadPersonalDecision;
	changePersonalPick: ChangePersonalPick;
	saveArticle: SaveArticle;
	saveArticleKeepingPosition: SaveArticle;
	allocateSavedAt: AllocateSavedAt;
	allocateSavedAtSequence: AllocateSavedAtSequence;
	findSavedUrls: FindSavedUrls;
	saveArticleGlobally: SaveArticleGlobally;
	findArticleById: FindArticleById;
	findArticleByUrl: FindArticleByUrl;
	findArticleUrlById: FindArticleUrlById;
	findArticlesByUser: FindArticlesByUser;
	findArticlesAcrossReadlists: FindArticlesAcrossReadlists;
	findPersonalLibrary: FindPersonalLibrary;
	countArticlesByUser: CountArticlesByUser;
	deleteArticle: DeleteArticle;
	deleteAllUserArticles: DeleteAllUserArticles;
	listUserArticleUrls: ListUserArticleUrls;
	updateArticleStatus: UpdateArticleStatus;
	findArticleFreshness: FindArticleFreshness;
	findArticleCrawlVersions: FindArticleCrawlVersions;
	markArticleViewed: MarkArticleViewed;
	markSummaryToggled: MarkSummaryToggled;
	markRelatedDismissed: MarkRelatedDismissed;
	markOcrPagesHeld: MarkOcrPagesHeld;
	markReaderReadyEmailSent: MarkReaderReadyEmailSent;
	markSavesInWeeklyBook: MarkSavesInWeeklyBook;
	findUnreadSavesForDigest: FindUnreadSavesForDigest;
	readContent: ContentProvider;
	saveReadlistArticle: SaveReadlistArticle;
	saveArticleAsRequested: SaveArticleAsRequested;
	saveReadlistArticleAsRequested: SaveReadlistArticleAsRequested;
	findReadlistArticles: FindReadlistArticles;
	countReadlistArticles: CountReadlistArticles;
	findSearchableText: FindSearchableText;
	findReadlistArticleById: FindReadlistArticleById;
	updateArticleStatusAcrossReadlists: UpdateArticleStatusAcrossReadlists;
	deleteReadlistArticle: DeleteReadlistArticle;
	purgeReadlistArticle: PurgeReadlistArticle;
	findReadlistFiling: FindReadlistFiling;
	findReadlistRemoval: FindReadlistRemoval;
	findSmartMatchRevisions: FindSmartMatchRevisions;
	recordSmartMatchRevision: RecordSmartMatchRevision;
	fileIntoLiveReadlist: FileIntoLiveReadlist;
	recordEmailSender: RecordEmailSender;
	fileSmartReadlistMatch: FileSmartReadlistMatch;
	completeSmartReadlistFiling: CompleteSmartReadlistFiling;
	markReadlistArticleViewed: MarkReadlistArticleViewed;
	listUserSavesForUrl: ListUserSavesForUrl;
	countSmartReadlistArticles: CountSmartReadlistArticles;
	listUserSavesForUrls: ListUserSavesForUrls;
	assignSavedArticleToReadlist: AssignSavedArticleToReadlist;
	moveReadlistArticles: MoveReadlistArticles;
} {
	const { client, tableName, userArticlesTableName, logger, now } = deps;

	const articles = defineDynamoTable({ client, tableName, schema: ArticleRow });
	const storedArticles = defineDynamoTable({ client, tableName, schema: StoredArticleRow });
	const bookmarks = defineDynamoTable({ client, tableName: userArticlesTableName, schema: BookmarkRow });
	const unverifiedArticles = defineDynamoTable({ client, tableName, schema: UnverifiedArticleRow });
	const articleContent = defineDynamoTable({ client, tableName, schema: ArticleContentRow });
	const articleFreshness = defineDynamoTable({ client, tableName, schema: ArticleFreshnessRow });
	const articleCrawlVersions = defineDynamoTable({ client, tableName, schema: ArticleCrawlVersionsRow });
	const userArticles = defineDynamoTable({
		client,
		tableName: userArticlesTableName,
		schema: UserArticleRow,
	});
	const { listArticleHighlights, listAllUserHighlights } = initDynamoDbHighlights({ client, userArticlesTableName });
	const removalRows = defineDynamoTable({ client, tableName: userArticlesTableName, schema: z.object({ userId: z.string(), url: z.string() }) });
	const saveCursors = defineDynamoTable({
		client,
		tableName: userArticlesTableName,
		schema: SaveCursorRow,
	});
	const readlistFitOverrideRows = defineDynamoTable({
		client,
		tableName: userArticlesTableName,
		schema: z.object({ userId: z.string(), url: z.string() }),
	});

	const HeldLinkKeyRow = z.object({ userId: z.string(), url: z.string(), removedUrl: z.string() });
	const heldLinkRows = defineDynamoTable({ client, tableName: userArticlesTableName, schema: HeldLinkKeyRow });

	const forEachHeldLinkRowPage = (
		userId: UserId,
		onPage: (rows: z.infer<typeof HeldLinkKeyRow>[]) => Promise<void>,
	): Promise<void> =>
		forEachQueryPage(
			heldLinkRows,
			{
				KeyConditionExpression: "userId = :userId",
				ExpressionAttributeValues: { ":userId": removedLinksPartition(userId) },
				ProjectionExpression: "userId, #url, removedUrl",
				ExpressionAttributeNames: { "#url": "url" },
			},
			onPage,
		);

	const claimWallClockSpan = async (userId: UserId, span: { nowMs: number; endMs: number }): Promise<{ Attributes?: z.infer<typeof SaveCursorRow> }> =>
		saveCursors.update({
			Key: { userId, url: saveCursorUrl(userId) },
			UpdateExpression: "SET savedAtCursorMs = :endMs",
			ConditionExpression: "attribute_not_exists(savedAtCursorMs) OR savedAtCursorMs < :nowMs",
			ExpressionAttributeValues: { ":endMs": span.endMs, ":nowMs": span.nowMs },
			ReturnValues: "UPDATED_NEW",
		});

	const allocateSavedAtSequence: AllocateSavedAtSequence = async ({ userId, count }) => {
		assert(count > 0, "a savedAt sequence allocates at least one instant");
		const nowMs = now().getTime();
		const endMs = nowMs + count - 1;
		const ascendingFrom = (end: number): Date[] =>
			Array.from({ length: count }, (_, i) => new Date(end - count + 1 + i));
		const claimed = await writeIfCondition(() => claimWallClockSpan(userId, { nowMs, endMs }));
		if (claimed.kind === "written") return ascendingFrom(endMs);
		const advanced = await writeIfCondition(() =>
			saveCursors.update({
				Key: { userId, url: saveCursorUrl(userId) },
				UpdateExpression: "ADD savedAtCursorMs :count",
				ConditionExpression: "attribute_exists(savedAtCursorMs)",
				ExpressionAttributeValues: { ":count": count },
				ReturnValues: "UPDATED_NEW",
			}),
		);
		if (advanced.kind === "condition-failed") {
			await claimWallClockSpan(userId, { nowMs, endMs });
			return ascendingFrom(endMs);
		}
		assertItem(advanced.result.Attributes, "cursor advance must return the advanced cursor");
		return ascendingFrom(advanced.result.Attributes.savedAtCursorMs);
	};

	const allocateSavedAt: AllocateSavedAt = async ({ userId }) => {
		const [instant] = await allocateSavedAtSequence({ userId, count: 1 });
		assert(instant, "a one-instant sequence yields exactly one instant");
		return instant;
	};

	const findSavedUrls: FindSavedUrls = async ({ userId, urls }) => {
		const saved = await findSavedMemberships(deps, { userId, urls, partitions: [userId] });
		return urls.filter(url => saved.get(url)?.length);
	};

	async function findArticleByRouteId(routeId: ReaderArticleHashId): Promise<z.infer<typeof ArticleRow> | null> {
		const { items } = await articles.query({
			IndexName: "routeId-index",
			KeyConditionExpression: "routeId = :routeId",
			ExpressionAttributeValues: { ":routeId": routeId.value },
			Limit: 1,
		});
		return items[0] ?? null;
	}

	async function findUserArticle(partition: string, url: string): Promise<z.infer<typeof UserArticleRow> | null> {
		if (!fitsUserArticleSortKey(url)) return null;
		const row = await userArticles.get({ userId: partition, url }, { consistentRead: true });
		return row ?? null;
	}

	async function recentlySaved(userId: UserId, nowMs: number) {
		const cursor = await saveCursors.get({ userId, url: saveCursorUrl(userId) }, { consistentRead: true });
		return cursor !== undefined && cursor.savedAtCursorMs >= nowMs - RECENT_SAVE_WINDOW_MS;
	}

	async function recentRouteKey(partition: string, userId: UserId, id: ReaderArticleHashId) {
		const nowMs = now().getTime();
		if (!await recentlySaved(userId, nowMs)) return undefined;
		let start: Record<string, unknown> | undefined;
		do {
			const page = await removalRows.query({
				KeyConditionExpression: "userId = :partition",
				FilterExpression: "savedAt >= :cutoff AND attribute_exists(#status) AND attribute_not_exists(bookmark)",
				ProjectionExpression: "userId, #url",
				ExpressionAttributeNames: { "#url": "url", "#status": "status" },
				ExpressionAttributeValues: { ":partition": partition, ":cutoff": new Date(nowMs - RECENT_SAVE_WINDOW_MS).toISOString() },
				ConsistentRead: true,
				ExclusiveStartKey: start,
			});
			const match = page.items.find(row => ReaderArticleHashId.fromResourceUniqueId(row.url).value === id.value);
			if (match) return match.url;
			start = page.lastEvaluatedKey;
		} while (start);
		return undefined;
	}

	async function ownerRoute(partition: string, userId: UserId, id: ReaderArticleHashId) {
		const article = await findArticleByRouteId(id);
		if (article) return { article };
		const row = await bookmarks.get({ userId: partition, url: bookmarkKeyForId(id) }, { consistentRead: true });
		if (row && !row.bookmarkTarget) {
			const membership = UserArticleRow.parse(row);
			return { article: privateArticle(membership, userId), membership };
		}
		const key = row?.bookmarkTarget ?? await recentRouteKey(partition, userId, id);
		if (!key) return null;
		const target = await articles.get({ url: key }, { consistentRead: true });
		if (!target) return null;
		const membership = await findUserArticle(partition, key);
		return membership ? { article: target, membership } : null;
	}

	const membershipForUrl = initMembershipForUrl(deps);

	const upsertArticleRowWhen = async ({
		params,
		condition,
		conditionValues,
	}: {
		params: Parameters<SaveArticleGlobally>[0];
		condition: string;
		conditionValues: Record<string, string>;
	}): Promise<{ created: boolean }> => {
		const articleResourceUniqueId = ArticleResourceUniqueId.parse(params.url);
		const routeId = ReaderArticleHashId.from(params.url);

		const outcome = await writeIfCondition(() =>
			articles.update({
				Key: { url: articleResourceUniqueId.value },
				UpdateExpression: `SET routeId = :routeId, originalUrl = :originalUrl, title = :title, siteName = :siteName, excerpt = :excerpt, wordCount = :wordCount, imageUrl = :imageUrl, publishedOn = :publishedOn, estimatedReadTime = :estimatedReadTime, savedAt = :savedAt ADD contentSelectionRevision :one REMOVE ${[...CONTENT_BEARING_COLUMNS.filter((column) => column !== "imageUrl" && column !== "publishedOn"), "purgedAt", "crawlStatus", "summaryStatus", "summarySkippedReason", "readerAvailableAt"].join(", ")}`,
				ExpressionAttributeValues: {
					":routeId": routeId.value,
					":originalUrl": params.url,
					":title": params.metadata.title,
					":siteName": params.metadata.siteName,
					":excerpt": params.metadata.excerpt,
					":wordCount": params.metadata.wordCount,
					":imageUrl": params.metadata.imageUrl ?? null,
					":publishedOn": params.metadata.publishedOn ?? null,
					":estimatedReadTime": params.estimatedReadTime,
					":savedAt": params.savedAt.toISOString(),
					":one": 1,
					...conditionValues,
				},
				ConditionExpression: condition,
				ExpressionAttributeNames: { "#url": "url" },
			}),
		);
		if (outcome.kind === "condition-failed") return { created: false };
		return { created: true };
	};

	const saveArticleGlobally: SaveArticleGlobally = (params) =>
		upsertArticleRowWhen({
			params,
			condition: "attribute_not_exists(#url) OR attribute_exists(purgedAt)",
			conditionValues: {},
		});

	const bumpSharedArticle = async (url: string, savedAt: Date) => {
		await writeIfCondition(() =>
			articles.update({
				Key: { url },
				UpdateExpression: "SET savedAt = :savedAt",
				ConditionExpression: "attribute_exists(#url)",
				ExpressionAttributeNames: { "#url": "url" },
				ExpressionAttributeValues: {
					":savedAt": savedAt.toISOString(),
				},
			}),
		);
	};

	const bumpArticleSavedAt: BumpArticleSavedAt = params => bumpSharedArticle(ArticleResourceUniqueId.parse(params.url).value, params.savedAt);

	type UserRowSaveParams = Omit<SaveArticleParams, "saveTrigger">;
	type UserRowWritten = { createdUserArticle: boolean; wroteUserArticle: boolean; inferenceEnabled?: boolean; priorInferred?: boolean };
	type UserRowWrite = {
		params: UserRowSaveParams;
		condition: string;
		conditionValues: Record<string, string>;
		conditionNames: Record<string, string>;
	};

	const commitMembership = initCommitMembership(deps);
	const userRowUpdate = ({
		partition,
		params,
		condition,
		conditionValues,
		conditionNames,
		provenance,
		stampHandPicked,
	}: UserRowWrite & { partition: string; provenance: "set" | "keep"; stampHandPicked: boolean }) => {
		const articleResourceUniqueId = ArticleResourceUniqueId.parse(params.url);
		const sets = [
			"savedAt = :savedAt",
			...(params.bulkSave ? ["bulkSave = :bulk"] : []),
			...(provenance === "set" ? ["provenance = :provenance"] : []),
			"#status = if_not_exists(#status, :unread)",
			...(params.suggestionAttribution === undefined
				? []
				: ["suggestionAttribution = if_not_exists(suggestionAttribution, :attribution)"]),
			...(stampHandPicked ? ["handPickedAt = if_not_exists(handPickedAt, :savedAt)"] : []),
		];
		return {
			Key: { userId: partition, url: articleResourceUniqueId.value },
			UpdateExpression: `SET ${sets.join(", ")}`,
			ConditionExpression: condition,
			ExpressionAttributeNames: { "#status": "status", ...conditionNames },
			ExpressionAttributeValues: {
				":savedAt": params.savedAt.toISOString(),
				...(params.bulkSave ? { ":bulk": true } : {}),
				...(provenance === "set" ? { ":provenance": params.provenance } : {}),
				":unread": "unread",
				...(params.suggestionAttribution === undefined
					? {}
					: { ":attribution": params.suggestionAttribution }),
				...conditionValues,
			},
		};
	};

	const isPrivateUploadKey = (key: string) => key.startsWith(`${PRIVATE_ITEM_HOST}/`);

	const updateUserRow = async (
		write: UserRowWrite & { provenance: "set" | "keep"; stampHandPicked: boolean },
	): Promise<UserRowWritten & { oldItem?: Record<string, unknown> }> => {
		const { params, condition, provenance } = write;
		const { userId } = params;
		const update = userRowUpdate({ ...write, partition: userId });
		const { url: key } = update.Key;
		const canonicalOrigin = params.personalPick ? new Date(params.personalPick.requestedAt).toISOString() : params.requestedAt?.toISOString();
		const privateUpload = isPrivateUploadKey(key);
		for (let attempt = 0; ; attempt++) {
			if (attempt === 8) throw new Error("The canonical membership changed during each save attempt");
			const [revision, marker] = await Promise.all([
				activeHandPickedRevision(client, userArticlesTableName, userId),
				readDecisionMarker(client, userArticlesTableName, userId, key),
			]);
			if (!revision && !marker?.personalDecision) break;
			const prior = await userArticles.get(update.Key, { consistentRead: true });
			const source = provenance === "keep" ? prior?.provenance : params.provenance;
			const choice = marker?.personalDecision ?? prior?.personalDecision;
			const infer = !prior?.personalPickedAt && !choice && revision !== undefined &&
				(qualifiesForHandPicked(prior?.provenance) || qualifiesForHandPicked(source));
			const recreatePick = !prior && marker?.personalDecisionPicked;
			const fields = {
				...(!prior && choice ? { personalDecision: choice } : {}),
				...(infer || recreatePick ? pickedFields({ userId, url: key, status: prior?.status ?? "unread",
					readAt: prior?.readAt, savedAt: prior?.savedAt ?? params.savedAt.toISOString(),
					admittedAt: now().toISOString(), unreadOrderAt: prior?.savedAt ?? params.savedAt.toISOString() }) : {}),
				...(infer ? { personalInferenceRevision: revision, ...(prior?.personalScope ? { personalPreviouslyUncertain: true } : {}) } : {}),
			};
			const set = Object.entries(fields).map(([name]) => `${name} = :${name}`);
			const fence = decisionFence(marker?.personalDecision);
			const compare = ["savedAt", "provenance", "status", "readAt", "personalPickedAt", "personalDecision", "personalScope"] as const;
			const checks = compare.map(field => prior?.[field] === undefined
				? `(attribute_not_exists(#prior${field}) OR attribute_type(#prior${field}, :nullType))` : `#prior${field} = :prior${field}`);
			const priorValues = Object.fromEntries(compare.filter(field => prior?.[field] !== undefined).map(field => [`:prior${field}`, prior?.[field]]));
			try {
				await commitMembership([
					{ ConditionCheck: { TableName: userArticlesTableName, Key: canonicalRemovalKey(userId, key),
						ConditionExpression: [fence.ConditionExpression, ...(canonicalOrigin ? ["(attribute_not_exists(removedAt) OR removedAt < :origin)"] : []),
							...(privateUpload ? ["attribute_not_exists(privateReleaseClaim)"] : [])].join(" AND "),
						ExpressionAttributeValues: { ...fence.ExpressionAttributeValues, ...(canonicalOrigin ? { ":origin": canonicalOrigin } : {}) },
						ReturnValuesOnConditionCheckFailure: "ALL_OLD" } },
					{ Update: { ...update, TableName: userArticlesTableName,
						UpdateExpression: [update.UpdateExpression, ...set].join(", "),
						ConditionExpression: [`(${condition})`, ...checks].join(" AND "),
						ExpressionAttributeNames: { ...update.ExpressionAttributeNames, ...Object.fromEntries(compare.map(field => [`#prior${field}`, field])) },
						ExpressionAttributeValues: { ...update.ExpressionAttributeValues, ...priorValues,
							...(compare.some(field => prior?.[field] === undefined) ? { ":nullType": "NULL" } : {}),
							...Object.fromEntries(Object.entries(fields).map(([name,value]) => [`:${name}`, value])) },
						ReturnValuesOnConditionCheckFailure: "ALL_OLD" } },
					...(infer ? [handPickedRolloutCheck(userArticlesTableName, userId, revision)] : []),
				], userId, prior ? undefined : params.dailySaveCharge);
				return { createdUserArticle: !prior, wroteUserArticle: true, inferenceEnabled: Boolean(revision), priorInferred: Boolean(prior?.personalInferenceRevision) };
			} catch (error) {
				if (!(error instanceof TransactionCanceledException)) throw error;
				const reasons = error.CancellationReasons;
				if (reasons?.[0]?.Code === "ConditionalCheckFailed") {
					const found = z.object({ removedAt: z.object({ S: z.string() }).optional(), privateReleaseClaim: z.unknown().optional() }).parse(reasons[0].Item ?? {});
					if ((canonicalOrigin && found.removedAt && found.removedAt.S >= canonicalOrigin) || (privateUpload && found.privateReleaseClaim)) throw new ArticlePurgedAfterRequest(params.url);
					continue;
				}
				if (reasons?.[2]?.Code === "ConditionalCheckFailed" || reasons?.some(reason => reason.Code === "TransactionConflict")) continue;
				if (reasons?.[1]?.Code !== "ConditionalCheckFailed") throw error;
				const current = await userArticles.get(update.Key, { consistentRead: true });
				if (compare.some(field => JSON.stringify(current?.[field]) !== JSON.stringify(prior?.[field]))) continue;
				return { createdUserArticle: false, wroteUserArticle: false, inferenceEnabled: Boolean(revision), oldItem: reasons[1].Item };
			}
		}
		if (canonicalOrigin || privateUpload) {
			const newerThanRemoval = "attribute_not_exists(removedAt) OR removedAt < :origin";
			const releaseUnclaimed = "attribute_not_exists(privateReleaseClaim)";
			const canSave = canonicalOrigin && privateUpload ? `(${newerThanRemoval}) AND ${releaseUnclaimed}` :
				canonicalOrigin ? newerThanRemoval : releaseUnclaimed;
			for (let attempt = 0; attempt < 8; attempt++) {
				const prior = await userArticles.get(update.Key, { consistentRead: true });
				try {
					await commitMembership([
						{ ConditionCheck: {
							TableName: userArticlesTableName,
							Key: canonicalRemovalKey(userId, key),
							ConditionExpression: canSave,
							...(canonicalOrigin ? { ExpressionAttributeValues: { ":origin": canonicalOrigin } } : {}),
						} },
						{ Update: {
							TableName: userArticlesTableName, ...update,
							ConditionExpression: `(${condition}) AND attribute_${prior ? "exists" : "not_exists"}(savedAt)`,
							ReturnValuesOnConditionCheckFailure: "ALL_OLD",
						} },
					], userId, prior ? undefined : params.dailySaveCharge);
					return { createdUserArticle: !prior, wroteUserArticle: true };
				} catch (error) {
					if (!(error instanceof TransactionCanceledException)) throw error;
					const reasons = error.CancellationReasons;
					if (reasons?.[0]?.Code === "ConditionalCheckFailed") throw new ArticlePurgedAfterRequest(params.url);
					if (reasons?.[1]?.Code !== "ConditionalCheckFailed") throw error;
					const oldItem = reasons[1].Item;
					if (Boolean(oldItem) !== Boolean(prior)) continue;
					return { createdUserArticle: false, wroteUserArticle: false, oldItem };
				}
			}
			throw new Error("The canonical save changed during each attempt");
		}
		const outcome = await writeIfCondition(() => userArticles.update({
			...update, ReturnValues: "ALL_OLD", ReturnValuesOnConditionCheckFailure: "ALL_OLD",
		}));
		if (outcome.kind === "condition-failed") {
			return { createdUserArticle: false, wroteUserArticle: false, oldItem: outcome.oldItem };
		}
		return { createdUserArticle: outcome.result.Attributes === undefined, wroteUserArticle: true };
	};

	const stampHandPickedIfRowExists = async ({
		partition,
		url,
		at,
	}: { partition: string; url: string; at: Date }): Promise<void> => {
		await writeIfCondition(() =>
			userArticles.update({
				Key: { userId: partition, url: ArticleResourceUniqueId.parse(url).value },
				UpdateExpression: "SET handPickedAt = if_not_exists(handPickedAt, :at)",
				ConditionExpression: "attribute_exists(savedAt)",
				ExpressionAttributeValues: { ":at": at.toISOString() },
			}),
		);
	};

	const addEmailSendersIfRowExists = async ({
		partition,
		url,
		senders,
	}: { partition: string; url: string; senders: ReadonlySet<string> }): Promise<void> => {
		const added = new Set([...senders].filter((sender) => sender !== ""));
		if (added.size === 0) return;
		const { key } = await membershipForUrl(decodeUserArticlePartition(partition).userId, url, partition);
		await writeIfCondition(() =>
			userArticles.update({
				Key: { userId: partition, url: key },
				UpdateExpression: "ADD emailSenders :sender",
				ConditionExpression: "attribute_exists(savedAt)",
				ExpressionAttributeValues: { ":sender": added },
			}),
		);
	};

	const stampEmailSenderOfSave = ({ partition, url, provenance }: { partition: string; url: string; provenance: SaveProvenance }): Promise<void> =>
		provenance.kind === "email"
			? addEmailSendersIfRowExists({ partition, url, senders: new Set([provenance.senderEmail]) })
			: Promise.resolve();

	const writeUserRowBySaveTrigger: Record<SaveTrigger, (write: UserRowWrite) => Promise<UserRowWritten>> = {
		manual: async (write) => {
			const written = await updateUserRow({ ...write, provenance: "set", stampHandPicked: true });
			if (!written.wroteUserArticle) {
				await stampHandPickedIfRowExists({ partition: write.params.userId, url: write.params.url, at: write.params.savedAt });
			}
			return written;
		},
		automatic: async (write) => {
			const conditionValues = { ...write.conditionValues, ...PROTECTED_USER_ROW_VALUES };
			const conditionNames = { ...write.conditionNames, "#kind": "kind" };
			const restamped = await updateUserRow({
				...write,
				condition: `(${write.condition}) AND NOT ${PROTECTED_USER_ROW}`,
				conditionValues,
				conditionNames,
				provenance: "set",
				stampHandPicked: false,
			});
			if (restamped.wroteUserArticle) return restamped;
			if (restamped.oldItem === undefined || !isProtectedAgainstAutomaticSave(restamped.oldItem)) return restamped;
			const kept = await updateUserRow({
				...write,
				condition: `(${write.condition}) AND attribute_exists(savedAt) AND ${PROTECTED_USER_ROW}`,
				conditionValues,
				conditionNames,
				provenance: "keep",
				stampHandPicked: false,
			});
			return { createdUserArticle: false, wroteUserArticle: kept.wroteUserArticle, inferenceEnabled: kept.inferenceEnabled, priorInferred: kept.priorInferred };
		},
	};

	const writeUserArticleUnlessConditionLost = async ({
		saveTrigger,
		...write
	}: UserRowWrite & { saveTrigger: SaveTrigger }): Promise<UserRowWritten> => {
		const written = await writeUserRowBySaveTrigger[saveTrigger](write);
		await stampEmailSenderOfSave({ partition: write.params.userId, url: write.params.url, provenance: write.params.provenance });
		return written;
	};

	const openCheckOf = (partition: string) => {
		const { userId, readlist } = decodeUserArticlePartition(partition);
		assert(readlist, "only a named readlist can be closed");
		return { ConditionCheck: readlistOpenCheck({ tableName: userArticlesTableName, userId, readlist }) };
	};

	const conditionFailed = (reason: CancellationReason | undefined) => reason?.Code === "ConditionalCheckFailed";

	const writeReadlistRow = async (
		partition: string,
		write: UserRowWrite,
	): Promise<{ outcome: "saved"; createdUserArticle: boolean; wroteUserArticle: boolean } | { outcome: "readlist-gone" }> => {
		const { params, condition } = write;
		const update = userRowUpdate({ ...write, partition, provenance: "set", stampHandPicked: false });
		for (let attempt = 0; attempt < 8; attempt++) {
			const prior = await userArticles.get(update.Key, { consistentRead: true });
			const written = await transactWithConflictRetry<"readlist-gone" | "newer-row-won" | "row-changed">({
				client,
				delay,
				maxAttempts: 8,
				input: { TransactItems: [
					openCheckOf(partition),
					{ Update: {
						TableName: userArticlesTableName, ...update,
						ConditionExpression: `(${condition}) AND attribute_${prior ? "exists" : "not_exists"}(savedAt)`,
						ReturnValuesOnConditionCheckFailure: "ALL_OLD",
					} },
					...(isPrivateUploadKey(update.Key.url) ? [{ ConditionCheck: {
						TableName: userArticlesTableName,
						Key: canonicalRemovalKey(params.userId, update.Key.url),
						ConditionExpression: "attribute_not_exists(privateReleaseClaim)",
					} }] : []),
				] },
				onCancelled: async ([open, row, release]) => {
					if (conditionFailed(open)) return { handled: true, value: "readlist-gone" };
					if (conditionFailed(release)) throw new ArticlePurgedAfterRequest(params.url);
					if (!row || !conditionFailed(row)) return { handled: false };
					return { handled: true, value: Boolean(row.Item) === Boolean(prior) ? "newer-row-won" : "row-changed" };
				},
			});
			if (written.kind === "decided" && written.value === "readlist-gone") return { outcome: "readlist-gone" };
			if (written.kind === "decided" && written.value === "row-changed") continue;
			await stampEmailSenderOfSave({ partition, url: params.url, provenance: params.provenance });
			const wroteUserArticle = written.kind === "written";
			return { outcome: "saved", createdUserArticle: wroteUserArticle && !prior, wroteUserArticle };
		}
		throw new Error("The readlist's copy changed during each save attempt");
	};

	const readPersonalDecision: ReadPersonalDecision = async ({ userId, url }) => {
		const { key, missingLegacyKey } = await membershipForUrl(userId, url);
		const decisionKey = missingLegacyKey ?? key;
		const marker = await readDecisionMarker(client, userArticlesTableName, userId, decisionKey);
		if (marker?.personalDecision) return marker.personalDecision;
		return (await findUserArticle(userId, decisionKey))?.personalDecision ?? null;
	};

	const changePersonalPick = async ({ userId, url, picked, request, keepPosition, lostSave }: Parameters<ChangePersonalPick>[0] & { keepPosition?: boolean; lostSave?: boolean }): ReturnType<ChangePersonalPick> => {
		const requestedAt = new Date(request.requestedAt).toISOString();
		for (let attempt = 0; attempt < 8; attempt++) {
			const key = { userId, url: (await membershipForUrl(userId, url)).key };
			const row = await userArticles.get(key, { consistentRead: true });
			if (row === undefined) return "missing";
			if (lostSave && (row.savedAt >= requestedAt || !qualifiesForHandPicked(row.provenance) || (row.personalInferenceRevision && request.observedDecision === undefined))) return "superseded";
			if (keepPosition && (row.savedAt > requestedAt || (row.readAt !== undefined && row.readAt > requestedAt))) return "superseded";
			const marker = await readDecisionMarker(client, userArticlesTableName, userId, key.url);
			const latest = marker?.personalDecision ?? row.personalDecision;
			const decision = nextPersonalDecision({ latest, picked, request, currentlyPicked: Boolean(marker?.personalDecisionPicked ?? row.personalPickedAt) });
			if (!decision) return "superseded";
			const fence = decisionFence(marker?.personalDecision);
			const pickedAt = row.personalPickedAt ?? now().toISOString();
			const orderAt = row.status === "read" ? row.readAt ?? row.savedAt : row.personalUnreadOrderAt ?? pickedAt;
			const update = {
				Key: key,
				ConditionExpression: [
					"savedAt = :saved AND #status = :status",
					decisionFence(row.personalDecision).ConditionExpression,
					...(lostSave ? ["provenance = :storedSource"] : []),
					row.personalPickedAt === undefined ? "(attribute_not_exists(personalPickedAt) OR attribute_type(personalPickedAt, :nullField))" : "personalPickedAt = :wasPicked",
					row.readAt === undefined ? "(attribute_not_exists(readAt) OR attribute_type(readAt, :nullField))" : "readAt = :read",
				].join(" AND "),
				UpdateExpression: picked
					? "SET personalDecision = :decision, personalPickedAt = :picked, personalScope = :scope, personalOrder = :order REMOVE personalInferenceRevision, personalPreviouslyUncertain"
					: "SET personalDecision = :decision REMOVE personalPickedAt, personalScope, personalOrder, personalInferenceRevision, personalPreviouslyUncertain, personalUnreadOrderAt",
				ExpressionAttributeNames: { "#status": "status" },
				ExpressionAttributeValues: {
					":decision": decision,
					":saved": row.savedAt,
					...(row.personalPickedAt ? { ":wasPicked": row.personalPickedAt } : {}),
					...(lostSave ? { ":storedSource": row.provenance } : {}),
					":status": row.status,
					...decisionFence(row.personalDecision).ExpressionAttributeValues,
					...(row.personalPickedAt === undefined || row.readAt === undefined ? { ":nullField": "NULL" } : {}),
					...(row.readAt === undefined ? {} : { ":read": row.readAt }),
					...(picked ? {
						":picked": pickedAt,
						":scope": personalReadlistPartition(userId, "picked", row.status),
						":order": personalReadlistOrder(orderAt, membershipId(row, userId)),
					} : {}),
				},
			};
			try {
				await client.send(new TransactWriteCommand({ TransactItems: [
					{ Update: {
						TableName: userArticlesTableName,
						Key: canonicalRemovalKey(userId, key.url),
						UpdateExpression: "SET personalDecision = :choice, personalDecisionPicked = :on",
						ConditionExpression: `(attribute_not_exists(removedAt) OR removedAt < :origin) AND ${fence.ConditionExpression}`,
						ExpressionAttributeValues: { ":origin": requestedAt, ":choice": decision, ":on": picked, ...fence.ExpressionAttributeValues },
					} },
					{ Update: { TableName: userArticlesTableName, ...update } },
				] }));
				return "updated";
			} catch (error) {
				if (!(error instanceof TransactionCanceledException)) throw error;
				if (error.CancellationReasons?.some(reason => reason.Code === "TransactionConflict")) continue;
				if (error.CancellationReasons?.[0]?.Code === "ConditionalCheckFailed") return "superseded";
				if (error.CancellationReasons?.[1]?.Code !== "ConditionalCheckFailed") throw error;
			}
		}
		throw new Error("The saved article kept changing during the membership update");
	};

	const readBackSave = async ({
		partition,
		params,
		written,
		keepPosition,
		storedKey,
	}: {
		partition: string;
		params: UserRowSaveParams;
		written: UserRowWritten;
		keepPosition?: boolean;
		storedKey?: string;
	}): ReturnType<SaveArticle> => {
		const pick = params.personalPick && (params.bulkSave
			? written.inferenceEnabled ? undefined : { ...params.personalPick, observedDecision: null }
			: params.personalPick);
		if (pick && partition === params.userId && (!written.priorInferred || pick.observedDecision !== undefined) && (written.wroteUserArticle || (!params.bulkSave && (!keepPosition || pick.observedDecision !== undefined)))) {
			await changePersonalPick({ userId: params.userId, url: params.url, picked: true, request: pick, keepPosition: !written.wroteUserArticle && keepPosition, lostSave: !written.wroteUserArticle && !keepPosition });
		}
		const key = storedKey ?? ArticleResourceUniqueId.parse(params.url).value;
		// Strongly-consistent read-your-writes: a default eventually-consistent read
		// can miss the row we just wrote and trip the asserts below on an otherwise
		// successful save. ConsistentRead makes both reflect the writes above.
		const [article, userArticle] = await Promise.all([
			articles.get({ url: key }, { consistentRead: true }),
			userArticles.get({ userId: partition, url: key }, { consistentRead: true }),
		]);
		assertItem(article, "article must exist immediately after save");
		if (!userArticle && params.resolvingBookmark) throw new ArticlePurgedAfterRequest(params.url);
		assertItem(userArticle, "user article must exist immediately after save");

		return {
			saved: toSavedArticle(article, { ...userArticle, userId: params.userId }),
			createdUserArticle: written.createdUserArticle, wroteUserArticle: written.wroteUserArticle, notFiledInto: [],
		};
	};

	const SAVED_BEFORE = "attribute_not_exists(savedAt) OR savedAt < :savedAt";

	const touchSharedArticle = async (params: UserRowSaveParams) => {
		const globallySavedAt = now();
		const { created } = await saveArticleGlobally({
			url: params.url,
			metadata: params.metadata,
			estimatedReadTime: params.estimatedReadTime,
			savedAt: globallySavedAt,
		});
		if (!created) {
			await bumpArticleSavedAt({ url: params.url, savedAt: globallySavedAt });
		}
	};

	const initSaveWrite = (userRowCondition: string) => async (
		params: UserRowSaveParams,
		saveTrigger: SaveTrigger,
	) => {
		const [, written] = await Promise.all([
			touchSharedArticle(params),
			writeUserArticleUnlessConditionLost({
				params,
				condition: userRowCondition,
				conditionValues: {},
				conditionNames: {},
				saveTrigger,
			}),
		]);

		return readBackSave({ partition: params.userId, params, written });
	};

	const privateSaves = initSavedBookmarkStore({
		...deps,
		hydrate: savedBookmarkFromRow,
		readResolved: (params, createdUserArticle, storedKey) => readBackSave({
			storedKey,
			partition: params.userId, params: { ...params, personalPick: undefined }, written: { createdUserArticle, wroteUserArticle: false },
		}),
	});

	const touchSharedArticleAsRequested = async (params: UserRowSaveParams, requestedAt: Date) => {
		const globallySavedAt = now();
		const { created } = await upsertArticleRowWhen({
			params: {
				url: params.url,
				metadata: params.metadata,
				estimatedReadTime: params.estimatedReadTime,
				savedAt: globallySavedAt,
			},
			condition: "attribute_not_exists(#url) OR purgedAt < :requestedAt",
			conditionValues: { ":requestedAt": requestedAt.toISOString() },
		});
		if (!created) {
			const bumped = await writeIfCondition(() =>
				articles.update({
					Key: { url: ArticleResourceUniqueId.parse(params.url).value },
					UpdateExpression: "SET savedAt = :savedAt",
					ConditionExpression: "attribute_exists(#url) AND attribute_not_exists(purgedAt)",
					ExpressionAttributeNames: { "#url": "url" },
					ExpressionAttributeValues: { ":savedAt": globallySavedAt.toISOString() },
				}),
			);
			if (bumped.kind === "condition-failed") throw new ArticlePurgedAfterRequest(params.url);
		}
	};

	const REQUESTED_AFTER = "(attribute_not_exists(savedAt) OR savedAt < :requestedAt) AND (attribute_not_exists(readAt) OR readAt < :requestedAt)";

	const writeSaveAsRequested = async (
		{ requestedAt, ...params }: UserRowSaveParams & { requestedAt: Date },
		saveTrigger: SaveTrigger,
		keepPosition: boolean,
	): ReturnType<SaveArticle> => {
		await touchSharedArticleAsRequested(params, requestedAt);
		if (params.resolvingBookmark) {
			return privateSaves.save({ ...params, requestedAt, saveTrigger }, params.resolvingBookmark, keepPosition);
		}
		const written = await writeUserArticleUnlessConditionLost({
			params: { ...params, requestedAt },
			condition: keepPosition ? "attribute_not_exists(savedAt)" : REQUESTED_AFTER,
			conditionValues: keepPosition ? {} : { ":requestedAt": requestedAt.toISOString() },
			conditionNames: {},
			saveTrigger,
		});
		return readBackSave({ partition: params.userId, params, written, keepPosition });
	};

	const writeSave = initSaveWrite(SAVED_BEFORE);
	const writeSaveKeepingPosition = initSaveWrite("attribute_not_exists(savedAt)");

	const saveCanonical = ({ saveTrigger, ...params }: SaveArticleParams, keepPosition: boolean) => {
		if (params.bookmark) return privateSaves.save({ ...params, saveTrigger }, params.bookmark, keepPosition);
		const requestedAt = params.requestedAt ?? (params.personalPick && new Date(params.personalPick.requestedAt)) ?? (params.dailySaveCharge && params.savedAt);
		if (requestedAt) return writeSaveAsRequested({ ...params, requestedAt }, saveTrigger, keepPosition);
		const write = keepPosition ? writeSaveKeepingPosition : writeSave;
		return write(params, saveTrigger);
	};
	const saveArticle: SaveArticle = params => saveCanonical(params, false);
	const saveArticleKeepingPosition: SaveArticle = params => saveCanonical(params, true);
	const readBackReadlistSave = async (
		partition: string,
		params: UserRowSaveParams,
		written: Awaited<ReturnType<typeof writeReadlistRow>>,
	): ReturnType<SaveReadlistArticle> => {
		if (written.outcome === "readlist-gone") return written;
		const { saved } = await readBackSave({ partition, params, written });
		return { ...written, saved };
	};
	const saveReadlistArticle: SaveReadlistArticle = async ({ readlist, ...params }) => {
		const partition = readlistPartitionValue({ userId: params.userId, readlist });
		const [, written] = await Promise.all([
			touchSharedArticle(params),
			writeReadlistRow(partition, { params, condition: SAVED_BEFORE, conditionValues: {}, conditionNames: {} }),
		]);
		return readBackReadlistSave(partition, params, written);
	};
	const saveArticleAsRequested: SaveArticleAsRequested = params => saveCanonical(params, false);
	const saveReadlistArticleAsRequested: SaveReadlistArticleAsRequested = async ({ readlist, requestedAt, ...params }) => {
		const partition = readlistPartitionValue({ userId: params.userId, readlist });
		await touchSharedArticleAsRequested(params, requestedAt);
		const written = await writeReadlistRow(partition, {
			params, condition: REQUESTED_AFTER, conditionValues: { ":requestedAt": requestedAt.toISOString() }, conditionNames: {},
		});
		return readBackReadlistSave(partition, params, written);
	};


	const findInPartition = async (
		partition: string,
		userId: UserId,
		routeId: ReaderArticleHashId,
	): Promise<SavedArticle | null> => {
		const route = await ownerRoute(partition, userId, routeId);
		if (!route) return null;

		const userArticle = route.membership ?? await findUserArticle(partition, route.article.url);
		if (!userArticle) return null;

		return toSavedArticle(route.article, { ...userArticle, userId });
	};

	const findArticleById: FindArticleById = (routeId, userId) =>
		findInPartition(userId, userId, routeId);

	const findReadlistArticleById: FindReadlistArticleById = ({ id, userId, readlist }) =>
		findInPartition(readlistPartitionValue({ userId, readlist }), userId, id);

	async function requiresConsistentListing(partition: string, userId: UserId) {
		const nowMs = now().getTime();
		const cutoff = new Date(nowMs - RECENT_RESOLUTION_WINDOW_MS).toISOString();
		let start: Record<string, unknown> | undefined;
		do {
			const page = await bookmarks.query({
				KeyConditionExpression: "userId = :userId AND begins_with(#url, :bookmarks)",
				FilterExpression: "savedAt >= :cutoff OR resolvedAt >= :cutoff",
				ExpressionAttributeNames: { "#url": "url" },
				ExpressionAttributeValues: { ":userId": partition, ":bookmarks": "readplace:bookmark/", ":cutoff": cutoff },
				ConsistentRead: true,
				Select: "COUNT",
				ExclusiveStartKey: start,
			});
			if (page.count > 0) return true;
			start = page.lastEvaluatedKey;
		} while (start);
		return recentlySaved(userId, nowMs);
	}

	function listingIndex(partition: string, query: CountArticlesQuery & { sort?: SortField }, consistent = false) {
		const parts: { expression: string; names: Record<string, string>; values: Record<string, unknown> }[] = [
			...(query.managedOrigin === "bulk"
				? [{ expression: "(bulkSave = :flag OR provenance.#kind = :import)", names: { "#kind": "kind" }, values: { ":flag": true, ":import": "import" } }]
				: []),
			...(query.managedOrigin === "unknown" ? [{ expression: `(${UNKNOWN_ORIGIN_FILTER})`, names: {}, values: { ":flag": true } }] : []),
			...(query.senders
				? [{ expression: `(${NEWSLETTER_SAVE_FILTER.expression})`, names: NEWSLETTER_SAVE_FILTER.names, values: NEWSLETTER_SAVE_FILTER.values }]
				: []),
		];
		if (consistent) {
			if (query.personalScope) {
				assert(query.status && partition === query.userId, "personal readlists require a canonical account and status");
				parts.push({
					expression: "personalScope = :scope AND attribute_exists(personalOrder)",
					names: {},
					values: { ":scope": personalReadlistPartition(query.userId, query.personalScope, query.status) },
				});
			}
			if (query.sort === "readAt") parts.push({ expression: "attribute_exists(readAt)", names: {}, values: {} });
			parts.push({ expression: "attribute_exists(savedAt) AND attribute_exists(#status)", names: { "#status": "status" }, values: {} });
		} else if (query.personalScope) {
			assert(query.status && partition === query.userId, "personal readlists require a canonical account and status");
			return {
				IndexName: "personalScope-personalOrder-index",
				KeyConditionExpression: "personalScope = :scope",
				...filterOf({ parts, keyValues: { ":scope": personalReadlistPartition(query.userId, query.personalScope, query.status) } }),
			};
		}
		return {
			...(consistent ? { ConsistentRead: true } : { IndexName: query.sort === "readAt" ? "userId-readAt-index" : "userId-savedAt-index" }),
			KeyConditionExpression: "userId = :userId",
			...filterOf({
				parts: [...parts, ...(query.status ? [{ expression: "#status = :status", names: { "#status": "status" }, values: { ":status": query.status } }] : [])],
				keyValues: { ":userId": partition },
			}),
		};
	}

	function filterOf({ parts, keyValues }: {
		parts: { expression: string; names: Record<string, string>; values: Record<string, unknown> }[];
		keyValues: Record<string, unknown>;
	}) {
		const names = Object.assign({}, ...parts.map((part) => part.names));
		return {
			...(parts.length > 0 ? { FilterExpression: parts.map((part) => part.expression).join(" AND ") } : {}),
			...(Object.keys(names).length > 0 ? { ExpressionAttributeNames: names } : {}),
			ExpressionAttributeValues: Object.assign({ ...keyValues }, ...parts.map((part) => part.values)),
		};
	}

	const filteredRowsInPartition = async (
		partition: string,
		query: CountArticlesQuery & { sort?: SortField; order?: SortOrder },
		consistent: boolean,
	): Promise<{ rows: z.infer<typeof UserArticleRow>[]; discovered: DiscoveredArticles | undefined }> => {
		const startedAt = now();
		const partitionRows: z.infer<typeof UserArticleRow>[] = [];
		let queryPages = 0;
		await forEachQueryPage(
			userArticles,
			{
				...listingIndex(partition, query, consistent),
				ScanIndexForward: query.order === "asc",
			},
			async (rows) => {
				queryPages++;
				partitionRows.push(...rows);
			},
		);
		if (consistent) {
			const orderField = query.personalScope ? "personalOrder" : query.sort ?? "savedAt";
			partitionRows.sort((left, right) => {
				const a = left[orderField];
				const b = right[orderField];
				assert(a && b, "the sort field must be present on listed memberships");
				if (a === b) return membershipId(left, query.userId).value.localeCompare(membershipId(right, query.userId).value);
				return query.order === "asc" ? a.localeCompare(b) : b.localeCompare(a);
			});
		}
		const { senders, discovery } = query;
		const rows = partitionRows.filter(
			(row) =>
				(senders === undefined ||
					isSavedFromSelectedSender({ senders, row: { emailSenders: [...(row.emailSenders ?? [])], provenance: row.provenance } })) &&
				(discovery === undefined || matchesSavedAtRanges(new Date(row.savedAt), discovery.savedAtRanges)),
		);
		const discovered = discovery && discoveryNeedsArticle(discovery) ? await discoveredArticles({ rows, userId: query.userId, discovery }) : undefined;
		logger.info(
			JSON.stringify({
				event: "article-store.discovery",
				partitionRows: partitionRows.length,
				queryPages,
				matched: discovered ? discovered.found.length : rows.length,
				textMatches: discovered ? discovered.textMatches : 0,
				fetchedShared: discovered ? discovered.fetchedShared : 0,
				durationMs: now().getTime() - startedAt.getTime(),
			}),
		);
		return { rows, discovered };
	};

	const discoveredArticles = async ({ rows, userId, discovery }: {
		rows: z.infer<typeof UserArticleRow>[];
		userId: UserId;
		discovery: ArticleDiscoveryQuery;
	}): Promise<DiscoveredArticles> => {
		const searchesWords = discovery.terms.length > 0;
		const [joined, highlights] = await Promise.all([
			joinArticles({ userArticleRows: rows, projection: searchesWords ? WordSearchFields : ArticleMetadataFields, userId }),
			searchesWords ? listAllUserHighlights(userId) : [],
		]);
		const highlightsOf = groupHighlightsByArticle(highlights);
		const found: DiscoveredArticles["found"] = [];
		let textMatches = 0;
		for (const { article, userArticle, stored } of joined) {
			const saved = toSavedArticle(article, { ...userArticle, userId });
			const text = storedTextOf({ article: saved, stored, userId, highlights: highlightsOf(saved), generatedContent: discovery.generatedContent });
			const candidate = discoveryCandidateOf({ article: saved, text });
			if (matchesArticleDiscovery(candidate, discovery)) found.push({ article: saved, text });
			else if (foundOnlyInText(candidate, discovery)) textMatches++;
		}
		return { found, textMatches, terms: discovery.terms, fetchedShared: joined.filter(entry => !entry.userArticle.bookmark).length };
	};

	const findSearchableText: FindSearchableText = async ({ userId, article, generatedContent }) => {
		const url = ArticleResourceUniqueId.parse(article.url).value;
		const [highlights, stored] = await Promise.all([
			listArticleHighlights({ userId, url }),
			article.bookmark ? undefined : storedArticles.get({ url }, { projection: SearchedTextFields, consistentRead: true }),
		]);
		return storedTextOf({ article, stored, userId, highlights, generatedContent });
	};

	const needsFilteredPass = (query: CountArticlesQuery) =>
		query.discovery !== undefined || query.managedOrigin !== undefined || query.senders !== undefined;

	const findArticlesInPartition = async (
		partition: string,
		query: FindArticlesQuery,
	): Promise<FindArticlesResult> => {
		const page = query.page ?? 1;
		const pageSize = query.pageSize ?? 20;
		const consistent = await requiresConsistentListing(partition, query.userId);
		if (consistent || needsFilteredPass(query)) {
			const { rows, discovered } = await filteredRowsInPartition(partition, query, consistent);
			const start = (page - 1) * pageSize;
			const total = discovered ? discovered.found.length : rows.length;
			const onPage = discovered && { found: discovered.found.slice(start, start + pageSize), terms: discovered.terms };
			const pageArticles = onPage
				? onPage.found.map(({ article }) => article)
				: (
					await joinArticles({
						userId: query.userId,
						userArticleRows: rows.slice(start, start + pageSize),
						projection: query.excludeContent ? ArticleMetadataFields : undefined,
					})
				).map(({ article, userArticle }) => toSavedArticle(article, { ...userArticle, userId: query.userId }));
			return { articles: pageArticles, searchMatches: onPage && searchMatchesOf(onPage), total: query.includeTotal || needsFilteredPass(query) ? total : undefined, hasMore: total > start + pageSize, page, pageSize };
		}
		const order = query.order ?? "desc";
		const index = listingIndex(partition, query);

		const total = query.includeTotal
			? await countArticlesInPartition(partition, {
				userId: query.userId,
				status: query.status,
				personalScope: query.personalScope,
				sort: query.sort,
			}, false)
			: undefined;

		const itemsToSkip = (page - 1) * pageSize;
		const fetchTarget = pageSize + 1;
		const userArts: z.infer<typeof UserArticleRow>[] = [];
		let exclusiveStartKey: Record<string, unknown> | undefined;
		let skippedCount = 0;

		do {
			const { items, lastEvaluatedKey } = await userArticles.query({
				...index,
				ScanIndexForward: order === "asc",
				Limit: fetchTarget,
				ExclusiveStartKey: exclusiveStartKey,
			});

			for (const item of items) {
				if (skippedCount < itemsToSkip) {
					skippedCount++;
				} else if (userArts.length < fetchTarget) {
					userArts.push(item);
				}
			}

			exclusiveStartKey = lastEvaluatedKey;

			if (userArts.length >= fetchTarget && !exclusiveStartKey) {
				break;
			}
		} while (
			exclusiveStartKey &&
			(skippedCount < itemsToSkip || userArts.length < fetchTarget)
		);

		const hasMore = userArts.length > pageSize;
		if (hasMore) {
			userArts.length = pageSize;
		}

		if (userArts.length === 0) {
			return { articles: [], total, hasMore, page, pageSize };
		}

		const joined = await joinArticles({
			userId: query.userId,
			userArticleRows: userArts,
			projection: query.excludeContent ? ArticleMetadataFields : undefined,
		});
		const result = joined.map(({ article, userArticle }) =>
			toSavedArticle(article, { ...userArticle, userId: query.userId }),
		);

		return { articles: result, total, hasMore, page, pageSize };
	};

	const joinArticles = async (params: {
		userId: UserId;
		userArticleRows: z.infer<typeof UserArticleRow>[];
		projection: readonly (typeof WordSearchFields)[number][] | undefined;
	}): Promise<{
		article: z.infer<typeof ArticleRow>;
		userArticle: z.infer<typeof UserArticleRow>;
		stored: z.infer<typeof StoredArticleRow> | undefined;
	}[]> => {
		const batchedArticles = await batchGetFromTable({
			client,
			tableName,
			schema: StoredArticleRow,
			keys: params.userArticleRows.filter(ua => !ua.bookmark).map((ua) => ({ url: ua.url })),
			projection: params.projection,
			consistentRead: true,
		});
		const sharedByUrl = new Map(batchedArticles.map((stored) => [stored.url, { article: ArticleRow.parse(stored), stored }]));
		return params.userArticleRows.flatMap((userArticle) => {
			const shared = userArticle.bookmark
				? { article: privateArticle(userArticle, params.userId), stored: undefined }
				: sharedByUrl.get(userArticle.url);
			return shared ? [{ ...shared, userArticle }] : [];
		});
	};

	const findUnreadSavesForDigest: FindUnreadSavesForDigest = async ({
		userId,
		savedAtOrBefore,
		emailFilter,
		limit,
		cursor,
	}) => {
		const rowFilter = digestRowFilter({ emailFilter, userId });

		const { items, lastEvaluatedKey } = await userArticles.query({
			IndexName: "userId-savedAt-index",
			KeyConditionExpression: "userId = :userId AND savedAt <= :cutoff",
			FilterExpression: `#status = :unread AND ${PERSONAL_PROVENANCE_FILTER}${rowFilter.expression}`,
			ExpressionAttributeNames: { "#status": "status", "#kind": "kind", ...rowFilter.names },
			ExpressionAttributeValues: {
				":userId": userId,
				":cutoff": savedAtOrBefore.toISOString(),
				":unread": "unread",
				":suggestion": "hn-suggestion",
				":seed": "founder-seed",
				...rowFilter.values,
			},
			ScanIndexForward: false,
			ExclusiveStartKey: cursor === undefined ? undefined : DigestPageKey.parse(JSON.parse(cursor)),
		});
		const rows = items.slice(0, limit);
		const resumeAfter = items.length > limit ? digestIndexKeyOfLast(rows) : lastEvaluatedKey;

		const joined = await joinArticles({ userId, userArticleRows: rows.filter(row => !row.bookmark), projection: ArticleMetadataFields });
		return {
			candidates: joined.map(({ article, userArticle }) => ({
				article: toSavedArticle(article, userArticle),
				emailSentAt: toOptionalDate(userArticle.emailSentAt),
				readerAvailableAt: toOptionalDate(article.readerAvailableAt),
				purgedAt: toOptionalDate(article.purgedAt),
			})),
			nextCursor:
				resumeAfter === undefined ? undefined : DigestPageCursorSchema.parse(JSON.stringify(resumeAfter)),
		};
	};

	const findArticlesByUser: FindArticlesByUser = (query) =>
		findArticlesInPartition(query.userId, query);

	const findReadlistArticles: FindReadlistArticles = (query) =>
		findArticlesInPartition(readlistPartitionValue({ userId: query.userId, readlist: query.readlist }), query);

	const ownedReadlistSlugsInCreationOrder = (userId: UserId): Promise<ReadlistSlug[]> =>
		listOwnedReadlistSlugs({ client, tableName: userArticlesTableName, userId });

	const findArticlesAcrossReadlists: FindArticlesAcrossReadlists = async (query) => {
		const page = query.page ?? 1;
		const pageSize = query.pageSize ?? 20;
		const order = query.order ?? "desc";
		const sort = query.sort ?? "savedAt";

		const partitions = [
			query.userId,
			...(await ownedReadlistSlugsInCreationOrder(query.userId)).map((slug) =>
				readlistPartitionValue({ userId: query.userId, readlist: slug }),
			),
		];

		const byUrl = new Map<
			string,
			{ representative: z.infer<typeof UserArticleRow>; latestSavedAt: Date }
		>();
		for (const partition of partitions) {
			await forEachPartitionRow(partition, async (rows) => {
				for (const row of rows) {
					const savedAt = new Date(row.savedAt);
					const existing = byUrl.get(row.url);
					if (existing === undefined) {
						byUrl.set(row.url, { representative: row, latestSavedAt: savedAt });
					} else if (savedAt.getTime() > existing.latestSavedAt.getTime()) {
						existing.latestSavedAt = savedAt;
					}
				}
			});
		}

		let entries = [...byUrl.values()].map((entry) => ({
			representative: entry.representative,
			latestSavedAt: entry.latestSavedAt,
			id: membershipId(entry.representative, query.userId).value,
		}));
		if (query.status) {
			entries = entries.filter((entry) => entry.representative.status === query.status);
		}
		entries.sort((a, b) => {
			const aValue = sort === "readAt" ? toOptionalDate(a.representative.readAt) : a.latestSavedAt;
			const bValue = sort === "readAt" ? toOptionalDate(b.representative.readAt) : b.latestSavedAt;
			assert(aValue, "sort field must be set on every row matching this query");
			assert(bValue, "sort field must be set on every row matching this query");
			const diff = aValue.getTime() - bValue.getTime();
			if (diff !== 0) return order === "asc" ? diff : -diff;
			return a.id.localeCompare(b.id);
		});

		const total = query.includeTotal ? entries.length : undefined;
		const start = (page - 1) * pageSize;
		const pageEntries = entries.slice(start, start + pageSize);
		const hasMore = entries.length > start + pageSize;
		if (pageEntries.length === 0) {
			return { articles: [], total, hasMore, page, pageSize };
		}

		const joined = await joinArticles({
			userId: query.userId,
			userArticleRows: pageEntries.map(entry => ({
				...entry.representative,
				userId: query.userId,
				savedAt: entry.latestSavedAt.toISOString(),
			})),
			projection: query.excludeContent ? ArticleMetadataFields : undefined,
		});
		const articles = joined.map(({ article, userArticle }) => toSavedArticle(article, userArticle));
		return { articles, total, hasMore, page, pageSize };
	};

	const findPersonalLibrary: FindPersonalLibrary = async (userId) => {
		const urls = new Set<string>();
		const personal = new Set<string>();
		const readlists = await ownedReadlistSlugsInCreationOrder(userId);
		const partitions = [
			userId,
			...readlists.map((readlist) => readlistPartitionValue({ userId, readlist })),
		];
		for (const partition of partitions) {
			await forEachQueryPage(
				userArticles,
				{
					KeyConditionExpression: "userId = :userId",
					FilterExpression: "attribute_exists(savedAt) AND attribute_exists(#status)",
					ExpressionAttributeNames: { "#status": "status" },
					ExpressionAttributeValues: { ":userId": partition },
					ConsistentRead: true,
				},
				async (rows) => {
					for (const row of rows) {
						urls.add(row.url);
						if (row.provenance?.kind !== "hn-suggestion" && row.provenance?.kind !== "founder-seed") {
							personal.add(row.url);
						}
					}
				},
			);
		}
		return { urls: [...urls], personalCount: personal.size };
	};

	const countArticlesInPartition = async (
		partition: string,
		query: CountArticlesQuery & { sort?: SortField },
		checkRecentSaves = true,
	): Promise<number> => {
		const consistent = checkRecentSaves && await requiresConsistentListing(partition, query.userId);
		if (needsFilteredPass(query)) {
			const { rows, discovered } = await filteredRowsInPartition(partition, query, consistent);
			const survivors = discovered ? discovered.found.length : rows.length;
			return Math.min(survivors, query.countLimit ?? survivors);
		}
		const index = listingIndex(partition, query, consistent);
		let total = 0;
		let startKey: Record<string, unknown> | undefined;
		do {
			const { count, lastEvaluatedKey } = await userArticles.query({
				...index,
				Select: "COUNT",
				...(!consistent && (query.personalScope || query.countLimit === 101) && query.countLimit ? { Limit: Math.max(1, query.countLimit - total) } : {}),
				ExclusiveStartKey: startKey,
			});
			total += count;
			startKey = lastEvaluatedKey;
		} while (startKey && (query.countLimit === undefined || total < query.countLimit));
		return Math.min(total, query.countLimit ?? total);
	};

	const countArticlesByUser: CountArticlesByUser = (query) =>
		countArticlesInPartition(query.userId, query);

	const countReadlistArticles: CountReadlistArticles = (query) =>
		countArticlesInPartition(readlistPartitionValue({ userId: query.userId, readlist: query.readlist }), query);

	const deleteRowInPartition = async ({ partition, url }: { partition: string; url: string }): Promise<boolean> => {
		const outcome = await writeIfCondition(() =>
			userArticles.delete({
				Key: { userId: partition, url },
				ConditionExpression: "attribute_exists(savedAt)",
			}),
		);
		if (outcome.kind === "condition-failed") return false;
		return true;
	};

	const deleteInPartition = async (
		partition: string,
		userId: UserId,
		routeId: ReaderArticleHashId,
		readlist?: ReadlistSlug,
	): Promise<boolean> => {
		const route = await ownerRoute(partition, userId, routeId);
		if (!route) return false;
		if (readlist) await recordReadlistRemoval({ userId, readlist, url: route.article.originalUrl });
		return deleteRowInPartition({ partition, url: route.article.url });
	};

	const deleteArticle: DeleteArticle = async (routeId, userId) => {
		const removedAt = now().toISOString();
		for (let attempt = 0; attempt < 8; attempt++) {
			const route = await ownerRoute(userId, userId, routeId);
			if (!route) return false;
			const { article } = route;
			const prior = route.membership ?? await findUserArticle(userId, article.url);
			if (!prior) return false;
			const choice = prior.personalDecision;
			try {
				await client.send(new TransactWriteCommand({ TransactItems: [
					{ Delete: {
						TableName: userArticlesTableName,
						Key: { userId, url: article.url },
						ConditionExpression: `savedAt = :saved AND ${decisionFence(choice).ConditionExpression}${prior.bookmark ? " AND bookmark.attemptId = :attempt" : ""}`,
						ExpressionAttributeValues: { ":saved": prior.savedAt, ...decisionFence(choice).ExpressionAttributeValues,
							...(prior.bookmark ? { ":attempt": prior.bookmark.attemptId } : {}) },
					} },
					{ Update: {
						TableName: userArticlesTableName,
						Key: canonicalRemovalKey(userId, article.url),
						UpdateExpression: `SET removedAt = :at${choice ? ", personalDecision = if_not_exists(personalDecision, :choice), personalDecisionPicked = if_not_exists(personalDecisionPicked, :on)" : ""}`,
						ConditionExpression: "attribute_not_exists(removedAt) OR removedAt <= :at",
						ExpressionAttributeValues: { ":at": removedAt, ...(choice ? { ":choice": choice, ":on": Boolean(prior.personalPickedAt) } : {}) },
					} },
					...(prior.bookmark ? [{ Delete: {
						TableName: userArticlesTableName,
						Key: { userId, url: `readplace:submission/${prior.bookmark.attemptId}` },
					} }] : []),
				] }));
				return true;
			} catch (error) {
				if (error instanceof TransactionCanceledException && error.CancellationReasons?.[0]?.Code === "ConditionalCheckFailed") continue;
				if (error instanceof TransactionCanceledException && error.CancellationReasons?.[1]?.Code === "ConditionalCheckFailed") return false;
				throw error;
			}
		}
		throw new Error("The saved article changed during each delete attempt");
	};

	const recordReadlistRemoval = initRecordReadlistRemoval({ client, userArticlesTableName, now });

	const deleteReadlistArticle: DeleteReadlistArticle = ({ id, userId, readlist }) =>
		deleteInPartition(readlistPartitionValue({ userId, readlist }), userId, id, readlist);

	const purgeReadlistArticle: PurgeReadlistArticle = ({ id, userId, readlist }) =>
		deleteInPartition(readlistPartitionValue({ userId, readlist }), userId, id);

	const findReadlistFiling: FindReadlistFiling = async ({ userId, readlist, url }) => {
		const partition = readlistPartitionValue({ userId, readlist });
		const row = await userArticles.get(
			{ userId: partition, url: (await membershipForUrl(userId, url, partition)).key },
			{ consistentRead: true },
		);
		if (row === undefined) return undefined;
		return { savedAt: new Date(row.savedAt), status: row.status, readAt: toOptionalDate(row.readAt) };
	};

	const isNeitherPassedNorConditionFailed = (code: string | undefined) =>
		code !== "None" && code !== "ConditionalCheckFailed";

	const fileIntoLiveReadlist: FileIntoLiveReadlist = async (params) => {
		const { userId, readlist } = params;
		const { key, bookmark } = await membershipForUrl(userId, params.url);
		const write = readlistRowWrite(params);
		try {
			await client.send(
				new TransactWriteCommand({
					TransactItems: [
						{ ConditionCheck: readlistOpenCheck({ tableName: userArticlesTableName, userId, readlist }) },
						{
							ConditionCheck: {
								TableName: userArticlesTableName,
								Key: { userId, url: key },
								ConditionExpression: "attribute_exists(savedAt) AND (attribute_not_exists(#removedAt) OR #removedAt <= :requestedAt)" +
									(bookmark ? " AND bookmark = :bookmark" : ""),
								ExpressionAttributeNames: { "#removedAt": readlistRemovedAtAttribute(readlist) },
								ExpressionAttributeValues: { ":requestedAt": toEventInstant(params.requestedAt), ...(bookmark ? { ":bookmark": bookmark } : {}) },
							},
						},
						{
							Update: {
								TableName: userArticlesTableName,
								Key: { userId: readlistPartitionValue({ userId, readlist }), url: key },
								ExpressionAttributeNames: { "#status": "status" },
								...write,
								...(bookmark ? {
									UpdateExpression: `${write.UpdateExpression}, bookmark = :bookmark REMOVE bookmarkTarget, resolvedAt, resolvedAttempt, submittedUrl`,
									ExpressionAttributeValues: { ...write.ExpressionAttributeValues, ":bookmark": bookmark },
								} : {}),
							},
						},
					],
				}),
			);
		} catch (error) {
			if (!(error instanceof TransactionCanceledException)) throw error;
			const codes = (error.CancellationReasons ?? []).map((reason) => reason.Code);
			const decisive = codes.indexOf("ConditionalCheckFailed");
			if (decisive === -1 || codes.some(isNeitherPassedNorConditionFailed)) throw error;
			if (decisive === 0) return { outcome: "readlist-gone" };
			if (decisive === 1) {
				const allRow = await bookmarks.get({ userId, url: key }, { consistentRead: true });
				if (allRow?.bookmarkTarget) return fileIntoLiveReadlist(params);
				return { outcome: allRow === undefined ? "not-in-all" : "removed-after-request" };
			}
			await stampEmailSenderOfSave({ partition: readlistPartitionValue({ userId, readlist }), url: params.url, provenance: params.provenance });
			return { outcome: "newer-row-won" };
		}
		await stampEmailSenderOfSave({ partition: readlistPartitionValue({ userId, readlist }), url: params.url, provenance: params.provenance });
		if (!bookmark) await bumpSharedArticle(key, now());
		return { outcome: "filed" };
	};

	const recordEmailSender: RecordEmailSender = async ({ userId, url, readlist, senderEmail }) => {
		const senders = new Set([senderEmail]);
		await addEmailSendersIfRowExists({ partition: userId, url, senders });
		if (readlist !== DEFAULT_READLIST_SLUG) {
			await addEmailSendersIfRowExists({ partition: readlistPartitionValue({ userId, readlist }), url, senders });
		}
	};

	const forEachPartitionRow = (
		partition: string,
		onPage: (rows: z.infer<typeof UserArticleRow>[]) => Promise<void>,
	): Promise<void> =>
		forEachQueryPage(
			userArticles,
			{
				KeyConditionExpression: "userId = :userId",
				FilterExpression: "attribute_exists(savedAt) AND attribute_exists(#status)",
				ExpressionAttributeNames: { "#status": "status" },
				ExpressionAttributeValues: { ":userId": partition },
				ConsistentRead: true,
			},
			onPage,
		);


	const deleteAllUserArticles: DeleteAllUserArticles = async (userId) => {
		const deleteMemberships = (partition: string) => forEachQueryPage(removalRows, {
			KeyConditionExpression: "userId = :userId",
			FilterExpression: "(attribute_exists(savedAt) AND attribute_exists(#status)) OR attribute_exists(bookmarkTarget) OR attribute_exists(submission)",
			ExpressionAttributeNames: { "#status": "status", "#url": "url" },
			ExpressionAttributeValues: { ":userId": partition },
			ProjectionExpression: "userId, #url",
			ConsistentRead: true,
		}, async rows => {
			await Promise.all(rows.map(key => removalRows.delete({ Key: key })));
		});
		await deleteMemberships(userId);
		const slugs = await ownedReadlistSlugsInCreationOrder(userId);
		for (const slug of slugs) {
			await deleteMemberships(readlistPartitionValue({ userId, readlist: slug }));
		}
		await Promise.all(
			slugs.map((slug) => userArticles.delete({ Key: { userId, url: readlistDefinitionKey(slug) } })),
		);
		await saveCursors.delete({ Key: { userId, url: saveCursorUrl(userId) } });
		await userArticles.delete({ Key: readlistDefinitionsRevisionKey(userId) });
		await forEachQueryPage(removalRows, {
			KeyConditionExpression: "userId = :user AND begins_with(#url, :prefix)",
			ExpressionAttributeNames: { "#url": "url" },
			ExpressionAttributeValues: { ":user": userId, ":prefix": CANONICAL_REMOVAL_PREFIX },
		}, async rows => {
			await Promise.all(rows.map(key => removalRows.delete({ Key: key })));
		});
		await forEachQueryPage(
			readlistFitOverrideRows,
			{
				KeyConditionExpression: "userId = :userId AND begins_with(#url, :prefix)",
				ExpressionAttributeNames: { "#url": "url" },
				ExpressionAttributeValues: {
					":userId": userId,
					":prefix": READLIST_FIT_OVERRIDE_KEY_PREFIX,
				},
			},
			async (rows) => {
				await Promise.all(
					rows.map((row) => readlistFitOverrideRows.delete({ Key: { userId: row.userId, url: row.url } })),
				);
			},
		);
		await userArticles.delete({ Key: { userId, url: savedLinksJobKey(userId) } });
		await forEachHeldLinkRowPage(userId, async (rows) => {
			await Promise.all(rows.map((row) => heldLinkRows.delete({ Key: { userId: row.userId, url: row.url } })));
		});
		await forEachQueryPage(removalRows, {
			KeyConditionExpression: "userId = :user AND begins_with(#url, :prefix)",
			ExpressionAttributeNames: { "#url": "url" },
			ExpressionAttributeValues: { ":user": userId, ":prefix": BULK_ARTICLE_JOB_PREFIX },
			ConsistentRead: true,
		}, async rows => {
			await Promise.all(rows.map(({ userId, url }) => removalRows.delete({ Key: { userId, url } })));
		});
	};

	const listUserArticleUrls: ListUserArticleUrls = async (userId) => {
		const seen = new Set<string>();
		const collect = async (rows: z.infer<typeof UserArticleRow>[]) => {
			for (const row of rows) if (!row.bookmark) seen.add(row.url);
		};
		await forEachPartitionRow(userId, collect);
		for (const slug of await ownedReadlistSlugsInCreationOrder(userId)) {
			await forEachPartitionRow(readlistPartitionValue({ userId, readlist: slug }), collect);
		}
		await forEachHeldLinkRowPage(userId, async (rows) => {
			for (const row of rows) seen.add(row.removedUrl);
		});
		const bulkHolds = defineDynamoTable({ client, tableName: userArticlesTableName, schema: z.object({ recovery: z.object({ url: z.string() }) }) });
		await forEachQueryPage(bulkHolds, {
			KeyConditionExpression: "userId = :user AND begins_with(#url, :prefix)",
			FilterExpression: "attribute_exists(recovery)", ProjectionExpression: "recovery.#url",
			ExpressionAttributeNames: { "#url": "url" }, ExpressionAttributeValues: { ":user": userId, ":prefix": BULK_ARTICLE_JOB_PREFIX },
			ConsistentRead: true,
		}, async rows => { for (const row of rows) seen.add(row.recovery.url); });
		// An expired recovery row can be gone while the media worker is retrying blob deletion.
		const privateReleaseUrls = new Set<string>();
		const privateHolds = defineDynamoTable({ client, tableName: userArticlesTableName, schema: z.object({ privateReleaseUrl: z.string() }) });
		await forEachQueryPage(privateHolds, {
			KeyConditionExpression: "userId = :user AND begins_with(#url, :prefix)", FilterExpression: "attribute_exists(privateReleaseUrl)",
			ExpressionAttributeNames: { "#url": "url" }, ExpressionAttributeValues: { ":user": userId, ":prefix": CANONICAL_REMOVAL_PREFIX },
			ConsistentRead: true,
		}, async rows => { for (const row of rows) privateReleaseUrls.add(row.privateReleaseUrl); });
		const normalizedUrls = [...seen];
		if (normalizedUrls.length === 0) return [...privateReleaseUrls];
		// The user-articles row keys the article by its normalized value, which
		// cannot be re-parsed as an absolute URL — resolve each to its stored
		// original via the global row so downstream content ops get a real URL.
		const globals = await batchGetFromTable({
			client,
			tableName,
			schema: z.object({ originalUrl: dynamoField(z.string()) }),
			keys: normalizedUrls.map((url) => ({ url })),
			projection: ["originalUrl"],
		});
		const activeUrls = globals
			.map((row) => row.originalUrl)
			.filter((url): url is string => url !== undefined);
		return [...new Set([...activeUrls, ...privateReleaseUrls])];
	};

	const updateStatusInPartition = async (
		partition: string,
		userId: UserId,
		routeId: ReaderArticleHashId,
		status: ArticleStatus,
		attempt = 0,
		expected?: Parameters<UpdateArticleStatus>[3],
	): Promise<SavedArticle | null> => {
		if (attempt >= 8) throw new Error("The saved article kept changing during the status update");
		const route = await ownerRoute(partition, userId, routeId);
		if (!route) return null;
		const { article } = route;

		// Save again can finish crawling after a reader has changed the same save.
		const expectedCondition = expected ? " AND savedAt = :expectedSaved AND " +
			(expected.readAt ? "readAt = :expectedRead" : "(attribute_not_exists(readAt) OR attribute_type(readAt, :nullType))") + " AND " +
			(expected.statusRevision === undefined ? "(attribute_not_exists(statusRevision) OR attribute_type(statusRevision, :nullType))" : "statusRevision = :expectedRevision") : "";
		const expectedValues = expected ? {
			":expectedSaved": expected.savedAt.toISOString(),
			...(expected.readAt && expected.statusRevision !== undefined ? {} : { ":nullType": "NULL" }),
			...(expected.readAt ? { ":expectedRead": expected.readAt.toISOString() } : {}),
			...(expected.statusRevision === undefined ? {} : { ":expectedRevision": expected.statusRevision }),
		} : {};
		const expression =
			status === "read"
				? {
						UpdateExpression: "SET #status = :status, readAt = if_not_exists(readAt, :readAt) ADD statusRevision :one",
						ExpressionAttributeValues: { ":one": 1, ":status": status, ":readAt": now().toISOString() },
					}
				: {
						UpdateExpression: "SET #status = :status REMOVE readAt ADD statusRevision :one",
						ExpressionAttributeValues: { ":one": 1, ":status": status },
					};

		const outcome = await writeIfCondition(() =>
			userArticles.update({
				Key: { userId: partition, url: article.url },
				ConditionExpression: `attribute_exists(savedAt) AND attribute_not_exists(personalScope)${expectedCondition}`,
				ExpressionAttributeNames: { "#status": "status" },
				ReturnValues: "ALL_NEW",
				...expression,
				ExpressionAttributeValues: { ...expression.ExpressionAttributeValues, ...expectedValues },
			}),
		);
		if (outcome.kind === "condition-failed") {
			const key = { userId: partition, url: article.url };
			const row = route.membership ?? await userArticles.get(key, { consistentRead: true });
			if (!row) return null;
			if (expected && (row.savedAt !== expected.savedAt.toISOString() || row.readAt !== expected.readAt?.toISOString()
				|| row.statusRevision !== expected.statusRevision)) return toSavedArticle(article, { ...row, userId });
			if (!row.personalScope) return updateStatusInPartition(partition, userId, routeId, status, attempt + 1, expected);
			if (row.status === status) return toSavedArticle(article, { ...row, userId });
			const at = status === "read" ? now().toISOString() : row.personalUnreadOrderAt ?? row.personalPickedAt ?? row.savedAt;
			const scope = row.personalPickedAt ? "picked" : "uncertain";
			const changed = await writeIfCondition(() => userArticles.update({
				Key: key,
				UpdateExpression: status === "read"
					? "SET #status = :status, personalScope = :scope, personalOrder = :order, readAt = :at ADD statusRevision :one"
					: "SET #status = :status, personalScope = :scope, personalOrder = :order REMOVE readAt ADD statusRevision :one",
				ConditionExpression: `personalScope = :previous AND savedAt = :saved AND ${decisionFence(row.personalDecision).ConditionExpression}${expectedCondition}`,
				ExpressionAttributeNames: { "#status": "status" },
				ExpressionAttributeValues: {
					...expectedValues,
					":one": 1, ":status": status, ":scope": personalReadlistPartition(userId, scope, status),
					":order": personalReadlistOrder(at, article.routeId), ":saved": row.savedAt, ":previous": row.personalScope,
					...(status === "read" ? { ":at": at } : {}),
					...decisionFence(row.personalDecision).ExpressionAttributeValues,
				},
				ReturnValues: "ALL_NEW",
			}));
			if (changed.kind === "condition-failed") return updateStatusInPartition(partition, userId, routeId, status, attempt + 1, expected);
			assertItem(changed.result.Attributes, "the updated classified row must be returned");
			return toSavedArticle(article, { ...changed.result.Attributes, userId });
		}
		assertItem(outcome.result.Attributes, "ReturnValues ALL_NEW must return the updated user-article row");
		return toSavedArticle(article, { ...outcome.result.Attributes, userId });
	};

	const updateArticleStatus: UpdateArticleStatus = (routeId, userId, status, expected) =>
		updateStatusInPartition(userId, userId, routeId, status, 0, expected);

	const updateArticleStatusAcrossReadlists: UpdateArticleStatusAcrossReadlists = async ({
		id,
		userId,
		addressed,
		status,
	}) => {
		const updated = await updateStatusInPartition(
			partitionFor({ userId, readlist: addressed }),
			userId,
			id,
			status,
		);
		if (!updated) return null;
		const saves = await listUserSavesForUrl({ userId, url: updated.url });
		await Promise.all(
			saves
				.map((save) => save.readlist ?? DEFAULT_READLIST_SLUG)
				.filter((slug) => slug !== addressed)
				.map((slug) =>
					updateStatusInPartition(partitionFor({ userId, readlist: slug }), userId, id, status),
				),
		);
		return updated;
	};

	const findArticleFreshness: FindArticleFreshness = async (url) => {
		const articleResourceUniqueId = ArticleResourceUniqueId.parse(url);
		const row = await articleFreshness.get(
			{ url: articleResourceUniqueId.value },
			{ projection: ["etag", "lastModified", "contentFetchedAt"] },
		);
		if (!row) return null;
		return {
			etag: row.etag,
			lastModified: row.lastModified,
			contentFetchedAt: row.contentFetchedAt,
		};
	};

	async function stampUserArticleIfStillSaved(stamp: {
		partition: string;
		url: string;
		set: Partial<z.input<typeof UserArticleRow>>;
		remove: readonly (keyof z.input<typeof UserArticleRow> & string)[];
	}): Promise<void> {
		const { key } = await membershipForUrl(decodeUserArticlePartition(stamp.partition).userId, stamp.url, stamp.partition);
		const update = assembleRowUpdate({
			schema: UserArticleRow,
			set: stamp.set,
			remove: stamp.remove,
			handWrittenSet: { clauses: [], values: {} },
			condition: { kind: "row-exists", attribute: "savedAt" },
		});
		await writeIfCondition(() =>
			userArticles.update({ Key: { userId: stamp.partition, url: key }, ...update }),
		);
	}

	const findArticleCrawlVersions: FindArticleCrawlVersions = async (url) => {
		const articleResourceUniqueId = ArticleResourceUniqueId.parse(url);
		const row = await articleCrawlVersions.get(
			{ url: articleResourceUniqueId.value },
			{ projection: ["crawlVersions"] },
		);
		return (row?.crawlVersions ?? []).map(normalizeCrawlVersion).map((entry) => ({
			crawledAtMinute: entry.minuteId,
			...(entry.authorUserId === undefined
				? {}
				: { authorUserId: UserIdSchema.parse(entry.authorUserId) }),
		}));
	};

	const markArticleViewed: MarkArticleViewed = async ({ userId, url, at }) => {
		await stampUserArticleIfStillSaved({ partition: userId, url, set: { viewedAt: at.toISOString() }, remove: [] });
	};

	const markReadlistArticleViewed: MarkReadlistArticleViewed = async ({ userId, readlist, url, at }) => {
		await stampUserArticleIfStillSaved({
			partition: readlistPartitionValue({ userId, readlist }),
			url,
			set: { viewedAt: at.toISOString() },
			remove: [],
		});
	};

	const markSummaryToggled: MarkSummaryToggled = async ({ userId, url, state, at }) => {
		await stampUserArticleIfStillSaved({
			partition: userId,
			url,
			set: state === "open" ? { lastSummaryOpenedAt: at.toISOString() } : { lastSummaryClosedAt: at.toISOString() },
			remove: [],
		});
	};

	const markRelatedDismissed: MarkRelatedDismissed = async ({
		userId,
		url,
		at,
		suggestionId,
	}) => {
		await stampUserArticleIfStillSaved({
			partition: userId,
			url,
			set: suggestionId
				? { relatedDismissedAt: at.toISOString(), relatedDismissedSuggestionId: suggestionId.value }
				: { relatedDismissedAt: at.toISOString() },
			remove: suggestionId ? [] : ["relatedDismissedSuggestionId"],
		});
	};

	const markOcrPagesHeld: MarkOcrPagesHeld = async ({ userId, url, hold }) => {
		await stampUserArticleIfStillSaved({
			partition: userId,
			url,
			set: { ocrPagesHold: { pages: hold.pages, pagesLeft: hold.pagesLeft, retryAt: hold.retryAt.toISOString() } },
			remove: [],
		});
	};

	const listUserSavesForUrl: ListUserSavesForUrl = async ({ userId, url }) => {
		const all = await listUserSavesForUrls({ userId, urls: [url] });
		const saves = all.get(url);
		assert(saves, "membership lookup returns one entry per submitted URL");
		return saves.map(({ picked, ...save }) => save);
	};

	const smartMembershipKeys = defineDynamoTable({
		client, tableName: userArticlesTableName, schema: z.object({ url: z.string() }),
	});

	const countSmartReadlistArticles: CountSmartReadlistArticles = async ({ userId, readlists }) => {
		const witnesses = new Map<string, ReadlistSlug>();
		for (const readlist of readlists) {
			let cursor: Record<string, unknown> | undefined;
			do {
				const page = await smartMembershipKeys.query({
					KeyConditionExpression: "userId = :partition",
					ExpressionAttributeValues: { ":partition": readlistPartitionValue({ userId, readlist }) },
					FilterExpression: "attribute_exists(savedAt)",
					ProjectionExpression: "#url",
					ExpressionAttributeNames: { "#url": "url" },
					ConsistentRead: true, Limit: 100, ExclusiveStartKey: cursor,
				});
				for (const { url } of page.items) {
					witnesses.set(url, readlist);
					if (witnesses.size === 10) break;
				}
				cursor = page.lastEvaluatedKey;
			} while (cursor && witnesses.size < 10);
			if (witnesses.size === 10) break;
		}
		if (witnesses.size < 10) return witnesses.size;

		const gets = [
			...[...witnesses].map(([url, readlist]) => ({
				Key: { userId: readlistPartitionValue({ userId, readlist }), url },
				ProjectionExpression: "savedAt",
			})),
			...[...new Set(witnesses.values())].map((readlist) => ({
				Key: { userId, url: readlistDefinitionKey(readlist) }, ProjectionExpression: "queuePurpose",
			})),
		];
		const { Responses } = await client.send(new TransactGetCommand({
			TransactItems: gets.map((get) => ({ Get: { TableName: userArticlesTableName, ...get } })),
		}));
		if (!gets.every((get, i) => z.string().min(1).safeParse(Responses?.[i]?.Item?.[get.ProjectionExpression]).success)) {
			throw new Error("Smart Readlist memberships or purposes changed during counting");
		}
		return witnesses.size;
	};

	const listUserSavesForUrls: ListUserSavesForUrls = async ({ userId, urls, readlists }) => {
		const slugs = readlists ?? [DEFAULT_READLIST_SLUG, ...await ownedReadlistSlugsInCreationOrder(userId)];
		const partitions = slugs.map((readlist) => partitionFor({ userId, readlist }));
		const memberships = await findSavedMemberships(deps, { userId, urls, partitions });
		return new Map([...memberships].map(([url, rows]) => [
			url,
			rows.map(row => {
				const { readlist } = decodeUserArticlePartition(row.userId);
				return {
					...(readlist === undefined ? {} : { readlist }),
					...(row.personalPickedAt === undefined ? {} : { picked: true as const }),
					...(readlist === undefined && row.personalDecision ? { personalDecision: row.personalDecision } : {}),
				};
			}),
		]));
	};

	const holdsSave = async (key: { userId: string; url: string }) =>
		(await bookmarks.get(key, { consistentRead: true }))?.savedAt !== undefined;

	type ReadlistCopy = Record<string, unknown> & { userId: string; url: string };

	const stillSavedIn = (partition: string, url: string) => ({ ConditionCheck: {
		TableName: userArticlesTableName, Key: { userId: partition, url }, ConditionExpression: "attribute_exists(savedAt)",
	} });

	const putUnlessSaved = (item: Record<string, unknown>) =>
		({ Put: { TableName: userArticlesTableName, Item: item, ConditionExpression: "attribute_not_exists(savedAt)" } });

	const copiesAlone = (row: { bookmark?: unknown; url: string }) => Boolean(row.bookmark) || isPrivateUploadKey(row.url);

	const writeReadlistCopy = async (
		owner: UserId,
		source: string,
		item: ReadlistCopy,
	): Promise<AssignToReadlistOutcome> => {
		if (source === item.userId) return "already-there";
		const sourceCheck = stillSavedIn(source, item.url);
		if (item.userId === owner) {
			for (let attempt = 0; attempt < 8; attempt++) {
				const prepared = await prepareCanonicalRestore({ client, tableName: userArticlesTableName, userId: owner, item, at: now().toISOString() });
				const changed = await transactIfConditions(() => client.send(new TransactWriteCommand({ TransactItems: [
					putUnlessSaved(prepared.item),
					{ ConditionCheck: { TableName: userArticlesTableName, Key: canonicalRemovalKey(owner, item.url),
						...prepared.markerFence, ConditionExpression: `${prepared.markerFence.ConditionExpression} AND attribute_not_exists(privateReleaseClaim)` } },
					sourceCheck,
					...prepared.rolloutChecks,
				] })));
				if (changed.kind === "written") return "assigned";
				if (await holdsSave({ userId: owner, url: item.url })) return "already-there";
				if (!await holdsSave({ userId: source, url: item.url })) return "not-in-source";
			}
			throw new Error("The canonical save changed during the move");
		}
		const copied = await transactWithConflictRetry<AssignToReadlistOutcome>({
			client,
			delay,
			maxAttempts: 8,
			input: { TransactItems: [
				openCheckOf(item.userId),
				sourceCheck,
				putUnlessSaved(item),
				...(copiesAlone(item) ? [{ ConditionCheck: {
					TableName: userArticlesTableName, Key: canonicalRemovalKey(owner, item.url), ConditionExpression: "attribute_not_exists(privateReleaseClaim)",
				} }] : []),
			] },
			onCancelled: async ([open, sourceStillThere, put, release]) => {
				if (conditionFailed(open)) return { handled: true, value: "readlist-gone" };
				if (conditionFailed(put)) return { handled: true, value: "already-there" };
				if (conditionFailed(sourceStillThere) || conditionFailed(release)) return { handled: true, value: "not-in-source" };
				return { handled: false };
			},
		});
		return copied.kind === "written" ? "assigned" : copied.value;
	};

	const assignSavedArticleToReadlist: AssignSavedArticleToReadlist = async ({
		userId,
		readlist,
		from,
		url,
		savedAt,
	}) => {
		const partition = partitionFor({ userId, readlist: from });
		const { key } = await membershipForUrl(userId, url, partition);
		const source = await findUserArticle(partition, key);
		if (!source) return { outcome: "not-in-source" };
		const outcome = await writeReadlistCopy(userId, partition, {
			userId: partitionFor({ userId, readlist }), url: key, status: source.status,
			...(source.bookmark ? { bookmark: source.bookmark } : {}),
			savedAt: savedAt.toISOString(),
			...(source.readAt === undefined ? {} : { readAt: source.readAt }),
			...(source.provenance === undefined ? {} : { provenance: source.provenance }),
			...(source.suggestionAttribution === undefined ? {} : { suggestionAttribution: source.suggestionAttribution }),
			...(source.emailSenders === undefined ? {} : { emailSenders: source.emailSenders }),
		});
		if (outcome === "already-there" && source.emailSenders !== undefined) {
			await addEmailSendersIfRowExists({ partition: partitionFor({ userId, readlist }), url, senders: source.emailSenders });
		}
		return { outcome };
	};

	const copyOfRow = (partition: string, row: z.infer<typeof UserArticleRow>): ReadlistCopy => {
		const { personalDecision, personalPickedAt, personalScope, personalOrder, personalInferenceRevision, personalUnreadOrderAt, ...copy } = row;
		return { ...withoutUndefinedAttributes(copy), userId: partition, url: row.url };
	};

	const copyRowInto = async (
		userId: UserId,
		partition: string,
		row: z.infer<typeof UserArticleRow>,
	): Promise<AssignToReadlistOutcome> => writeReadlistCopy(userId, row.userId, copyOfRow(partition, row));

	const copyRowsInto = async (partition: string, rows: readonly z.infer<typeof UserArticleRow>[]) => {
		const landed: z.infer<typeof UserArticleRow>[] = [];
		let moved = 0;
		let pending = rows;
		while (pending.length > 0) {
			const batch = pending;
			const copied = await transactWithConflictRetry<"readlist-gone" | readonly AssignToReadlistOutcome[]>({
				client,
				delay,
				maxAttempts: 8,
				input: { TransactItems: [
					openCheckOf(partition),
					...batch.flatMap((row) => [stillSavedIn(row.userId, row.url), putUnlessSaved(copyOfRow(partition, row))]),
				] },
				onCancelled: async ([open, ...reasons]) => {
					if (conditionFailed(open)) return { handled: true, value: "readlist-gone" };
					if (!reasons.some(conditionFailed)) return { handled: false };
					return { handled: true, value: batch.map((_row, n) => {
						if (conditionFailed(reasons[n * 2 + 1])) return "already-there";
						return conditionFailed(reasons[n * 2]) ? "not-in-source" : "assigned";
					}) };
				},
			});
			if (copied.kind === "written") {
				landed.push(...batch);
				moved += batch.length;
				break;
			}
			const outcomes = copied.value;
			if (outcomes === "readlist-gone") return { outcome: "readlist-gone" as const, landed, moved };
			landed.push(...batch.filter((_row, n) => outcomes[n] === "already-there"));
			pending = batch.filter((_row, n) => outcomes[n] === "assigned");
		}
		return { outcome: "moved" as const, landed, moved };
	};

	const moveReadlistArticles: MoveReadlistArticles = async ({ userId, from, to }) => {
		const source = readlistPartitionValue({ userId, readlist: from });
		const destination = partitionFor({ userId, readlist: to });
		const removeFromSource = (rows: readonly { url: string }[]) =>
			Promise.all(rows.map((row) => userArticles.delete({ Key: { userId: source, url: row.url } })));
		let moved = 0;
		let outcome: "moved" | "readlist-gone" = "moved";
		await forEachPartitionRow(source, async (rows) => {
			const alone = rows.filter((row) => destination === userId || copiesAlone(row));
			const batched = rows.filter((row) => !alone.includes(row));
			for (let start = 0; start < batched.length && outcome === "moved"; start += MOVE_BATCH_ROWS) {
				const copied = await copyRowsInto(destination, batched.slice(start, start + MOVE_BATCH_ROWS));
				await removeFromSource(copied.landed);
				moved += copied.moved;
				outcome = copied.outcome;
			}
			const moveAlone = async (row: z.infer<typeof UserArticleRow>) => {
				if (outcome === "readlist-gone") return;
				const copied = await copyRowInto(userId, destination, row);
				if (copied === "readlist-gone") outcome = copied;
				else if (copied !== "not-in-source") await removeFromSource([row]);
				else if (isPrivateUploadKey(row.url) && await holdsSave({ userId: source, url: row.url })) {
					throw new Error("Private upload release is in progress. Retry the readlist move.");
				}
				if (copied === "assigned") moved += 1;
			};
			const turns = destination === userId ? [alone] : alone.map((row) => [row]);
			for (const turn of turns) await Promise.all(turn.map(moveAlone));
		});
		return { outcome, moved };
	};

	const markReaderReadyEmailSent: MarkReaderReadyEmailSent = async ({ userId, url, at }) => {
		const articleResourceUniqueId = ArticleResourceUniqueId.parse(url);
		const update = assembleRowUpdate({
			schema: UserArticleRow,
			set: { emailSentAt: at.toISOString() },
			remove: [],
			handWrittenSet: { clauses: [], values: {} },
			condition: {
				kind: "expression",
				expression: "attribute_exists(savedAt) AND attribute_not_exists(emailSentAt)",
				values: {},
			},
		});
		await writeIfCondition(() =>
			userArticles.update({ Key: { userId, url: articleResourceUniqueId.value }, ...update }),
		);
	};

	const markSavesInWeeklyBook: MarkSavesInWeeklyBook = async ({ userId, urls, at }) => {
		const update = assembleRowUpdate({
			schema: UserArticleRow,
			set: { weeklyBookAt: at.toISOString() },
			remove: [],
			handWrittenSet: { clauses: [], values: {} },
			condition: {
				kind: "expression",
				expression: "attribute_exists(savedAt) AND attribute_not_exists(weeklyBookAt)",
				values: {},
			},
		});
		await Promise.all(
			urls.map((url) =>
				writeIfCondition(() =>
					userArticles.update({ Key: { userId, url: ArticleResourceUniqueId.parse(url).value }, ...update }),
				),
			),
		);
	};

	const findArticleUrlById: FindArticleUrlById = async (id) => {
		const article = await findArticleByRouteId(id);
		return article ? article.originalUrl : null;
	};

	const findArticleByUrl: FindArticleByUrl = async (url, viewer = ANONYMOUS_VIEWER) => {
		const articleResourceUniqueId = ArticleResourceUniqueId.parse(url);
		const row = await unverifiedArticles.get(
			{ url: articleResourceUniqueId.value },
			{
				projection: [
					"url",
					"routeId",
					"originalUrl",
					"displayUrl",
					"title",
					"siteName",
					"excerpt",
					"wordCount",
					"imageUrl",
					"publishedOn",
					"estimatedReadTime",
					"savedAt",
					"contentSourceTier",
					"purgedAt",
					"readerAvailableAt",
					"ownerUserId",
					"media",
				],
			},
		);
		if (!row) return null;
		if (row.routeId === undefined || row.originalUrl === undefined) {
			logger.warn(
				`[article-store] article row "${articleResourceUniqueId.value}" is missing reader identity columns (routeId/originalUrl); treating it as not found`,
			);
			return null;
		}
		const destinationUrl = articleDestinationUrl({ url: row.originalUrl, displayUrl: row.displayUrl });
		return {
			id: row.routeId,
			url: row.originalUrl,
			destinationUrl,
			metadata: articleDisplayMetadata({
				url: row.originalUrl,
				destinationUrl,
				title: row.title,
				siteName: row.siteName,
				excerpt: row.excerpt,
				wordCount: row.wordCount,
				imageUrl: row.imageUrl,
				publishedOn: row.publishedOn,
				viewer,
				ownerUserId: row.ownerUserId,
			}),
			estimatedReadTime: row.estimatedReadTime,
			savedAt: row.savedAt ? new Date(row.savedAt) : new Date(0),
			contentSourceTier: row.contentSourceTier,
			media: row.media,
			purgedAt: toOptionalDate(row.purgedAt),
			readerAvailableAt: toOptionalDate(row.readerAvailableAt),
		};
	};

	/** Legacy fallback for articles saved before S3 migration. S3 is the primary content store. */
	const readContent: ContentProvider = async (articleResourceUniqueId) => {
		const row = await articleContent.get(
			{ url: articleResourceUniqueId.value },
			{ projection: ArticleContentRow.keyof().options, consistentRead: true },
		);
		if (row === undefined || isUnverifiedWrapperContent(row)) return undefined;
		return row.content;
	};

	return {
		readPersonalDecision,
		changePersonalPick,
		saveArticle,
		saveArticleKeepingPosition,
		allocateSavedAt,
		allocateSavedAtSequence,
		findSavedUrls,
		saveArticleGlobally,
		findArticleById,
		findArticleByUrl,
		findArticleUrlById,
		findArticlesByUser,
		findArticlesAcrossReadlists,
		findPersonalLibrary,
		countArticlesByUser,
		deleteArticle,
		deleteAllUserArticles,
		listUserArticleUrls,
		updateArticleStatus,
		findArticleFreshness,
		findArticleCrawlVersions,
		markArticleViewed,
		markSummaryToggled,
		markRelatedDismissed,
		markOcrPagesHeld,
		markReaderReadyEmailSent,
		markSavesInWeeklyBook,
		findUnreadSavesForDigest,
		readContent,
		saveReadlistArticle,
		saveArticleAsRequested,
		saveReadlistArticleAsRequested,
		findReadlistArticles,
		countReadlistArticles,
		findSearchableText,
		findReadlistArticleById,
		updateArticleStatusAcrossReadlists,
		deleteReadlistArticle,
		purgeReadlistArticle,
		findReadlistFiling,
		findReadlistRemoval: initFindReadlistRemoval({ client, userArticlesTableName }),
		findSmartMatchRevisions: initFindSmartMatchRevisions({ client, userArticlesTableName }),
		recordSmartMatchRevision: initRecordSmartMatchRevision({ client, userArticlesTableName }),
		fileIntoLiveReadlist,
		recordEmailSender,
		fileSmartReadlistMatch: initFileSmartReadlistMatch({ client, userArticlesTableName }),
		completeSmartReadlistFiling: initCompleteSmartReadlistFiling({
			client,
			articlesTableName: tableName,
			userArticlesTableName,
		}),
		markReadlistArticleViewed,
		listUserSavesForUrl,
		countSmartReadlistArticles,
		listUserSavesForUrls,
		assignSavedArticleToReadlist,
		moveReadlistArticles,
	};
}
