import type { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import type {
	ArticleDestinationUrl,
	ArticleDiscoveryQuery,
	ArticleMetadata,
	ArticleStatus,
	GeneratedContentAccess,
	PersonalPickRequest,
	PersonalReadlist,
	SaveProvenance,
	SaveTrigger,
	SuggestionAttribution,
	SavedArticle,
	SavedBookmark,
	SearchableText,
	SearchMatches,
	SenderSelection,
} from "@packages/domain/article";
import type {
	HeldLink,
	HoldOutcome,
	ItemMedia,
	NewsletterLinkCandidate,
	NewsletterLinkSummary,
	NewsletterRowKind,
	CountedNewsletterLinks,
	RemovalClassification,
	RemovalSenders,
	RestoreOutcome,
	SavedLinksJob,
	SavedLinksJobAction,
	SavedLinksJobCounts,
	SavedLinksJobId,
	ReaderArticleHashId,
	StoredArticleBody,
	Viewer,
} from "@packages/domain/article";
import type { EventInstant } from "@packages/domain/event-envelope";
import type { EmailLinkOrdinal } from "@packages/domain/inbox";
import type {
	ReadlistFitEngineVerdict,
	ReadlistFitOverrideId,
	ReadlistFitReaderVerdict,
	ReadlistPurposeVersion,
	ReadlistSlug,
	UnreadCheck,
	UnreadCheckRunId,
	UnreadCheckStep,
	UnreadSavesCursor,
} from "@packages/domain/readlist";
import type { UserId } from "@packages/domain/user";
import { z } from "zod";
import type { PublishSubmitLink } from "./events";
import type { DailySaveCharge } from "./rate-limit";

export type ReadPersonalDecision = (input: { userId: UserId; url: string }) => Promise<string | null>;

export type ChangePersonalPick = (input: {
	userId: UserId;
	url: string;
	picked: boolean;
	request: PersonalPickRequest;
}) => Promise<"updated" | "superseded" | "missing">;

export interface SaveArticleParams {
	dailySaveCharge?: DailySaveCharge;
	bookmark?: SavedBookmark;
	resolvingBookmark?: SavedBookmark;
	readlists?: readonly ReadlistSlug[];
	submission?: Parameters<PublishSubmitLink>[0];
	requestedAt?: Date;
	personalPick?: PersonalPickRequest;
	bulkSave?: true;
	suggestionAttribution?: SuggestionAttribution;
	userId: UserId;
	url: string;
	metadata: ArticleMetadata;
	estimatedReadTime: SavedArticle["estimatedReadTime"];
	provenance: SaveProvenance;
	savedAt: Date;
	saveTrigger: SaveTrigger;
}

export type SortField = "savedAt" | "readAt";
export type SortOrder = "asc" | "desc";

export interface FindArticlesQuery {
	personalScope?: PersonalReadlist;
	managedOrigin?: "bulk" | "unknown";
	userId: UserId;
	status?: ArticleStatus;
	sort?: SortField;
	order?: SortOrder;
	page?: number;
	pageSize?: number;
	/** Skip the article body when reading rows. Use for list/export views that only need metadata. */
	excludeContent?: boolean;
	includeTotal?: boolean;
	discovery?: ArticleDiscoveryQuery;
	senders?: SenderSelection;
}

export interface CountArticlesQuery {
	personalScope?: PersonalReadlist;
	managedOrigin?: "bulk" | "unknown";
	userId: UserId;
	status?: ArticleStatus;
	countLimit?: number;
	discovery?: ArticleDiscoveryQuery;
	senders?: SenderSelection;
}

export interface FindArticlesResult {
	articles: SavedArticle[];
	searchMatches?: SearchMatches;
	total?: number;
	hasMore: boolean;
	page: number;
	pageSize: number;
}

export type FindSearchableText = (params: {
	userId: UserId;
	article: SavedArticle;
	generatedContent: GeneratedContentAccess;
}) => Promise<SearchableText>;

export type SaveArticle = (
	params: SaveArticleParams,
) => Promise<{
	saved: SavedArticle;
	createdUserArticle: boolean;
	wroteUserArticle: boolean;
	dispatchStored?: boolean;
	notFiledInto: readonly ReadlistSlug[];
}>;

export class ArticlePurgedAfterRequest extends Error {
	readonly url: string;
	constructor(url: string) {
		super(`The article was purged at or after the save was requested: ${url}`);
		this.name = "ArticlePurgedAfterRequest";
		this.url = url;
	}
}

export type SaveArticleAsRequested = (
	params: SaveArticleParams & { requestedAt: Date },
) => ReturnType<SaveArticle>;

export type AllocateSavedAt = (params: { userId: UserId }) => Promise<Date>;

export type AllocateSavedAtSequence = (params: {
	userId: UserId;
	count: number;
}) => Promise<Date[]>;

export type FindSavedUrls = (params: {
	userId: UserId;
	urls: readonly string[];
}) => Promise<string[]>;

export interface SaveArticleGloballyParams {
	url: string;
	metadata: ArticleMetadata;
	estimatedReadTime: SavedArticle["estimatedReadTime"];
	savedAt: Date;
}

/** Returned `{ created }` lets the caller distinguish a fresh insert from a
 * no-op upsert on an existing row. */
export type SaveArticleGlobally = (
	params: SaveArticleGloballyParams,
) => Promise<{ created: boolean }>;

export interface BumpArticleSavedAtParams {
	url: string;
	savedAt: Date;
}

export type BumpArticleSavedAt = (
	params: BumpArticleSavedAtParams,
) => Promise<void>;

export type FindArticleById = (
	id: ReaderArticleHashId,
	userId: UserId,
) => Promise<SavedArticle | null>;

export type FindArticleUrlById = (
	id: ReaderArticleHashId,
) => Promise<string | null>;

export interface GlobalArticleData {
	id: ReaderArticleHashId;
	url: string;
	destinationUrl: ArticleDestinationUrl;
	metadata: SavedArticle["metadata"];
	estimatedReadTime: SavedArticle["estimatedReadTime"];
	savedAt: Date;
	contentSourceTier?: "tier-0" | "tier-1" | "tier-2";
	media?: ItemMedia;
	/** Set once the URL's content was purged and the row tombstoned. Serving
	 * surfaces treat a purged row as gone (404) even though the row survives so
	 * in-flight transitions still load it and its id still resolves. */
	purgedAt?: Date;
	/** Set-once instant the crawl axis first reached ready — when the reader
	 * became able to render the body. Absent on rows that have never had a
	 * readable body. */
	readerAvailableAt?: Date;
}

export type FindArticleByUrl = (
	url: string,
	viewer?: Viewer,
) => Promise<GlobalArticleData | null>;

export type FindArticlesByUser = (
	query: FindArticlesQuery,
) => Promise<FindArticlesResult>;

export type FindArticlesAcrossReadlists = (
	query: Omit<FindArticlesQuery, "discovery">,
) => Promise<FindArticlesResult>;

export type CountArticlesByUser = (
	query: CountArticlesQuery,
) => Promise<number>;

export type DeleteArticle = (
	id: ReaderArticleHashId,
	userId: UserId,
) => Promise<boolean>;

export type UpdateArticleStatus = (
	id: ReaderArticleHashId,
	userId: UserId,
	status: ArticleStatus,
	expected?: Pick<SavedArticle, "savedAt" | "readAt" | "statusRevision">,
) => Promise<SavedArticle | null>;

export interface ArticleFreshnessData {
	etag?: string;
	lastModified?: string;
	contentFetchedAt?: string;
	bodyHash?: string;
}

export type FindArticleFreshness = (
	url: string,
) => Promise<ArticleFreshnessData | null>;

/** Minute-precision UTC ISO-8601, e.g. "2026-07-10T09:41Z" — version identity and display value. */
export interface ArticleCrawlVersion {
	crawledAtMinute: string;
	/** The saver whose capture this snapshot preserves. Absent for anonymous
	 * tier-1 content and for snapshots recorded before attribution shipped. */
	authorUserId?: UserId;
}

/** Newest first, minute-deduped at write time; the full log is retained (unbounded,
 * kept forever) and [] for pre-feature articles. */
export type FindArticleCrawlVersions = (
	url: string,
) => Promise<ArticleCrawlVersion[]>;

/** Stamp the per-user reader-view presence signal: the owner opened or polled
 * the reader for this article. Set server-side on every reader open/poll. */
export type MarkArticleViewed = (params: {
	userId: UserId;
	url: string;
	at: Date;
}) => Promise<void>;

/** Record the latest TL;DR open/close toggle for a (user, article) on the
 * per-user row. Last-write-wins: `state: "open"` stamps `lastSummaryOpenedAt`,
 * `state: "closed"` stamps `lastSummaryClosedAt`, each overwriting the previous
 * value so the row always holds the latest of each. The durable record is the
 * row; a `summary_toggled` analytics event (30-day retention) carries the
 * history. Fired by the reader's summary-toggle beacon. */
export type MarkSummaryToggled = (params: {
	userId: UserId;
	url: string;
	state: "open" | "closed";
	at: Date;
}) => Promise<void>;

export type OcrPagesHold = {
	pages: number;
	pagesLeft: number;
	retryAt: Date;
};

export type MarkOcrPagesHeld = (params: {
	userId: UserId;
	url: string;
	hold: OcrPagesHold;
}) => Promise<void>;

export type MarkRelatedDismissed = (params: {
	userId: UserId;
	url: string;
	at: Date;
	suggestionId: ReaderArticleHashId | undefined;
}) => Promise<void>;

/** Set-once stamp recording that a reader-ready email was sent for this
 * (user, url). Idempotent: a second call after the stamp exists is a no-op. */
export type MarkReaderReadyEmailSent = (params: {
	userId: UserId;
	url: string;
	at: Date;
}) => Promise<void>;

export const DigestPageCursorSchema = z.string().brand<"DigestPageCursor">();
export type DigestPageCursor = z.infer<typeof DigestPageCursorSchema>;

export type MarkSavesInWeeklyBook = (params: {
	userId: UserId;
	urls: readonly string[];
	at: Date;
}) => Promise<void>;

export type DigestEmailFilter =
	| { kind: "not-emailed-before"; sendInstant: Date }
	| { kind: "not-in-weekly-book" }
	| { kind: "any" };

export interface DigestCandidate {
	article: SavedArticle;
	emailSentAt: Date | undefined;
	readerAvailableAt: Date | undefined;
	purgedAt: Date | undefined;
}

export interface UnreadSavesForDigestPage {
	candidates: DigestCandidate[];
	nextCursor: DigestPageCursor | undefined;
}

export type FindUnreadSavesForDigest = (query: {
	userId: UserId;
	savedAtOrBefore: Date;
	emailFilter: DigestEmailFilter;
	limit: number;
	cursor: DigestPageCursor | undefined;
}) => Promise<UnreadSavesForDigestPage>;

export type ContentProvider = (articleResourceUniqueId: ArticleResourceUniqueId) => Promise<string | undefined>;

export type ReadArticleContent = (read: { url: string; viewer: Viewer }) => Promise<StoredArticleBody>;
export type FindItemOwner = (url: string) => Promise<UserId | undefined>;

export type SavePrivateItem = (params: {
	url: string;
	ownerUserId: UserId;
	media: Pick<ItemMedia, "kind" | "fileName">;
	savedAt: Date;
}) => Promise<"saved" | "already-saved">;

export type RecordPrivateItemFailure = (params: { url: string; notice: string }) => Promise<"recorded" | "not-found">;

export type RecordPrivateItemSections = (params: { url: string; sectionCount: number }) => Promise<"recorded" | "not-found">;

export type SetArticleEnclosure = (params: {
	url: string;
	enclosure: NonNullable<SavedArticle["enclosure"]>;
}) => Promise<"recorded" | "not-found">;

export type RecordTranscriptOutcome = (params: {
	url: string;
	transcript: NonNullable<ItemMedia["transcript"]>;
}) => Promise<"recorded" | "not-found">;

export type ReadArticleImage = (params: {
	url: string;
	filename: string;
}) => Promise<Uint8Array | undefined>;

/** Delete every per-user article row for a user (account deletion). Only the
 * per-user gateway rows are removed; the URL-keyed global article cache is
 * shared across users and left untouched. */
export type DeleteAllUserArticles = (userId: UserId) => Promise<void>;

export type ReadlistFitOverride = {
	id: ReadlistFitOverrideId;
	url: string;
	anchorText: string;
	host: string;
	engineVerdict?: ReadlistFitEngineVerdict;
	engineReason?: string;
	readerVerdict: ReadlistFitReaderVerdict;
	purposeVersion?: ReadlistPurposeVersion;
	receivedAtMessageId: string;
	ordinal: EmailLinkOrdinal;
	createdAt: Date;
};

export type RecordReadlistFitOverride = (params: {
	userId: UserId;
	readlist: ReadlistSlug;
	override: Omit<ReadlistFitOverride, "id">;
}) => Promise<ReadlistFitOverrideId>;

export type ListReadlistFitOverrides = (params: {
	userId: UserId;
	readlist: ReadlistSlug;
}) => Promise<ReadlistFitOverride[]>;

export type DeleteReadlistFitOverride = (params: {
	userId: UserId;
	readlist: ReadlistSlug;
	id: ReadlistFitOverrideId;
}) => Promise<void>;

export type PurgeReadlistFitOverrides = (params: { userId: UserId; readlist: ReadlistSlug }) => Promise<void>;

export type DeleteReadlistArticleByUrl = (params: {
	userId: UserId;
	readlist: ReadlistSlug;
	url: string;
}) => Promise<boolean>;

/** Every original (un-normalized) URL a user has saved. Used at account deletion
 * to decide, per URL, whether the user was its only saver — in which case the
 * global content is purged. Returns the original URLs (not the normalized
 * partition-key form) so they can be fed back into the URL-keyed content ops. */
export type ListUserArticleUrls = (userId: UserId) => Promise<string[]>;

export type ReadlistFiling =
	| { mode: "manual"; keptPurpose?: string }
	| { mode: "smart"; purpose: string; revision: number; effectiveAt: Date };

export interface ReadlistDefinitionData {
	starterCampaignId?: string;
	slug: ReadlistSlug;
	label: string;
	createdAt: Date;
	pinnedAt?: Date;
	deletingAt?: Date;
	filing?: ReadlistFiling;
}

export type SetSmartReadlistRule = (params: {
	userId: UserId;
	slug: ReadlistSlug;
	purpose: string;
	effectiveAt: Date;
}) => Promise<{ kind: "set"; revision: number } | { kind: "readlist-gone" }>;

export type TurnOffSmartReadlistMatching = (params: {
	userId: UserId;
	slug: ReadlistSlug;
}) => Promise<{ turnedOff: boolean }>;

export type AcceptedSmartFiling = {
	revision: number;
	requestedAt: Date;
	rowSavedAt: Date;
	sharedSavedAt: Date;
};

export type SmartMatchMarkers = {
	kind: "in-all";
	savedAt: Date;
	revisions: ReadonlyMap<ReadlistSlug, number>;
	filings: ReadonlyMap<ReadlistSlug, AcceptedSmartFiling>;
};

export type FindSmartMatchRevisions = (params: {
	userId: UserId;
	storedKey: string;
}) => Promise<{ kind: "not-in-all" } | SmartMatchMarkers>;

export interface UnreadSave {
	storedKey: string;
	savedAt: Date;
	provenance: SaveProvenance | undefined;
	revisions: ReadonlyMap<ReadlistSlug, number>;
	filings: ReadonlyMap<ReadlistSlug, AcceptedSmartFiling>;
	removedAt: Date | undefined;
	cursor: UnreadSavesCursor;
}

export type FindUnreadSaves = (query: {
	userId: UserId;
	readlist: ReadlistSlug;
	savedAtOrBefore: Date;
	limit: number;
	cursor: UnreadSavesCursor | undefined;
}) => Promise<{ saves: UnreadSave[]; nextCursor: UnreadSavesCursor | undefined }>;

export interface ReadlistStanding {
	held: boolean;
	removedAt: Date | undefined;
}

export type FindReadlistStandings = (params: {
	userId: UserId;
	readlist: ReadlistSlug;
	storedKeys: readonly string[];
}) => Promise<ReadonlyMap<string, ReadlistStanding>>;

export type RecordSmartMatchRevision = (params: {
	userId: UserId;
	storedKey: string;
	readlist: ReadlistSlug;
	revision: number;
}) => Promise<{ recorded: boolean }>;

export type CreateReadlistDefinition = (params: {
	userId: UserId;
	slug: ReadlistSlug;
	label: string;
	createdAt: Date;
}) => Promise<{ created: boolean; ownedCount: number }>;

export type ListReadlistDefinitions = (userId: UserId) => Promise<ReadlistDefinitionData[]>;

export type RenameReadlistDefinition = (params: {
	userId: UserId;
	slug: ReadlistSlug;
	label: string;
}) => Promise<{ renamed: boolean }>;

export type PinReadlistDefinition = (params: {
	userId: UserId;
	slug: ReadlistSlug;
	pinnedAt: Date;
}) => Promise<{ pinned: boolean }>;

export type UnpinReadlistDefinition = (params: {
	userId: UserId;
	slug: ReadlistSlug;
}) => Promise<{ unpinned: boolean }>;

export type CloseReadlistDefinition = (params: {
	userId: UserId;
	slug: ReadlistSlug;
	deletingAt: Date;
}) => Promise<{ closed: boolean }>;

export type DeleteReadlistDefinition = (params: {
	userId: UserId;
	slug: ReadlistSlug;
}) => Promise<{ deleted: boolean }>;

export interface SaveReadlistArticleParams extends Omit<SaveArticleParams, "saveTrigger"> {
	readlist: ReadlistSlug;
}

export type SaveReadlistArticle = (
	params: SaveReadlistArticleParams,
) => Promise<
	| { outcome: "saved"; saved: SavedArticle; createdUserArticle: boolean; wroteUserArticle: boolean }
	| { outcome: "readlist-gone" }
>;

export type SaveReadlistArticleAsRequested = (
	params: SaveReadlistArticleParams & { requestedAt: Date },
) => ReturnType<SaveReadlistArticle>;

export interface FindReadlistArticlesQuery extends FindArticlesQuery {
	readlist: ReadlistSlug;
}

export type FindReadlistArticles = (query: FindReadlistArticlesQuery) => Promise<FindArticlesResult>;

export interface CountReadlistArticlesQuery extends CountArticlesQuery {
	readlist: ReadlistSlug;
}

export type CountReadlistArticles = (query: CountReadlistArticlesQuery) => Promise<number>;

export type FindReadlistArticleById = (params: {
	id: ReaderArticleHashId;
	userId: UserId;
	readlist: ReadlistSlug;
}) => Promise<SavedArticle | null>;

export type UpdateArticleStatusAcrossReadlists = (params: {
	id: ReaderArticleHashId;
	userId: UserId;
	addressed: ReadlistSlug;
	status: ArticleStatus;
}) => Promise<SavedArticle | null>;

export type DeleteReadlistArticle = (params: {
	id: ReaderArticleHashId;
	userId: UserId;
	readlist: ReadlistSlug;
}) => Promise<boolean>;

export type PurgeReadlistArticle = DeleteReadlistArticle;

export type FindReadlistFiling = (params: {
	userId: UserId;
	readlist: ReadlistSlug;
	url: string;
}) => Promise<{ savedAt: Date; status: ArticleStatus; readAt?: Date } | undefined>;

export type FindReadlistRemoval = (params: {
	userId: UserId;
	readlist: ReadlistSlug;
	url: string;
}) => Promise<EventInstant | undefined>;

export type ReadlistFilingLandsAs = { status: "unread" } | { status: "read"; readAt: Date };

export type FileIntoLiveReadlistOutcome =
	| "filed"
	| "newer-row-won"
	| "readlist-gone"
	| "removed-after-request"
	| "not-in-all";

export type FileIntoLiveReadlist = (params: {
	userId: UserId;
	readlist: ReadlistSlug;
	url: string;
	savedAt: Date;
	provenance: SaveProvenance;
	suggestionAttribution?: SuggestionAttribution;
	requestedAt: Date;
	landsAs: ReadlistFilingLandsAs;
}) => Promise<{ outcome: FileIntoLiveReadlistOutcome }>;

export type RecordEmailSender = (params: {
	userId: UserId;
	url: string;
	readlist: ReadlistSlug;
	senderEmail: string;
}) => Promise<void>;

export type SmartReadlistFilingRefusal = "newer-row-won" | "removed-after-request" | "not-in-all" | "smart-rule-changed";

export type FileSmartReadlistMatch = (params: {
	userId: UserId;
	readlist: ReadlistSlug;
	url: string;
	provenance: SaveProvenance;
	landsAs: ReadlistFilingLandsAs;
	filing: AcceptedSmartFiling;
}) => Promise<{ outcome: "filed"; filing: AcceptedSmartFiling } | { outcome: SmartReadlistFilingRefusal }>;

export type SharedSavedAtOutcome = "updated" | "already-later" | "article-missing";

export type CompleteSmartReadlistFiling = (params: {
	userId: UserId;
	readlist: ReadlistSlug;
	url: string;
	filing: AcceptedSmartFiling;
}) => Promise<{ outcome: "filed"; shared: SharedSavedAtOutcome } | { outcome: SmartReadlistFilingRefusal }>;

export type MarkReadlistArticleViewed = (params: {
	userId: UserId;
	readlist: ReadlistSlug;
	url: string;
	at: Date;
}) => Promise<void>;

export type AssignToReadlistOutcome = "assigned" | "already-there" | "not-in-source" | "readlist-gone";

export type AssignSavedArticleToReadlist = (params: {
	userId: UserId;
	readlist: ReadlistSlug;
	from: ReadlistSlug;
	url: string;
	savedAt: Date;
}) => Promise<{ outcome: AssignToReadlistOutcome }>;

export type MoveReadlistArticles = (params: {
	userId: UserId;
	from: ReadlistSlug;
	to: ReadlistSlug;
}) => Promise<{ outcome: "moved" | "readlist-gone"; moved: number }>;

export type ListUserSavesForUrl = (params: {
	userId: UserId;
	url: string;
}) => Promise<{ readlist?: ReadlistSlug; personalDecision?: string }[]>;

export type QueueRowKey = { userId: string; url: string };

export type FindQueueRowKeys = (input: { userId: UserId; urls: readonly string[] }) => Promise<QueueRowKey[]>;

/** Returns ten only after confirming the memberships and purposes in a single snapshot. */
export type CountSmartReadlistArticles = (params: {
	userId: UserId;
	readlists: readonly ReadlistSlug[];
}) => Promise<number>;

export type ListUserSavesForUrls = (params: {
	userId: UserId;
	urls: readonly string[];
	readlists?: readonly ReadlistSlug[];
}) => Promise<Map<string, { readlist?: ReadlistSlug; picked?: true; personalDecision?: string }[]>>;

export type WrapperSourceBinding = { contentSourceUrl: string; sourceOriginalUrl: string };

export type IdentityRow =
	| { kind: "absent" }
	| { kind: "article"; originalUrl?: string; sourceBinding?: WrapperSourceBinding }
	| { kind: "alias"; targetUrl: string; sourceBinding?: WrapperSourceBinding };

export type FindIdentityRow = (url: string) => Promise<IdentityRow>;

/**
 * First-writer-wins claim of `id(aliasUrl) → targetOriginalUrl`.
 */
export type ClaimCanonicalAlias = (params: {
	aliasUrl: string;
	targetOriginalUrl: string;
	now: Date;
	sourceBinding?: WrapperSourceBinding;
}) => Promise<void>;

export type PinContentSource = (params: {
	articleUrl: string;
	contentSourceUrl: string;
	sourceOriginalUrl: string;
}) => Promise<void>;

/** The identity a save/view should operate on: the alias target when `url` is an
 * adopted terminal, else `url` unchanged. Depth-1 — an alias never points at
 * another alias, so one lookup is total. */
export type ResolveCanonicalIdentity = (url: string) => Promise<string>;

export type FindSavedArticleForLink = (input: { userId: UserId; url: string }) => Promise<
	| { kind: "saved"; resolvedUrl: string; article: SavedArticle }
	| { kind: "not-saved"; resolvedUrl: string }
>;

export type RepairWrapperIdentity = (params: {
	articleUrl: string;
	expectedOriginalUrl: string;
	originalUrl: string;
	contentSourceUrl?: string;
}) => Promise<boolean>;

export type HasNewsletterLink = (params: { userId: UserId }) => Promise<boolean>;

export type SummariseNewsletterLinks = (params: { userId: UserId; cutoff: Date }) => Promise<NewsletterLinkSummary>;

export type FindNewsletterIssueStates = (params: {
	userId: UserId;
	cutoff: Date;
}) => Promise<ReadonlyMap<string, RemovalClassification>>;

export type MoveNewsletterLinkToHold = (params: {
	userId: UserId;
	jobId: SavedLinksJobId;
	storedKey: string;
	cutoff: Date;
	senders: RemovalSenders;
	readlists: readonly ReadlistSlug[];
	kind: NewsletterRowKind;
	now: Date;
}) => Promise<HoldOutcome>;

export type RestoreHeldLink = (params: { userId: UserId; heldKey: string; now: Date }) => Promise<RestoreOutcome>;

export type ForEachHeldLinkPage = (params: {
	userId: UserId;
	now: Date;
	onPage: (links: HeldLink[]) => Promise<void>;
}) => Promise<void>;

export type ForEachRemovalCandidatePage = (params: {
	userId: UserId;
	onPage: (candidates: NewsletterLinkCandidate[]) => Promise<void>;
}) => Promise<void>;

export type FindOriginalUrls = (params: { storedKeys: readonly string[] }) => Promise<Map<string, string>>;

export type HeldLinkIdentityGap =
	| "missing"
	| "no-original-url"
	| "missing-target"
	| "unverified-target"
	| "alias-cycle"
	| "alias-depth-exceeded"
	| "not-owned";

export type HeldLinkIdentity =
	| { kind: "recorded"; originalUrl: string }
	| { kind: "canonical-alias"; canonicalUrl: string }
	| { kind: "unresolved"; gap: HeldLinkIdentityGap };

export type FindHeldLinkIdentities = (params: {
	userId: UserId;
	storedKeys: readonly string[];
}) => Promise<ReadonlyMap<string, HeldLinkIdentity>>;

export type FindUnrestorableArticles = (params: { storedKeys: readonly string[] }) => Promise<ReadonlySet<string>>;

export type FindKeysInAll = (params: { userId: UserId; storedKeys: readonly string[] }) => Promise<ReadonlySet<string>>;

export type HasHeldLinks = (params: { userId: UserId; now: Date }) => Promise<boolean>;

export type FindHeldLink = (params: { userId: UserId; storedKey: string; now: Date }) => Promise<HeldLink | undefined>;

export type RequestSavedLinksJob = (params: {
	userId: UserId;
	jobId: SavedLinksJobId;
	action: SavedLinksJobAction;
	requestedAt: Date;
}) => Promise<{ outcome: "claimed" } | { outcome: "busy"; job: SavedLinksJob }>;

export type RecordSavedLinksJobProgress = (params: {
	userId: UserId;
	jobId: SavedLinksJobId;
	counts: SavedLinksJobCounts;
}) => Promise<{ outcome: "recorded" } | { outcome: "stale" }>;

export type RecordCountedNewsletterLinks = (params: {
	userId: UserId;
	jobId: SavedLinksJobId;
	counted: CountedNewsletterLinks;
}) => Promise<{ outcome: "recorded" } | { outcome: "stale" }>;

export type FinishSavedLinksJob = (params: {
	userId: UserId;
	jobId: SavedLinksJobId;
	state: "completed" | "failed";
	counts: SavedLinksJobCounts;
	finishedAt: Date;
}) => Promise<{ outcome: "recorded" } | { outcome: "stale" }>;

export type FindSavedLinksJob = (params: { userId: UserId }) => Promise<SavedLinksJob | undefined>;

export type WithdrawSavedLinksJob = (params: {
	userId: UserId;
	jobId: SavedLinksJobId;
}) => Promise<{ outcome: "withdrawn" } | { outcome: "stale" }>;

export type StartUnreadCheck = (params: {
	userId: UserId;
	runId: UnreadCheckRunId;
	readlist: ReadlistSlug;
	revision: number;
	pressedAt: Date;
}) => Promise<{ outcome: "started" } | { outcome: "busy" }>;

export type RecordUnreadCheckStep = (params: {
	userId: UserId;
	runId: UnreadCheckRunId;
	generation: number;
	at: Date;
	step: UnreadCheckStep;
}) => Promise<{ outcome: "recorded" } | { outcome: "stale" }>;

export type StopUnreadCheck = (params: {
	userId: UserId;
	runId: UnreadCheckRunId;
	generation: number;
}) => Promise<{ outcome: "recorded" } | { outcome: "stale" }>;

export type FindUnreadCheck = (params: { userId: UserId }) => Promise<UnreadCheck | undefined>;
