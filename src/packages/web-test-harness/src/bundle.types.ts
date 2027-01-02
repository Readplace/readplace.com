import type {
	EngagementStarterState,
	FindPersonalLibrary,
	SaveStarterPack,
} from "@packages/provider-contracts/engagement-starter";
import type {
	ClaimCanonicalAlias,
	FindIdentityRow,
	FindQueueRowKeys,
	PinContentSource,
	QueueRowKey,
	RecordPrivateItemFailure,
	RecordPrivateItemSections,
	RecordTranscriptOutcome,
	SaveArticleAsRequested,
	SaveReadlistArticleAsRequested,
	SetArticleEnclosure,
	SavePrivateItem,
	MoveNewsletterLinkToHold,
	FindOriginalUrls,
	FindHeldLinkIdentities,
	FindKeysInAll,
	FindUnrestorableArticles,
	RestoreHeldLink,
	ForEachHeldLinkPage,
	HasHeldLinks,
	FindHeldLink,
	RequestSavedLinksJob,
	RecordCountedNewsletterLinks,
	RecordSavedLinksJobProgress,
	FinishSavedLinksJob,
	FindSavedLinksJob,
	WithdrawSavedLinksJob,
} from "@packages/provider-contracts/article-store";
import type { CrawlArticle } from "@packages/crawl-article";
import type { CandidateId, NewsletterLinkRow, SavedArticle } from "@packages/domain/article";
import type { ReadCanonicalSnapshot } from "@packages/provider-contracts/canonical-snapshot";
import type { FindGmailAccountEmail } from "@packages/provider-contracts/gmail-account";
import type { ExchangeGmailCode } from "@packages/provider-contracts/gmail-oauth";
import type { GmailMonitoringStore } from "@packages/provider-contracts/gmail-monitoring";
import type {
	ForwardableSender,
	GmailAccountEmail,
	GmailConnectionStore,
	GmailCredentialsStore,
	GmailDiscoveryStore,
	GmailHistoryImportCancelReason,
	GmailHistoryImportJob,
	GmailHistoryImportJobId,
	GmailHistoryImportStore,
	GmailMappingStore,
	GmailMessageUpdateStore,
	GmailSenderStore,
} from "@packages/domain/gmail";
import type { NewsletterCatalogSeed } from "@packages/domain/newsletter-catalog";
import type { ReadNewsletterCatalog, WriteNewsletterCatalog } from "@packages/provider-contracts/newsletter-catalog";
import type { FindCanaryReport, SaveCanaryReport } from "@packages/provider-contracts/canary-report";
import type { MintBrowserHandoffCode, RedeemBrowserHandoffCode } from "@packages/provider-contracts/browser-handoff";
import type { Logger, LogError } from "@packages/logger";
import type { ClaimResolutionOnView } from "@packages/provider-contracts/article-resolution-on-view";
import type { PublishCheckUnreadSaves, PublishRecrawlEmailIssueLinks, PublishResolveArticleOnView } from "@packages/provider-contracts/events";
import type {
	ArticleMetadata,
	ArticleStatus,
	HighlightId,
	Minutes,
	ReaderArticleHashId,
	ValidateSaveableUrl,
} from "@packages/domain/article";
import type {
	CreateHighlight,
	DeleteAllUserHighlights,
	DeleteArticleHighlights,
	DeleteHighlight,
	ListAllUserHighlights,
	ListArticleHighlights,
	ListHighlightsOfArticle,
	UpdateHighlightNote,
	WriteHighlightAnchor,
} from "@packages/provider-contracts/highlights";
import type {
	DeleteAllReadingPlaces,
	DeleteReadingPlace,
	FindReadingPlace,
	LoadReadingPlaces,
	SaveReadingPlace,
} from "@packages/provider-contracts/reading-places";
import type { ReadlistSlug } from "@packages/domain/readlist";
import type {
	FindPastReads,
	FindRelatedArticles,
	MarkPastReadsBudgetBlocked,
	MarkPastReadsReady,
	MarkRelatedPassesRequested,
	MarkRelatedPassesRequestedOutcome,
	ReadRelatedPassRequestState,
	MarkRelatedArticlesReady,
	MarkRelatedArticlesSkipped,
} from "@packages/provider-contracts/related-articles";
import type { ImportSessionStore } from "@packages/domain/import-session";
import type {
	ClaimMediaUpload,
	CreateAnyMediaUploadSession,
	FailMediaUpload,
	FindMediaUploadByCapability,
	HeadMediaPendingOriginal,
	MarkMediaUploadCommitted,
	MarkMediaUploadInspecting,
	MediaUploadSession,
	MintMediaPendingPost,
	PresignEnclosure,
	PresignMediaImage,
	PublishMediaUploadCommitted,
	PublishMediaUploadStaged,
	ReadMediaPendingPrefix,
	RecordMediaInspection,
	RecordTimedMediaFacts,
} from "@packages/domain";
import type {
	InboxAddressStore,
	InboxEmailLinkStore,
	InboxEmailStore,
	InboxSavedLinkStore,
} from "@packages/domain/inbox";
import type { ExtractLinksFromPageUrl } from "@packages/extract-links-from-page";
import type { ParseArticleResult } from "@packages/article-parser";
import type {
	ArticleCrawlVersion,
	BotDefenseEvent,
	CheckoutPaymentStatus,
	CheckoutSessionId,
	ClaimPendingSignup,
	FindPendingSignup,
	ClaimRateLimitUnits,
	ReadOcrPagesLeft,
	ConsumeRateLimit,
	ConsumeRateLimitOnce,
	ContentProvider,
	ConversionEvent,
	ChangePersonalPick,
	ReadPersonalDecision,
	CountArticlesByUser,
	CountEarlyIntentionalSave,
	MarkActivationThresholdReached,
	SetKeepOfferDismissed,
	FindHomeReadlist,
	SetHomeReadlist,
	CreateAppleUser,
	CreateChargeReminderSchedule,
	CreateAgeLockDeletionSchedule,
	DeleteAgeLockDeletionSchedule,
	CreateCheckoutSession,
	CreateDeferredCancellationSchedule,
	CreateGoogleUser,
	CreatePasswordResetToken,
	CreateSession,
	CreateSubscriptionOnExistingCustomer,
	CreateTrialEndSchedule,
	CreateTrialFeedbackEmailSchedule,
	CreateTrialNudgeSchedule,
	CreateTrialReminderSchedule,
	CreateUser,
	CreateUserWithPasswordHash,
	CreateVerificationToken,
	DeleteArticle,
	DeleteAllUserArticles,
	DeleteChargeReminderSchedule,
	DeleteDeferredCancellationSchedule,
	DeleteTrialEndSchedule,
	DeleteTrialFeedbackEmailSchedule,
	DeleteTrialReminderSchedule,
	DestroyOAuthGrantSessions,
	DestroySession,
	DestroyUserSessions,
	EmailMessage,
	ExchangeAppleCode,
	ExchangeGoogleCode,
	FindArticleById,
	FindArticleByUrl,
	FindArticleCrawlStatus,
	FindArticleCrawlVersions,
	FindArticleFreshness,
	FindAppleRefreshTokenByUserId,
	FindArticleUrlById,
	FindArticlesAcrossReadlists,
	FindArticlesByUser,
	FindEmailByUserId,
	FindExportRecipient,
	FindUserContactByUserId,
	FindGeneratedSummary,
	FindSubscriptionBySubscriptionId,
	FindSubscriptionByUserId,
	FindSubscriptionNextCharge,
	FindSubscriptionPaymentMethod,
	FindUnreadSavesForDigest,
	InvoiceSummary,
	ListInvoices,
	SaveReadlistArticle,
	FindReadlistArticles,
	FindSearchableText,
	CountReadlistArticles,
	FindReadlistArticleById,
	UpdateArticleStatusAcrossReadlists,
	DeleteReadlistArticle,
	PurgeReadlistArticle,
	FileIntoLiveReadlist,
	RecordEmailSender,
	FileSmartReadlistMatch,
	CompleteSmartReadlistFiling,
	FindReadlistFiling,
	FindReadlistRemoval,
	MarkReadlistArticleViewed,
	AssignSavedArticleToReadlist,
	MoveReadlistArticles,
	ListUserSavesForUrl,
	CountSmartReadlistArticles,
	ListUserSavesForUrls,
	CreateReadlistDefinition,
	DeleteReadlistDefinition,
	RecordReadlistFitOverride,
	ListReadlistFitOverrides,
	DeleteReadlistFitOverride,
	PurgeReadlistFitOverrides,
	DeleteReadlistArticleByUrl,
	ListReadlistDefinitions,
	RenameReadlistDefinition,
	CloseReadlistDefinition,
	PinReadlistDefinition,
	UnpinReadlistDefinition,
	SetSmartReadlistRule,
	TurnOffSmartReadlistMatching,
	FindUnreadCheck,
	RecordUnreadCheckStep,
	StartUnreadCheck,
	StopUnreadCheck,
	FindReadlistStandings,
	FindUnreadSaves,
	FindSmartMatchRevisions,
	RecordSmartMatchRevision,
	FindUserByEmail,
	FindUserById,
	FindUserPasswordStatus,
	FailOperatorRecrawlDispatch,
	FindOperatorRecrawl,
	InMemoryForceMarkCrawlPending,
	StartOperatorRecrawl,
	GetOnboardingSignals,
	GetSessionUserId,
	RenewSession,
	InMemoryMarkCrawlFailed,
	InMemoryMarkCrawlReady,
	InMemoryMarkCrawlStage,
	InMemoryMarkCrawlUnsupported,
	InMemorySettleOperatorRecrawl,
	ListUserArticleUrls,
	MarkAccountDeleted,
	MarkArticleViewed,
	MarkCrawlPending,
	MarkEmailVerified,
	MarkExportDelivered,
	MarkExportFailed,
	MarkAgeLocked,
	ClearAgeLock,
	MarkReaderReadyEmailSent,
	MarkSavesInWeeklyBook,
	MarkOcrPagesHeld,
	MarkRelatedDismissed,
	MarkSummaryToggled,
	MarkSessionEmailVerified,
	SetSessionReadlistFilter,
	FindSessionOAuthGrant,
	FindSessionAdminMfaVerifiedAt,
	MarkSessionAdminMfaVerified,
	FindSessionReadlistFilter,
	MarkSubscriptionActive,
	MarkSummaryPending,
	OAuthModel,
	OnUnpaidFirstInvoice,
	RevokeAllUserOAuthTokens,
	RevokeOtherUserOAuthGrants,
	ListUserOAuthClients,
	RevokeUserOAuthClient,
	FindOAuthClient,
	RegisterOAuthClient,
	ValidateOAuthRedirectUri,
	BeginAddCard,
	CardSetupId,
	GetCardSetupResult,
	ListCards,
	RemoveCard,
	SavedCard,
	SetPrimaryCard,
	PublishCancelSubscriptionCommand,
	PublishComputeRelatedPastReads,
	PublishComputeRelatedPasses,
	PublishDeleteAccountCommand,
	PublishExportUserDataCommand,
	PublishLinkDequeued,
	PublishQueueEntryCreated,
	PublishLinkQueued,
	PublishLinkSaved,
	PublishRecrawlLinkInitiated,
	PublishRemoveMyContent,
	PublishSaveAnonymousLink,
	PublishSubmitLink,
	PublishSaveLinkRawHtmlCommand,
	PublishSaveLinkRawPdfCommand,
	PublishStaleCheckRequested,
	PublishUpdateFetchTimestamp,
	PutPendingHtml,
	PutPendingPdf,
	CreateUploadSlot,
	StatPendingUpload,
	ReadPendingUploadPrefix,
	RateLimitRules,
	FindItemOwner,
	ReadArticleContent,
	ReadArticleImage,
	RecordDeleteArticleAcknowledged,
	RecordEmailStepMarkedDone,
	RecordGmailStepDismissed,
	RecordInboxArticleQueued,
	RecordMarkReadAcrossQueuesAcknowledged,
	RecordNativeAppAnyActivity,
	RecordNativeAppSavedArticle,
	RecordSmartReadlistMinimumReached,
	RecordNextReadMinimumReached,
	RecordOnboardingOutstandingVersion,
	RefreshArticleIfStale,
	ResolvePriceId,
	RetrieveCheckoutSession,
	ReverseScheduledCancellation,
	SaveAppleRefreshToken,
	SetQueueDigestOptOut,
	SetKindleAddress,
	SetUserAppearance,
	SetUserTextSize,
	SetUserLocale,
	RecordSystemLocale,
	RecordMainlandChinaSeen,
	SetUserDisplayName,
	AllocateSavedAt,
	AllocateSavedAtSequence,
	FindSavedUrls,
	SaveArticle,
	SaveArticleGlobally,
	ScheduleCancellationAtPeriodEnd,
	SetSubscriptionNextCharge,
	SubscriptionNextCharge,
	SendEmail,
	StorePendingSignup,
	SubscriptionRecord,
	UpdateArticleStatus,
	UpdatePassword,
	RecordFounderNote,
	UpsertActiveSubscription,
	UpsertTrialingSubscription,
	UserAcquisitionAttribution,
	UserExistsByEmail,
	ValidateAccessToken,
	VerifyCredentials,
	VerifyEmailToken,
	CreateAgeUnlockToken,
	ConsumeAgeUnlockToken,
	VerifyPasswordResetToken,
} from "@packages/provider-contracts";
import type { UserId } from "@packages/domain/user";
import type { RateLimitRule } from "@packages/domain/rate-limit";
import type { InboxAddress, InboxAddressEntry } from "@packages/domain/inbox";

