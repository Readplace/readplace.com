import type { PendingCapture, PersonalPickRequest, CaptureTrigger, SaveAttemptId, SaveProvenance, SaveTrigger } from "@packages/domain/article";
import type { LinkSweepId } from "@packages/domain/inbox";
import type { ReadlistSlug, UnreadCheckRunId } from "@packages/domain/readlist";
import type { UserId } from "@packages/domain/user";
import type { BillingPlan } from "./subscription-providers";

export type CancelSubscriptionReason =
	| "trial_expired_no_card"
	| "trial_expired_charge_failed";

export type PublishCancelSubscriptionCommand = (params: {
	userId: UserId;
	reason?: CancelSubscriptionReason;
}) => Promise<void>;

export type PublishExportUserDataCommand = (params: {
	userId: UserId;
	requestedAt: string;
}) => Promise<void>;

export type PublishDeleteAccountCommand = (params: {
	userId: UserId;
}) => Promise<void>;

export type PublishLinkSaved = (params: {
	url: string;
	saveAttemptId: SaveAttemptId;
	sourceOriginalUrl?: string;
	userId: UserId;
	captureUrl?: string;
}) => Promise<void>;

/** Announce that a save reached its terminal accept state. `url` is the URL as
 * submitted, before canonical-alias resolution, so a consumer that keyed a
 * lookup on the URL it submitted can match it back. */
export type PublishLinkQueued = (params: {
	url: string;
	userId: UserId;
}) => Promise<void>;

/** Announce that a reader's queue row was deleted. `url` is that row's own key —
 * the canonical URL after alias resolution — so it names the article that left
 * the queue rather than any one URL a save arrived under. */
export type PublishLinkDequeued = (params: {
	url: string;
	userId: UserId;
}) => Promise<void>;

export type PublishQueueEntryCreated = (params: {
	url: string;
	userId: UserId;
}) => Promise<void>;

export type PublishComputeRelatedPasses = (params: {
	url: string;
	userId: UserId;
}) => Promise<void>;

export type PublishComputeRelatedPastReads = (params: {
	url: string;
	userId: UserId;
	readlist?: string;
}) => Promise<void>;

export type PublishRecrawlLinkInitiated = (params: {
	url: string;
	saveAttemptId: SaveAttemptId;
	requester: { kind: "operator" };
}) => Promise<void>;

export type PublishRemoveMyContent = (params: {
	url: string;
	userId: UserId;
	versionMinuteId: string;
}) => Promise<void>;

export type PublishRefreshArticleContent = (params: {
	url: string;
	sourceUrl: string;
	sourceOriginalUrl: string;
	evaluationHtml: string;
	saveAttemptId: SaveAttemptId;
	html: string;
	metadata: {
		title: string;
		siteName: string;
		excerpt: string;
		wordCount: number;
		imageUrl?: string;
		publishedOn?: string;
		directResourceKind?: "image" | "plain-text" | "feed";
	};
	estimatedReadTime: number;
	etag?: string;
	lastModified?: string;
	contentFetchedAt: string;
	bodyHash: string;
}) => Promise<void>;

export type PublishSubmitLink = (params: {
	bookmarkCommitted?: true;
	pendingCapture?: PendingCapture;
	requestedAt?: string;
	personalPickAt?: string;
	personalPickGesture?: PersonalPickRequest;
	bulkSave?: true;
	url: string;
	saveAttemptId: SaveAttemptId;
	userId: UserId;
	provenance: SaveProvenance;
	readlist: ReadlistSlug;
	saveTrigger: SaveTrigger;
}) => Promise<void>;

export type PublishSaveAnonymousLink = (params: {
	url: string;
	saveAttemptId: SaveAttemptId;
	sourceOriginalUrl?: string;
	captureUrl?: string;
	userId: UserId | undefined;
}) => Promise<void>;

export type PublishSaveLinkRawHtmlCommand = (params: {
	url: string;
	saveAttemptId: SaveAttemptId;
	sourceOriginalUrl: string;
	sourceUrl: string;
	pendingUrl?: string;
	userId: UserId;
	title?: string;
	captureTrigger: CaptureTrigger;
}) => Promise<void>;

export type PublishSaveLinkRawPdfCommand = (params: {
	url: string;
	saveAttemptId: SaveAttemptId;
	sourceOriginalUrl: string;
	sourceUrl: string;
	pendingUrl?: string;
	userId: UserId;
	title?: string;
}) => Promise<void>;

export type PublishStaleCheckRequested = (params: {
	url: string;
}) => Promise<void>;

export type StaleCheckRequester = { account: UserId } | { ip: string };

export type RequestStaleCheck = (params: {
	url: string;
	requester: StaleCheckRequester;
}) => Promise<void>;

export type PublishSubscriptionCancellationScheduled = (params: {
	userId: UserId;
	subscriptionId?: string;
	cancellationEffectiveAt: string;
}) => Promise<void>;

export type SubscriptionCancelledReason =
	| "stripe_webhook"
	| "stripe_payment_failure"
	| "user_initiated_trial"
	| "user_initiated_paid_confirmed"
	| CancelSubscriptionReason;

export type PublishSubscriptionCancelled = (params: {
	userId: UserId;
	subscriptionId?: string;
	reason: SubscriptionCancelledReason;
}) => Promise<void>;

export type SubscriptionChargeFailedReason = "no_card_on_file" | "stripe_error";

export type PublishSubscriptionChargeFailed = (params: {
	userId: UserId;
	reason: SubscriptionChargeFailedReason;
}) => Promise<void>;

export type PublishSubscriptionChargeSucceeded = (params: {
	userId: UserId;
	subscriptionId: string;
	customerId: string;
	plan: BillingPlan;
}) => Promise<void>;

export type PublishUpdateFetchTimestamp = (params: {
	url: string;
	contentFetchedAt: string;
}) => Promise<void>;

export type ResolveOnViewSurface = "readlist-html" | "readlist-siren" | "readlist-offline-download" | "reader" | "reader-capture-gave-up" | "queue-digest" | "weekly-book";

export type IssueLinksOnViewSurface = "readlist-html" | "readlist-siren" | "reader";

export type PublishRecrawlEmailIssueLinks = (detail: {
	userId: UserId;
	receivedAtMessageId: string;
	sweepId: LinkSweepId;
	surface: IssueLinksOnViewSurface;
}) => Promise<void>;

export type PublishResolveArticleOnView = (params: {
	url: string;
	saveAttemptId: SaveAttemptId;
	axes: "crawl-and-summary" | "summary";
	surface: ResolveOnViewSurface;
	userId: UserId | undefined;
}) => Promise<void>;

export type PublishCheckUnreadSaves = (params: {
	userId: UserId;
	runId: UnreadCheckRunId;
	generation: number;
}) => Promise<void>;
