import { CandidateIdSchema, CrawlFailureReasonSchema, SaveAttemptIdSchema, UserIdSchema } from "@packages/article-state-types";
import {
	MediaFailureReasonSchema,
	MediaInspectionFactsSchema,
	MediaKindNameSchema,
	PrivateItemUrlSchema,
	UploadIdSchema,
} from "@packages/media-contracts";
import { CheckoutSessionIdSchema } from "@packages/provider-contracts/hosted-checkout";
import { z } from "zod";

type EventDefinition<T extends z.ZodTypeAny> = {
	readonly name: string;
	readonly source: string;
	readonly detailType: string;
	readonly detailSchema: T;
};

function defineEvent<T extends z.ZodTypeAny>(definition: {
	name: string;
	source: string;
	detailType: string;
	detailSchema: T;
}): EventDefinition<T> {
	return Object.freeze(definition);
}

type CommandDefinition<T extends z.ZodTypeAny> = {
	readonly detailSchema: T;
};

function defineCommand<T extends z.ZodTypeAny>(definition: {
	detailSchema: T;
}): CommandDefinition<T> {
	return Object.freeze(definition);
}

const CandidateReferences = z.array(z.object({ id: CandidateIdSchema, tier: z.enum(["tier-0", "tier-1", "tier-2"]) }));
const LiveAttempt = z.object({ outcome: z.enum(["body", "no-body", "deferred"]), failureReason: CrawlFailureReasonSchema.optional() });
const ObservedFetchTarget = z.url({ protocol: /^https?$/ });
export const CrawlTriggerSchema = z.enum(["save", "recrawl", "refresh"]);
export type CrawlTrigger = z.infer<typeof CrawlTriggerSchema>;
const DeferredCrawlFields = z.object({
	url: z.string(),
	saveAttemptId: SaveAttemptIdSchema,
	candidates: CandidateReferences.optional(),
	userId: UserIdSchema.optional(),
	trigger: CrawlTriggerSchema,
	previousBodyHash: z.string().optional(),
});

export const SaveLinkCommand = defineEvent({
	name: "save-link-command",
	source: "hutch.api",
	detailType: "SaveLinkCommand",
	detailSchema: z.object({
		url: z.string(),
		saveAttemptId: SaveAttemptIdSchema,
		sourceOriginalUrl: z.string().optional(),
		userId: UserIdSchema,
		captureUrl: z.string().optional(),
	}),
});
export type SaveLinkDetail = z.infer<typeof SaveLinkCommand.detailSchema>;

export const SaveLinkRawHtmlCommand = defineEvent({
	name: "save-link-raw-html-command",
	source: "hutch.api",
	detailType: "SaveLinkRawHtmlCommand",
	detailSchema: z.object({
		url: z.string(),
		saveAttemptId: SaveAttemptIdSchema,
		sourceOriginalUrl: z.string(),
		sourceUrl: z.string(),
		userId: UserIdSchema,
		title: z.string().optional(),
		captureTrigger: z.enum(["automatic", "manual"]),
	}),
});
export type SaveLinkRawHtmlDetail = z.infer<typeof SaveLinkRawHtmlCommand.detailSchema>;

/** Tier-0 PDF entry point. The extension uploads PDF bytes from the user's
 * browser context (their real session cookies + real TLS fingerprint pass
 * the origin's bot defenses) and the server stages them to S3 before
 * publishing this command. The downstream `save-link-raw-pdf` Lambda reads
 * the staged buffer and runs `extractPdf` directly — no second fetch, no
 * bot defenses to negotiate. */
export const SaveLinkRawPdfCommand = defineEvent({
	name: "save-link-raw-pdf-command",
	source: "hutch.api",
	detailType: "SaveLinkRawPdfCommand",
	detailSchema: z.object({
		url: z.string(),
		saveAttemptId: SaveAttemptIdSchema,
		sourceOriginalUrl: z.string(),
		sourceUrl: z.string(),
		userId: UserIdSchema,
		title: z.string().optional(),
	}),
});
export type SaveLinkRawPdfDetail = z.infer<typeof SaveLinkRawPdfCommand.detailSchema>;

export const SaveAnonymousLinkCommand = defineEvent({
	name: "save-anonymous-link-command",
	source: "hutch.api",
	detailType: "SaveAnonymousLinkCommand",
	detailSchema: z.object({
		url: z.string(),
		saveAttemptId: SaveAttemptIdSchema,
		sourceOriginalUrl: z.string().optional(),
		captureUrl: z.string().optional(),
		userId: UserIdSchema.optional(),
	}),
});
export type SaveAnonymousLinkDetail = z.infer<
	typeof SaveAnonymousLinkCommand.detailSchema
>;

/** Unified entry-point command for the redesigned save flow.
 *
 * Consumed by save-link's `submit-link` Lambda, which
 * today handles only the authenticated URL shape (`userId` present,
 * `rawHtml` absent); the `rawHtml` tier-0 and anonymous /view shapes are
 * reserved for the hutch caller migration. Routes via EventBridge — no
 * dedicated SQS queue required at the publisher. */
export const SubmitLinkCommand = defineEvent({
	name: "submit-link-command",
	source: "hutch.api",
	detailType: "SubmitLinkCommand",
	detailSchema: z.union([
		/** 1. Structural on purpose — this package stays dependency-light, so the
		 *     consumer re-parses the payload with the domain's `SaveProvenanceSchema`.
		 *  2. Strict so a pre-provenance `{url, userId}` still in flight at deploy
		 *     fails loudly here instead of being read as an anonymous submission. */
		z.object({
			url: z.string(),
			saveAttemptId: SaveAttemptIdSchema,
			userId: UserIdSchema,
			provenance: z.looseObject({ kind: z.string() }), /* 1 */
			readlist: z.string(),
			saveTrigger: z.enum(["automatic", "manual"]),
			requestedAt: z.iso.datetime().optional(),
			personalPickAt: z.iso.datetime().optional(),
			bulkSave: z.literal(true).optional(),
			rawHtml: z.string().optional(),
			emailOutput: z.object({ receivedAtMessageId: z.string(), outputKey: z.string() }).optional(),
		}),
		z.strictObject({ url: z.string(), saveAttemptId: SaveAttemptIdSchema, rawHtml: z.string().optional() }), /* 2 */
	]),
});
export type SubmitLinkDetail = z.infer<typeof SubmitLinkCommand.detailSchema>;

const ResolveOnViewSurfaceSchema = z.enum([
	"readlist-html",
	"readlist-siren",
	"reader",
	"reader-capture-gave-up",
	"queue-digest",
]);

export const ResolveArticleOnViewCommand = defineEvent({
	name: "resolve-article-on-view-command",
	source: "hutch.api",
	detailType: "ResolveArticleOnViewCommand",
	detailSchema: z.object({
		url: z.string(),
		saveAttemptId: SaveAttemptIdSchema,
		axes: z.enum(["crawl-and-summary", "summary"]),
		surface: ResolveOnViewSurfaceSchema,
		userId: UserIdSchema.optional(),
	}),
});
export type ResolveArticleOnViewDetail = z.infer<typeof ResolveArticleOnViewCommand.detailSchema>;

const PurposeVersionSchema = z.string().regex(/^[0-9a-f]{12}$/);

const EmailFitSourceSchema = z.object({ kind: z.literal("email"), receivedAtMessageId: z.string(), ordinal: z.string() });

const ReadlistFitSourceSchema = z.union([
	EmailFitSourceSchema,
	z.object({ kind: z.literal("reader") }),
]);

export const FileArticleIntoReadlistCommand = defineEvent({
	name: "file-article-into-readlist-command",
	source: "hutch.api",
	detailType: "FileArticleIntoReadlistCommand",
	detailSchema: z.object({
		userId: UserIdSchema,
		url: z.string(),
		readlist: z.string(),
		requestedAt: z.iso.datetime().optional(),
		provenance: z.looseObject({ kind: z.string() }),
		fit: z.union([
			z.object({
				verdict: z.literal("keep"),
				reason: z.string(),
				purposeVersion: PurposeVersionSchema,
				source: EmailFitSourceSchema,
			}),
			z.strictObject({
				verdict: z.literal("keep"),
				purposeVersion: PurposeVersionSchema.optional(),
				source: z.strictObject({ kind: z.literal("reader") }),
			}),
			z.object({ kind: z.literal("no-purpose"), source: ReadlistFitSourceSchema }),
		]),
	}),
});
export type FileArticleIntoReadlistDetail = z.infer<typeof FileArticleIntoReadlistCommand.detailSchema>;

export const ArticleFiledIntoReadlistEvent = defineEvent({
	name: "article-filed-into-readlist",
	source: "hutch.save-link",
	detailType: "ArticleFiledIntoReadlist",
	detailSchema: z.object({ userId: UserIdSchema, readlist: z.string(), url: z.string(), source: ReadlistFitSourceSchema }),
});
export type ArticleFiledIntoReadlistDetail = z.infer<typeof ArticleFiledIntoReadlistEvent.detailSchema>;

/** Irreversible fact: the simple crawl reported `unsupported` for a URL.
 * Published by `save-link-work` (initial save / recrawl) and by the
 * `stale-check` Lambda (freshness refresh), so the publishing Lambda's
 * concurrency slot is released immediately. The
 * `simple-crawl-unsupported-policy` Lambda subscribes to this event and
 * dispatches `ComprehensiveCrawlCommand` so the dedicated PDF-handling
 * Lambda picks up the URL. */