export type { ValidateAccessToken };

export type MarkSubscriptionPendingCancellation = (input: {
	userId: UserId;
	cancellationEffectiveAt: string;
}) => Promise<void>;

export type MarkSubscriptionCancelledByUserId = (input: {
	userId: UserId;
}) => Promise<void>;

export interface AuthBundle {
	hashPassword: (password: string) => Promise<string>;
	createUser: CreateUser;
	createUserWithPasswordHash: CreateUserWithPasswordHash;
	createGoogleUser: CreateGoogleUser;
	createAppleUser: CreateAppleUser;
	saveAppleRefreshToken: SaveAppleRefreshToken;
	findAppleRefreshTokenByUserId: FindAppleRefreshTokenByUserId;
	findUserByEmail: FindUserByEmail;
	verifyCredentials: VerifyCredentials;
	createSession: CreateSession;
	getSessionUserId: GetSessionUserId;
	renewSession: RenewSession;
	destroySession: DestroySession;
	destroyUserSessions: DestroyUserSessions;
	destroyOAuthGrantSessions: DestroyOAuthGrantSessions;
	markAccountDeleted: MarkAccountDeleted;
	countEarlyIntentionalSave: CountEarlyIntentionalSave;
	markActivationThresholdReached: MarkActivationThresholdReached;
	setKeepOfferDismissed: SetKeepOfferDismissed;
	findHomeReadlist: FindHomeReadlist;
	setHomeReadlist: SetHomeReadlist;
	markEmailVerified: MarkEmailVerified;
	markAgeLocked: MarkAgeLocked;
	clearAgeLock: ClearAgeLock;
	markSessionEmailVerified: MarkSessionEmailVerified;
	setSessionReadlistFilter: SetSessionReadlistFilter;
	findSessionReadlistFilter: FindSessionReadlistFilter;
	findSessionOAuthGrant: FindSessionOAuthGrant;
	markSessionAdminMfaVerified: MarkSessionAdminMfaVerified;
	findSessionAdminMfaVerifiedAt: FindSessionAdminMfaVerifiedAt;
	userExistsByEmail: UserExistsByEmail;
	updatePassword: UpdatePassword;
	findEmailByUserId: FindEmailByUserId;
	findExportRecipient: FindExportRecipient;
	markExportDelivered: MarkExportDelivered;
	markExportFailed: MarkExportFailed;
	findUserById: FindUserById;
	findUserPasswordStatus: FindUserPasswordStatus;
	findUserContactByUserId: FindUserContactByUserId;
	setUserAppearance: SetUserAppearance;
	setUserTextSize: SetUserTextSize;
	setUserLocale: SetUserLocale;
	recordSystemLocale: RecordSystemLocale;
	recordMainlandChinaSeen: RecordMainlandChinaSeen;
	setQueueDigestOptOut: SetQueueDigestOptOut;
	setKindleAddress: SetKindleAddress;
	setUserDisplayName: SetUserDisplayName;
	deleteUser: (email: string) => Promise<void>;
	backdateRegistration: (params: { userId: UserId; registeredAt: string }) => Promise<void>;
	getAcquisitionAttribution: (email: string) => Promise<UserAcquisitionAttribution | undefined>;
}

