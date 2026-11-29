import type { ReadlistSlug } from "../readlist/readlist-name.schema";
import type { UserId } from "../user";
import type {
	EmailLinkOrdinal,
	EmailLinkSkipReason,
	EmailLinkStatus,
	InboxReadlistOutcome,
} from "./inbox-email-link.schema";
import type {
	LinkSweepId,
	PreviewAttemptGeneration,
	PreviewAttemptId,
	PreviewAttemptKey,
	PreviewAttemptOutcome,
	StoredInboxEmailLink,
} from "./email-link-preview-attempt";

/** One extracted link from a received email, with its crawled preview. Lives in
 * its own table (not inlined on the email row): each link transitions and is
 * polled independently, and a link-bomb email would otherwise blow the parent
 * row's 400 KB item ceiling. Preview fields are populated only once `crawled`;
 * `failureReason` only once `failed`; `skipReason` only once `skipped`, so the
 * status and the populated fields stay consistent. */
export interface InboxEmailLinkEntry {
	userId: UserId;
	/** The parent email's sort key: `${receivedAt}#${messageId}`. The grouping key. */
	receivedAtMessageId: string;
	ordinal: EmailLinkOrdinal;
	url: string;
	resolvedUrl: string | undefined;
	status: EmailLinkStatus;
	title: string | undefined;
	excerpt: string | undefined;
	siteName: string | undefined;
	imageUrl: string | undefined;
	failureReason: string | undefined;
	skipReason: EmailLinkSkipReason | undefined;
	anchorText: string | undefined;
}

export interface InboxArticleDestination {
	readlist: ReadlistSlug;
	label: string;
	/** Older snapshots contain only explicit article routes. */
	qualification?: "preferences" | "route-and-preferences";
}

export interface InboxExtractionWindow {
	start: number;
	end: number;
}

/** A small per-email summary co-located in the links partition under a reserved
 * sort key, so it returns from the same Query as the link rows. Its
 * presence signals that at least the first extraction batch settled; the link count is derived from
 * the row count. */
export interface InboxEmailLinksMeta {
	extractionWindow?: InboxExtractionWindow;
	dispatchedThrough?: number;
	truncated: boolean;
	/** True when extraction gave up rather than finished — written only by the
	 * dead-letter handler once the retries are spent. Terminal like any other
	 * barrier, so the panel stops polling, but the reader is told the scan failed
	 * instead of being told the email contained no links. */
	extractionFailed: boolean;
	selectedReadlists?: InboxArticleDestination[];
	eligibleArticleCount?: number;
	savesHeld?: boolean;
	issueSave?: { readlists: { readlist: ReadlistSlug; label: string }[]; held: boolean };
	readlistOutcomes?: InboxReadlistOutcome[];
}

/** A crawl outcome to stamp onto a `pending` link. The discriminated union makes
 * invalid states unrepresentable: a `crawled` outcome can't omit its preview
 * fields, and a `failed` outcome can't carry a title. */
export type EmailLinkOutcome =
	| {
			status: "crawled";
			title: string;
			excerpt: string;
			siteName: string;
			imageUrl: string | undefined;
			resolvedUrl: string | undefined;
		}
	| { status: "failed"; failureReason: string; resolvedUrl: string | undefined };

export interface PreviewMetadata {
	title: string;
	excerpt: string;
	siteName: string;
	imageUrl: string | undefined;
}

export type PreviewAttemptResult =
	| { kind: "resolved"; destination: string | undefined; metadata: PreviewMetadata | undefined }
	| { kind: "unavailable"; outcome: Exclude<PreviewAttemptOutcome, "resolved"> };