export const SimpleCrawlUnsupportedEvent = defineEvent({
	name: "simple-crawl-unsupported",
	source: "hutch.save-link",
	detailType: "SimpleCrawlUnsupported",
	detailSchema: z.object({
		url: z.string(),
		saveAttemptId: SaveAttemptIdSchema,
		candidates: CandidateReferences.optional(),
		userId: UserIdSchema.optional(),
		trigger: CrawlTriggerSchema,
		previousBodyHash: z.string().optional(),
		unsupportedReason: z.enum(["non-html-content", "paywall", "javascript-required", "blocked"]).optional(),
		finalUrl: ObservedFetchTarget.optional(),
	}),
});
export type SimpleCrawlUnsupportedDetail = z.infer<
	typeof SimpleCrawlUnsupportedEvent.detailSchema
>;

/** Async dispatch of the comprehensive crawl (PDF extraction) path.
 * Dispatched by the `simple-crawl-unsupported-policy` Lambda in reaction
 * to `SimpleCrawlUnsupportedEvent`. The dedicated comprehensive-crawl-command
 * Lambda subscribes to this command, runs the comprehensive crawl, processes
 * the result through the same tier-1 happy path, and emits the appropriate
 * downstream event itself (TierContentExtractedEvent for saves,
 * RecrawlContentExtractedEvent for recrawls, RefreshContentExtractedEvent
 * for stale-check refreshes). */
export const ComprehensiveCrawlCommand = defineEvent({
	name: "comprehensive-crawl-command",
	source: "hutch.save-link",
	detailType: "ComprehensiveCrawlCommand",
	detailSchema: DeferredCrawlFields,
});
export type ComprehensiveCrawlDetail = z.infer<
	typeof ComprehensiveCrawlCommand.detailSchema
>;

export const RenderCrawlCommand = defineEvent({
	name: "render-crawl-command",
	source: "hutch.save-link",
	detailType: "RenderCrawlCommand",
	detailSchema: DeferredCrawlFields.extend({
		unsupportedReason: z.enum(["javascript-required", "blocked"]),
		finalUrl: ObservedFetchTarget.optional(),
	}),
});
export type RenderCrawlDetail = z.infer<
	typeof RenderCrawlCommand.detailSchema
>;

export const StaleCheckRequestedEvent = defineEvent({
	name: "stale-check-requested",
	source: "hutch.api",
	detailType: "StaleCheckRequested",
	detailSchema: z.object({
		url: z.string(),
	}),
});
export type StaleCheckRequestedDetail = z.infer<
	typeof StaleCheckRequestedEvent.detailSchema
>;

export const LinkSavedEvent = defineEvent({
	name: "link-saved",
	source: "hutch.save-link",
	detailType: "LinkSaved",
	detailSchema: z.object({
		url: z.string(),
		userId: UserIdSchema,
	}),
});
export type LinkSavedDetail = z.infer<typeof LinkSavedEvent.detailSchema>;

/** Irreversible fact: an authenticated save reached its terminal accept state —
 * the per-user queue row was upserted — whatever the freshness action was
 * (`new`, `refreshed`, or a skip on an already-settled article). Published by
 * every save surface through `@packages/save-article`, so a duplicate save
 * emits it exactly like a first save.
 *
 * Distinct from {@link LinkSavedEvent}, which fires only when the canonical
 * content tier flips and carries the aggregate's canonical URL: it is silent on
 * duplicates and unusable as an "is this saved?" signal. `url` here is the URL
 * as submitted, *before* canonical-alias resolution, so a consumer keying on
 * the URL it submitted matches the fact it gets back.
 *
 * Consumed by the inbox's `record-link-queued` Lambda, which maintains the
 * per-user saved-link read model behind the Articles tab's Saved button. */
export const LinkQueuedEvent = defineEvent({
	name: "link-queued",
	source: "hutch.save-article",
	detailType: "LinkQueued",
	detailSchema: z.object({
		url: z.string(),
		userId: UserIdSchema,
	}),
});
export type LinkQueuedDetail = z.infer<typeof LinkQueuedEvent.detailSchema>;

/** Irreversible fact: a save added an article to a reader's queue that was not
 * in it before. Narrower than {@link LinkQueuedEvent} on both axes: it is silent
 * on a re-save of an article the reader already had, and a save publishes it only
 * when the reader picked the link (`saveTrigger: "manual"`). A link the system
 * picked, such as an email's links, a newsletter issue or an import file, is saved
 * without it: thousands of system-picked links are not worth an LLM call each.
 *
 * `url` is the canonical URL after alias resolution — the articles-table
 * partition key and the per-user row's sort key — where `LinkQueuedEvent`
 * deliberately carries the URL as submitted. A consumer that reaches for the
 * wrong one of the two reads a row that does not exist. */
export const QueueEntryCreatedEvent = defineEvent({
	name: "queue-entry-created",
	source: "hutch.save-article",
	detailType: "QueueEntryCreated",
	detailSchema: z.object({
		url: z.string(),
		userId: UserIdSchema,
	}),
});
export type QueueEntryCreatedDetail = z.infer<
	typeof QueueEntryCreatedEvent.detailSchema
>;

export const RelatedArticlesComputedEvent = defineEvent({
	name: "related-articles-computed",
	source: "hutch.save-link",
	detailType: "RelatedArticlesComputed",
	detailSchema: z.object({
		url: z.string(),
		userId: UserIdSchema,
		outcome: z.enum(["ready", "skipped"]),
		relatedCount: z.number(),
		inputTokens: z.number(),
		outputTokens: z.number(),
	}),
});
export type RelatedArticlesComputedDetail = z.infer<
	typeof RelatedArticlesComputedEvent.detailSchema
>;

/* An explicit request to (re)compute the "Previously read on this topic"
 * selection for one article the reader owns. Carries the source reading list so
 * a match can be resolved back into an owned list. Emitted by the reader when it
 * revisits an existing or stale save; consumed by the same
 * `compute-related-articles` Lambda. Kept independent of the Next-read cache: it
 * never reads or writes `relatedStatus`. */
export const ComputeRelatedPastReadsCommand = defineEvent({
	name: "compute-related-past-reads",
	source: "hutch.save-link",
	detailType: "ComputeRelatedPastReads",
	detailSchema: z.object({
		url: z.string(),
		userId: UserIdSchema,
		readlist: z.string().optional(),
	}),
});
export type ComputeRelatedPastReadsDetail = z.infer<
	typeof ComputeRelatedPastReadsCommand.detailSchema
>;

export const ComputeRelatedPassesCommand = defineEvent({
	name: "compute-related-passes",
	source: "hutch.save-article",
	detailType: "ComputeRelatedPasses",
	detailSchema: z.object({
		url: z.string(),
		userId: UserIdSchema,
	}),
});

export const RelatedPastReadsComputedEvent = defineEvent({
	name: "related-past-reads-computed",
	source: "hutch.save-link",
	detailType: "RelatedPastReadsComputed",
	detailSchema: z.object({
		url: z.string(),
		userId: UserIdSchema,
		outcome: z.enum(["ready", "unchanged"]),
		relatedCount: z.number(),
		inputTokens: z.number(),
		outputTokens: z.number(),
	}),
});
export type RelatedPastReadsComputedDetail = z.infer<
	typeof RelatedPastReadsComputedEvent.detailSchema
>;

/** Irreversible fact: a `SubmitLinkCommand` exhausted its accept-phase retries
 * and dead-lettered, so the save never reached its terminal accept state.
 *
 * Only emitted for a command carrying a `userId` — the reserved anonymous
 * shapes have no per-user read model to correct, and the DLQ alarm remains the
 * failure surface for those. */
export const LinkQueueFailedEvent = defineEvent({
	name: "link-queue-failed",
	source: "hutch.save-link",
	detailType: "LinkQueueFailed",
	detailSchema: z.object({
		url: z.string(),
		userId: UserIdSchema,
		reason: z.string(),
		receiveCount: z.number(),
	}),
});
export type LinkQueueFailedDetail = z.infer<typeof LinkQueueFailedEvent.detailSchema>;

/** Irreversible fact: a reader's per-user queue row was deleted, so the link is
 * no longer in their queue. The inverse of {@link LinkQueuedEvent}, and the fact
 * that lets a per-user read model of "is this saved?" stop reading saved.
 *
 * Marking an article read publishes nothing — a read article is still in the
 * queue — and account deletion publishes nothing either, since it drops each
 * consumer's whole partition directly.
 *
 * `url` is the deleted row's own key: the canonical URL after alias resolution,
 * not the URL a save was submitted with. The two differ only for a save of an
 * adopted terminal URL, so a consumer keyed on the submitted URL matches this
 * fact everywhere except that case — accepted rather than closed with a
 * second key, because no such stale row has been observed. */
export const LinkDequeuedEvent = defineEvent({
	name: "link-dequeued",
	source: "hutch.save-article",
	detailType: "LinkDequeued",
	detailSchema: z.object({
		url: z.string(),
		userId: UserIdSchema,
	}),
});
export type LinkDequeuedDetail = z.infer<typeof LinkDequeuedEvent.detailSchema>;

export const ReleaseHeldUploadCommand = defineEvent({
	name: "release-held-upload", source: "hutch.user-data-jobs", detailType: "ReleaseHeldUploadCommand",
	detailSchema: z.object({ marker: z.string().regex(/^readplace:removed-article\/[a-f0-9]{64}$/) }),
});

export const AnonymousLinkSavedEvent = defineEvent({
	name: "anonymous-link-saved",
	source: "hutch.save-link",
	detailType: "AnonymousLinkSaved",
	detailSchema: z.object({
		url: z.string(),
	}),
});
export type AnonymousLinkSavedDetail = z.infer<
	typeof AnonymousLinkSavedEvent.detailSchema
>;