export interface HostedCheckoutBundle {
	createCheckoutSession: CreateCheckoutSession;
	retrieveCheckoutSession: RetrieveCheckoutSession;
	markPaid: (
		id: CheckoutSessionId,
		opts?: { paymentStatus: CheckoutPaymentStatus; amountTotal: number },
	) => void;
	getCheckoutUrl: (id: CheckoutSessionId) => string;
	createdCheckoutSessions: () => Array<{
		id: CheckoutSessionId;
		priceId: string;
		customerEmail: string;
		coupon: string | null;
	}>;
}

export interface PendingSignupBundle {
	storePendingSignup: StorePendingSignup;
	findPendingSignup: FindPendingSignup;
	claimPendingSignup: ClaimPendingSignup;
}

export interface SubscriptionProvidersBundle {
	findByUserId: FindSubscriptionByUserId;
	findBySubscriptionId: FindSubscriptionBySubscriptionId;
	upsertTrialing: UpsertTrialingSubscription;
	upsertActive: UpsertActiveSubscription;
	recordFounderNote: RecordFounderNote;
	markPendingCancellation: MarkSubscriptionPendingCancellation;
	markCancelledByUserId: MarkSubscriptionCancelledByUserId;
	markActive: MarkSubscriptionActive;
	setNextCharge: SetSubscriptionNextCharge;
	seedRow: (row: SubscriptionRecord) => void;
}