export interface InboxEmailLinkStore {
	/** Insert one extracted link as `pending`. Conditional on the sort key so a
	 * re-delivered event never double-inserts. Returns `"duplicate"` when present. */
	putLink: (link: InboxEmailLinkEntry) => Promise<"stored" | "duplicate">;
	/** Stamp a crawl outcome onto an existing link. Idempotent UpdateItem keyed on
	 * (userId, receivedAtMessageId, ordinal). */
	setLinkOutcome: (input: {
		userId: UserId;
		receivedAtMessageId: string;
		ordinal: EmailLinkOrdinal;
		outcome: EmailLinkOutcome;
	}) => Promise<"stored" | "superseded">;
	failPendingLink: (input: {
		userId: UserId;
		receivedAtMessageId: string;
		ordinal: EmailLinkOrdinal;
		failureReason: string;
	}) => Promise<"failed" | "already-terminal">;
	/** Write the per-email truncated meta item (reserved sort key) under the
	 * email's partition. Unconditional so a later
	 * successful extraction always overwrites an earlier give-up marker. */
	putLinksMeta: (input: {
		userId: UserId;
		receivedAtMessageId: string;
		meta: Omit<InboxEmailLinksMeta, "readlistOutcomes" | "dispatchedThrough">;
	}) => Promise<void>;
	markWindowDispatched: (input: {
		userId: UserId;
		receivedAtMessageId: string;
		end: number;
	}) => Promise<void>;
	/** Record that extraction gave up, as the barrier itself. Conditional on the
	 * meta row's absence: at-least-once delivery means one attempt can succeed
	 * while a duplicate exhausts its retries, and overwriting that success would
	 * paint a permanent failure over a real card set. Returns `"superseded"` when
	 * a barrier already exists. */
	markLinksExtractionFailed: (input: {
		userId: UserId;
		receivedAtMessageId: string;
	}) => Promise<"stored" | "superseded">;
	rescueSkippedLink: (input: {
		userId: UserId;
		receivedAtMessageId: string;
		ordinal: EmailLinkOrdinal;
	}) => Promise<"rescued" | "not-skipped">;
	addEligibleArticle: (input: {
		userId: UserId;
		receivedAtMessageId: string;
	}) => Promise<void>;
	mergeReadlistOutcomeFit: (input: {
		userId: UserId;
		receivedAtMessageId: string;
		readlist: ReadlistSlug;
		entry: InboxReadlistOutcome["fit"][number];
		startIndex?: number;
	}) => Promise<"merged" | "already-decided" | "not-filtered">;
	putReadlistOutcome: (input: {
		userId: UserId;
		receivedAtMessageId: string;
		outcome: InboxReadlistOutcome;
	}) => Promise<"stored" | "duplicate">;
	/** Every link for one email, in ordinal order, plus the meta item if present.
	 * Paginated Query on the email partition, with no index lookup or scan. */
	listLinksByEmail: (input: {
		userId: UserId;
		receivedAtMessageId: string;
	}) => Promise<{
		links: StoredInboxEmailLink[];
		meta: InboxEmailLinksMeta | undefined;
	}>;
	/** Read one link by ordinal (the per-card poll route). */
	getLink: (input: {
		userId: UserId;
		receivedAtMessageId: string;
		ordinal: EmailLinkOrdinal;
	}) => Promise<StoredInboxEmailLink | undefined>;
	listLinksPage: (input: {
		userId: UserId;
		receivedAtMessageId: string;
		after: EmailLinkOrdinal | undefined;
		limit: number;
	}) => Promise<{ links: StoredInboxEmailLink[]; next: EmailLinkOrdinal | undefined }>;
	claimLinkPreviewAttempt: (input: {
		userId: UserId;
		receivedAtMessageId: string;
		ordinal: EmailLinkOrdinal;
		expectedGeneration: PreviewAttemptGeneration;
		expectedStatus: "crawled" | "failed";
		sweepId: LinkSweepId;
		attemptId: PreviewAttemptId;
		claimedAt: string;
		leaseUntil: string;
		cooldownCutoff: string;
	}) => Promise<{ kind: "claimed"; generation: PreviewAttemptGeneration } | { kind: "lost" }>;
	startLinkPreviewAttempt: (input: {
		attempt: PreviewAttemptKey;
		messageId: string;
		startedAt: string;
	}) => Promise<"started" | "taken">;
	settleLinkPreviewAttempt: (input: {
		attempt: PreviewAttemptKey;
		settledAt: string;
		result: PreviewAttemptResult;
	}) => Promise<"settled" | "superseded">;
	findLinksMeta: (input: {
		userId: UserId;
		receivedAtMessageId: string;
	}) => Promise<InboxEmailLinksMeta | undefined>;
	deleteAllLinksByUserId: (
		userId: UserId,
		receivedAtMessageIds: string[],
	) => Promise<void>;
}