export const SummaryGeneratedEvent = defineEvent({
	name: "summary-generated",
	source: "hutch.save-link",
	detailType: "GlobalSummaryGenerated",
	detailSchema: z.object({
		url: z.string(),
		inputTokens: z.number(),
		outputTokens: z.number(),
	}),
});
export type SummaryGeneratedDetail = z.infer<typeof SummaryGeneratedEvent.detailSchema>;

export const SummaryGenerationFailedEvent = defineEvent({
	name: "summary-generation-failed",
	source: "hutch.save-link",
	detailType: "SummaryGenerationFailed",
	detailSchema: z.object({
		url: z.string(),
		reason: z.string(),
		receiveCount: z.number(),
	}),
});
export type SummaryGenerationFailedDetail = z.infer<
	typeof SummaryGenerationFailedEvent.detailSchema
>;

export const TierContentExtractedEvent = defineEvent({
	name: "tier-content-extracted",
	source: "hutch.save-link",
	detailType: "TierContentExtracted",
	detailSchema: z.object({
		url: z.string(),
		saveAttemptId: SaveAttemptIdSchema,
		liveAttempt: LiveAttempt.optional(),
		candidates: CandidateReferences,
		userId: UserIdSchema.optional(),
		/* Extraction instant, stamped once by the emitter. The selector uses it as
		 * the crawl-version minute-id, so an SQS redelivery (e.g. a persist failure
		 * after the version was already recorded) re-copies to the same key and
		 * dedupes to a no-op instead of minting a duplicate version off a fresh
		 * now(). Optional so messages in flight across the deploy that added it —
		 * and the DLQ handler, which needs only url to terminalize — still parse;
		 * the selector falls back to now() when it is absent. */
		extractedAt: z.string().optional(),
	}),
});
export type TierContentExtractedDetail = z.infer<
	typeof TierContentExtractedEvent.detailSchema
>;

export const ArchiveCaptureCrawlFailedEvent = defineEvent({
	name: "archive-capture-crawl-failed",
	source: "hutch.save-link",
	detailType: "ArchiveCaptureCrawlFailed",
	detailSchema: z.object({
		url: z.string(),
		captureUrl: z.string(),
		reason: z.string(),
	}),
});
export type ArchiveCaptureCrawlFailedDetail = z.infer<
	typeof ArchiveCaptureCrawlFailedEvent.detailSchema
>;

export const CrawlArticleCompletedEvent = defineEvent({
	name: "crawl-article-completed",
	source: "hutch.save-link",
	detailType: "CrawlArticleCompleted",
	detailSchema: z.object({
		url: z.string(),
	}),
});
export type CrawlArticleCompletedDetail = z.infer<
	typeof CrawlArticleCompletedEvent.detailSchema
>;

/** Irreversible fact: the content-selection authority (re)established the
 * canonical readable content for a URL. Published by the tier selector when the
 * canonical tier flipped OR the canonical readable text changed. Derived-artifact consumers added
 * later (transcript, embeddings) attach as new `eventBus.subscribe`s without
 * touching the publisher (OCP) — staleness comparison lives here, once, not in
 * each consumer. */
export const CanonicalContentChangedEvent = defineEvent({
	name: "canonical-content-changed",
	source: "hutch.save-link",
	detailType: "CanonicalContentChanged",
	detailSchema: z.object({
		url: z.string(),
	}),
});
export type CanonicalContentChangedDetail = z.infer<
	typeof CanonicalContentChangedEvent.detailSchema
>;

export const CrawlArticleFailedEvent = defineEvent({
	name: "crawl-article-failed",
	source: "hutch.save-link",
	detailType: "CrawlArticleFailed",
	detailSchema: z.object({
		url: z.string(),
		reason: z.string(),
		receiveCount: z.number(),
	}),
});
export type CrawlArticleFailedDetail = z.infer<
	typeof CrawlArticleFailedEvent.detailSchema
>;

export const RecrawlLinkInitiatedEvent = defineEvent({
	name: "recrawl-link-initiated",
	source: "hutch.api",
	detailType: "RecrawlLinkInitiated",
	detailSchema: z.object({
		url: z.string(),
		saveAttemptId: SaveAttemptIdSchema,
		requester: z.discriminatedUnion("kind", [
			z.object({ kind: z.literal("operator") }),
			z.object({ kind: z.literal("reader"), userId: UserIdSchema }),
		]),
	}),
});
export type RecrawlLinkInitiatedDetail = z.infer<
	typeof RecrawlLinkInitiatedEvent.detailSchema
>;

/** A user asked for the crawl-version snapshot they authored at
 * `versionMinuteId` to be removed. Deletes that snapshot (iff they authored it)
 * and prunes it from the log; when it is the last snapshot they authored, their
 * tier-0 capture and its sidecar go too. If that leaves the canonical copy
 * derived from a source that no longer exists, the pipeline re-selects from
 * what remains, re-crawls for the savers still holding the URL, or — when
 * nothing and nobody remains — purges every stored object and tombstones the
 * row. The remover's own queue row is never touched. */
export const RemoveMyContentCommand = defineEvent({
	name: "remove-my-content-command",
	source: "hutch.api",
	detailType: "RemoveMyContentCommand",
	detailSchema: z.object({
		url: z.string(),
		userId: UserIdSchema,
		versionMinuteId: z.string(),
	}),
});
export type RemoveMyContentDetail = z.infer<typeof RemoveMyContentCommand.detailSchema>;

/** Re-establish the canonical content from whatever tier sources remain after
 * a removal. Deliberately NOT a TierContentExtractedEvent: that event's
 * `userId` means "who saved" and would fire the saved!-notification chain at
 * the remover, and its consumer treats zero remaining sources as a retryable
 * race — which, mid-removal, it genuinely is (the publisher checked
 * remaining > 0 before emitting). */
export const ReselectAfterRemovalEvent = defineEvent({
	name: "reselect-after-removal",
	source: "hutch.save-link",
	detailType: "ReselectAfterRemoval",
	detailSchema: z.object({
		url: z.string(),
	}),
});
export type ReselectAfterRemovalDetail = z.infer<
	typeof ReselectAfterRemovalEvent.detailSchema
>;

export const RecrawlContentExtractedEvent = defineEvent({
	name: "recrawl-content-extracted",
	source: "hutch.save-link",
	detailType: "RecrawlContentExtracted",
	detailSchema: z.object({
		url: z.string(),
		saveAttemptId: SaveAttemptIdSchema,
		liveAttempt: LiveAttempt.optional(),
		candidates: CandidateReferences,
		/* See TierContentExtractedEvent.extractedAt — the same stable minute-id
		 * anchor, here keeping crawl-version recording idempotent across recrawl
		 * redeliveries. */
		extractedAt: z.string().optional(),
	}),
});
export type RecrawlContentExtractedDetail = z.infer<
	typeof RecrawlContentExtractedEvent.detailSchema
>;

export const RefreshContentExtractedEvent = defineEvent({
	name: "refresh-content-extracted",
	source: "hutch.save-link",
	detailType: "RefreshContentExtracted",
	detailSchema: z.object({
		url: z.string(),
		saveAttemptId: SaveAttemptIdSchema,
		candidates: CandidateReferences,
		etag: z.string().optional(),
		lastModified: z.string().optional(),
		contentFetchedAt: z.string(),
		/* SHA-256 of the freshly-fetched body. The refresh-content-extracted
		 * persister writes this onto the freshness row so the next refresh
		 * tick can pass it back into the crawl library as `previousBodyHash`
		 * and gate the parse. Required: every producer of this internal event
		 * must carry it (all consumers live in this repo). */
		bodyHash: z.string(),
	}),
});
export type RefreshContentExtractedDetail = z.infer<
	typeof RefreshContentExtractedEvent.detailSchema
>;

export const RefreshArticleContentSkipReason = z.enum([
	"purged",
	"unsupported",
	"superseded",
	"staged-html-expired",
]);
export type RefreshArticleContentSkipReason = z.infer<typeof RefreshArticleContentSkipReason>;

export const RefreshArticleContentSkippedEvent = defineEvent({
	name: "refresh-article-content-skipped",
	source: "hutch.save-link",
	detailType: "RefreshArticleContentSkipped",
	detailSchema: z.object({
		url: z.string(),
		saveAttemptId: SaveAttemptIdSchema,
		contentFetchedAt: z.string(),
		reason: RefreshArticleContentSkipReason,
	}),
});

export const RecrawlCompletedEvent = defineEvent({
	name: "recrawl-completed",
	source: "hutch.save-link",
	detailType: "RecrawlCompleted",
	detailSchema: z.object({
		url: z.string(),
	}),
});
export type RecrawlCompletedDetail = z.infer<
	typeof RecrawlCompletedEvent.detailSchema
>;

export const GenerateSummaryCommand = defineCommand({
	detailSchema: z.object({
		url: z.string(),
	}),
});
export type GenerateSummaryDetail = z.infer<typeof GenerateSummaryCommand.detailSchema>;

const SelectionWorkId = z.string().min(1);
export const SelectArticleContentCommand = defineCommand({
	detailSchema: z.discriminatedUnion("sourceKind", [
		z.object({ sourceKind: z.literal("tier-content-extracted"), workId: SelectionWorkId, detail: TierContentExtractedEvent.detailSchema }),
		z.object({ sourceKind: z.literal("recrawl-content-extracted"), workId: SelectionWorkId, detail: RecrawlContentExtractedEvent.detailSchema }),
		z.object({ sourceKind: z.literal("refresh-content-extracted"), workId: SelectionWorkId, detail: RefreshContentExtractedEvent.detailSchema }),
		z.object({ sourceKind: z.literal("reselect-after-removal"), workId: SelectionWorkId, detail: ReselectAfterRemovalEvent.detailSchema }),
	]),
});
export type SelectArticleContentDetail = z.infer<typeof SelectArticleContentCommand.detailSchema>;
export type SelectionSourceKind = SelectArticleContentDetail["sourceKind"];