export interface TrialSchedulerBundle {
	createTrialEndSchedule: CreateTrialEndSchedule;
	deleteTrialEndSchedule: DeleteTrialEndSchedule;
	createDeferredCancellationSchedule: CreateDeferredCancellationSchedule;
	deleteDeferredCancellationSchedule: DeleteDeferredCancellationSchedule;
	createTrialFeedbackEmailSchedule: CreateTrialFeedbackEmailSchedule;
	deleteTrialFeedbackEmailSchedule: DeleteTrialFeedbackEmailSchedule;
	getTrialFeedbackEmailSchedule: (userId: UserId) => string | undefined;
	trialFeedbackEmailDeleteCalls: () => readonly UserId[];
	createTrialReminderSchedule: CreateTrialReminderSchedule;
	deleteTrialReminderSchedule: DeleteTrialReminderSchedule;
	createTrialNudgeSchedule: CreateTrialNudgeSchedule;
	getSchedule: (userId: UserId) => string | undefined;
	allSchedules: () => readonly { userId: UserId; firesAt: string }[];
	deleteCalls: () => readonly UserId[];
	getDeferredCancellationSchedule: (userId: UserId) => string | undefined;
	allDeferredCancellationSchedules: () => readonly { userId: UserId; firesAt: string }[];
	deferredCancellationDeleteCalls: () => readonly UserId[];
	getTrialReminderSchedule: (userId: UserId) => string | undefined;
	allTrialReminderSchedules: () => readonly { userId: UserId; firesAt: string }[];
	trialReminderDeleteCalls: () => readonly UserId[];
	createChargeReminderSchedule: CreateChargeReminderSchedule;
	createAgeLockDeletionSchedule: CreateAgeLockDeletionSchedule;
	deleteAgeLockDeletionSchedule: DeleteAgeLockDeletionSchedule;
	getAgeLockDeletionSchedule: (userId: UserId) => string | undefined;
	ageLockDeletionDeleteCalls: () => readonly UserId[];
	deleteChargeReminderSchedule: DeleteChargeReminderSchedule;
	getChargeReminderSchedule: (
		userId: UserId,
	) => { firesAt: string; chargeAt: string } | undefined;
	allChargeReminderSchedules: () => readonly {
		userId: UserId;
		firesAt: string;
		chargeAt: string;
	}[];
	chargeReminderDeleteCalls: () => readonly UserId[];
}

export interface PaymentMethodsBundle {
	listCards: ListCards;
	beginAddCard: BeginAddCard;
	getCardSetupResult: GetCardSetupResult;
	removeCard: RemoveCard;
	setPrimaryCard: SetPrimaryCard;
	seedCards: (input: { customerId: string; cards: SavedCard[] }) => void;
	completeCardSetup: (input: { setupId: CardSetupId; card: SavedCard }) => void;
	failCardSetup: (input: { setupId: CardSetupId; reason?: string }) => void;
}

export interface SubscriptionBillingBundle {
	createSubscriptionOnExistingCustomer: CreateSubscriptionOnExistingCustomer;
	findSubscriptionNextCharge: FindSubscriptionNextCharge;
	findSubscriptionPaymentMethod: FindSubscriptionPaymentMethod;
	seedSubscriptionPaymentMethod: (input: { subscriptionId: string; paymentMethodId: string }) => void;
	scheduleCancellationAtPeriodEnd: ScheduleCancellationAtPeriodEnd;
	reverseScheduledCancellation: ReverseScheduledCancellation;
	createdSubscriptions: () => readonly {
		customerId: string;
		priceId: string;
		userId: UserId;
		onUnpaidFirstInvoice: OnUnpaidFirstInvoice;
		paymentMethodId?: string;
		subscriptionId: string;
	}[];
	scheduledCancellations: () => readonly { subscriptionId: string; cancellationEffectiveAt: string }[];
	reversedCancellations: () => readonly string[];
	seedNextCharge: (input: { subscriptionId: string; nextCharge: SubscriptionNextCharge }) => void;
	failNextChargeLookup: () => void;
	nextChargeLookups: () => readonly string[];
	listInvoices: ListInvoices;
	seedInvoices: (input: { customerId: string; invoices: InvoiceSummary[] }) => void;
	failInvoiceLookup: () => void;
	invoiceLookups: () => readonly string[];
}