/** Refresh handler reads the freshly-fetched HTML from S3 (refresh-html/ prefix
 * in PENDING_HTML_BUCKET) using the same key derivation the publisher used.
 * Inlining the HTML in this detail
 * blew past EventBridge's 256 KB per-request cap for large articles. */
export const RefreshArticleContentCommand = defineEvent({
	name: "refresh-article-content-command",
	source: "hutch.api",
	detailType: "RefreshArticleContentCommand",
	detailSchema: z.object({
		url: z.string(),
		sourceUrl: z.url(),
		sourceOriginalUrl: z.url(),
		saveAttemptId: SaveAttemptIdSchema,
		metadata: z.object({
			title: z.string(),
			siteName: z.string(),
			excerpt: z.string(),
			wordCount: z.number(),
			imageUrl: z.string().optional(),
			publishedOn: z.string().optional(),
			directResourceKind: z.enum(["image", "plain-text"]).optional(),
		}),
		estimatedReadTime: z.number(),
		etag: z.string().optional(),
		lastModified: z.string().optional(),
		contentFetchedAt: z.string(),
		/* SHA-256 of the freshly-fetched body — forwarded to the downstream
		 * RefreshContentExtractedEvent so the persister lands it on the
		 * freshness row, where the next refresh reads it back as the pre-parse
		 * gate's `previousBodyHash`. Required: every producer of this internal
		 * command must thread the hash through (all callers live in this repo). */
		bodyHash: z.string(),
	}),
});
export type RefreshArticleContentDetail = z.infer<
	typeof RefreshArticleContentCommand.detailSchema
>;

export const ExportUserDataCommand = defineEvent({
	name: "export-user-data-command",
	source: "hutch.api",
	detailType: "ExportUserDataCommand",
	detailSchema: z.object({
		userId: UserIdSchema,
		requestedAt: z.string(),
	}),
});
export type ExportUserDataDetail = z.infer<typeof ExportUserDataCommand.detailSchema>;

export const DeleteAccountCommand = defineEvent({
	name: "delete-account-command",
	source: "hutch.api",
	detailType: "DeleteAccountCommand",
	detailSchema: z.object({
		userId: UserIdSchema,
	}),
});
export type DeleteAccountDetail = z.infer<typeof DeleteAccountCommand.detailSchema>;

const SavedLinksJobSendersSchema = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("all") }),
	z.object({ kind: z.literal("chosen"), senderEmails: z.array(z.string()) }),
]);

const BulkArticlesStep = z.object({ userId: UserIdSchema, id: z.uuid(), generation: z.number().int().nonnegative() });
export const RunBulkArticlesCommand = defineEvent({
	name: "run-bulk-articles-command", source: "hutch.api", detailType: "RunBulkArticlesCommand", detailSchema: BulkArticlesStep.extend({ intent: z.enum(["confirm", "restore", "retry"]).optional() }),
});
export const BulkArticlesProgressedEvent = defineEvent({
	name: "bulk-articles-progressed", source: "hutch.user-data-jobs", detailType: "BulkArticlesProgressed", detailSchema: BulkArticlesStep,
});

export const RunSavedLinksJobCommand = defineEvent({
	name: "run-saved-links-job-command",
	source: "hutch.api",
	detailType: "RunSavedLinksJobCommand",
	detailSchema: z.object({
		userId: UserIdSchema,
		jobId: z.string().min(1),
		requestedAt: z.string(),
		job: z.discriminatedUnion("action", [
			z.object({ action: z.literal("remove"), cutoff: z.string(), senders: SavedLinksJobSendersSchema }),
			z.object({ action: z.literal("restore"), senders: SavedLinksJobSendersSchema }),
			z.object({ action: z.literal("count") }),
		]),
	}),
});
export type RunSavedLinksJobDetail = z.infer<typeof RunSavedLinksJobCommand.detailSchema>;

export const SavedLinksJobCompletedEvent = defineEvent({
	name: "saved-links-job-completed",
	source: "hutch.saved-links-job",
	detailType: "SavedLinksJobCompleted",
	detailSchema: z.object({
		userId: UserIdSchema,
		jobId: z.string().min(1),
		action: z.enum(["remove", "restore", "count"]),
		counts: z.record(z.string(), z.number().int().nonnegative()),
		completedAt: z.string(),
	}),
});
export type SavedLinksJobCompletedDetail = z.infer<typeof SavedLinksJobCompletedEvent.detailSchema>;

export const SavedLinksJobFailedEvent = defineEvent({
	name: "saved-links-job-failed",
	source: "hutch.saved-links-job",
	detailType: "SavedLinksJobFailed",
	detailSchema: z.object({
		userId: UserIdSchema,
		jobId: z.string().min(1),
		action: z.enum(["remove", "restore", "count"]),
		failedAt: z.string(),
	}),
});
export type SavedLinksJobFailedDetail = z.infer<typeof SavedLinksJobFailedEvent.detailSchema>;

export const PurgeRemovedNewsletterIssuesCommand = defineEvent({
	name: "purge-removed-newsletter-issues-command",
	source: "hutch.saved-links-job",
	detailType: "PurgeRemovedNewsletterIssuesCommand",
	detailSchema: z.object({ userId: UserIdSchema }),
});

export const RemovedNewsletterIssuesPurgedEvent = defineEvent({
	name: "removed-newsletter-issues-purged",
	source: "hutch.saved-links-job",
	detailType: "RemovedNewsletterIssuesPurged",
	detailSchema: z.object({
		userId: UserIdSchema,
		deleted: z.number().int().nonnegative(),
		restored: z.number().int().nonnegative(),
		purgedAt: z.string(),
	}),
});

export const AgeLockDeletionDueCommand = defineEvent({
	name: "age-lock-deletion-due-command",
	source: "hutch.api",
	detailType: "AgeLockDeletionDueCommand",
	detailSchema: z.object({
		userId: UserIdSchema,
	}),
});

export const UserDataExportedEvent = defineEvent({
	name: "user-data-exported",
	source: "hutch.export-user-data",
	detailType: "UserDataExported",
	detailSchema: z.object({
		userId: UserIdSchema,
		articleCount: z.number(),
		s3Key: z.string(),
		exportedAt: z.string(),
	}),
});
export type UserDataExportedDetail = z.infer<typeof UserDataExportedEvent.detailSchema>;

export const UserDataExportSkippedEvent = defineEvent({
	name: "user-data-export-skipped",
	source: "hutch.export-user-data",
	detailType: "UserDataExportSkipped",
	detailSchema: z.object({
		userId: UserIdSchema,
		requestedAt: z.string(),
		reason: z.enum(["account-gone", "account-deleting", "already-delivered"]),
	}),
});
export type UserDataExportSkippedDetail = z.infer<typeof UserDataExportSkippedEvent.detailSchema>;
export type UserDataExportSkipReason = UserDataExportSkippedDetail["reason"];

export const UpdateFetchTimestampCommand = defineEvent({
	name: "update-fetch-timestamp-command",
	source: "hutch.api",
	detailType: "UpdateFetchTimestampCommand",
	detailSchema: z.object({
		url: z.string(),
		contentFetchedAt: z.string(),
	}),
});
export type UpdateFetchTimestampDetail = z.infer<
	typeof UpdateFetchTimestampCommand.detailSchema
>;

/** Carries `userId` so handlers can update the row by primary key instead of
 * GSI-querying on `subscriptionId`. Emitted by the
 * `cancel-subscription` Lambda for every user-initiated cancel (trialing →
 * no `subscriptionId`; active and pending_cancellation → with `subscriptionId`)
 * and by `stripe-webhook-receiver` on `customer.subscription.deleted` for
 * Stripe-side cancellations (dashboard, dunning). Both paths can fire for the
 * same cancel; `handle-subscription-cancelled` is idempotent so duplicate
 * emits are safe. `reason` is audit-only. */
export const SubscriptionCancelledEvent = defineEvent({
	name: "subscription-cancelled",
	source: "hutch.subscriptions",
	detailType: "SubscriptionCancelled",
	detailSchema: z.object({
		userId: UserIdSchema,
		subscriptionId: z.string().optional(),
		reason: z.enum([
			"stripe_webhook",
			"stripe_payment_failure",
			"user_initiated_trial",
			"user_initiated_paid_confirmed",
			"trial_expired_no_card",
			"trial_expired_charge_failed",
		]),
	}),
});
export type SubscriptionCancelledDetail = z.infer<typeof SubscriptionCancelledEvent.detailSchema>;

/** Cancel request. Published by `POST /account/cancel` (no `reason` — the
 * cancel-subscription Lambda derives the user-initiated variant), by the
 * `subscription-charge-failed` Lambda with a trial-expiry `reason`, and by
 * the deferred-cancellation EventBridge Scheduler when the
 * cancellation-effective-at instant arrives (echoing the `reason` its
 * creating branch carried, if any). Consumed by the
 * `cancel-subscription` Lambda which branches on the row's current status:
 *   - active     → Stripe PATCH cancel_at_period_end=true, create the
 *                  deferred-cancellation schedule, emit
 *                  `SubscriptionCancellationScheduledEvent`.
 *   - trialing   → delete the trial-end charge schedule, create the
 *                  deferred-cancellation schedule firing after trialEndsAt,
 *                  emit `SubscriptionCancellationScheduledEvent`.
 *   - pending_cancellation → final conversion. Emit
 *                  `SubscriptionCancelledEvent`. Hit either by the deferred
 *                  scheduler firing (paid + trial) or by a second user cancel.
 *   - cancelled  → noop. */
export const CancelSubscriptionCommand = defineEvent({
	name: "cancel-subscription-command",
	source: "hutch.subscriptions",
	detailType: "CancelSubscriptionCommand",
	detailSchema: z.object({
		userId: UserIdSchema,
		reason: z
			.enum(["trial_expired_no_card", "trial_expired_charge_failed"])
			.optional(),
	}),
});
export type CancelSubscriptionDetail = z.infer<typeof CancelSubscriptionCommand.detailSchema>;

/** Irreversible fact: a cancel was scheduled for the user's
 * cancellation-effective-at instant. Published by the `cancel-subscription`
 * Lambda for the `active` and `trialing` branches; consumed by the
 * `handle-subscription-cancellation-scheduled` Lambda which writes
 * `status='pending_cancellation'` and `cancellationEffectiveAt` to the row.
 *
 * `subscriptionId` is present for paid (active) cancels and absent for trial
 * cancels — the same trial-vs-paid discriminator the rest of the chain uses.
 * `cancellationEffectiveAt`: `current_period_end` for paid, `trialEndsAt` for trial. */
export const SubscriptionCancellationScheduledEvent = defineEvent({
	name: "subscription-cancellation-scheduled",
	source: "hutch.subscriptions",
	detailType: "SubscriptionCancellationScheduled",
	detailSchema: z.object({
		userId: UserIdSchema,
		subscriptionId: z.string().optional(),
		cancellationEffectiveAt: z.string(),
	}),
});
export type SubscriptionCancellationScheduledDetail = z.infer<
	typeof SubscriptionCancellationScheduledEvent.detailSchema
>;

/** Irreversible fact: a user reactivated a scheduled cancellation inside the
 * cancellation-effective-at window. Published by `POST /account/reactivate`
 * after the synchronous Stripe PATCH (paid) or upsertTrialing (trial) has
 * succeeded. No load-bearing handler today — the route does the row write
 * itself — but the event is wired so future analytics / email-reminder
 * handlers can subscribe without a schema change. */
export const SubscriptionReactivatedEvent = defineEvent({
	name: "subscription-reactivated",
	source: "hutch.subscriptions",
	detailType: "SubscriptionReactivated",
	detailSchema: z.object({
		userId: UserIdSchema,
		subscriptionId: z.string().optional(),
	}),
});
export type SubscriptionReactivatedDetail = z.infer<
	typeof SubscriptionReactivatedEvent.detailSchema
>;

/** Trial-end auto-conversion request. Published by the EventBridge Scheduler
 * one-shot rule created at trial signup (fires at `trialEndsAt`). Consumed by
 * the `subscription-start-request` Lambda which reads the row and decides:
 *   - row missing or not `trialing` → noop (already converted or cancelled)
 *   - `trialing` + `customerId` → attempt Stripe `subscriptions.create` →
 *     `SubscriptionChargeSucceeded` / `SubscriptionChargeFailed`
 *   - `trialing` without `customerId` → publish `SubscriptionChargeFailed`
 *     immediately with reason `no_card_on_file`. */
export const SubscriptionStartRequestCommand = defineEvent({
	name: "subscription-start-request-command",
	source: "hutch.subscriptions",
	detailType: "SubscriptionStartRequestCommand",
	detailSchema: z.object({
		userId: UserIdSchema,
	}),
});
export type SubscriptionStartRequestDetail = z.infer<
	typeof SubscriptionStartRequestCommand.detailSchema
>;

/** Irreversible fact: a Stripe subscription was successfully created on an
 * existing customer at trial-end. Published by the `subscription-start-request`
 * Lambda; consumed by the `subscription-charge-succeeded` Lambda which writes
 * `status='active'` via `upsertActive`. */
export const SubscriptionChargeSucceededEvent = defineEvent({
	name: "subscription-charge-succeeded",
	source: "hutch.subscriptions",
	detailType: "SubscriptionChargeSucceeded",
	detailSchema: z.object({
		userId: UserIdSchema,
		subscriptionId: z.string(),
		customerId: z.string(),
		plan: z.enum(["monthly", "yearly", "triennial"]).optional(),
	}),
});
export type SubscriptionChargeSucceededDetail = z.infer<
	typeof SubscriptionChargeSucceededEvent.detailSchema
>;

export const CheckoutCompletedEvent = defineEvent({
	name: "checkout-completed",
	source: "hutch.subscriptions",
	detailType: "CheckoutCompleted",
	detailSchema: z.object({
		checkoutSessionId: CheckoutSessionIdSchema,
		subscriptionId: z.string(),
		customerId: z.string(),
		amountTotal: z.number().int().nonnegative(),
	}),
});
export type CheckoutCompletedDetail = z.infer<typeof CheckoutCompletedEvent.detailSchema>;

/** Irreversible fact: a trial-end charge attempt failed. Reasons:
 *   - `no_card_on_file` — the trialing row has no `customerId`, so no card
 *     can be charged. Typical for trials signed up via the no-card path.
 *   - `stripe_error` — Stripe rejected `subscriptions.create` (declined card,
 *     expired card, removed payment method, etc.).
 * Published by the `subscription-start-request` Lambda; consumed by the
 * `subscription-charge-failed` Lambda which dispatches
 * `CancelSubscriptionCommand`, closing the loop via the existing cancel chain. */
export const SubscriptionChargeFailedEvent = defineEvent({
	name: "subscription-charge-failed",
	source: "hutch.subscriptions",
	detailType: "SubscriptionChargeFailed",
	detailSchema: z.object({
		userId: UserIdSchema,
		reason: z.enum(["no_card_on_file", "stripe_error"]),
	}),
});
export type SubscriptionChargeFailedDetail = z.infer<
	typeof SubscriptionChargeFailedEvent.detailSchema
>;

/** Subscription-lifecycle email request carrying the email kinds that share
 * one Lambda (`send-trial-feedback-email`). Every kind's handler re-reads the
 * subscription row and re-checks the condition that justified the send before
 * sending, so a state change between scheduling and delivery cancels the email
 * rather than sending a false one. Absent `kind` means feedback for backward
 * compatibility with in-flight schedules whose Input is `{userId}` only. */
export const SendTrialFeedbackEmailCommand = defineEvent({
	name: "send-trial-feedback-email-command",
	source: "hutch.subscriptions",
	detailType: "SendTrialFeedbackEmailCommand",
	detailSchema: z.union([
		z.object({ userId: UserIdSchema, kind: z.literal("charge_reminder"), chargeAt: z.string() }),
		z.object({
			userId: UserIdSchema,
			kind: z.literal("automation_saves_held"),
			receivedAtMessageId: z.string().optional(),
			inboxAddress: z.string().optional(),
		}),
		z.object({
			userId: UserIdSchema,
			kind: z.enum(["feedback", "reminder", "payment_failed", "trial_day3", "trial_day7"]),
		}),
		z.object({ userId: UserIdSchema, kind: z.undefined().optional() }),
	]),
});
export type SendTrialFeedbackEmailDetail = z.infer<
	typeof SendTrialFeedbackEmailCommand.detailSchema
>;

export const SendFirstInboxEmailNoticeCommand = defineEvent({
	name: "send-first-inbox-email-notice-command",
	source: "hutch.inbox",
	detailType: "SendFirstInboxEmailNoticeCommand",
	detailSchema: z.object({
		userId: UserIdSchema,
		receivedAtMessageId: z.string(),
		inboxAddress: z.string(),
	}),
});
export type SendFirstInboxEmailNoticeDetail = z.infer<
	typeof SendFirstInboxEmailNoticeCommand.detailSchema
>;

/** Global, per-URL fact: an article's clean reader view reached the successful
 * terminal state (crawl ready AND summary ready/skipped). Published by the
 * save-link effect dispatcher when `markSummaryReady` / `markSummarySkipped`
 * fire, and only on the transition into that state — a re-summarise of an
 * already-succeeded article is not a new fact.
 *
 * `succeededAt` is the domain persist-moment for *both* axes completing. It is
 * NOT the instant the reader became usable: the reader renders the body as soon
 * as the crawl axis is ready, so a user can read an entire article — and stamp a
 * `viewedAt` — while the summary is still generating. Anything asking "was the
 * article unavailable while they were looking at it?" must use the article's
 * `readerAvailableAt` instead; `succeededAt` carries no such ordering guarantee.
 *
 * `hasSummary` is true only for ready summaries; a skipped summary still
 * succeeds the reader view but carries no summary to announce.
 * `contentSourceTier` is optional — a reserved slot a
 * "loaded with a more complete version" notification can use to distinguish
 * tiers — so consumers must tolerate its absence. */
export const ReaderViewLoadingSucceeded = defineEvent({
	name: "reader-view-loading-succeeded",
	source: "hutch.save-link",
	detailType: "ReaderViewLoadingSucceeded",
	detailSchema: z.object({
		url: z.string(),
		succeededAt: z.string(),
		hasSummary: z.boolean(),
		contentSourceTier: z.enum(["tier-0", "tier-1", "tier-2"]).optional(),
	}),
});
export type ReaderViewLoadingSucceededDetail = z.infer<
	typeof ReaderViewLoadingSucceeded.detailSchema
>;

/** Per-user command to (maybe) send one reader-ready digest email. Dispatched
 * by the `digest-scan` Lambda on each `rate(6 hours)` flush tick, via direct
 * SQS. The `send-user-digest` Lambda consumes it. Carries only `userId`. */