export interface ArticleStoreBundle {
	holdBulkArticle(userId: UserId, url: string, now: Date, scope?: ReadlistSlug): (() => boolean) | undefined;
	markReadEverywhereForBulk(params: { userId: UserId; url: string; at: Date; readlist?: ReadlistSlug; isSelected: (article: SavedArticle) => boolean }): boolean;
	changePersonalPick: ChangePersonalPick;
	readPersonalDecision: ReadPersonalDecision;
	findPersonalLibrary: FindPersonalLibrary;
	saveStarterPack: SaveStarterPack;
	deleteAllUserArticles: DeleteAllUserArticles;
	listUserArticleUrls: ListUserArticleUrls;
	findArticleById: FindArticleById;
	findArticleByUrl: FindArticleByUrl;
	findArticleUrlById: FindArticleUrlById;
	findArticleFreshness: FindArticleFreshness;
	findArticleCrawlVersions: FindArticleCrawlVersions;
	findArticlesByUser: FindArticlesByUser;
	findArticlesAcrossReadlists: FindArticlesAcrossReadlists;
	countArticlesByUser: CountArticlesByUser;
	saveArticle: SaveArticle;
	saveArticleKeepingPosition: SaveArticle;
	seedUncertainSave: (params: { userId: UserId; url: string }) => void;
	readHandPickedAt: (params: { userId: UserId; url: string }) => Date | undefined;
	readNewsletterLinkRows: (userId: UserId) => NewsletterLinkRow[];
	moveNewsletterLinkToHold: MoveNewsletterLinkToHold;
	findOriginalUrls: FindOriginalUrls;
	findHeldLinkIdentities: FindHeldLinkIdentities;
	findUnrestorableArticles: FindUnrestorableArticles;
	findKeysInAll: FindKeysInAll;
	restoreHeldLink: RestoreHeldLink;
	forEachHeldLinkPage: ForEachHeldLinkPage;
	hasHeldLinks: HasHeldLinks;
	findHeldLink: FindHeldLink;
	requestSavedLinksJob: RequestSavedLinksJob;
	recordSavedLinksJobProgress: RecordSavedLinksJobProgress;
	recordCountedNewsletterLinks: RecordCountedNewsletterLinks;
	finishSavedLinksJob: FinishSavedLinksJob;
	findSavedLinksJob: FindSavedLinksJob;
	withdrawSavedLinksJob: WithdrawSavedLinksJob;
	saveArticleAsRequested: SaveArticleAsRequested;
	saveReadlistArticleAsRequested: SaveReadlistArticleAsRequested;
	allocateSavedAt: AllocateSavedAt;
	allocateSavedAtSequence: AllocateSavedAtSequence;
	findSavedUrls: FindSavedUrls;
	saveArticleGlobally: SaveArticleGlobally;
	deleteArticle: DeleteArticle;
	findQueueRowKeys: FindQueueRowKeys;
	hasQueueRow: (key: QueueRowKey) => boolean;
	readSavedRowRelatedRequest: (params: {
		userId: UserId;
		url: string;
	}) => Promise<{ requestedAt?: Date } | undefined>;
	stampRelatedPassesRequested: (params: {
		userId: UserId;
		url: string;
		at: Date;
	}) => Promise<MarkRelatedPassesRequestedOutcome>;
	updateArticleStatus: UpdateArticleStatus;
	markArticleViewed: MarkArticleViewed;
	markSummaryToggled: MarkSummaryToggled;
	markRelatedDismissed: MarkRelatedDismissed;
	markOcrPagesHeld: MarkOcrPagesHeld;
	markReaderReadyEmailSent: MarkReaderReadyEmailSent;
	markSavesInWeeklyBook: MarkSavesInWeeklyBook;
	findUnreadSavesForDigest: FindUnreadSavesForDigest;
	saveReadlistArticle: SaveReadlistArticle;
	findReadlistArticles: FindReadlistArticles;
	countReadlistArticles: CountReadlistArticles;
	findReadlistArticleById: FindReadlistArticleById;
	updateArticleStatusAcrossReadlists: UpdateArticleStatusAcrossReadlists;
	deleteReadlistArticle: DeleteReadlistArticle;
	purgeReadlistArticle: PurgeReadlistArticle;
	fileIntoLiveReadlist: FileIntoLiveReadlist;
	recordEmailSender: RecordEmailSender;
	fileSmartReadlistMatch: FileSmartReadlistMatch;
	completeSmartReadlistFiling: CompleteSmartReadlistFiling;
	deleteArticleRow: (url: string) => Promise<void>;
	findReadlistFiling: FindReadlistFiling;
	findReadlistRemoval: FindReadlistRemoval;
	markReadlistArticleViewed: MarkReadlistArticleViewed;
	listUserSavesForUrl: ListUserSavesForUrl;
	countSmartReadlistArticles: CountSmartReadlistArticles;
	listUserSavesForUrls: ListUserSavesForUrls;
	assignSavedArticleToReadlist: AssignSavedArticleToReadlist;
	moveReadlistArticles: MoveReadlistArticles;
	createReadlistDefinition: CreateReadlistDefinition;
	deleteReadlistDefinition: DeleteReadlistDefinition;
	recordReadlistFitOverride: RecordReadlistFitOverride;
	listReadlistFitOverrides: ListReadlistFitOverrides;
	deleteReadlistFitOverride: DeleteReadlistFitOverride;
	purgeReadlistFitOverrides: PurgeReadlistFitOverrides;
	deleteReadlistArticleByUrl: DeleteReadlistArticleByUrl;
	listReadlistDefinitions: ListReadlistDefinitions;
	renameReadlistDefinition: RenameReadlistDefinition;
	closeReadlistDefinition: CloseReadlistDefinition;
	pinReadlistDefinition: PinReadlistDefinition;
	unpinReadlistDefinition: UnpinReadlistDefinition;
	setSmartReadlistRule: SetSmartReadlistRule;
	turnOffSmartReadlistMatching: TurnOffSmartReadlistMatching;
	startUnreadCheck: StartUnreadCheck;
	recordUnreadCheckStep: RecordUnreadCheckStep;
	stopUnreadCheck: StopUnreadCheck;
	findUnreadCheck: FindUnreadCheck;
	findUnreadSaves: FindUnreadSaves;
	findReadlistStandings: FindReadlistStandings;
	findSmartMatchRevisions: FindSmartMatchRevisions;
	recordSmartMatchRevision: RecordSmartMatchRevision;
	getSummaryToggleState: (params: { userId: UserId; url: string }) => Promise<{
		lastSummaryOpenedAt?: Date;
		lastSummaryClosedAt?: Date;
	} | null>;
	readArticleContent: ReadArticleContent;
	findItemOwner: FindItemOwner;
	recordItemOwner: (params: { url: string; ownerUserId: UserId }) => Promise<void>;
	savePrivateItem: SavePrivateItem;
	recordPrivateItemFailure: RecordPrivateItemFailure;
	recordPrivateItemSections: RecordPrivateItemSections;
	recordTranscriptOutcome: RecordTranscriptOutcome;
	setArticleEnclosure: SetArticleEnclosure;
	findSearchableText: FindSearchableText;
	readSummariesFrom: (findGeneratedSummary: FindGeneratedSummary) => void;
	readContent: ContentProvider;
	writeContent: (params: { url: string; content: string }) => Promise<void>;
	readArticleImage: ReadArticleImage;
	writeImage: (params: {
		url: string;
		filename: string;
		body: Buffer;
		contentType: string;
	}) => Promise<void>;
	writeMetadata: (params: {
		url: string;
		metadata: ArticleMetadata;
		estimatedReadTime: Minutes;
	}) => Promise<void>;
	setContentSourceTier: (params: { url: string; tier: "tier-0" | "tier-1" | "tier-2" }) => Promise<void>;
	setContentFetchedAt: (params: { url: string; at: string }) => Promise<void>;
	setCanonicalContentHash: (params: { url: string; canonicalContentHash: string }) => Promise<void>;
	readCanonicalSnapshot: ReadCanonicalSnapshot;
	replaceCanonicalContent: (params: {
		url: string;
		content: string;
		canonicalContentHash: string;
		canonicalCandidateId: CandidateId;
	}) => Promise<void>;
	setDisplayUrl: (params: { url: string; displayUrl: string }) => Promise<void>;
	claimAlias: ClaimCanonicalAlias;
	resolveAlias: (url: string) => Promise<string | undefined>;
	findIdentityRow: FindIdentityRow;
	pinContentSource: PinContentSource;
	findAdoptedFetchUrl: (url: string) => Promise<string | undefined>;
	findContentSourceUrl: (url: string) => Promise<string | undefined>;
	setCrawlVersions: (params: { url: string; versions: ArticleCrawlVersion[] }) => Promise<void>;
	setPurgedAt: (params: { url: string; at: Date }) => Promise<void>;
	setReaderAvailableAt: (params: { url: string; at: Date }) => Promise<void>;
	setReadlistArticleStatus: (params: {
		id: ReaderArticleHashId;
		userId: UserId;
		readlist: ReadlistSlug;
		status: ArticleStatus;
	}) => Promise<void>;
}

export interface ArticleCrawlBundle {
	findArticleCrawlStatus: FindArticleCrawlStatus;
	markCrawlPending: MarkCrawlPending;
	forceMarkCrawlPending: InMemoryForceMarkCrawlPending;
	startOperatorRecrawl: StartOperatorRecrawl;
	findOperatorRecrawl: FindOperatorRecrawl;
	failOperatorRecrawlDispatch: FailOperatorRecrawlDispatch;
	settleOperatorRecrawl: InMemorySettleOperatorRecrawl;
	markCrawlReady: InMemoryMarkCrawlReady;
	markCrawlFailed: InMemoryMarkCrawlFailed;
	markCrawlUnsupported: InMemoryMarkCrawlUnsupported;
	markCrawlStage: InMemoryMarkCrawlStage;
}

export type ParseArticle = (url: string) => Promise<ParseArticleResult>;

export interface ParserBundle {
	parseArticle: ParseArticle;
	crawlArticle: CrawlArticle;
}

export interface EventsBundle {
	publishLinkSaved: PublishLinkSaved;
	publishLinkQueued: PublishLinkQueued;
	publishLinkDequeued: PublishLinkDequeued;
	publishQueueEntryCreated: PublishQueueEntryCreated;
	publishComputeRelatedPastReads: PublishComputeRelatedPastReads;
	publishComputeRelatedPasses: PublishComputeRelatedPasses;
	publishRecrawlLinkInitiated: PublishRecrawlLinkInitiated;
	publishRemoveMyContent: PublishRemoveMyContent;
	publishSaveAnonymousLink: PublishSaveAnonymousLink;
	publishSaveLinkRawHtmlCommand: PublishSaveLinkRawHtmlCommand;
	publishSaveLinkRawPdfCommand: PublishSaveLinkRawPdfCommand;
	publishStaleCheckRequested: PublishStaleCheckRequested;
	publishUpdateFetchTimestamp: PublishUpdateFetchTimestamp;
	publishExportUserDataCommand: PublishExportUserDataCommand;
	publishDeleteAccountCommand: PublishDeleteAccountCommand;
	publishCancelSubscriptionCommand: PublishCancelSubscriptionCommand;
}

export interface PendingHtmlBundle {
	putPendingHtml: PutPendingHtml;
	readPendingHtml: (url: string, options: { saveAttemptId: string }) => string | undefined;
}

export interface PendingPdfBundle {
	putPendingPdf: PutPendingPdf;
	readPendingPdfSync: (url: string, options: { saveAttemptId: string }) => Buffer | undefined;
}

export interface PendingUploadBundle {
	createUploadSlot: CreateUploadSlot;
	statPendingUpload: StatPendingUpload;
	readPendingUploadPrefix: ReadPendingUploadPrefix;
	stageUploaded: (params: { url: string; mediaType: string; bytes: Buffer; stagedAt?: Date; saveAttemptId: string }) => void;
	receiveUpload: (key: string, bytes: Buffer) => void;
}

export interface SummaryBundle {
	findGeneratedSummary: FindGeneratedSummary;
	markSummaryPending: MarkSummaryPending;
}

export interface HighlightsBundle {
	listArticleHighlights: ListArticleHighlights;
	createHighlight: CreateHighlight;
	deleteHighlight: DeleteHighlight;
	deleteArticleHighlights: DeleteArticleHighlights;
	deleteAllUserHighlights: DeleteAllUserHighlights;
	listAllUserHighlights: ListAllUserHighlights;
	listHighlightsOfArticle: ListHighlightsOfArticle;
	writeHighlightAnchor: WriteHighlightAnchor;
	updateHighlightNote: UpdateHighlightNote;
	setCreateCancelled: (cancelled: boolean) => void;
	bumpAnchorRevision: (params: { userId: UserId; url: string; highlightId: HighlightId }) => void;
}

export interface ReadingPlacesBundle {
	saveReadingPlace: SaveReadingPlace;
	findReadingPlace: FindReadingPlace;
	deleteReadingPlace: DeleteReadingPlace;
	deleteAllReadingPlaces: DeleteAllReadingPlaces;
	loadReadingPlaces: LoadReadingPlaces;
}

export interface RelatedArticlesBundle {
	readRelatedPassRequestState: ReadRelatedPassRequestState;
	markRelatedPassesRequested: MarkRelatedPassesRequested;
	findRelatedArticles: FindRelatedArticles;
	markRelatedArticlesReady: MarkRelatedArticlesReady;
	markRelatedArticlesSkipped: MarkRelatedArticlesSkipped;
}

export interface FreshnessBundle {
	refreshArticleIfStale: RefreshArticleIfStale;
}