export const SendUserDigestCommand = defineCommand({
	detailSchema: z.object({
		userId: UserIdSchema,
	}),
});
export type SendUserDigestDetail = z.infer<
	typeof SendUserDigestCommand.detailSchema
>;

/** Irreversible fact: a reader-ready email was sent to a user. Published by the
 * `send-user-digest` Lambda after the email send and the per-article set-once
 * `emailSentAt` stamps. No load-bearing consumer today — wired so future
 * analytics handlers can subscribe without a schema change. */
export const ReaderReadyEmailSentEvent = defineEvent({
	name: "reader-ready-email-sent",
	source: "hutch.reader-ready",
	detailType: "ReaderReadyEmailSent",
	detailSchema: z.object({
		userId: UserIdSchema,
		urls: z.array(z.string()),
		sentAt: z.string(),
	}),
});
export type ReaderReadyEmailSentDetail = z.infer<
	typeof ReaderReadyEmailSentEvent.detailSchema
>;

/** Published once a forwarded email is parsed, sanitized, stored, and a row
 * written. The irreversible "an email arrived" fact. M2 has no consumer; M3
 * subscribes to extract links from the stored body without touching this
 * publisher (Open/Closed). */
export const EmailReceivedEvent = defineEvent({
	name: "email-received",
	source: "hutch.inbox",
	detailType: "EmailReceived",
	detailSchema: z.object({
		userId: UserIdSchema,
		receivedAtMessageId: z.string(),
		recipientAddress: z.string(),
		startIndex: z.number().int().positive().optional(),
		routing: z.discriminatedUnion("kind", [
			z.object({ kind: z.literal("inbox") }),
			z.object({
				kind: z.literal("gmail"),
				destinationAddresses: z.tuple([z.string()], z.string()),
				deliveryMode: z.enum(["links", "issue", "both"]),
			}),
		]),
		/** "receive" saves kept links to the reader's queue; a "backfill" replay
		 * re-derives preview rows only — historical mail must never mass-save. */
		origin: z.enum(["receive", "backfill", "gmail-import"]),
		supplemental: z.literal(true).optional(),
	}),
});
export type EmailReceivedDetail = z.infer<typeof EmailReceivedEvent.detailSchema>;

/** One command per link found inside a received email, fanned out by the
 * extract-email-links consumer (mirroring how /queue fans each import URL into
 * its own SaveLinkCommand). Its consumer crawls a preview of the single URL
 * WITHOUT saving it to the reading queue. Per-link granularity gives SQS-native
 * concurrency, retry, and DLQ isolation — one dead link never re-runs extraction
 * or re-crawls its siblings. */
export const CrawlEmailLinkPreview = defineEvent({
	name: "crawl-email-link-preview",
	source: "hutch.inbox",
	detailType: "CrawlEmailLinkPreview",
	detailSchema: z.object({
		userId: UserIdSchema,
		receivedAtMessageId: z.string(),
		ordinal: z.string(),
		url: z.string(),
	}),
});
export type CrawlEmailLinkPreviewDetail = z.infer<typeof CrawlEmailLinkPreview.detailSchema>;

const TriagedLinkSchema = z.object({ ordinal: z.string(), url: z.string(), anchorText: z.string() });

export const EmailLinksTriagedEvent = defineEvent({
	name: "email-links-triaged",
	source: "hutch.inbox",
	detailType: "EmailLinksTriaged",
	detailSchema: z.discriminatedUnion("scope", [
		z.object({
			scope: z.literal("email"),
			startIndex: z.number().int().positive().optional(),
			userId: UserIdSchema,
			receivedAtMessageId: z.string(),
			readlist: z.string(),
			senderEmail: z.string(),
			subject: z.string(),
			links: z.array(TriagedLinkSchema),
		}),
		z.object({
			scope: z.literal("link"),
			userId: UserIdSchema,
			receivedAtMessageId: z.string(),
			readlist: z.string(),
			senderEmail: z.string(),
			subject: z.string(),
			links: z.tuple([TriagedLinkSchema]),
		}),
	]),
});
export type EmailLinksTriagedDetail = z.infer<typeof EmailLinksTriagedEvent.detailSchema>;

export const SaveEmailIssueCommand = defineEvent({
	name: "save-email-issue-command",
	source: "hutch.inbox",
	detailType: "SaveEmailIssueCommand",
	detailSchema: z.object({
		requestedAt: z.iso.datetime().optional(),
		userId: UserIdSchema,
		saveAttemptId: SaveAttemptIdSchema,
		receivedAtMessageId: z.string(),
		subject: z.string(),
		senderEmail: z.string(),
		senderName: z.string(),
		issueUrl: z.string(),
		readlists: z.array(z.string()),
		emailOutput: z.object({ receivedAtMessageId: z.string(), outputKey: z.string() }).optional(),
	}),
});

export const EmailLinksFilteredEvent = defineEvent({
	name: "email-links-filtered",
	source: "hutch.save-link",
	detailType: "EmailLinksFiltered",
	detailSchema: z.object({
		scope: z.enum(["email", "link"]),
		startIndex: z.number().int().positive().optional(),
		userId: UserIdSchema,
		receivedAtMessageId: z.string(),
		readlist: z.string(),
		readlistLabel: z.string(),
		decision: z.enum(["filtered", "no-purpose", "readlist-missing", "smart-matching"]),
		fit: z.array(
			z.object({
				ordinal: z.string(),
				verdict: z.enum(["keep", "drop", "unsure"]),
				reason: z.string(),
			}),
		),
		purposeVersion: z.string().optional(),
		engine: z.string().optional(),
		model: z.string().optional(),
		inputTokens: z.number(),
		outputTokens: z.number(),
		reasoningTokens: z.number(),
	}),
});
export type EmailLinksFilteredDetail = z.infer<typeof EmailLinksFilteredEvent.detailSchema>;

export const EmailLinksFilterFailedEvent = defineEvent({
	name: "email-links-filter-failed",
	source: "hutch.save-link",
	detailType: "EmailLinksFilterFailed",
	detailSchema: z.object({
		userId: UserIdSchema,
		receivedAtMessageId: z.string(),
		readlist: z.string(),
		startIndex: z.number().int().positive().optional(),
		reason: z.string(),
		receiveCount: z.number(),
	}),
});
export type EmailLinksFilterFailedDetail = z.infer<
	typeof EmailLinksFilterFailedEvent.detailSchema
>;

export const ConfirmGmailForwardingCommand = defineEvent({
	name: "confirm-gmail-forwarding",
	source: "hutch.inbox",
	detailType: "ConfirmGmailForwarding",
	detailSchema: z.object({
		userId: UserIdSchema,
		forwardingAddress: z.string(),
		verifyUrl: z.string(),
	}),
});
export type ConfirmGmailForwardingDetail = z.infer<
	typeof ConfirmGmailForwardingCommand.detailSchema
>;

export const GmailForwardingConfirmedEvent = defineEvent({
	name: "gmail-forwarding-confirmed",
	source: "hutch.inbox",
	detailType: "GmailForwardingConfirmed",
	detailSchema: z.object({
		userId: UserIdSchema,
		forwardingAddress: z.string(),
	}),
});
export type GmailForwardingConfirmedDetail = z.infer<
	typeof GmailForwardingConfirmedEvent.detailSchema
>;

export const GmailForwardingConfirmFailedEvent = defineEvent({
	name: "gmail-forwarding-confirm-failed",
	source: "hutch.inbox",
	detailType: "GmailForwardingConfirmFailed",
	detailSchema: z.object({
		userId: UserIdSchema,
		forwardingAddress: z.string(),
		reason: z.enum(["token-rejected", "not-confirmed", "invalid-url"]),
	}),
});
export type GmailForwardingConfirmFailedDetail = z.infer<
	typeof GmailForwardingConfirmFailedEvent.detailSchema
>;

export const RewriteGmailFilterCommand = defineEvent({
	name: "rewrite-gmail-filter",
	source: "hutch.app",
	detailType: "RewriteGmailFilter",
	detailSchema: z.object({
		userId: UserIdSchema,
		reason: z.enum(["forwarding-confirmed", "sender-added", "sender-removed", "retry-requested", "reconnected", "readlist-deleted"]),
	}),
});
export type RewriteGmailFilterDetail = z.infer<typeof RewriteGmailFilterCommand.detailSchema>;

export const GmailFilterRewrittenEvent = defineEvent({
	name: "gmail-filter-rewritten",
	source: "hutch.app",
	detailType: "GmailFilterRewritten",
	detailSchema: z.object({
		userId: UserIdSchema,
		filterId: z.string().optional(),
		senderCount: z.number(),
	}),
});
export type GmailFilterRewrittenDetail = z.infer<typeof GmailFilterRewrittenEvent.detailSchema>;

export const GmailFilterRewriteFailedEvent = defineEvent({
	name: "gmail-filter-rewrite-failed",
	source: "hutch.app",
	detailType: "GmailFilterRewriteFailed",
	detailSchema: z.object({
		userId: UserIdSchema,
		reason: z.enum([
			"not-connected",
			"not-confirmed",
			"reauth-required",
			"query-too-long",
			"rejected",
		]),
	}),
});
export type GmailFilterRewriteFailedDetail = z.infer<
	typeof GmailFilterRewriteFailedEvent.detailSchema
>;

export const DisconnectGmailCommand = defineEvent({
	name: "disconnect-gmail",
	source: "hutch.app",
	detailType: "DisconnectGmail",
	detailSchema: z.object({ userId: UserIdSchema }),
});
export type DisconnectGmailDetail = z.infer<typeof DisconnectGmailCommand.detailSchema>;

export const GmailDisconnectedEvent = defineEvent({
	name: "gmail-disconnected",
	source: "hutch.app",
	detailType: "GmailDisconnected",
	detailSchema: z.object({
		userId: UserIdSchema,
		filterRemoved: z.boolean(),
		grantRevoked: z.boolean(),
	}),
});
export type GmailDisconnectedDetail = z.infer<typeof GmailDisconnectedEvent.detailSchema>;

export const GmailDisconnectSkippedEvent = defineEvent({
	name: "gmail-disconnect-skipped",
	source: "hutch.app",
	detailType: "GmailDisconnectSkipped",
	detailSchema: z.object({
		userId: UserIdSchema,
		reason: z.enum(["not-connected", "not-requested"]),
	}),
});
export type GmailDisconnectSkippedDetail = z.infer<typeof GmailDisconnectSkippedEvent.detailSchema>;

export const StartGmailSenderDiscoveryCommand = defineEvent({
	name: "start-gmail-sender-discovery",
	source: "hutch.app",
	detailType: "StartGmailSenderDiscovery",
	detailSchema: z.object({ userId: UserIdSchema }),
});

export const DiscoverGmailSendersPageCommand = defineEvent({
	name: "discover-gmail-senders-page",
	source: "hutch.app",
	detailType: "DiscoverGmailSendersPage",
	detailSchema: z.object({ userId: UserIdSchema, generation: z.string(), page: z.number().int().nonnegative() }),
});

export const GmailSenderDiscoveryProgressedEvent = defineEvent({
	name: "gmail-sender-discovery-progressed",
	source: "hutch.app",
	detailType: "GmailSenderDiscoveryProgressed",
	detailSchema: z.object({
		userId: UserIdSchema,
		nextPage: z.object({ generation: z.string(), page: z.number().int().nonnegative() }).optional(),
	}),
});

export const SubmitNewsletterSenderCommand = defineEvent({
	name: "submit-newsletter-sender",
	source: "hutch.app",
	detailType: "SubmitNewsletterSender",
	detailSchema: z.object({ senderEmail: z.string() }),
});
export type SubmitNewsletterSenderDetail = z.infer<typeof SubmitNewsletterSenderCommand.detailSchema>;

export const NewsletterSenderSubmittedEvent = defineEvent({
	name: "newsletter-sender-submitted",
	source: "hutch.app",
	detailType: "NewsletterSenderSubmitted",
	detailSchema: z.object({
		senderEmail: z.string(),
		outcome: z.enum(["created-pending", "created-approved", "already-present"]),
	}),
});
export type NewsletterSenderSubmittedDetail = z.infer<typeof NewsletterSenderSubmittedEvent.detailSchema>;

export const StartGmailHistoryImportCommand = defineEvent({
	name: "start-gmail-history-import",
	source: "hutch.app",
	detailType: "StartGmailHistoryImport",
	detailSchema: z.object({ userId: UserIdSchema, jobId: z.string(), generation: z.string() }),
});
export type StartGmailHistoryImportDetail = z.infer<typeof StartGmailHistoryImportCommand.detailSchema>;

export const ProcessGmailHistoryImportPageCommand = defineEvent({
	name: "process-gmail-history-import-page",
	source: "hutch.app",
	detailType: "ProcessGmailHistoryImportPage",
	detailSchema: z.object({
		userId: UserIdSchema,
		jobId: z.string(),
		generation: z.string(),
		page: z.number().int().nonnegative(),
	}),
});
export type ProcessGmailHistoryImportPageDetail = z.infer<typeof ProcessGmailHistoryImportPageCommand.detailSchema>;

export const GmailHistoryImportPageProcessedEvent = defineEvent({
	name: "gmail-history-import-page-processed",
	source: "hutch.app",
	detailType: "GmailHistoryImportPageProcessed",
	detailSchema: z.object({
		userId: UserIdSchema,
		jobId: z.string(),
		nextPage: z.object({ generation: z.string(), page: z.number().int().nonnegative() }).optional(),
	}),
});
export type GmailHistoryImportPageProcessedDetail = z.infer<typeof GmailHistoryImportPageProcessedEvent.detailSchema>;

export const GmailHistoryImportMessageFetchedEvent = defineEvent({
	name: "gmail-history-import-message-fetched",
	source: "hutch.app",
	detailType: "GmailHistoryImportMessageFetched",
	detailSchema: z.object({
		userId: UserIdSchema,
		jobId: z.string(),
		generation: z.string(),
		gmailMessageId: z.string(),
		accountEmail: z.string(),
		senderEmail: z.string(),
		destinationAddresses: z.tuple([z.string()], z.string()),
		deliveryMode: z.enum(["links", "issue", "both"]),
		rawEmailS3Key: z.string(),
		internalDate: z.iso.datetime(),
	}),
});
export type GmailHistoryImportMessageFetchedDetail = z.infer<typeof GmailHistoryImportMessageFetchedEvent.detailSchema>;

export const GmailHistoryImportMessageIngestedEvent = defineEvent({
	name: "gmail-history-import-message-ingested",
	source: "hutch.inbox",
	detailType: "GmailHistoryImportMessageIngested",
	detailSchema: z.object({
		userId: UserIdSchema,
		jobId: z.string(),
		generation: z.string(),
		gmailMessageId: z.string(),
		outcome: z.enum([
			"imported",
			"already-imported",
			"skipped-no-message-id",
			"skipped-sender-mismatch",
			"failed",
			"cancelled",
		]),
		receivedAtMessageId: z.string().optional(),
	}),
});
export type GmailHistoryImportMessageIngestedDetail = z.infer<typeof GmailHistoryImportMessageIngestedEvent.detailSchema>;

export const GmailHistoryImportCompletedEvent = defineEvent({
	name: "gmail-history-import-completed",
	source: "hutch.app",
	detailType: "GmailHistoryImportCompleted",
	detailSchema: z.object({
		userId: UserIdSchema,
		jobId: z.string(),
		counts: z.object({
			listed: z.number().int().nonnegative(),
			imported: z.number().int().nonnegative(),
			alreadyImported: z.number().int().nonnegative(),
			skippedNoMessageId: z.number().int().nonnegative(),
			skippedSenderMismatch: z.number().int().nonnegative(),
			failed: z.number().int().nonnegative(),
			cancelled: z.number().int().nonnegative(),
		}),
	}),
});
export type GmailHistoryImportCompletedDetail = z.infer<typeof GmailHistoryImportCompletedEvent.detailSchema>;

export const GmailHistoryImportFailedEvent = defineEvent({
	name: "gmail-history-import-failed",
	source: "hutch.app",
	detailType: "GmailHistoryImportFailed",
	detailSchema: z.object({
		userId: UserIdSchema,
		jobId: z.string(),
		reason: z.enum(["gmail-rejected", "permission-revoked", "dead-lettered"]),
	}),
});
export type GmailHistoryImportFailedDetail = z.infer<typeof GmailHistoryImportFailedEvent.detailSchema>;

const GmailMessageOriginDetail = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("history"), accountEmail: z.string(), gmailMessageId: z.string(), jobId: z.string().optional(), senderEmail: z.string() }),
	z.object({ kind: z.literal("forwarded"), accountEmail: z.string(), rfcMessageId: z.string(), senderEmail: z.string() }),
]);

export const EmailOutputsSelectedEvent = defineEvent({
	name: "email-outputs-selected",
	source: "hutch.inbox",
	detailType: "EmailOutputsSelected",
	detailSchema: z.object({
		userId: UserIdSchema,
		receivedAtMessageId: z.string(),
		outputCount: z.number().int().nonnegative(),
		supplemental: z.literal(true).optional(),
	}),
});
export type EmailOutputsSelectedDetail = z.infer<typeof EmailOutputsSelectedEvent.detailSchema>;

export const EmailOutputSavedToAllEvent = defineEvent({
	name: "email-output-saved-to-all",
	source: "hutch.save-link",
	detailType: "EmailOutputSavedToAll",
	detailSchema: z.object({
		userId: UserIdSchema,
		receivedAtMessageId: z.string(),
		outputKey: z.string(),
	}),
});
export type EmailOutputSavedToAllDetail = z.infer<typeof EmailOutputSavedToAllEvent.detailSchema>;

export const EmailIssueSaveSkippedEvent = defineEvent({
	name: "email-issue-save-skipped",
	source: "hutch.save-link",
	detailType: "EmailIssueSaveSkipped",
	detailSchema: z.object({
		userId: UserIdSchema,
		receivedAtMessageId: z.string(),
		reason: z.enum(["removed-by-reader", "body-gone", "paid-plan-required"]),
	}),
});

export const MarkGmailEmailImportedCommand = defineEvent({
	name: "mark-gmail-email-imported",
	source: "hutch.inbox",
	detailType: "MarkGmailEmailImported",
	detailSchema: z.object({
		userId: UserIdSchema,
		receivedAtMessageId: z.string(),
		origin: GmailMessageOriginDetail,
		supplemental: z.literal(true).optional(),
	}),
});
export type MarkGmailEmailImportedDetail = z.infer<typeof MarkGmailEmailImportedCommand.detailSchema>;

export const GmailEmailMarkedImportedEvent = defineEvent({
	name: "gmail-email-marked-imported",
	source: "hutch.app",
	detailType: "GmailEmailMarkedImported",
	detailSchema: z.object({
		userId: UserIdSchema,
		receivedAtMessageId: z.string(),
		originKind: z.enum(["history", "forwarded"]),
		outcome: z.enum(["marked", "already-marked"]),
	}),
});
export type GmailEmailMarkedImportedDetail = z.infer<typeof GmailEmailMarkedImportedEvent.detailSchema>;