export interface OAuthBundle {
	oauthModel: OAuthModel;
	revokeAllUserOAuthTokens: RevokeAllUserOAuthTokens;
	revokeOtherUserOAuthGrants: RevokeOtherUserOAuthGrants;
	listUserOAuthClients: ListUserOAuthClients;
	revokeUserOAuthClient: RevokeUserOAuthClient;
	expireUserAccessTokens: (input: { userId: UserId; forget: boolean }) => Promise<number>;
	validateAccessToken: ValidateAccessToken;
	findClient: FindOAuthClient;
	validateRedirectUri: ValidateOAuthRedirectUri;
	registerClient: RegisterOAuthClient;
}

export interface EmailBundle {
	sendEmail: SendEmail;
	getSentEmails: () => EmailMessage[];
}

export interface EmailVerificationBundle {
	createVerificationToken: CreateVerificationToken;
	verifyEmailToken: VerifyEmailToken;
	createAgeUnlockToken: CreateAgeUnlockToken;
	consumeAgeUnlockToken: ConsumeAgeUnlockToken;
}

export interface BrowserHandoffBundle {
	mintBrowserHandoffCode: MintBrowserHandoffCode;
	redeemBrowserHandoffCode: RedeemBrowserHandoffCode;
}

export interface PasswordResetBundle {
	createPasswordResetToken: CreatePasswordResetToken;
	verifyPasswordResetToken: VerifyPasswordResetToken;
}

export interface RateLimitBundle {
	consumeRateLimit: ConsumeRateLimit;
	consumeRateLimitOnce: ConsumeRateLimitOnce;
	claimRateLimitUnits: ClaimRateLimitUnits;
	readOcrPagesLeft: ReadOcrPagesLeft;
	rules: RateLimitRules;
}

export interface SubmitLinkBundle {
	publishSubmitLink: PublishSubmitLink;
	submitLinks: Parameters<PublishSubmitLink>[0][];
}

export interface WrapperTargetBundle {
	resolveWrapperTarget: (url: string) => Promise<{ url: string; contentSourceUrl?: string } | { ownOriginal: true } | undefined>;
	targets: Map<string, string>;
	ownOriginals: Set<string>;
	calls: string[];
}

export interface OnboardingSignalsBundle {
	recordNativeAppAnyActivity: RecordNativeAppAnyActivity;
	recordNativeAppSavedArticle: RecordNativeAppSavedArticle;
	recordSmartReadlistMinimumReached: RecordSmartReadlistMinimumReached;
	recordNextReadMinimumReached: RecordNextReadMinimumReached;
	recordInboxArticleQueued: RecordInboxArticleQueued;
	recordEmailStepMarkedDone: RecordEmailStepMarkedDone;
	recordGmailStepDismissed: RecordGmailStepDismissed;
	recordOnboardingOutstandingVersion: RecordOnboardingOutstandingVersion;
	recordMarkReadAcrossQueuesAcknowledged: RecordMarkReadAcrossQueuesAcknowledged;
	recordDeleteArticleAcknowledged: RecordDeleteArticleAcknowledged;
	getOnboardingSignals: GetOnboardingSignals;
}

export interface GoogleAuthBundle {
	exchangeGoogleCode: ExchangeGoogleCode;
	clientId: string;
	clientSecret: string;
}

export interface GmailIntegrationBundle {
	exchangeGmailCode: ExchangeGmailCode;
	findGmailAccountEmail: FindGmailAccountEmail;
	clientId: string;
	stateSecret: string;
	gmailCredentialsStore: GmailCredentialsStore;
	gmailConnectionStore: GmailConnectionStore;
	gmailSenderStore: GmailSenderStore;
	gmailMappingStore: GmailMappingStore;
	gmailDiscoveryStore: GmailDiscoveryStore;
	gmailMonitoringStore: GmailMonitoringStore;
	publishStartGmailSenderDiscovery: (input: { userId: UserId }) => Promise<void>;
	mintGatewayAddress: (input: { userId: UserId }) => Promise<InboxAddress>;
	findInboxAddress: (address: InboxAddress) => Promise<InboxAddressEntry | undefined>;
	publishRewriteGmailFilter: (input: {
		userId: UserId;
		reason: "forwarding-confirmed" | "sender-added" | "sender-removed" | "retry-requested" | "reconnected" | "readlist-deleted";
	}) => Promise<void>;
	publishDisconnectGmail: (input: { userId: UserId }) => Promise<void>;
	getOrCreateReadlistAddress: (input: { userId: UserId; readlist: ReadlistSlug }) => Promise<InboxAddressEntry>;
	findReadlistAddress: (input: { userId: UserId; readlist: ReadlistSlug }) => Promise<InboxAddressEntry | undefined>;
	retireReadlistAddress: (input: { userId: UserId; readlist: ReadlistSlug }) => Promise<InboxAddress | undefined>;
	gmailHistoryImportStore: GmailHistoryImportStore;
	cancelGmailHistoryImports: (input: {
		userId: UserId;
		senderEmail: ForwardableSender | undefined;
		reason: GmailHistoryImportCancelReason;
	}) => Promise<GmailHistoryImportJob[]>;
	publishStartGmailHistoryImport: (input: { userId: UserId; jobId: GmailHistoryImportJobId; generation: string }) => Promise<void>;
	publishGmailModifyPermissionGranted: (input: { userId: UserId; accountEmail: GmailAccountEmail }) => Promise<void>;
	gmailMessageUpdateStore: GmailMessageUpdateStore;
	publishSubmitNewsletterSender: (input: { senderEmail: ForwardableSender }) => Promise<void>;
	newGmailHistoryImportJobId: () => GmailHistoryImportJobId;
	newGmailHistoryImportGeneration: () => string;
	diagnosticsLogger: Logger;
}

export interface NewsletterCatalogBundle {
	readNewsletterCatalog: ReadNewsletterCatalog;
	writeNewsletterCatalog: WriteNewsletterCatalog;
	newsletterCatalogSeed: NewsletterCatalogSeed;
}

export interface AppleAuthBundle {
	exchangeAppleCode: ExchangeAppleCode;
	clientId: string;
	stateSigningSecret: string;
}

export interface AdminBundle {
	adminEmails: readonly string[];
	recrawlServiceToken: string;
	totpSecrets: ReadonlyMap<string, Buffer>;
	secondFactorAttemptRule: RateLimitRule;
}