export const GmailEmailUpdateDeferredEvent = defineEvent({
	name: "gmail-email-update-deferred",
	source: "hutch.app",
	detailType: "GmailEmailUpdateDeferred",
	detailSchema: z.object({
		userId: UserIdSchema,
		receivedAtMessageId: z.string(),
		originKind: z.enum(["history", "forwarded"]),
		reason: z.enum(["permission-required", "account-unavailable"]),
	}),
});
export type GmailEmailUpdateDeferredDetail = z.infer<typeof GmailEmailUpdateDeferredEvent.detailSchema>;

export const GmailEmailUpdateFailedEvent = defineEvent({
	name: "gmail-email-update-failed",
	source: "hutch.app",
	detailType: "GmailEmailUpdateFailed",
	detailSchema: z.object({
		userId: UserIdSchema,
		receivedAtMessageId: z.string(),
		originKind: z.enum(["history", "forwarded"]),
		reason: z.enum(["original-not-found", "ambiguous-original", "gmail-rejected", "dead-lettered"]),
	}),
});
export type GmailEmailUpdateFailedDetail = z.infer<typeof GmailEmailUpdateFailedEvent.detailSchema>;

export const GmailModifyPermissionGrantedEvent = defineEvent({
	name: "gmail-modify-permission-granted",
	source: "hutch.app",
	detailType: "GmailModifyPermissionGranted",
	detailSchema: z.object({ userId: UserIdSchema, accountEmail: z.string() }),
});
export type GmailModifyPermissionGrantedDetail = z.infer<typeof GmailModifyPermissionGrantedEvent.detailSchema>;

export type { EventDefinition, CommandDefinition };

export const EvaluateOAuthRefreshCommand = defineEvent({
	name: "evaluate-oauth-refresh",
	source: "hutch.oauth-refresh",
	detailType: "EvaluateOAuthRefreshCommand",
	detailSchema: z.object({ scheduledAt: z.iso.datetime() }),
});

export const OAuthRefreshEvaluatedEvent = defineEvent({
	name: "oauth-refresh-evaluated",
	source: "hutch.oauth-refresh",
	detailType: "OAuthRefreshEvaluatedEvent",
	detailSchema: z.object({
		minute: z.number(),
		counts: z.object({
			raw: z.number(),
			test: z.number(),
			challenged: z.number(),
			expected: z.number(),
			recovered: z.number(),
			unexpected: z.number(),
			unknown: z.number(),
			pending: z.number(),
		}),
	}),
});

export const CheckGmailNewslettersCommand = defineEvent({
	name: "check-gmail-newsletters", source: "hutch.app", detailType: "CheckGmailNewsletters",
	detailSchema: z.object({ accountsPageToken: z.string().optional() }),
});
export const GmailNewsletterAccountsCheckedEvent = defineEvent({
	name: "gmail-newsletter-accounts-checked", source: "hutch.app", detailType: "GmailNewsletterAccountsChecked",
	detailSchema: z.object({ userIds: z.array(UserIdSchema), nextAccountsPageToken: z.string().optional() }),
});
export const MonitorGmailNewslettersCommand = defineEvent({
	name: "monitor-gmail-newsletters", source: "hutch.app", detailType: "MonitorGmailNewsletters",
	detailSchema: z.object({ userId: UserIdSchema, continuation: z.object({ generation: z.string(), page: z.number().int().nonnegative() }).optional() }),
});
export const GmailNewsletterMonitoringProgressedEvent = defineEvent({
	name: "gmail-newsletter-monitoring-progressed", source: "hutch.app", detailType: "GmailNewsletterMonitoringProgressed",
	detailSchema: z.object({ userId: UserIdSchema, nextPage: z.object({ generation: z.string(), page: z.number().int().nonnegative() }).optional(), notices: z.array(z.string()) }),
});
export const SendGmailNewsletterNoticeCommand = defineEvent({
	name: "send-gmail-newsletter-notice", source: "hutch.app", detailType: "SendGmailNewsletterNotice",
	detailSchema: z.object({ userId: UserIdSchema }),
});
export const GmailNewsletterNoticeProcessedEvent = defineEvent({
	name: "gmail-newsletter-notice-processed", source: "hutch.app", detailType: "GmailNewsletterNoticeProcessed",
	detailSchema: z.object({ userId: UserIdSchema, senderEmail: z.string(), outcome: z.enum(["sent", "suppressed"]) }),
});

const TranscriptChargeDaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const MediaUploadCommittedEvent = defineEvent({
	name: "media-upload-committed", source: "hutch.media", detailType: "MediaUploadCommitted",
	detailSchema: z.object({
		uploadId: UploadIdSchema,
		kind: MediaKindNameSchema,
		url: PrivateItemUrlSchema,
		userId: UserIdSchema.min(1),
		saveAttemptId: SaveAttemptIdSchema,
		etag: z.string().min(1),
		attempt: z.number().int().positive(),
		chargedSeconds: z.number().int().positive().optional(),
		chargedDay: TranscriptChargeDaySchema.optional(),
	}),
});
export type MediaUploadCommittedDetail = z.infer<typeof MediaUploadCommittedEvent.detailSchema>;

export const ChargedMediaUploadCommittedDetailSchema = MediaUploadCommittedEvent.detailSchema.extend({
	chargedSeconds: z.number().int().positive(),
	chargedDay: TranscriptChargeDaySchema,
});
export type ChargedMediaUploadCommittedDetail = z.infer<typeof ChargedMediaUploadCommittedDetailSchema>;

export const MediaProcessingFailedEvent = defineEvent({
	name: "media-processing-failed", source: "hutch.media", detailType: "MediaProcessingFailed",
	detailSchema: z.object({
		uploadId: UploadIdSchema,
		kind: MediaKindNameSchema,
		url: PrivateItemUrlSchema,
		saveAttemptId: SaveAttemptIdSchema,
		attempt: z.number().int().positive(),
		reason: MediaFailureReasonSchema,
		notice: z.string().min(1),
	}),
});
export type MediaProcessingFailedDetail = z.infer<typeof MediaProcessingFailedEvent.detailSchema>;

export const MediaUploadStagedEvent = defineEvent({
	name: "media-upload-staged", source: "hutch.media", detailType: "MediaUploadStaged",
	detailSchema: z.object({
		uploadId: UploadIdSchema,
		kind: MediaKindNameSchema,
		mediaType: z.string().min(1),
		fileName: z.string().min(1),
		size: z.number().int().positive(),
		etag: z.string().min(1),
		stagedAt: z.string(),
	}),
});
export type MediaUploadStagedDetail = z.infer<typeof MediaUploadStagedEvent.detailSchema>;

export const MediaInspectedEvent = defineEvent({
	name: "media-inspected", source: "hutch.media", detailType: "MediaInspected",
	detailSchema: z.object({
		uploadId: UploadIdSchema,
		kind: MediaKindNameSchema,
		facts: MediaInspectionFactsSchema,
	}),
});
export type MediaInspectedDetail = z.infer<typeof MediaInspectedEvent.detailSchema>;

export const MediaRejectedEvent = defineEvent({
	name: "media-rejected", source: "hutch.media", detailType: "MediaRejected",
	detailSchema: z.object({
		uploadId: UploadIdSchema,
		kind: MediaKindNameSchema,
		reason: MediaFailureReasonSchema,
		notice: z.string().min(1),
	}),
});
export type MediaRejectedDetail = z.infer<typeof MediaRejectedEvent.detailSchema>;

export const TranscribeJobStateChangedEvent = defineEvent({
	name: "transcribe-job-state-changed", source: "aws.transcribe", detailType: "Transcribe Job State Change",
	detailSchema: z.object({
		TranscriptionJobName: z.string(),
		TranscriptionJobStatus: z.enum(["COMPLETED", "FAILED"]),
	}),
});
export type TranscribeJobStateChangedDetail = z.infer<typeof TranscribeJobStateChangedEvent.detailSchema>;

export const HighlightsReanchoredEvent = defineEvent({
	name: "highlights-reanchored",
	source: "hutch.app",
	detailType: "HighlightsReanchored",
	detailSchema: z.object({
		url: z.string(),
		anchored: z.number().int().nonnegative(),
		moved: z.number().int().nonnegative(),
		orphaned: z.number().int().nonnegative(),
	}),
});
export type HighlightsReanchoredDetail = z.infer<typeof HighlightsReanchoredEvent.detailSchema>;

export const MatchSmartReadlistsCommand = defineEvent({
	name: "match-smart-readlists-command",
	source: "hutch.app",
	detailType: "MatchSmartReadlistsCommand",
	detailSchema: z.object({
		userId: UserIdSchema,
		storedKey: z.string().min(1),
		savedAt: z.iso.datetime(),
	}),
});
export type MatchSmartReadlistsDetail = z.infer<typeof MatchSmartReadlistsCommand.detailSchema>;

export const SmartReadlistsMatchedEvent = defineEvent({
	name: "smart-readlists-matched",
	source: "hutch.save-link",
	detailType: "SmartReadlistsMatched",
	detailSchema: z.object({
		userId: UserIdSchema,
		storedKey: z.string().min(1),
		outcome: z.enum(["matched", "paid-plan-required", "not-in-all", "nothing-to-match", "not-an-article"]),
		readlists: z.array(
			z.object({
				readlist: z.string(),
				revision: z.number().int().nonnegative(),
				verdict: z.enum(["keep", "drop", "unsure"]),
				filing: z.enum(["filed", "newer-row-won", "readlist-gone", "removed-after-request", "not-in-all", "smart-rule-changed"]).optional(),
			}),
		),
	}),
});
export type SmartReadlistsMatchedDetail = z.infer<typeof SmartReadlistsMatchedEvent.detailSchema>;