export interface SharedBundle {
	validateSaveableUrl: ValidateSaveableUrl;
	appOrigin: string;
	staticBaseUrl: string;
	logError: LogError;
	now: () => Date;
}

export interface MediaUploadBundle {
	markMediaUploadCommitted: MarkMediaUploadCommitted;
	failMediaUpload: FailMediaUpload;
	createAnyMediaUploadSession: CreateAnyMediaUploadSession;
	markMediaUploadInspecting: MarkMediaUploadInspecting;
	recordMediaInspection: RecordMediaInspection;
	recordTimedMediaFacts: RecordTimedMediaFacts;
	claimMediaUpload: ClaimMediaUpload;
	findMediaUploadByCapability: FindMediaUploadByCapability;
	mintMediaPendingPost: MintMediaPendingPost;
	headMediaPendingOriginal: HeadMediaPendingOriginal;
	readMediaPendingPrefix: ReadMediaPendingPrefix;
	receivePendingOriginal: (params: {
		uploadId: MediaUploadSession["uploadId"];
		bytes: Uint8Array;
		byteLength?: number;
	}) => void;
	presignMediaImage: PresignMediaImage;
	presignedMediaImages: Parameters<PresignMediaImage>[0][];
	presignEnclosure: PresignEnclosure;
	presignedEnclosures: Parameters<PresignEnclosure>[0][];
	publishMediaUploadCommitted: PublishMediaUploadCommitted;
	publishedMediaUploadCommitted: Parameters<PublishMediaUploadCommitted>[0][];
	publishMediaUploadStaged: PublishMediaUploadStaged;
	publishedMediaUploadStaged: Parameters<PublishMediaUploadStaged>[0][];
	mintUploadId: () => MediaUploadSession["uploadId"];
}

export interface ImportSessionBundle {
	importSessionStore: ImportSessionStore;
	extractLinksFromPageUrl: ExtractLinksFromPageUrl;
}

export interface InboxAddressBundle {
	inboxAddressStore: InboxAddressStore;
	inboxAddressDomain: string;
}

export interface InboxEmailBundle {
	inboxEmailStore: InboxEmailStore;
	inboxEmailLinkStore: InboxEmailLinkStore;
	inboxSavedLinkStore: InboxSavedLinkStore & {
		markLinkSaved: (input: { userId: UserId; url: string }) => Promise<void>;
	};
	readEmailContent: ContentProvider;
}

export interface BotDefenseBundle {
	logger: Logger.Typed<BotDefenseEvent>;
	events: BotDefenseEvent[];
}

export interface ConversionsBundle {
	logger: Logger.Typed<ConversionEvent>;
	events: ConversionEvent[];
}

export interface TestAppFixture {
	engagementStarter: EngagementStarterState & {
		saveStarterPack: SaveStarterPack;
		deleteEngagement: (userId: UserId) => void;
	};
	auth: AuthBundle;
	articleStore: ArticleStoreBundle;
	articleCrawl: ArticleCrawlBundle;
	parser: ParserBundle;
	events: EventsBundle;
	publishedQueueEntryCreated: { url: string; userId: UserId }[];
	publishedComputeRelatedPasses: { url: string; userId: UserId }[];
	resolutionOnView: {
		claimResolutionOnView: ClaimResolutionOnView;
		publishResolveArticleOnView: PublishResolveArticleOnView;
		publishedResolveArticleOnView: Parameters<PublishResolveArticleOnView>[0][];
	};
	recrawlEmailIssueLinks: {
		publishRecrawlEmailIssueLinks: PublishRecrawlEmailIssueLinks;
		publishedRecrawlEmailIssueLinks: Parameters<PublishRecrawlEmailIssueLinks>[0][];
	};
	checkUnreadSaves: {
		publishCheckUnreadSaves: PublishCheckUnreadSaves;
		publishedCheckUnreadSaves: Parameters<PublishCheckUnreadSaves>[0][];
	};
	publishedComputeRelatedPastReads: { url: string; userId: UserId; readlist?: string }[];
	pendingHtml: PendingHtmlBundle;
	pendingPdf: PendingPdfBundle;
	pendingUpload: PendingUploadBundle;
	summary: SummaryBundle;
	relatedArticles: RelatedArticlesBundle;
	highlights: HighlightsBundle;
	readingPlaces: ReadingPlacesBundle;
	pastReads: {
		findPastReads: FindPastReads;
		markPastReadsReady: MarkPastReadsReady;
		markPastReadsBudgetBlocked: MarkPastReadsBudgetBlocked;
	};
	freshness: FreshnessBundle;
	oauth: OAuthBundle;
	email: EmailBundle;
	emailVerification: EmailVerificationBundle;
	passwordReset: PasswordResetBundle;
	browserHandoff: BrowserHandoffBundle;
	rateLimit: RateLimitBundle;
	wrapperTarget: WrapperTargetBundle;
	submitLink: SubmitLinkBundle;
	onboardingSignals: OnboardingSignalsBundle;
	google: GoogleAuthBundle | undefined;
	gmailIntegration: GmailIntegrationBundle | undefined;
	newsletterCatalog: NewsletterCatalogBundle;
	apple: AppleAuthBundle;
	admin: AdminBundle;
	canaryReports: { saveCanaryReport: SaveCanaryReport; findCanaryReport: FindCanaryReport };
	importSession: ImportSessionBundle;
	mediaUpload: MediaUploadBundle;
	inboxAddress: InboxAddressBundle;
	inboxEmail: InboxEmailBundle;
	shared: SharedBundle;
	hostedCheckout: HostedCheckoutBundle;
	pendingSignup: PendingSignupBundle;
	subscriptionProviders: SubscriptionProvidersBundle;
	trialScheduler: TrialSchedulerBundle;
	subscriptionBilling: SubscriptionBillingBundle;
	paymentMethods: PaymentMethodsBundle;
	resolvePriceId: ResolvePriceId;
	/** Public Stripe publishable key embedded in the card-add Elements form.
	 * `undefined` models local dev without a key — the page then renders the
	 * list/remove/promote actions but not the add form. */
	stripePublishableKey: string | undefined;
	botDefense: BotDefenseBundle;
	conversions: ConversionsBundle;
}
