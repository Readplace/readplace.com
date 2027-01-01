import { readFileSync } from "node:fs";
import * as pulumi from "@pulumi/pulumi";
import * as aws from "@pulumi/aws";
import assert from "node:assert";
import { z } from "zod";
import { buildMediaRobotsTxt } from "@packages/domain/crawler-policy";
import {
	curlImpersonateLayerArnFromPlatformStack,
	EventBus,
	Lambda,
	DynamoDBAccess,
	DLQEventHandler,
	SharedDlq,
	Sqs,
	SqsBackedLambda,
	S3ReadWrite,
	S3ContentMediaCDN,
	type LambdaPolicy,
	createSmartReadlistMatcherLambda,
	createUnreadSavesCheckLambda,
} from "@packages/infra-components/infra";
import {
	SaveLinkCommand,
	SaveEmailIssueCommand,
	SubmitLinkCommand,
	ResolveArticleOnViewCommand,
	FileArticleIntoReadlistCommand,
	SaveAnonymousLinkCommand,
	BookmarkHtmlCaptureBoundEvent,
	BookmarkPdfCaptureBoundEvent,
	SaveLinkRawHtmlCommand,
	SaveLinkRawPdfCommand,
	SimpleCrawlUnsupportedEvent,
	ComprehensiveCrawlCommand,
	RenderCrawlCommand,
	EmailLinkPreviewAttemptClaimedEvent,
	EmailLinkPreviewDeferredToComprehensiveEvent,
	EmailLinkPreviewDeferredToRenderEvent,
	LinkSavedEvent,
	AnonymousLinkSavedEvent,
	CanonicalContentChangedEvent,
	QueueEntryCreatedEvent,
	ComputeRelatedPastReadsCommand,
	ComputeRelatedPassesCommand,
	EmailLinksTriagedEvent,
	CheckUnreadSavesCommand,
	MatchSmartReadlistsCommand,
	UnreadSavesCheckProgressedEvent,
	StaleCheckRequestedEvent,
	SummaryGeneratedEvent,
	SummaryGenerationFailedEvent,
	RefreshArticleContentCommand,
	UpdateFetchTimestampCommand,
	TierContentExtractedEvent,
	RecrawlLinkInitiatedEvent,
	RecrawlContentExtractedEvent,
	RefreshContentExtractedEvent,
	RemoveMyContentCommand,
	ReselectAfterRemovalEvent,
	SAVE_LINK_DLQ_SOURCES,
	SAVE_LINK_LAMBDA_NAMES,
	CRAWL_SETTLED_METRIC,
} from "@packages/infra-components";
import { requireEnv } from "@packages/require-env";
import { GENERATE_SUMMARY_TIMEOUTS } from "../runtime/domain/generate-summary/timeouts";
import { RENDER_CRAWL_TIMEOUTS } from "../runtime/domain/render-crawl/timeouts";
import { COMPREHENSIVE_CRAWL_TIMEOUTS } from "../runtime/domain/comprehensive-crawl/timeouts";
import { OWN_CAPTURE_FAILED_METRIC } from "../runtime/domain/select-content/comparison-log";
import { FILE_ARTICLE_MAX_RECEIVES } from "../runtime/domain/file-article-into-readlist/max-receive-count";
import { GENERATE_SUMMARY_MAX_RECEIVE_COUNT } from "../runtime/domain/generate-summary/max-receive-count";
import { CRAWL_COMMAND_MAX_RECEIVE_COUNT } from "../runtime/domain/save-link/max-receive-count";
import { SELECT_CONTENT_MAX_RECEIVE_COUNT } from "../runtime/domain/select-content/max-receive-count";
import { SUBMIT_LINK_MAX_RECEIVE_COUNT } from "../runtime/domain/submit-link/max-receive-count";
import { COMPUTE_RELATED_ARTICLES_MAX_RECEIVE_COUNT } from "../runtime/domain/related-articles/max-receive-count";
import { RELATED_ARTICLES_TIMEOUTS } from "../runtime/domain/related-articles/timeouts";
import { FILTER_EMAIL_LINKS_MAX_RECEIVE_COUNT } from "../runtime/domain/filter-email-links/max-receive-count";
import { FILTER_EMAIL_LINKS_TIMEOUTS } from "../runtime/domain/filter-email-links/timeouts";
import {
	CHECK_UNREAD_SAVES_MAX_RECEIVE_COUNT,
	CHECK_UNREAD_SAVES_TIMEOUTS,
} from "../runtime/domain/check-unread-saves/timeouts";
import {
	MATCH_SMART_READLISTS_MAX_RECEIVE_COUNT,
	MATCH_SMART_READLISTS_TIMEOUTS,
} from "../runtime/domain/match-smart-readlists/timeouts";
import { SELECT_CONTENT_TIMEOUTS } from "../runtime/domain/select-content/timeouts";
import { OCR_LLM_CLEANUP_TIMEOUTS } from "../runtime/domain/pdf-page-llm-cleanup/timeouts";
import { OCR_DOCUMENT_DIFF_REVIEW_TIMEOUTS } from "../runtime/domain/pdf-document-diff-review/timeouts";
import { OCR_HTML_CONVERT_TIMEOUTS } from "../runtime/domain/pdf-page-html-convert/timeouts";
import { SAVE_LINK_FAILURES_DLQ_ENV } from "../runtime/save-link-failures-dlq.env";
import { SAVE_LINK_COMMAND_ENV } from "../runtime/save-link-command.env";
import { SUBMIT_LINK_ENV } from "../runtime/submit-link.env";
import { SAVE_EMAIL_ISSUE_COMMAND_ENV } from "../runtime/save-email-issue-command.env";
import { SAVE_LINK_RAW_HTML_COMMAND_ENV } from "../runtime/save-link-raw-html-command.env";
import { SAVE_ANONYMOUS_LINK_COMMAND_ENV } from "../runtime/save-anonymous-link-command.env";
import { SIMPLE_CRAWL_UNSUPPORTED_POLICY_ENV } from "../runtime/simple-crawl-unsupported-policy.env";
import { PDF_PAGE_LLM_CLEANUP_ENV } from "../runtime/pdf-page-llm-cleanup.env";
import { PDF_PAGE_HTML_CONVERT_ENV } from "../runtime/pdf-page-html-convert.env";
import { PDF_DOCUMENT_DIFF_REVIEW_ENV } from "../runtime/pdf-document-diff-review.env";
import { COMPREHENSIVE_CRAWL_COMMAND_ENV } from "../runtime/comprehensive-crawl-command.env";
import { SAVE_LINK_RAW_PDF_COMMAND_ENV } from "../runtime/save-link-raw-pdf-command.env";
import { STALE_CHECK_ENV } from "../runtime/stale-check.env";
import { SELECT_MOST_COMPLETE_CONTENT_ENV } from "../runtime/select-most-complete-content.env";
import { PDF_PAGE_OCR_ENV } from "../runtime/pdf-page-ocr.env";
import { RENDER_CRAWL_COMMAND_ENV } from "../runtime/render-crawl-command.env";
import { REMOVE_MY_CONTENT_COMMAND_ENV } from "../runtime/remove-my-content-command.env";
import { RESELECT_AFTER_REMOVAL_ENV } from "../runtime/reselect-after-removal.env";
import { GENERATE_SUMMARY_ENV } from "../runtime/generate-summary.env";
import { LINK_SAVED_ENV } from "../runtime/link-saved.env";
import { ANONYMOUS_LINK_SAVED_ENV } from "../runtime/anonymous-link-saved.env";
import { CANONICAL_CONTENT_CHANGED_ENV } from "../runtime/canonical-content-changed.env";
import { COMPUTE_RELATED_ARTICLES_ENV } from "../runtime/compute-related-articles.env";
import { FILTER_EMAIL_LINKS_ENV } from "../runtime/filter-email-links.env";
import { CHECK_UNREAD_SAVES_ENV } from "../runtime/check-unread-saves.env";
import { MATCH_SMART_READLISTS_ENV } from "../runtime/match-smart-readlists.env";
import { FILE_ARTICLE_INTO_READLIST_ENV } from "../runtime/file-article-into-readlist.env";
import { RECRAWL_LINK_INITIATED_ENV } from "../runtime/recrawl-link-initiated.env";
import { RECRAWL_CONTENT_EXTRACTED_ENV } from "../runtime/recrawl-content-extracted.env";
import { SUMMARY_GENERATED_ENV } from "../runtime/summary-generated.env";
import { SUMMARY_GENERATION_FAILED_ENV } from "../runtime/summary-generation-failed.env";
import { REFRESH_ARTICLE_CONTENT_ENV } from "../runtime/refresh-article-content.env";
import { REFRESH_CONTENT_EXTRACTED_ENV } from "../runtime/refresh-content-extracted.env";
import { UPDATE_FETCH_TIMESTAMP_ENV } from "../runtime/update-fetch-timestamp.env";
import { SELECT_ARTICLE_CONTENT_ENV } from "../runtime/select-article-content.env";

/* Pulumi requires unique resource names per stack. Two Lambdas that attach
 * the same shared queue's send-policy would collide on the policy's name,
 * so each callsite namespaces it with a per-Lambda prefix. */
function renamePolicies(
	policies: readonly LambdaPolicy[],
	prefix: string,
): LambdaPolicy[] {
	return policies.map((p) => ({ ...p, name: `${prefix}-${p.name}` }));
}

const SAVE_LINK_FAILURES_DLQ = "save-link-failures";
const SAVE_LINK_FAILURES_DLQ_CONSUMER = `${SAVE_LINK_FAILURES_DLQ}-dlq`;

const config = new pulumi.Config();
const alertEmail = config.require("alertEmail");
const articlesTableName = config.require("articlesTableName");
const articlesTableArn = config.require("articlesTableArn");
// Per-user queue rows, owned by the hutch stack. The removal Lambda reads the
// url-index GSI to count other savers before deciding to purge a URL.
const userArticlesTableName = config.require("userArticlesTableName");
const userArticlesTableArn = config.require("userArticlesTableArn");
// Owned by the hutch stack (same convention as the articles table): counters
// for per-IP throttles and the global paid-crawl budget share one TTL'd table.
const rateLimitsTableName = config.require("rateLimitsTableName");
const rateLimitsTableArn = config.require("rateLimitsTableArn");
const onboardingTableName = config.require("onboardingTableName");
const onboardingTableArn = config.require("onboardingTableArn");
const usersTableName = config.require("usersTableName");
const usersTableArn = config.require("usersTableArn");
const subscriptionProvidersTableName = config.require("subscriptionProvidersTableName");
const subscriptionProvidersTableArn = config.require("subscriptionProvidersTableArn");
const inboxEmailLinksTableName = config.require("inboxEmailLinksTableName");
const inboxEmailLinksTableArn = config.require("inboxEmailLinksTableArn");
// "<budget>/<windowSeconds>" ceiling on comprehensive-crawl runs (OCR + LLM
// cleanup spend); enforced by the runtime's DynamoDB circuit-breaker.
const paidCrawlBudget = config.require("paidCrawlBudget");
const renderCrawlBudget = config.require("renderCrawlBudget");
const renderRequestDiagnostics = config.require("renderRequestDiagnostics");
const coverageRuleModes = config.require("coverageRuleModes");
const readlistFitEngine = config.require("readlistFitEngine");
const contentBucketName = config.require("contentBucketName");
const pendingHtmlBucketName = config.require("pendingHtmlBucketName");
const pendingPdfBucketName = config.require("pendingPdfBucketName");
const contentMediaCdnDomain = config.get("contentMediaCdnDomain");

/**
 * Image URIs for the OCR container Lambdas, written by the image-build step
 * before `pulumi up` runs. The file is gitignored and recreated on every
 * deploy. If it's missing, the build step was skipped — re-run
 * `pnpm build-image` (or check CI ordering).
 */
const ocrImageTags = z
	.object({
		"comprehensive-crawl-command": z.string(),
		"pdf-page-ocr": z.string(),
		"save-link-raw-pdf-command": z.string(),
		"render-crawl-command": z.string(),
	})
	.parse(JSON.parse(readFileSync(".lib/ocr-image-tags.json", "utf-8")));

// The curl_chrome131 bash wrapper + statically-linked curl-impersonate binary
// (Chrome TLS fingerprint, bypassing Akamai/Cloudflare JA3/JA4 blocks) is
// published once by the platform stack — inbox and hutch need the same binary,
// so one owner beats three copies. Read its ARN via the platform StackReference.
const curlImpersonateLayerArn = curlImpersonateLayerArnFromPlatformStack(config);
// The proxy URL carries embedded credentials, so it is a secret like
// deepseekApiKey below — pulumi.secret keeps it encrypted in state.
const crawlEgressProxyEnvironment = {
	CRAWL_EGRESS_PROXY_URL: pulumi.secret(requireEnv("CRAWL_EGRESS_PROXY_URL")),
} satisfies Record<string, pulumi.Input<string>>;

// --- Content S3 Bucket ---

const contentBucket = new S3ReadWrite("content-bucket", {
	bucketName: contentBucketName,
});

// Staging prefix the orchestrator writes the source PDF to before fanning out
// per-page Lambda invocations. Best-effort cleanup runs after fan-out; the
// 1-day lifecycle expiration is the backstop if cleanup itself fails or the
// orchestrator crashes mid-job. Scoped to a prefix so it cannot affect other
// content-bucket keys.
const PDF_STAGING_PREFIX = "pdf-rasterise-staging/";
const PARSED_PDF_PREFIX = "pdf-extract/account/";
new aws.s3.BucketLifecycleConfigurationV2("content-bucket-pdf-staging-lifecycle", {
	bucket: contentBucket.bucket,
	rules: [{
		id: "expire-pdf-staging",
		status: "Enabled",
		filter: { prefix: PDF_STAGING_PREFIX },
		expiration: { days: 1 },
		abortIncompleteMultipartUpload: { daysAfterInitiation: 1 },
	}, {
		id: "expire-parsed-pdf",
		status: "Enabled",
		filter: { prefix: PARSED_PDF_PREFIX },
		expiration: { days: 365 },
	}],
});

// --- Pending-HTML S3 Bucket ---
// Holds extension-captured raw HTML between the web Lambda's PutObject and the
// save-link-raw-html worker's GetObject (pending-html/ prefix), plus
// freshly-fetched HTML staged by stale-check/hutch before publishing
// RefreshArticleContentCommand (refresh-html/ prefix). Separate from
// content-bucket so the aggressive 1-day expiration applies only to staging
// objects, never canonical content.

// Browser extensions upload large captures straight to these buckets via a
// presigned PUT (bypassing the API Gateway 6 MB payload limit), so the buckets
// must allow the cross-origin PUT. The presigned signature is the authorisation
// — see S3ReadWrite.corsRules for why `["*"]` origins are safe.
const UPLOAD_CORS_RULES = [
	{
		allowedMethods: ["PUT"],
		allowedOrigins: ["*"],
		allowedHeaders: ["*"],
		maxAgeSeconds: 3600,
	},
];

const pendingHtmlBucket = new S3ReadWrite("pending-html-bucket", {
	bucketName: pendingHtmlBucketName,
	expirationRules: [
		{
			id: "stage-html-expiry",
			expirationDays: 1,
			prefixes: ["pending-html/", "refresh-html/"],
		},
	],
	corsRules: UPLOAD_CORS_RULES,
});

// --- Pending-PDF S3 Bucket ---
// Holds browser-uploaded raw PDF bytes (tier-0 client upload) between the web
// Lambda's PutObject and the save-link-raw-pdf-command worker's GetObject
// (pending-pdf/ prefix). Same 1-day expiration as pending-html so staged
// uploads never linger.
const pendingPdfBucket = new S3ReadWrite("pending-pdf-bucket", {
	bucketName: pendingPdfBucketName,
	expirationRules: [
		{
			id: "stage-pdf-expiry",
			expirationDays: 1,
			prefixes: ["pending-pdf/"],
		},
	],
	corsRules: UPLOAD_CORS_RULES,
});

// --- Content Images CDN ---

const contentMedia = contentMediaCdnDomain
	? (() => {
		const parts = contentMediaCdnDomain.split(".");
		assert(parts.length >= 2, `contentMediaCdnDomain ${contentMediaCdnDomain} must have a parent zone`);
		const parent = parts.slice(1).join(".");
		const zoneId = aws.route53.getZone({ name: parent }).then((z) => z.zoneId);
		return {
			customDomain: { domain: contentMediaCdnDomain, zoneId },
			corsAllowedOrigins: [`https://${parent}`],
		};
	})()
	: { customDomain: undefined, corsAllowedOrigins: ["*"] };

const contentMediaCdn = new S3ContentMediaCDN("content-media", {
	contentBucket,
	customDomain: contentMedia.customDomain,
	corsAllowedOrigins: contentMedia.corsAllowedOrigins,
});

new aws.s3.BucketObject("content-media-robots-txt", {
	bucket: contentBucket.bucket,
	key: "robots.txt",
	content: buildMediaRobotsTxt(),
	contentType: "text/plain",
});

const deepseekApiKey = pulumi.secret(requireEnv("DEEPSEEK_API_KEY"));

const eventBus: EventBus = EventBus.fromPlatformStack(config);

// --- Queues ---

const failuresDlq = new SharedDlq(SAVE_LINK_FAILURES_DLQ, {
	alertEmailDLQEntry: alertEmail,
});

const generateSummaryQueue = new Sqs(SAVE_LINK_DLQ_SOURCES.generateSummary, {
	visibilityTimeoutSeconds: GENERATE_SUMMARY_TIMEOUTS.legacySqsVisibilitySeconds,
	dlqMaxReceiveCount: GENERATE_SUMMARY_MAX_RECEIVE_COUNT,
});

const generateSummaryFifoQueue = new Sqs(`${SAVE_LINK_DLQ_SOURCES.generateSummary}-fifo`, {
	visibilityTimeoutSeconds: GENERATE_SUMMARY_TIMEOUTS.sqsVisibilitySeconds,
	dlqMaxReceiveCount: GENERATE_SUMMARY_MAX_RECEIVE_COUNT,
	fifo: true,
});

const selectArticleContentQueue = new Sqs(SAVE_LINK_LAMBDA_NAMES.selectArticleContent, {
	visibilityTimeoutSeconds: SELECT_CONTENT_TIMEOUTS.processingSqsVisibilitySeconds,
	dlqMaxReceiveCount: SELECT_CONTENT_MAX_RECEIVE_COUNT,
	fifo: true,
});

const SELECTION_FIFO_PROCESSING_ENABLED = false;

const linkSavedQueue = new Sqs("link-saved", {
	visibilityTimeoutSeconds: 60,
});

// Simple-only crawl Lambda: HTML + oembed only, PDFs dispatched to the
// dedicated comprehensive-crawl-command Lambda. The timeout has to clear the
// crawler's own worst case plus the readability parse. SQS visibility stays above the
// Lambda timeout so a message cannot reappear while an invocation still holds
// it.
//
// dlqMaxReceiveCount=1: no SQS retries for the tier-1 server crawl. Its
// dominant failure is a deterministic origin edge-block (e.g. Cloudflare 403
// on the Lambda egress IP), which reproduces identically on every retry from
// the same IP — so retrying only delays the terminal state by
// visibility×maxReceiveCount (~24 min) while the reader sits on a "fetching"
// placeholder. Fail on the first attempt so the row resolves fast and the
// browser-captured tier-0 source (which is not subject to the origin IP block)
// can become canonical instead. Trade-off: a genuinely transient tier-1 blip
// (503/timeout) does not self-heal at the SQS layer; the user re-saving (or
// /admin/recrawl) is the retry.
const saveLinkCommandQueue = new Sqs(SAVE_LINK_DLQ_SOURCES.saveLinkCommand, {
	visibilityTimeoutSeconds: 480,
	dlqMaxReceiveCount: CRAWL_COMMAND_MAX_RECEIVE_COUNT,
	sharedDlq: failuresDlq,
});

// maxReceiveCount=1: SQS retries are removed for the anonymous save path.
// A failed save does not reprime when the user re-visits /view, and
// /admin/recrawl is the manual retry.
// Other queues that aren't user-retriable (select-most-complete-content,
// generate-summary) keep maxReceiveCount=3 so transient
// Deepseek/DDB blips still self-heal at the SQS layer.
//
// Now simple-only — PDFs go through the comprehensive Lambda — so the
// timeout/visibility shrink to match save-link-command above.
const saveAnonymousLinkCommandQueue = new Sqs(
	SAVE_LINK_DLQ_SOURCES.saveAnonymousLinkCommand,
	{
		visibilityTimeoutSeconds: 480,
		dlqMaxReceiveCount: CRAWL_COMMAND_MAX_RECEIVE_COUNT,
		sharedDlq: failuresDlq,
	},
);

const saveLinkRawHtmlCommandQueue = new Sqs(
	SAVE_LINK_DLQ_SOURCES.saveLinkRawHtmlCommand,
	{
		visibilityTimeoutSeconds: 480,
		sharedDlq: failuresDlq,
	},
);

// OCR path: 1800s visibility = 2x the
// 900s Lambda timeout; dlqMaxReceiveCount=1 because a retry re-OCRs every page
// from scratch, so an automatic redrive is expensive and rarely succeeds.
const saveLinkRawPdfCommandQueue = new Sqs(
	SAVE_LINK_DLQ_SOURCES.saveLinkRawPdfCommand,
	{
		visibilityTimeoutSeconds: 1800,
		dlqMaxReceiveCount: 1,
		sharedDlq: failuresDlq,
	},
);

const anonymousLinkSavedQueue = new Sqs("anonymous-link-saved", {
	visibilityTimeoutSeconds: 60,
});

const summaryGeneratedQueue = new Sqs("summary-generated", {
	visibilityTimeoutSeconds: 60,
});

const summaryGenerationFailedQueue = new Sqs("summary-generation-failed", {
	visibilityTimeoutSeconds: 60,
});

// Simple-only — PDF recrawls dispatch to the comprehensive Lambda.
//
// dlqMaxReceiveCount=1: same tier-1 fail-fast rationale as save-link-command —
// a recrawl's tier-1 crawl hits the same deterministic origin block, so retries
// only delay giving up. Fail once so the row stops sitting in "fetching" for
// ~24 min and a tier-0 (extension) save can be picked up instead of the doomed
// server crawl.
const recrawlLinkInitiatedQueue = new Sqs(SAVE_LINK_DLQ_SOURCES.recrawlLinkInitiated, {
	visibilityTimeoutSeconds: 480,
	dlqMaxReceiveCount: CRAWL_COMMAND_MAX_RECEIVE_COUNT,
	sharedDlq: failuresDlq,
});

// Simple-only — PDF refreshes dispatch the comprehensive-crawl-command
// so the comprehensive Lambda emits RefreshContentExtractedEvent.
const staleCheckRequestedQueue = new Sqs("stale-check-requested", {
	visibilityTimeoutSeconds: 480,
});

const recrawlContentExtractedQueue = new Sqs(
	SAVE_LINK_DLQ_SOURCES.recrawlContentExtracted,
	{
		visibilityTimeoutSeconds: SELECT_CONTENT_TIMEOUTS.sqsVisibilitySeconds,
		dlqMaxReceiveCount: SELECT_CONTENT_MAX_RECEIVE_COUNT,
	},
);

const removeMyContentCommandQueue = new Sqs("remove-my-content-command", {
	visibilityTimeoutSeconds: 60,
});

const reselectAfterRemovalQueue = new Sqs(SAVE_LINK_DLQ_SOURCES.reselectAfterRemoval, {
	visibilityTimeoutSeconds: SELECT_CONTENT_TIMEOUTS.sqsVisibilitySeconds,
	dlqMaxReceiveCount: SELECT_CONTENT_MAX_RECEIVE_COUNT,
});

const failuresDlqBookmarks = new DynamoDBAccess(`${SAVE_LINK_FAILURES_DLQ_CONSUMER}-bookmarks`, {
	tables: [{ arn: userArticlesTableArn, includeIndexes: false }],
	actions: ["dynamodb:GetItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem", "dynamodb:Query"],
});

const failuresDlqInboxEmailLinksDynamodb = new DynamoDBAccess(`${SAVE_LINK_FAILURES_DLQ_CONSUMER}-inbox-email-links-dynamodb`, {
	tables: [{ arn: inboxEmailLinksTableArn, includeIndexes: false }],
	actions: ["dynamodb:GetItem", "dynamodb:UpdateItem"],
});

new DLQEventHandler(SAVE_LINK_FAILURES_DLQ_CONSUMER, {
	assetDir: "./src",
	deadLetterQueue: failuresDlq,
	tableArn: articlesTableArn,
	eventBus,
	batchSize: 1,
	additionalDynamoActions: ["dynamodb:GetItem"],
	environmentNames: SAVE_LINK_FAILURES_DLQ_ENV,
	environment: {
		DYNAMODB_USER_ARTICLES_TABLE: userArticlesTableName,
		DYNAMODB_ARTICLES_TABLE: articlesTableName,
		EVENT_BUS_NAME: eventBus.eventBusName,
		GENERATE_SUMMARY_QUEUE_URL: generateSummaryFifoQueue.queueUrl,
		DYNAMODB_INBOX_EMAIL_LINKS_TABLE: inboxEmailLinksTableName,
	},
	additionalPolicies: [
		...failuresDlqInboxEmailLinksDynamodb.policies,
		...failuresDlqBookmarks.policies,
		...renamePolicies(generateSummaryQueue.policies, SAVE_LINK_FAILURES_DLQ_CONSUMER),
		...renamePolicies(generateSummaryFifoQueue.policies, SAVE_LINK_FAILURES_DLQ_CONSUMER),
	],
});

// --- SaveLinkCommand handler ---

const saveLinkCommandDynamodb = new DynamoDBAccess("save-link-command-dynamodb", {
	tables: [{ arn: articlesTableArn, includeIndexes: false }],
	actions: ["dynamodb:GetItem", "dynamodb:UpdateItem"],
});

const saveLinkCommandLambda = new Lambda(SAVE_LINK_LAMBDA_NAMES.saveLinkCommand, {
	entryPoint: "./src/runtime/save-link-command.main.ts",
	outputDir: ".lib/save-link-command",
	assetDir: "./src",
	// 3008 MB is the account's per-function ceiling — it is not a Service Quota,
	// so raising it needs an AWS support case. Measured peak RSS through
	// linkedom + Readability is ~80× the HTML source, which is what bounds the
	// 28 MB body cap (MAX_HTML_BYTES) rather than the other way round.
	memorySize: 3008,
	timeout: 360,
	layers: [curlImpersonateLayerArn],
	environmentNames: SAVE_LINK_COMMAND_ENV,
	environment: {
		COVERAGE_RULE_MODES: coverageRuleModes,
		DYNAMODB_ARTICLES_TABLE: articlesTableName,
		CONTENT_BUCKET_NAME: contentBucketName,
		EVENT_BUS_NAME: eventBus.eventBusName,
		IMAGES_CDN_BASE_URL: contentMediaCdn.baseUrl,
		GENERATE_SUMMARY_QUEUE_URL: generateSummaryFifoQueue.queueUrl,
	},
	policies: [
		...saveLinkCommandDynamodb.policies,
		// readTierSnapshot HEAD-checks tier-0 source when logging the crawl outcome.
		...contentBucket.readPolicies("save-link-command-content-read"),
		...contentBucket.writePolicies("save-link-command-s3"),
		...renamePolicies(generateSummaryQueue.policies, "save-link-command"),
		...renamePolicies(generateSummaryFifoQueue.policies, "save-link-command"),
	],
});

eventBus.grantPublish(saveLinkCommandLambda);

const saveLinkCommandLambdaWithSQS = new SqsBackedLambda("save-link-command", {
	lambda: saveLinkCommandLambda,
	queue: saveLinkCommandQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribe(SaveLinkCommand, saveLinkCommandLambdaWithSQS);

// --- SubmitLinkCommand handler ---
// Its DLQ handler mutates no article row — the row
// either does not exist or belongs to another saver's in-flight crawl — it only
// publishes LinkQueueFailedEvent so a reader's saved-link read model is not left
// claiming a queue row that never landed. That fact means "the command gave up",
// not "nothing was queued" (the accept phase writes the queue row before several
// calls that can still throw), so its consumer lets an accepted save outrank it.
// The DLQ alarm stays wired alongside it.
const submitLinkQueue = new Sqs(SAVE_LINK_DLQ_SOURCES.submitLink, {
	visibilityTimeoutSeconds: 480,
	dlqMaxReceiveCount: SUBMIT_LINK_MAX_RECEIVE_COUNT,
	sharedDlq: failuresDlq,
});

const submitLinkArticlesDynamodb = new DynamoDBAccess("submit-link-articles-dynamodb", {
	// routeId-index Query: updateArticleStatus resolves the row for the
	// read-to-unread resurface by reader hash id.
	tables: [{ arn: articlesTableArn, includeIndexes: true }],
	actions: [
		"dynamodb:GetItem",
		"dynamodb:PutItem",
		"dynamodb:UpdateItem",
		"dynamodb:Query",
	],
});

const submitLinkUserArticlesDynamodb = new DynamoDBAccess(
	"submit-link-user-articles-dynamodb",
	{
		tables: [{ arn: userArticlesTableArn, includeIndexes: false }],
		actions: [
			"dynamodb:GetItem",
			"dynamodb:PutItem",
			"dynamodb:DeleteItem",
			"dynamodb:UpdateItem",
			"dynamodb:Query",
			"dynamodb:BatchGetItem",
			"dynamodb:ConditionCheckItem",
		],
	},
);

const submitLinkUsersRead = new DynamoDBAccess("submit-link-users-read", {
	tables: [{ arn: usersTableArn, includeIndexes: true }],
	actions: ["dynamodb:Query", "dynamodb:GetItem"],
});

const submitLinkOnboardingDynamodb = new DynamoDBAccess("submit-link-onboarding-dynamodb", {
	tables: [{ arn: onboardingTableArn, includeIndexes: false }],
	actions: ["dynamodb:UpdateItem"],
});

const submitLinkInboxEmailLinksDynamodb = new DynamoDBAccess("submit-link-inbox-email-links-dynamodb", {
	tables: [{ arn: inboxEmailLinksTableArn, includeIndexes: false }],
	actions: ["dynamodb:GetItem", "dynamodb:UpdateItem"],
});

const submitLinkSubscriptionProvidersRead = new DynamoDBAccess("submit-link-subscription-providers-read", {
	tables: [{ arn: subscriptionProvidersTableArn, includeIndexes: false }],
	actions: ["dynamodb:GetItem"],
});

const submitLinkLambda = new Lambda(SAVE_LINK_LAMBDA_NAMES.submitLink, {
	entryPoint: "./src/runtime/submit-link.main.ts",
	outputDir: ".lib/submit-link",
	assetDir: "./src",
	memorySize: 3008,
	timeout: 360,
	layers: [curlImpersonateLayerArn],
	environmentNames: SUBMIT_LINK_ENV,
	environment: {
		COVERAGE_RULE_MODES: coverageRuleModes,
		DYNAMODB_ARTICLES_TABLE: articlesTableName,
		DYNAMODB_USER_ARTICLES_TABLE: userArticlesTableName,
		DYNAMODB_ONBOARDING_TABLE: onboardingTableName,
		DYNAMODB_USERS_TABLE: usersTableName,
		CONTENT_BUCKET_NAME: contentBucketName,
		EVENT_BUS_NAME: eventBus.eventBusName,
		IMAGES_CDN_BASE_URL: contentMediaCdn.baseUrl,
		GENERATE_SUMMARY_QUEUE_URL: generateSummaryFifoQueue.queueUrl,
		DYNAMODB_INBOX_EMAIL_LINKS_TABLE: inboxEmailLinksTableName,
		DYNAMODB_SUBSCRIPTION_PROVIDERS_TABLE: subscriptionProvidersTableName,
		...crawlEgressProxyEnvironment,
	},
	policies: [
		...submitLinkArticlesDynamodb.policies,
		...submitLinkUserArticlesDynamodb.policies,
		...submitLinkOnboardingDynamodb.policies,
		...submitLinkUsersRead.policies,
		...submitLinkInboxEmailLinksDynamodb.policies,
		...submitLinkSubscriptionProvidersRead.policies,
		...contentBucket.readPolicies("submit-link-content-read"),
		...contentBucket.writePolicies("submit-link-s3"),
		...renamePolicies(generateSummaryQueue.policies, "submit-link"),
		...renamePolicies(generateSummaryFifoQueue.policies, "submit-link"),
	],
});

eventBus.grantPublish(submitLinkLambda);

const submitLinkLambdaWithSQS = new SqsBackedLambda("submit-link", {
	lambda: submitLinkLambda,
	queue: submitLinkQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribeAll([SubmitLinkCommand, ResolveArticleOnViewCommand, EmailLinkPreviewAttemptClaimedEvent], submitLinkLambdaWithSQS, { name: SubmitLinkCommand.name });

const saveEmailIssueQueue = new Sqs("save-email-issue-command", {
	visibilityTimeoutSeconds: 120,
});

const saveEmailIssueArticlesDynamodb = new DynamoDBAccess("save-email-issue-articles-dynamodb", {
	tables: [{ arn: articlesTableArn, includeIndexes: true }],
	actions: [
		"dynamodb:GetItem",
		"dynamodb:PutItem",
		"dynamodb:UpdateItem",
		"dynamodb:Query",
	],
});

const saveEmailIssueUserArticlesDynamodb = new DynamoDBAccess("save-email-issue-user-articles-dynamodb", {
	tables: [{ arn: userArticlesTableArn, includeIndexes: false }],
	actions: [
		"dynamodb:GetItem",
		"dynamodb:UpdateItem",
		"dynamodb:Query",
		"dynamodb:BatchGetItem",
		"dynamodb:ConditionCheckItem",
	],
});

const saveEmailIssueSubscriptionProvidersRead = new DynamoDBAccess("save-email-issue-subscription-providers-dynamodb", {
	tables: [{ arn: subscriptionProvidersTableArn, includeIndexes: false }],
	actions: ["dynamodb:GetItem"],
});

const saveEmailIssueOnboardingDynamodb = new DynamoDBAccess("save-email-issue-onboarding-dynamodb", {
	tables: [{ arn: onboardingTableArn, includeIndexes: false }],
	actions: ["dynamodb:UpdateItem"],
});

const saveEmailIssueLambda = new Lambda("save-email-issue-command", {
	entryPoint: "./src/runtime/save-email-issue-command.main.ts",
	outputDir: ".lib/save-email-issue-command",
	assetDir: "./src",
	memorySize: 512,
	timeout: 60,
	environmentNames: SAVE_EMAIL_ISSUE_COMMAND_ENV,
	environment: {
		DYNAMODB_ARTICLES_TABLE: articlesTableName,
		DYNAMODB_USER_ARTICLES_TABLE: userArticlesTableName,
		DYNAMODB_ONBOARDING_TABLE: onboardingTableName,
		CONTENT_BUCKET_NAME: contentBucketName,
		EVENT_BUS_NAME: eventBus.eventBusName,
		DYNAMODB_SUBSCRIPTION_PROVIDERS_TABLE: subscriptionProvidersTableName,
	},
	policies: [
		...saveEmailIssueArticlesDynamodb.policies,
		...saveEmailIssueUserArticlesDynamodb.policies,
		...saveEmailIssueSubscriptionProvidersRead.policies,
		...saveEmailIssueOnboardingDynamodb.policies,
		...contentBucket.readPolicies("save-email-issue-content-read"),
		...contentBucket.writePolicies("save-email-issue-s3"),
	],
});

eventBus.grantPublish(saveEmailIssueLambda);

const saveEmailIssueLambdaWithSQS = new SqsBackedLambda("save-email-issue-command", {
	lambda: saveEmailIssueLambda,
	queue: saveEmailIssueQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribe(SaveEmailIssueCommand, saveEmailIssueLambdaWithSQS);

// --- SaveLinkRawHtmlCommand handler ---

const saveLinkRawHtmlCommandDynamodb = new DynamoDBAccess("save-link-raw-html-command-dynamodb", {
	tables: [{ arn: articlesTableArn, includeIndexes: false }],
	actions: ["dynamodb:GetItem", "dynamodb:UpdateItem"],
});

const saveLinkRawHtmlCommandLambda = new Lambda(SAVE_LINK_LAMBDA_NAMES.saveLinkRawHtmlCommand, {
	entryPoint: "./src/runtime/save-link-raw-html-command.main.ts",
	outputDir: ".lib/save-link-raw-html-command",
	assetDir: "./src",
	// 3008 MB — the account's per-function memory ceiling.
	memorySize: 3008,
	timeout: 360,
	layers: [curlImpersonateLayerArn],
	environmentNames: SAVE_LINK_RAW_HTML_COMMAND_ENV,
	environment: {
		COVERAGE_RULE_MODES: coverageRuleModes,
		DYNAMODB_ARTICLES_TABLE: articlesTableName,
		CONTENT_BUCKET_NAME: contentBucketName,
		PENDING_HTML_BUCKET_NAME: pendingHtmlBucketName,
		EVENT_BUS_NAME: eventBus.eventBusName,
		IMAGES_CDN_BASE_URL: contentMediaCdn.baseUrl,
		GENERATE_SUMMARY_QUEUE_URL: generateSummaryFifoQueue.queueUrl,
	},
	policies: [
		...saveLinkRawHtmlCommandDynamodb.policies,
		...pendingHtmlBucket.readPolicies("save-link-raw-html-command-pending-html"),
		// Worker writes the tier source and its sidecar; a separate content-selection
		// stage owns canonical reads/writes and the Deepseek selector contest.
		// Read access exists to HEAD-check the tier source when logging the crawl outcome.
		...contentBucket.readPolicies("save-link-raw-html-command-content-read"),
		...contentBucket.writePolicies("save-link-raw-html-command-s3"),
		...renamePolicies(generateSummaryQueue.policies, "save-link-raw-html-command"),
		...renamePolicies(generateSummaryFifoQueue.policies, "save-link-raw-html-command"),
	],
});

eventBus.grantPublish(saveLinkRawHtmlCommandLambda);

const saveLinkRawHtmlCommandLambdaWithSQS = new SqsBackedLambda("save-link-raw-html-command", {
	lambda: saveLinkRawHtmlCommandLambda,
	queue: saveLinkRawHtmlCommandQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribeAll([SaveLinkRawHtmlCommand, BookmarkHtmlCaptureBoundEvent], saveLinkRawHtmlCommandLambdaWithSQS, { name: SaveLinkRawHtmlCommand.name });

// --- SaveAnonymousLinkCommand handler ---

const saveAnonymousLinkCommandDynamodb = new DynamoDBAccess("save-anonymous-link-command-dynamodb", {
	tables: [{ arn: articlesTableArn, includeIndexes: false }],
	actions: ["dynamodb:GetItem", "dynamodb:UpdateItem"],
});

const saveAnonymousLinkCommandLambda = new Lambda(SAVE_LINK_LAMBDA_NAMES.saveAnonymousLinkCommand, {
	entryPoint: "./src/runtime/save-anonymous-link-command.main.ts",
	outputDir: ".lib/save-anonymous-link-command",
	assetDir: "./src",
	// 3008 MB — the account's per-function memory ceiling.
	memorySize: 3008,
	timeout: 360,
	layers: [curlImpersonateLayerArn],
	environmentNames: SAVE_ANONYMOUS_LINK_COMMAND_ENV,
	environment: {
		COVERAGE_RULE_MODES: coverageRuleModes,
		DYNAMODB_ARTICLES_TABLE: articlesTableName,
		CONTENT_BUCKET_NAME: contentBucketName,
		EVENT_BUS_NAME: eventBus.eventBusName,
		IMAGES_CDN_BASE_URL: contentMediaCdn.baseUrl,
		GENERATE_SUMMARY_QUEUE_URL: generateSummaryFifoQueue.queueUrl,
	},
	policies: [
		...saveAnonymousLinkCommandDynamodb.policies,
		// readTierSnapshot HEAD-checks tier-0 source when logging the crawl outcome.
		...contentBucket.readPolicies("save-anonymous-link-command-content-read"),
		...contentBucket.writePolicies("save-anonymous-link-command-s3"),
		...renamePolicies(generateSummaryQueue.policies, "save-anonymous-link-command"),
		...renamePolicies(generateSummaryFifoQueue.policies, "save-anonymous-link-command"),
	],
});

eventBus.grantPublish(saveAnonymousLinkCommandLambda);

const saveAnonymousLinkCommandLambdaWithSQS = new SqsBackedLambda("save-anonymous-link-command", {
	lambda: saveAnonymousLinkCommandLambda,
	queue: saveAnonymousLinkCommandQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribe(SaveAnonymousLinkCommand, saveAnonymousLinkCommandLambdaWithSQS);

// --- SimpleCrawlUnsupported policy ---
// Event-to-command reactor: subscribes to `SimpleCrawlUnsupportedEvent`
// (emitted by the save-link Lambdas when the simple crawl bails on non-HTML)
// and dispatches `ComprehensiveCrawlCommand` to the dedicated PDF-handling
// Lambda. This intermediate event decouples the Command → Command dispatch
// that would otherwise violate the Command → System → Event(s) pattern.
// 60s visibility = 2× the 30s Lambda timeout.
const simpleCrawlUnsupportedPolicyQueue = new Sqs(
	SAVE_LINK_DLQ_SOURCES.simpleCrawlUnsupportedPolicy,
	{
		visibilityTimeoutSeconds: 60,
		sharedDlq: failuresDlq,
	},
);

const simpleCrawlUnsupportedPolicyLambda = new Lambda("simple-crawl-unsupported-policy", {
	entryPoint: "./src/runtime/simple-crawl-unsupported-policy.main.ts",
	outputDir: ".lib/simple-crawl-unsupported-policy",
	assetDir: "./src",
	memorySize: 128,
	timeout: 30,
	environmentNames: SIMPLE_CRAWL_UNSUPPORTED_POLICY_ENV,
	environment: {
		EVENT_BUS_NAME: eventBus.eventBusName,
	},
	policies: [],
});

eventBus.grantPublish(simpleCrawlUnsupportedPolicyLambda);

const simpleCrawlUnsupportedPolicyLambdaWithSQS = new SqsBackedLambda("simple-crawl-unsupported-policy", {
	lambda: simpleCrawlUnsupportedPolicyLambda,
	queue: simpleCrawlUnsupportedPolicyQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribe(SimpleCrawlUnsupportedEvent, simpleCrawlUnsupportedPolicyLambdaWithSQS);

// --- PDF page OCR Lambda (sync-invoked) ---
// Per-page OCR worker fanned out from comprehensive-crawl-command. The
// orchestrator stages the source PDF to S3, then sync-invokes this Lambda
// for each page; each invocation downloads the staged PDF, rasterises its
// assigned page via pdftoppm `-f N -l N`, runs Tesseract locally against
// the PNG with every installed `script/<Name>` bundle joined into the
// `-l` flag (Latin / Arabic / HanS / Hangul / Devanagari / …), and
// returns the HTML fragment. Wall-time collapses to ~max(per_page) +
// dispatch overhead instead of summing the sequential rasterisation cost.
//
// No SqsBackedLambda wrapper / no DLQ on this Lambda: it is a
// synchronous request/response Lambda (the documented exception in
// .claude/skills/infrastructure-design/SKILL.md). The orchestrator is the
// queue analogue — per-page failures propagate to the orchestrator's catch,
// which fails the SQS record so the dead-letter queue captures the whole-job
// failure with the existing alarm + DLQ row-mutator semantics.
const pdfPageOcrStagingRead: LambdaPolicy = {
	name: "pdf-page-ocr-staging-read",
	policy: contentBucket.arn.apply((arn) => JSON.stringify({
		Version: "2012-10-17",
		Statement: [{
			Effect: "Allow",
			Action: ["s3:GetObject"],
			Resource: `${arn}/${PDF_STAGING_PREFIX}*`,
		}],
	})),
};

const pdfPageOcrLambda = new Lambda("pdf-page-ocr", {
	// 1769 MB lands one vCPU per Lambda for CPU-bound pdftoppm + Tesseract.
	// 900 s timeout is AWS Lambda's hard ceiling — overprovisioned versus
	// observed per-page wall clocks (Tesseract finishes the heaviest CIA
	// reading-room pages in ~35 s), but Lambda is billed on actual
	// execution time so the headroom is free and absorbs any future
	// regression on dense-text pages.
	memorySize: 1769,
	// Each page invocation downloads the full staged PDF and writes it to /tmp
	// before pdftoppm rasterises its one page, so /tmp must hold the largest
	// supported PDF (plus the rendered PNG) — 2 GiB, up from the 512 MiB default.
	ephemeralStorageSize: 2048,
	timeout: 900,
	containerImage: { imageUri: ocrImageTags["pdf-page-ocr"] },
	environmentNames: PDF_PAGE_OCR_ENV,
	environment: {
		CONTENT_BUCKET_NAME: contentBucketName,
	},
	// Narrowly-scoped S3 read so the page Lambda can only fetch from the
	// staging prefix — never tier sources, snapshots, or images.
	policies: [pdfPageOcrStagingRead],
});

// --- PDF page LLM cleanup Lambda (sync-invoked) ---
// Stage 1 of the LLM-assisted OCR cleanup pipeline. Sync-invoked from the
// comprehensive-crawl orchestrator per page after Tesseract returns. Pure
// network call (DeepSeek chat-completion); no rasterisation, no Tesseract
// binary, no S3 access. Sized small accordingly.
//
// No DLQ / no SqsBackedLambda wrapper for the same reason as
// pdf-page-ocr: sync request/response Lambda, exception documented in
// .claude/skills/infrastructure-design/SKILL.md. Cleanup failures fall back
// to the original Tesseract text inside the orchestrator, so a Lambda-level
// failure here never strands the article — Tesseract output ships unchanged.
const pdfPageLlmCleanupLambda = new Lambda("pdf-page-llm-cleanup", {
	memorySize: 512,
	timeout: OCR_LLM_CLEANUP_TIMEOUTS.lambdaSeconds,
	entryPoint: "./src/runtime/pdf-page-llm-cleanup.main.ts",
	outputDir: ".lib/pdf-page-llm-cleanup",
	assetDir: "./src",
	environmentNames: PDF_PAGE_LLM_CLEANUP_ENV,
	environment: {
		DEEPSEEK_API_KEY: deepseekApiKey,
	},
	policies: [],
});

// --- PDF page semantic-HTML convert Lambda (sync-invoked) ---
// Stage 3 of the LLM-assisted OCR cleanup pipeline. Sync-invoked per page
// from the comprehensive-crawl orchestrator after Stage 2's diff review
// completes. Pure network call (DeepSeek chat-completion); no
// rasterisation, no Tesseract binary, no S3 access. Re-introduces the
// semantic-HTML emission the pipeline lost when it migrated from
// DeepInfra vision OCR to local Tesseract — so Readability renders the
// reader view with headings, lists, code blocks, blockquotes, and tables
// instead of a wall of paragraphs.
//
// No DLQ / no SqsBackedLambda wrapper for the same reason as
// pdf-page-ocr / pdf-page-llm-cleanup: sync request/response Lambda,
// the documented exception in .claude/skills/infrastructure-design/SKILL.md.
// HTML-convert failures fall back to a `<p class="ocr-tesseract">` wrap
// inside the Stage 3 handler (and again inside the orchestrator if the
// invoke itself fails), so a Lambda-level failure never strands the
// article — the reader still gets the Stage 2 text.
const pdfPageHtmlConvertLambda = new Lambda("pdf-page-html-convert", {
	memorySize: 512,
	timeout: OCR_HTML_CONVERT_TIMEOUTS.lambdaSeconds,
	entryPoint: "./src/runtime/pdf-page-html-convert.main.ts",
	outputDir: ".lib/pdf-page-html-convert",
	assetDir: "./src",
	environmentNames: PDF_PAGE_HTML_CONVERT_ENV,
	environment: {
		DEEPSEEK_API_KEY: deepseekApiKey,
	},
	policies: [],
});

// --- PDF document diff-review Lambda (sync-invoked) ---
// Stage 2 of the LLM-assisted OCR cleanup pipeline. Single invocation per
// document with every successful page's original + cleaned text; the Lambda
// computes word-level diffs, sends them plus the full cleaned text to
// DeepSeek with JSON mode, applies the model's APPROVE/REJECT/MODIFY/NEW
// decisions per-page, and returns one final text per page. Same DLQ
// exception as pdf-page-ocr (sync request/response).
//
// Larger memory than Stage 1 because the handler holds the whole document
// in memory across diff construction, the LLM call, and decision
// application. Longer timeout for the same reason — a 75-page document
// hits multiple chunked DeepSeek calls.
const pdfDocumentDiffReviewLambda = new Lambda("pdf-document-diff-review", {
	memorySize: 1024,
	timeout: OCR_DOCUMENT_DIFF_REVIEW_TIMEOUTS.lambdaSeconds,
	entryPoint: "./src/runtime/pdf-document-diff-review.main.ts",
	outputDir: ".lib/pdf-document-diff-review",
	assetDir: "./src",
	environmentNames: PDF_DOCUMENT_DIFF_REVIEW_ENV,
	environment: {
		DEEPSEEK_API_KEY: deepseekApiKey,
	},
	policies: [],
});

// --- ComprehensiveCrawlCommand handler ---
// PDF / heavy crawl path runs in its own Lambda so it cannot starve the
// HTML-only save-link workers. The `simple-crawl-unsupported-policy` Lambda
// dispatches `ComprehensiveCrawlCommand` in reaction to
// `SimpleCrawlUnsupportedEvent`; this Lambda re-fetches the URL, runs the
// pdfinfo metadata extraction, stages the PDF to S3, fans out per-page OCR
// invocations against `pdf-page-ocr`, joins the resulting HTML, parses it,
// writes the tier-1 source, and emits the appropriate downstream event
// itself (TierContentExtractedEvent for normal saves,
// RecrawlContentExtractedEvent when the recrawl flag is set on the command).
//
// 1800s visibility = 2× the 900s Lambda timeout per AWS guidance.
// dlqMaxReceiveCount=1: SQS retries are disabled for the comprehensive path —
// a failed OCR run re-OCRs every page from scratch on retry (no resume), so
// the cost of an automatic redrive is high and the success rate of a literal
// re-run without changed inputs is low. The DLQ → SNS alarm is the operator
// signal; /admin/recrawl is the manual retry.
const comprehensiveCrawlCommandQueue = new Sqs(
	SAVE_LINK_DLQ_SOURCES.comprehensiveCrawlCommand,
	{
		visibilityTimeoutSeconds: COMPREHENSIVE_CRAWL_TIMEOUTS.sqsVisibilitySeconds,
		dlqMaxReceiveCount: CRAWL_COMMAND_MAX_RECEIVE_COUNT,
		sharedDlq: failuresDlq,
	},
);

const comprehensiveCrawlCommandDynamodb = new DynamoDBAccess("comprehensive-crawl-command-dynamodb", {
	tables: [
		{ arn: articlesTableArn, includeIndexes: false },
		// Paid-crawl budget counter (conditional UpdateItem per crawl).
		{ arn: rateLimitsTableArn, includeIndexes: false },
	],
	actions: ["dynamodb:GetItem", "dynamodb:UpdateItem"],
});

const comprehensiveCrawlCommandOcrPageQuotaDynamodb = new DynamoDBAccess("comprehensive-crawl-command-ocr-page-quota-dynamodb", {
	tables: [{ arn: rateLimitsTableArn, includeIndexes: false }],
	actions: ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem"],
});

const comprehensiveCrawlCommandSubscriptionProvidersRead = new DynamoDBAccess("comprehensive-crawl-command-subscription-providers-read", {
	tables: [{ arn: subscriptionProvidersTableArn, includeIndexes: false }],
	actions: ["dynamodb:GetItem"],
});

const comprehensiveCrawlCommandInboxEmailLinksDynamodb = new DynamoDBAccess("comprehensive-crawl-command-inbox-email-links-dynamodb", {
	tables: [{ arn: inboxEmailLinksTableArn, includeIndexes: false }],
	actions: ["dynamodb:GetItem", "dynamodb:UpdateItem"],
});

const comprehensiveCrawlCommandUserArticlesDynamodb = new DynamoDBAccess("comprehensive-crawl-command-user-articles-dynamodb", {
	tables: [{ arn: userArticlesTableArn, includeIndexes: false }],
	actions: ["dynamodb:UpdateItem"],
});

const comprehensiveCrawlCommandInvokePageOcr: LambdaPolicy = {
	name: "comprehensive-crawl-command-invoke-page-ocr",
	policy: pdfPageOcrLambda.arn.apply((arn) => JSON.stringify({
		Version: "2012-10-17",
		Statement: [{ Effect: "Allow", Action: ["lambda:InvokeFunction"], Resource: arn }],
	})),
};

const comprehensiveCrawlCommandInvokePageLlmCleanup: LambdaPolicy = {
	name: "comprehensive-crawl-command-invoke-page-llm-cleanup",
	policy: pdfPageLlmCleanupLambda.arn.apply((arn) => JSON.stringify({
		Version: "2012-10-17",
		Statement: [{ Effect: "Allow", Action: ["lambda:InvokeFunction"], Resource: arn }],
	})),
};

const comprehensiveCrawlCommandInvokeDocumentDiffReview: LambdaPolicy = {
	name: "comprehensive-crawl-command-invoke-document-diff-review",
	policy: pdfDocumentDiffReviewLambda.arn.apply((arn) => JSON.stringify({
		Version: "2012-10-17",
		Statement: [{ Effect: "Allow", Action: ["lambda:InvokeFunction"], Resource: arn }],
	})),
};

const comprehensiveCrawlCommandInvokePageHtmlConvert: LambdaPolicy = {
	name: "comprehensive-crawl-command-invoke-page-html-convert",
	policy: pdfPageHtmlConvertLambda.arn.apply((arn) => JSON.stringify({
		Version: "2012-10-17",
		Statement: [{ Effect: "Allow", Action: ["lambda:InvokeFunction"], Resource: arn }],
	})),
};

const comprehensiveCrawlCommandStagingDelete: LambdaPolicy = {
	name: "comprehensive-crawl-command-staging-delete",
	policy: contentBucket.arn.apply((arn) => JSON.stringify({
		Version: "2012-10-17",
		Statement: [{
			Effect: "Allow",
			Action: ["s3:DeleteObject"],
			Resource: `${arn}/${PDF_STAGING_PREFIX}*`,
		}],
	})),
};

const comprehensiveCrawlCommandLambda = new Lambda(SAVE_LINK_LAMBDA_NAMES.comprehensiveCrawlCommand, {
	// The orchestrator buffers the whole PDF (the AWS SDK stream collector alone
	// peaks ~3× the file transiently) and writes it to /tmp for pdfinfo + S3
	// staging, so a 500 MB upload needs headroom well above the post-fan-out
	// workload: 3008 MB matches the select-content ceiling, /tmp at 2 GiB.
	memorySize: 3008,
	ephemeralStorageSize: 2048,
	timeout: 900,
	containerImage: { imageUri: ocrImageTags["comprehensive-crawl-command"] },
	environmentNames: COMPREHENSIVE_CRAWL_COMMAND_ENV,
	environment: {
		COVERAGE_RULE_MODES: coverageRuleModes,
		...crawlEgressProxyEnvironment,
		DYNAMODB_ARTICLES_TABLE: articlesTableName,
		DYNAMODB_RATE_LIMITS_TABLE: rateLimitsTableName,
		PAID_CRAWL_BUDGET: paidCrawlBudget,
		CONTENT_BUCKET_NAME: contentBucketName,
		EVENT_BUS_NAME: eventBus.eventBusName,
		IMAGES_CDN_BASE_URL: contentMediaCdn.baseUrl,
		GENERATE_SUMMARY_QUEUE_URL: generateSummaryFifoQueue.queueUrl,
		PDF_PAGE_OCR_FUNCTION_NAME: pdfPageOcrLambda.functionName,
		PDF_PAGE_LLM_CLEANUP_FUNCTION_NAME: pdfPageLlmCleanupLambda.functionName,
		PDF_DOCUMENT_DIFF_REVIEW_FUNCTION_NAME: pdfDocumentDiffReviewLambda.functionName,
		PDF_PAGE_HTML_CONVERT_FUNCTION_NAME: pdfPageHtmlConvertLambda.functionName,
		DYNAMODB_USER_ARTICLES_TABLE: userArticlesTableName,
		DYNAMODB_SUBSCRIPTION_PROVIDERS_TABLE: subscriptionProvidersTableName,
		DYNAMODB_INBOX_EMAIL_LINKS_TABLE: inboxEmailLinksTableName,
	},
	policies: [
		...comprehensiveCrawlCommandDynamodb.policies,
		...comprehensiveCrawlCommandInboxEmailLinksDynamodb.policies,
		...comprehensiveCrawlCommandOcrPageQuotaDynamodb.policies,
		...comprehensiveCrawlCommandSubscriptionProvidersRead.policies,
		...comprehensiveCrawlCommandUserArticlesDynamodb.policies,
		// readTierSnapshot HEAD-checks tier-0 source when logging the crawl outcome.
		...contentBucket.readPolicies("comprehensive-crawl-command-content-read"),
		...contentBucket.writePolicies("comprehensive-crawl-command-s3"),
		comprehensiveCrawlCommandStagingDelete,
		comprehensiveCrawlCommandInvokePageOcr,
		comprehensiveCrawlCommandInvokePageLlmCleanup,
		comprehensiveCrawlCommandInvokeDocumentDiffReview,
		comprehensiveCrawlCommandInvokePageHtmlConvert,
		...renamePolicies(generateSummaryQueue.policies, "comprehensive-crawl-command"),
		...renamePolicies(generateSummaryFifoQueue.policies, "comprehensive-crawl-command"),
	],
});

eventBus.grantPublish(comprehensiveCrawlCommandLambda);

const comprehensiveCrawlCommandLambdaWithSQS = new SqsBackedLambda("comprehensive-crawl-command", {
	lambda: comprehensiveCrawlCommandLambda,
	queue: comprehensiveCrawlCommandQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribeAll([ComprehensiveCrawlCommand, EmailLinkPreviewDeferredToComprehensiveEvent], comprehensiveCrawlCommandLambdaWithSQS, { name: ComprehensiveCrawlCommand.name });

const renderCrawlCommandQueue = new Sqs(
	SAVE_LINK_DLQ_SOURCES.renderCrawlCommand,
	{
		visibilityTimeoutSeconds: RENDER_CRAWL_TIMEOUTS.sqsVisibilitySeconds,
		dlqMaxReceiveCount: CRAWL_COMMAND_MAX_RECEIVE_COUNT,
		sharedDlq: failuresDlq,
	},
);

const renderCrawlCommandDynamodb = new DynamoDBAccess("render-crawl-command-dynamodb", {
	tables: [
		{ arn: articlesTableArn, includeIndexes: false },
		{ arn: rateLimitsTableArn, includeIndexes: false },
	],
	actions: ["dynamodb:GetItem", "dynamodb:UpdateItem"],
});

const renderCrawlCommandInboxEmailLinksDynamodb = new DynamoDBAccess("render-crawl-command-inbox-email-links-dynamodb", {
	tables: [{ arn: inboxEmailLinksTableArn, includeIndexes: false }],
	actions: ["dynamodb:GetItem", "dynamodb:UpdateItem"],
});

const renderCrawlCommandLambda = new Lambda(SAVE_LINK_LAMBDA_NAMES.renderCrawlCommand, {
	memorySize: 3008,
	ephemeralStorageSize: 1024,
	timeout: RENDER_CRAWL_TIMEOUTS.lambdaSeconds,
	containerImage: { imageUri: ocrImageTags["render-crawl-command"] },
	environmentNames: RENDER_CRAWL_COMMAND_ENV,
	environment: {
		COVERAGE_RULE_MODES: coverageRuleModes,
		...crawlEgressProxyEnvironment,
		CRAWL_RESIDENTIAL_PROXY_URL: pulumi.secret(requireEnv("CRAWL_RESIDENTIAL_PROXY_URL")),
		DYNAMODB_ARTICLES_TABLE: articlesTableName,
		DYNAMODB_RATE_LIMITS_TABLE: rateLimitsTableName,
		RENDER_CRAWL_BUDGET: renderCrawlBudget,
		RENDER_REQUEST_DIAGNOSTICS: renderRequestDiagnostics,
		CONTENT_BUCKET_NAME: contentBucketName,
		EVENT_BUS_NAME: eventBus.eventBusName,
		IMAGES_CDN_BASE_URL: contentMediaCdn.baseUrl,
		GENERATE_SUMMARY_QUEUE_URL: generateSummaryFifoQueue.queueUrl,
		AWS_LAMBDA_JS_RUNTIME: "nodejs24.x",
		DYNAMODB_INBOX_EMAIL_LINKS_TABLE: inboxEmailLinksTableName,
	},
	policies: [
		...renderCrawlCommandDynamodb.policies,
		...renderCrawlCommandInboxEmailLinksDynamodb.policies,
		...contentBucket.readPolicies("render-crawl-command-content-read"),
		...contentBucket.writePolicies("render-crawl-command-s3"),
		...renamePolicies(generateSummaryQueue.policies, "render-crawl-command"),
		...renamePolicies(generateSummaryFifoQueue.policies, "render-crawl-command"),
	],
});

eventBus.grantPublish(renderCrawlCommandLambda);

const renderCrawlCommandLambdaWithSQS = new SqsBackedLambda("render-crawl-command", {
	lambda: renderCrawlCommandLambda,
	queue: renderCrawlCommandQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribeAll([RenderCrawlCommand, EmailLinkPreviewDeferredToRenderEvent], renderCrawlCommandLambdaWithSQS, { name: RenderCrawlCommand.name });

// --- SaveLinkRawPdfCommand handler ---
// Client-uploaded PDFs (tier-0) arrive already in the browser, so there is no
// HTTP crawl: this worker reads the staged PDF from pending-pdf and runs the
// same OCR orchestration as comprehensive-crawl-command (pdfinfo metadata, S3
// staging, per-page OCR fan-out, LLM cleanup, diff review, semantic-HTML
// convert), writes the tier-0 source, and emits the downstream event.

const saveLinkRawPdfCommandDynamodb = new DynamoDBAccess("save-link-raw-pdf-command-dynamodb", {
	tables: [{ arn: articlesTableArn, includeIndexes: false }],
	actions: ["dynamodb:GetItem", "dynamodb:UpdateItem"],
});

const saveLinkRawPdfCommandOcrPageQuotaDynamodb = new DynamoDBAccess("save-link-raw-pdf-command-ocr-page-quota-dynamodb", {
	tables: [{ arn: rateLimitsTableArn, includeIndexes: false }],
	actions: ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem"],
});

const saveLinkRawPdfCommandSubscriptionProvidersRead = new DynamoDBAccess("save-link-raw-pdf-command-subscription-providers-read", {
	tables: [{ arn: subscriptionProvidersTableArn, includeIndexes: false }],
	actions: ["dynamodb:GetItem"],
});

const saveLinkRawPdfCommandUserArticlesDynamodb = new DynamoDBAccess("save-link-raw-pdf-command-user-articles-dynamodb", {
	tables: [{ arn: userArticlesTableArn, includeIndexes: false }],
	actions: ["dynamodb:UpdateItem"],
});

const saveLinkRawPdfCommandInvokePageOcr: LambdaPolicy = {
	name: "save-link-raw-pdf-command-invoke-page-ocr",
	policy: pdfPageOcrLambda.arn.apply((arn) => JSON.stringify({
		Version: "2012-10-17",
		Statement: [{ Effect: "Allow", Action: ["lambda:InvokeFunction"], Resource: arn }],
	})),
};

const saveLinkRawPdfCommandInvokePageLlmCleanup: LambdaPolicy = {
	name: "save-link-raw-pdf-command-invoke-page-llm-cleanup",
	policy: pdfPageLlmCleanupLambda.arn.apply((arn) => JSON.stringify({
		Version: "2012-10-17",
		Statement: [{ Effect: "Allow", Action: ["lambda:InvokeFunction"], Resource: arn }],
	})),
};

const saveLinkRawPdfCommandInvokeDocumentDiffReview: LambdaPolicy = {
	name: "save-link-raw-pdf-command-invoke-document-diff-review",
	policy: pdfDocumentDiffReviewLambda.arn.apply((arn) => JSON.stringify({
		Version: "2012-10-17",
		Statement: [{ Effect: "Allow", Action: ["lambda:InvokeFunction"], Resource: arn }],
	})),
};

const saveLinkRawPdfCommandInvokePageHtmlConvert: LambdaPolicy = {
	name: "save-link-raw-pdf-command-invoke-page-html-convert",
	policy: pdfPageHtmlConvertLambda.arn.apply((arn) => JSON.stringify({
		Version: "2012-10-17",
		Statement: [{ Effect: "Allow", Action: ["lambda:InvokeFunction"], Resource: arn }],
	})),
};

const saveLinkRawPdfCommandStagingDelete: LambdaPolicy = {
	name: "save-link-raw-pdf-command-staging-delete",
	policy: contentBucket.arn.apply((arn) => JSON.stringify({
		Version: "2012-10-17",
		Statement: [{
			Effect: "Allow",
			Action: ["s3:DeleteObject"],
			Resource: `${arn}/${PDF_STAGING_PREFIX}*`,
		}],
	})),
};

const saveLinkRawPdfCommandLambda = new Lambda(SAVE_LINK_LAMBDA_NAMES.saveLinkRawPdfCommand, {
	// Reads the whole staged PDF into memory (SDK stream collector peaks ~3× the
	// file) and writes it to /tmp for pdfinfo + S3 staging before per-page fan-out.
	// A 500 MB client upload needs 3008 MB + a 2 GiB /tmp, matching the OCR path.
	memorySize: 3008,
	ephemeralStorageSize: 2048,
	timeout: 900,
	containerImage: { imageUri: ocrImageTags["save-link-raw-pdf-command"] },
	environmentNames: SAVE_LINK_RAW_PDF_COMMAND_ENV,
	environment: {
		DYNAMODB_ARTICLES_TABLE: articlesTableName,
		CONTENT_BUCKET_NAME: contentBucketName,
		PENDING_PDF_BUCKET_NAME: pendingPdfBucketName,
		EVENT_BUS_NAME: eventBus.eventBusName,
		IMAGES_CDN_BASE_URL: contentMediaCdn.baseUrl,
		GENERATE_SUMMARY_QUEUE_URL: generateSummaryFifoQueue.queueUrl,
		PDF_PAGE_OCR_FUNCTION_NAME: pdfPageOcrLambda.functionName,
		PDF_PAGE_LLM_CLEANUP_FUNCTION_NAME: pdfPageLlmCleanupLambda.functionName,
		PDF_DOCUMENT_DIFF_REVIEW_FUNCTION_NAME: pdfDocumentDiffReviewLambda.functionName,
		PDF_PAGE_HTML_CONVERT_FUNCTION_NAME: pdfPageHtmlConvertLambda.functionName,
		DYNAMODB_RATE_LIMITS_TABLE: rateLimitsTableName,
		DYNAMODB_USER_ARTICLES_TABLE: userArticlesTableName,
		DYNAMODB_SUBSCRIPTION_PROVIDERS_TABLE: subscriptionProvidersTableName,
	},
	policies: [
		...saveLinkRawPdfCommandDynamodb.policies,
		...saveLinkRawPdfCommandOcrPageQuotaDynamodb.policies,
		...saveLinkRawPdfCommandSubscriptionProvidersRead.policies,
		...saveLinkRawPdfCommandUserArticlesDynamodb.policies,
		...pendingPdfBucket.readPolicies("save-link-raw-pdf-command-pending-pdf"),
		...contentBucket.readPolicies("save-link-raw-pdf-command-content-read"),
		...contentBucket.writePolicies("save-link-raw-pdf-command-s3"),
		saveLinkRawPdfCommandStagingDelete,
		saveLinkRawPdfCommandInvokePageOcr,
		saveLinkRawPdfCommandInvokePageLlmCleanup,
		saveLinkRawPdfCommandInvokeDocumentDiffReview,
		saveLinkRawPdfCommandInvokePageHtmlConvert,
		...renamePolicies(generateSummaryQueue.policies, "save-link-raw-pdf-command"),
		...renamePolicies(generateSummaryFifoQueue.policies, "save-link-raw-pdf-command"),
	],
});

eventBus.grantPublish(saveLinkRawPdfCommandLambda);

const saveLinkRawPdfCommandLambdaWithSQS = new SqsBackedLambda("save-link-raw-pdf-command", {
	lambda: saveLinkRawPdfCommandLambda,
	queue: saveLinkRawPdfCommandQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribeAll([SaveLinkRawPdfCommand, BookmarkPdfCaptureBoundEvent], saveLinkRawPdfCommandLambdaWithSQS, { name: SaveLinkRawPdfCommand.name });

// --- StaleCheckRequested handler ---
// Background worker that runs the freshness/conditional-GET path. Reads
// freshness + crawl status from DDB; on a stale
// row publishes RefreshArticleContent (200) or UpdateFetchTimestamp (304); on
// a failed/missing crawl status republishes SaveAnonymousLinkCommand to redrive
// the crawl pipeline. PDFs (or any non-HTML body) emit SimpleCrawlUnsupportedEvent
// so the policy → comprehensive-crawl-command chain runs the
// OCR + tier-1 write off this Lambda's concurrency budget. No DLQ row-mutator
// is wired: a stale-check failure must not flip the article to crawlStatus='failed' —
// the row already has whatever state the upstream pipeline produced, and the
// user can still read it.

const staleCheckRequestedDynamodb = new DynamoDBAccess("stale-check-requested-dynamodb", {
	tables: [{ arn: articlesTableArn, includeIndexes: false }],
	actions: ["dynamodb:GetItem", "dynamodb:UpdateItem"],
});

const staleCheckRequestedLambda = new Lambda(SAVE_LINK_LAMBDA_NAMES.staleCheckRequested, {
	entryPoint: "./src/runtime/stale-check.main.ts",
	outputDir: ".lib/stale-check-requested",
	assetDir: "./src",
	// 3008 MB — the account's per-function memory ceiling.
	memorySize: 3008,
	timeout: 360,
	layers: [curlImpersonateLayerArn],
	environmentNames: STALE_CHECK_ENV,
	environment: {
		COVERAGE_RULE_MODES: coverageRuleModes,
		DYNAMODB_ARTICLES_TABLE: articlesTableName,
		CONTENT_BUCKET_NAME: contentBucketName,
		EVENT_BUS_NAME: eventBus.eventBusName,
		IMAGES_CDN_BASE_URL: contentMediaCdn.baseUrl,
		GENERATE_SUMMARY_QUEUE_URL: generateSummaryFifoQueue.queueUrl,
		PENDING_HTML_BUCKET_NAME: pendingHtmlBucketName,
	},
	policies: [
		...staleCheckRequestedDynamodb.policies,
		...renamePolicies(generateSummaryQueue.policies, "stale-check-requested"),
		...renamePolicies(generateSummaryFifoQueue.policies, "stale-check-requested"),
		// Stages the refreshed HTML under refresh-html/ before publishing
		// RefreshArticleContentCommand; consumer reads from the same bucket.
		...pendingHtmlBucket.writePolicies("stale-check-requested-refresh-html"),
		// finalizeArticle uploads thumbnail + body images to the content bucket
		// as part of the unified crawl-and-finalize pipeline.
		...contentBucket.writePolicies("stale-check-requested-s3"),
	],
});

eventBus.grantPublish(staleCheckRequestedLambda);

const staleCheckRequestedLambdaWithSQS = new SqsBackedLambda("stale-check-requested", {
	lambda: staleCheckRequestedLambda,
	queue: staleCheckRequestedQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribe(StaleCheckRequestedEvent, staleCheckRequestedLambdaWithSQS);

// --- SelectMostCompleteContent handler ---
// Subscribes to TierContentExtractedEvent emitted by the three save-link
// workers. Reads available per-tier sources from S3, runs the Deepseek
// selector when there is competition, short-circuits when only one tier is
// present. Emits CrawlArticleCompletedEvent (every successful selection).

const selectMostCompleteContentQueue = new Sqs(
	SAVE_LINK_DLQ_SOURCES.selectMostCompleteContent,
	{
		visibilityTimeoutSeconds: SELECT_CONTENT_TIMEOUTS.sqsVisibilitySeconds,
		dlqMaxReceiveCount: SELECT_CONTENT_MAX_RECEIVE_COUNT,
	},
);

const selectMostCompleteContentDynamodb = new DynamoDBAccess(`${SAVE_LINK_LAMBDA_NAMES.selectMostCompleteContent}-dynamodb`, {
	tables: [{ arn: articlesTableArn, includeIndexes: false }],
	actions: ["dynamodb:GetItem", "dynamodb:UpdateItem"],
});

const selectMostCompleteContentLambda = new Lambda(SAVE_LINK_LAMBDA_NAMES.selectMostCompleteContent, {
			entryPoint: "./src/runtime/select-most-complete-content.main.ts",
		outputDir: ".lib/select-most-complete-content",
		assetDir: "./src",
		// 3008 MB (this AWS account's Lambda memory ceiling — the 10240 MB
		// platform max needs a quota increase AWS rejected with a 3008 cap):
		// this finalize handler loads the full tier-source HTML from S3, so a
		// page carrying many MB of inline base64 images OOM'd at 256 MB.
	memorySize: 3008,
	timeout: SELECT_CONTENT_TIMEOUTS.lambdaSeconds,
	environmentNames: SELECT_MOST_COMPLETE_CONTENT_ENV,
	environment: {
		COVERAGE_RULE_MODES: coverageRuleModes,
		DYNAMODB_ARTICLES_TABLE: articlesTableName,
		CONTENT_BUCKET_NAME: contentBucketName,
		EVENT_BUS_NAME: eventBus.eventBusName,
		DEEPSEEK_API_KEY: deepseekApiKey,
		GENERATE_SUMMARY_QUEUE_URL: generateSummaryFifoQueue.queueUrl,
	},
	policies: [
		...selectMostCompleteContentDynamodb.policies,
		...contentBucket.readPolicies("select-most-complete-content-content-read"),
		...contentBucket.writePolicies("select-most-complete-content-content-write"),
		...renamePolicies(generateSummaryQueue.policies, SAVE_LINK_LAMBDA_NAMES.selectMostCompleteContent),
		...renamePolicies(generateSummaryFifoQueue.policies, SAVE_LINK_LAMBDA_NAMES.selectMostCompleteContent),
	],
});

eventBus.grantPublish(selectMostCompleteContentLambda);

const selectMostCompleteContentLambdaWithSQS = new SqsBackedLambda(SAVE_LINK_LAMBDA_NAMES.selectMostCompleteContent, {
	lambda: selectMostCompleteContentLambda,
	queue: selectMostCompleteContentQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribe(TierContentExtractedEvent, selectMostCompleteContentLambdaWithSQS);

// --- SelectArticleContent processing worker ---

const selectArticleContentDynamodb = new DynamoDBAccess(`${SAVE_LINK_LAMBDA_NAMES.selectArticleContent}-dynamodb`, {
	tables: [{ arn: articlesTableArn, includeIndexes: false }],
	actions: ["dynamodb:GetItem", "dynamodb:UpdateItem"],
});

const selectArticleContentLambda = new Lambda(SAVE_LINK_LAMBDA_NAMES.selectArticleContent, {
	entryPoint: "./src/runtime/select-article-content.main.ts",
	outputDir: ".lib/select-article-content",
	assetDir: "./src",
	memorySize: 3008,
	timeout: SELECT_CONTENT_TIMEOUTS.lambdaSeconds,
	environmentNames: SELECT_ARTICLE_CONTENT_ENV,
	environment: {
		COVERAGE_RULE_MODES: coverageRuleModes,
		DYNAMODB_ARTICLES_TABLE: articlesTableName,
		CONTENT_BUCKET_NAME: contentBucketName,
		EVENT_BUS_NAME: eventBus.eventBusName,
		DEEPSEEK_API_KEY: deepseekApiKey,
		GENERATE_SUMMARY_QUEUE_URL: generateSummaryFifoQueue.queueUrl,
	},
	policies: [
		...selectArticleContentDynamodb.policies,
		...contentBucket.readPolicies("select-article-content-content-read"),
		...contentBucket.writePolicies("select-article-content-content-write"),
		...renamePolicies(generateSummaryQueue.policies, SAVE_LINK_LAMBDA_NAMES.selectArticleContent),
		...renamePolicies(generateSummaryFifoQueue.policies, SAVE_LINK_LAMBDA_NAMES.selectArticleContent),
	],
});

eventBus.grantPublish(selectArticleContentLambda);

new SqsBackedLambda(SAVE_LINK_LAMBDA_NAMES.selectArticleContent, {
	lambda: selectArticleContentLambda,
	queue: selectArticleContentQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
	enabled: SELECTION_FIFO_PROCESSING_ENABLED,
});

new aws.cloudwatch.LogMetricFilter("select-content-own-capture-failed-filter", {
	name: "select-content-own-capture-failed",
	logGroupName: selectMostCompleteContentLambda.logGroupName,
	pattern: OWN_CAPTURE_FAILED_METRIC.filterPattern,
	metricTransformation: {
		name: OWN_CAPTURE_FAILED_METRIC.name,
		namespace: OWN_CAPTURE_FAILED_METRIC.namespace,
		value: "1",
		defaultValue: "0",
		unit: "Count",
	},
});

new aws.cloudwatch.LogMetricFilter("select-article-content-own-capture-failed-filter", {
	name: "select-article-content-own-capture-failed",
	logGroupName: selectArticleContentLambda.logGroupName,
	pattern: OWN_CAPTURE_FAILED_METRIC.filterPattern,
	metricTransformation: {
		name: OWN_CAPTURE_FAILED_METRIC.name,
		namespace: OWN_CAPTURE_FAILED_METRIC.namespace,
		value: "1",
		defaultValue: "0",
		unit: "Count",
	},
});

const ownCaptureFailedTopic = new aws.sns.Topic("select-content-own-capture-failed-topic", {
	name: "select-content-own-capture-failed-topic",
});

new aws.sns.TopicSubscription("select-content-own-capture-failed-alert-email", {
	topic: ownCaptureFailedTopic.arn,
	protocol: "email",
	endpoint: alertEmail,
});

new aws.cloudwatch.MetricAlarm("select-content-own-capture-failed-alarm", {
	name: "select-content-own-capture-failed-alarm",
	comparisonOperator: "GreaterThanOrEqualToThreshold",
	evaluationPeriods: 1,
	metricName: OWN_CAPTURE_FAILED_METRIC.name,
	namespace: OWN_CAPTURE_FAILED_METRIC.namespace,
	period: 3600,
	statistic: "Sum",
	threshold: config.requireNumber("selectContentOwnCaptureFailedThreshold"),
	treatMissingData: "notBreaching",
	alarmDescription: "Content selection failed a reader's own readable capture (CLAUDE.md: a reader's own capture is never failed by the judge)",
	alarmActions: [ownCaptureFailedTopic.arn],
});

const crawlSettledLatencyTopic = new aws.sns.Topic("crawl-settled-latency-topic", {
	name: "crawl-settled-latency-topic",
});

new aws.sns.TopicSubscription("crawl-settled-latency-alert-email", {
	topic: crawlSettledLatencyTopic.arn,
	protocol: "email",
	endpoint: alertEmail,
});

/**
 * 1. Replaying October 2026's prod saves put the quiet-day p95 near 98 s and the slowest normal-day save at 309 s. A threshold at the p95 fired on single ordinary slow saves (10 of 15 firings were not incidents); at 315 s every firing was a real incident, and it still catches the crawls that outlast the related-articles worker's 480 s and 600 s retries.
 * 2. That replay included email saves (inbox address, Gmail), which this metric does not measure: it times only a URL whose first save a reader chose. If the alarm fires with no incident, or stays quiet through one, re-derive the value from the crawl_settled events of those saves alone.
 */
const CRAWL_SETTLED_P95_THRESHOLD_SECONDS = 315; /* 1, 2 */

new aws.cloudwatch.MetricAlarm("crawl-settled-latency-alarm", {
	name: "crawl-settled-latency-alarm",
	comparisonOperator: "GreaterThanThreshold",
	evaluationPeriods: 1,
	metricName: CRAWL_SETTLED_METRIC.name,
	namespace: CRAWL_SETTLED_METRIC.namespace,
	period: 900,
	extendedStatistic: "p95",
	evaluateLowSampleCountPercentiles: "evaluate",
	threshold: CRAWL_SETTLED_P95_THRESHOLD_SECONDS,
	treatMissingData: "notBreaching",
	alarmDescription: "The p95 time for a save to settle its crawl, over 15 minutes, is above the threshold",
	alarmActions: [crawlSettledLatencyTopic.arn],
});

// --- RemoveMyContentCommand handler ---
// Content-removal orchestrator. Deletes the S3 objects the removing user
// authored (their attributed snapshot, plus their tier-0 capture once it is the
// last one they authored), prunes the pruned minute-ids from the crawlVersions
// log, then — only when that leaves the canonical copy derived from a source
// that is gone — re-selects from surviving sources, re-crawls for the savers
// still holding the URL, or purges every stored object and tombstones the row.
// Idempotent throughout so an at-least-once redelivery converges.

const removeMyContentCommandDynamodb = new DynamoDBAccess("remove-my-content-command-dynamodb", {
	tables: [
		{ arn: articlesTableArn, includeIndexes: false },
		// url-index GSI: countSaversByUrl reads it to decide purge vs re-crawl.
		{ arn: userArticlesTableArn, includeIndexes: true },
	],
	actions: ["dynamodb:GetItem", "dynamodb:UpdateItem", "dynamodb:Query"],
});

const removeMyContentCommandLambda = new Lambda(SAVE_LINK_LAMBDA_NAMES.removeMyContentCommand, {
	entryPoint: "./src/runtime/remove-my-content-command.main.ts",
	outputDir: ".lib/remove-my-content-command",
	assetDir: "./src",
	memorySize: 256,
	timeout: 60,
	environmentNames: REMOVE_MY_CONTENT_COMMAND_ENV,
	environment: {
		DYNAMODB_ARTICLES_TABLE: articlesTableName,
		DYNAMODB_USER_ARTICLES_TABLE: userArticlesTableName,
		CONTENT_BUCKET_NAME: contentBucketName,
		EVENT_BUS_NAME: eventBus.eventBusName,
	},
	policies: [
		...removeMyContentCommandDynamodb.policies,
		...contentBucket.readPolicies("remove-my-content-command-content-read"),
		...contentBucket.deletePolicies("remove-my-content-command-content-delete"),
	],
});

eventBus.grantPublish(removeMyContentCommandLambda);

const removeMyContentCommandLambdaWithSQS = new SqsBackedLambda("remove-my-content-command", {
	lambda: removeMyContentCommandLambda,
	queue: removeMyContentCommandQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribe(RemoveMyContentCommand, removeMyContentCommandLambdaWithSQS);

// --- ReselectAfterRemoval handler ---
// Re-runs the tier-selection core over the sources that survive a removal,
// with no userId so a canonical flip never fires a "saved!" notification at the
// remover. Same shape as select-most-complete-content (3008 MB to hold full
// tier-source HTML from S3).

const reselectAfterRemovalDynamodb = new DynamoDBAccess("reselect-after-removal-dynamodb", {
	tables: [{ arn: articlesTableArn, includeIndexes: false }],
	actions: ["dynamodb:GetItem", "dynamodb:UpdateItem"],
});

const reselectAfterRemovalLambda = new Lambda(SAVE_LINK_LAMBDA_NAMES.reselectAfterRemoval, {
	entryPoint: "./src/runtime/reselect-after-removal.main.ts",
	outputDir: ".lib/reselect-after-removal",
	assetDir: "./src",
	memorySize: 3008,
	timeout: SELECT_CONTENT_TIMEOUTS.lambdaSeconds,
	environmentNames: RESELECT_AFTER_REMOVAL_ENV,
	environment: {
		COVERAGE_RULE_MODES: coverageRuleModes,
		DYNAMODB_ARTICLES_TABLE: articlesTableName,
		CONTENT_BUCKET_NAME: contentBucketName,
		EVENT_BUS_NAME: eventBus.eventBusName,
		DEEPSEEK_API_KEY: deepseekApiKey,
		GENERATE_SUMMARY_QUEUE_URL: generateSummaryFifoQueue.queueUrl,
	},
	policies: [
		...reselectAfterRemovalDynamodb.policies,
		...contentBucket.readPolicies("reselect-after-removal-content-read"),
		...contentBucket.writePolicies("reselect-after-removal-content-write"),
		...renamePolicies(generateSummaryQueue.policies, "reselect-after-removal"),
		...renamePolicies(generateSummaryFifoQueue.policies, "reselect-after-removal"),
	],
});

eventBus.grantPublish(reselectAfterRemovalLambda);

const reselectAfterRemovalLambdaWithSQS = new SqsBackedLambda("reselect-after-removal", {
	lambda: reselectAfterRemovalLambda,
	queue: reselectAfterRemovalQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribe(ReselectAfterRemovalEvent, reselectAfterRemovalLambdaWithSQS);

// --- GenerateSummary handler ---

const generateSummaryDynamodb = new DynamoDBAccess("generate-summary-dynamodb", {
	tables: [{ arn: articlesTableArn, includeIndexes: false }],
	actions: ["dynamodb:GetItem", "dynamodb:UpdateItem"],
});

const generateSummaryLambda = new Lambda("generate-summary", {
	entryPoint: "./src/runtime/generate-summary.main.ts",
	outputDir: ".lib/generate-summary",
	assetDir: "./src",
	// Loads the full canonical content from S3 and strips it via linkedom before
	// summarising; a 40 MB HTML upload needs headroom above the old 512 MB (the
	// input is also char-capped in link-summariser so the model call can't overflow).
	memorySize: 1769,
	timeout: GENERATE_SUMMARY_TIMEOUTS.lambdaSeconds,
	environmentNames: GENERATE_SUMMARY_ENV,
	environment: {
		DYNAMODB_ARTICLES_TABLE: articlesTableName,
		DEEPSEEK_API_KEY: deepseekApiKey,
		EVENT_BUS_NAME: eventBus.eventBusName,
		GENERATE_SUMMARY_QUEUE_URL: generateSummaryFifoQueue.queueUrl,
	},
	policies: [
		...generateSummaryDynamodb.policies,
		...renamePolicies(generateSummaryQueue.policies, "generate-summary"),
		...renamePolicies(generateSummaryFifoQueue.policies, "generate-summary"),
		...contentBucket.readPolicies("generate-summary-s3"),
	],
});

eventBus.grantPublish(generateSummaryLambda);

const legacyGenerateSummaryConsumer = new SqsBackedLambda("generate-summary", {
	lambda: generateSummaryLambda,
	queue: generateSummaryQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
	enabled: false,
});

new SqsBackedLambda("generate-summary-fifo", {
	lambda: generateSummaryLambda,
	queue: generateSummaryFifoQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
	enabled: true,
}, { dependsOn: [legacyGenerateSummaryConsumer] });

// --- LinkSaved handler ---

const linkSavedDynamodb = new DynamoDBAccess("link-saved-dynamodb", {
	tables: [{ arn: articlesTableArn, includeIndexes: false }],
	actions: ["dynamodb:GetItem"],
});

const linkSavedLambda = new Lambda("link-saved", {
	entryPoint: "./src/runtime/link-saved.main.ts",
	outputDir: ".lib/link-saved",
	assetDir: "./src",
	memorySize: 256,
	timeout: 30,
	environmentNames: LINK_SAVED_ENV,
	environment: {
		DYNAMODB_ARTICLES_TABLE: articlesTableName,
		GENERATE_SUMMARY_QUEUE_URL: generateSummaryFifoQueue.queueUrl,
	},
	policies: [
		...linkSavedDynamodb.policies,
		...generateSummaryQueue.policies,
		...generateSummaryFifoQueue.policies,
		...contentBucket.readPolicies("link-saved-s3"),
	],
});

const linkSavedLambdaWithSQS = new SqsBackedLambda("link-saved", {
	lambda: linkSavedLambda,
	queue: linkSavedQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribe(LinkSavedEvent, linkSavedLambdaWithSQS);

// --- AnonymousLinkSaved handler ---

const anonymousLinkSavedDynamodb = new DynamoDBAccess("anonymous-link-saved-dynamodb", {
	tables: [{ arn: articlesTableArn, includeIndexes: false }],
	actions: ["dynamodb:GetItem"],
});

const anonymousLinkSavedLambda = new Lambda("anonymous-link-saved", {
	entryPoint: "./src/runtime/anonymous-link-saved.main.ts",
	outputDir: ".lib/anonymous-link-saved",
	assetDir: "./src",
	memorySize: 256,
	timeout: 30,
	environmentNames: ANONYMOUS_LINK_SAVED_ENV,
	environment: {
		DYNAMODB_ARTICLES_TABLE: articlesTableName,
		GENERATE_SUMMARY_QUEUE_URL: generateSummaryFifoQueue.queueUrl,
	},
	policies: [
		...anonymousLinkSavedDynamodb.policies,
		// Rename the shared queue's send-policy so the Pulumi URN doesn't
		// collide with the link-saved Lambda's attachment of the same policy.
		...renamePolicies(generateSummaryQueue.policies, "anonymous"),
		...renamePolicies(generateSummaryFifoQueue.policies, "anonymous"),
		...contentBucket.readPolicies("anonymous-link-saved-s3"),
	],
});

const anonymousLinkSavedLambdaWithSQS = new SqsBackedLambda("anonymous-link-saved", {
	lambda: anonymousLinkSavedLambda,
	queue: anonymousLinkSavedQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribe(AnonymousLinkSavedEvent, anonymousLinkSavedLambdaWithSQS);

// --- CanonicalContentChanged handler ---
// Subscribes to CanonicalContentChangedEvent (published by the tier selector
// when the canonical tier flips or the readable text changes).
// This is the OCP seam: future derived-artifact consumers (transcript,
// embeddings) attach as new eventBus.subscribe(CanonicalContentChangedEvent, …)
// without touching the publisher. No dedicated DLQ event handler — the crawl has
// already succeeded, so there is no terminal row state to flip; the SqsBackedLambda DLQ + email alarm is the
	// operator signal.

const canonicalContentChangedQueue = new Sqs("canonical-content-changed", {
	visibilityTimeoutSeconds: 60,
});

const canonicalContentChangedDynamodb = new DynamoDBAccess("canonical-content-changed-dynamodb", {
	tables: [{ arn: articlesTableArn, includeIndexes: false }],
	actions: ["dynamodb:GetItem", "dynamodb:UpdateItem"],
});

const canonicalContentChangedLambda = new Lambda("canonical-content-changed", {
	entryPoint: "./src/runtime/canonical-content-changed.main.ts",
	outputDir: ".lib/canonical-content-changed",
	assetDir: "./src",
	memorySize: 256,
	timeout: 30,
	environmentNames: CANONICAL_CONTENT_CHANGED_ENV,
	environment: {
		DYNAMODB_ARTICLES_TABLE: articlesTableName,
		EVENT_BUS_NAME: eventBus.eventBusName,
		GENERATE_SUMMARY_QUEUE_URL: generateSummaryFifoQueue.queueUrl,
	},
	policies: [
		...canonicalContentChangedDynamodb.policies,
		...renamePolicies(generateSummaryQueue.policies, "canonical-content-changed"),
		...renamePolicies(generateSummaryFifoQueue.policies, "canonical-content-changed"),
		...contentBucket.readPolicies("canonical-content-changed-s3"),
	],
});

eventBus.grantPublish(canonicalContentChangedLambda);

const canonicalContentChangedLambdaWithSQS = new SqsBackedLambda("canonical-content-changed", {
	lambda: canonicalContentChangedLambda,
	queue: canonicalContentChangedQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribe(CanonicalContentChangedEvent, canonicalContentChangedLambdaWithSQS);

// --- ComputeRelatedArticles handler ---
// Waits (throw → SQS retry) while crawl metadata is still landing, so the model
// never compares against the stub title a fresh save starts with.

const computeRelatedArticlesQueue = new Sqs("compute-related-articles", {
	visibilityTimeoutSeconds: RELATED_ARTICLES_TIMEOUTS.sqsVisibilitySeconds,
	dlqMaxReceiveCount: COMPUTE_RELATED_ARTICLES_MAX_RECEIVE_COUNT,
});

const computeRelatedArticlesArticlesDynamodb = new DynamoDBAccess("compute-related-articles-articles-dynamodb", {
	tables: [{ arn: articlesTableArn, includeIndexes: false }],
	actions: ["dynamodb:GetItem", "dynamodb:BatchGetItem"],
});

const computeRelatedArticlesUserArticlesDynamodb = new DynamoDBAccess("compute-related-articles-user-articles-dynamodb", {
	tables: [{ arn: userArticlesTableArn, includeIndexes: true }],
	actions: [
		"dynamodb:GetItem",
		"dynamodb:BatchGetItem",
		"dynamodb:Query",
		"dynamodb:UpdateItem",
	],
});

const computeRelatedArticlesRateLimitsDynamodb = new DynamoDBAccess("compute-related-articles-rate-limits-dynamodb", {
	tables: [{ arn: rateLimitsTableArn, includeIndexes: false }],
	actions: ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem"],
});

const computeRelatedArticlesSubscriptionProvidersRead = new DynamoDBAccess("compute-related-articles-subscription-providers-read", {
	tables: [{ arn: subscriptionProvidersTableArn, includeIndexes: false }],
	actions: ["dynamodb:GetItem"],
});

const computeRelatedArticlesLambda = new Lambda("compute-related-articles", {
	entryPoint: "./src/runtime/compute-related-articles.main.ts",
	outputDir: ".lib/compute-related-articles",
	assetDir: "./src",
	memorySize: 1024,
	external: ["tokenizers"],
	timeout: RELATED_ARTICLES_TIMEOUTS.lambdaSeconds,
	environmentNames: COMPUTE_RELATED_ARTICLES_ENV,
	environment: {
		DYNAMODB_ARTICLES_TABLE: articlesTableName,
		DYNAMODB_USER_ARTICLES_TABLE: userArticlesTableName,
		DYNAMODB_RATE_LIMITS_TABLE: rateLimitsTableName,
		DYNAMODB_SUBSCRIPTION_PROVIDERS_TABLE: subscriptionProvidersTableName,
		DEEPSEEK_API_KEY: deepseekApiKey,
		EVENT_BUS_NAME: eventBus.eventBusName,
	},
	policies: [
		...computeRelatedArticlesArticlesDynamodb.policies,
		...computeRelatedArticlesUserArticlesDynamodb.policies,
		...computeRelatedArticlesRateLimitsDynamodb.policies,
		...computeRelatedArticlesSubscriptionProvidersRead.policies,
	],
});

eventBus.grantPublish(computeRelatedArticlesLambda);

const computeRelatedArticlesLambdaWithSQS = new SqsBackedLambda("compute-related-articles", {
	lambda: computeRelatedArticlesLambda,
	queue: computeRelatedArticlesQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribeAll(
	[
		{ ...QueueEntryCreatedEvent, name: "compute-related-articles" },
		ComputeRelatedPastReadsCommand,
		ComputeRelatedPassesCommand,
		{ ...CanonicalContentChangedEvent, name: "compute-related-articles-content-changed" },
	],
	computeRelatedArticlesLambdaWithSQS,
	{ name: "compute-related-articles" },
);

const filterEmailLinksQueue = new Sqs(SAVE_LINK_DLQ_SOURCES.filterEmailLinks, {
	visibilityTimeoutSeconds: FILTER_EMAIL_LINKS_TIMEOUTS.sqsVisibilitySeconds,
	dlqMaxReceiveCount: FILTER_EMAIL_LINKS_MAX_RECEIVE_COUNT,
});

const filterEmailLinksUserArticlesDynamodb = new DynamoDBAccess("filter-email-links-user-articles-dynamodb", {
	tables: [{ arn: userArticlesTableArn, includeIndexes: false }],
	actions: ["dynamodb:Query", "dynamodb:GetItem"],
});

const filterEmailLinksInboxEmailLinksDynamodb = new DynamoDBAccess("filter-email-links-inbox-email-links-dynamodb", {
	tables: [{ arn: inboxEmailLinksTableArn, includeIndexes: false }],
	actions: ["dynamodb:Query"],
});

const filterEmailLinksSubscriptionProvidersDynamodb = new DynamoDBAccess(
	"filter-email-links-subscription-providers-dynamodb",
	{
		tables: [{ arn: subscriptionProvidersTableArn, includeIndexes: false }],
		actions: ["dynamodb:GetItem"],
	},
);

const filterEmailLinksArticlesDynamodb = new DynamoDBAccess("filter-email-links-articles-dynamodb", {
	tables: [{ arn: articlesTableArn, includeIndexes: true }],
	actions: ["dynamodb:GetItem", "dynamodb:Query"],
});

const filterEmailLinksLambda = new Lambda(SAVE_LINK_LAMBDA_NAMES.filterEmailLinks, {
	entryPoint: "./src/runtime/filter-email-links.main.ts",
	outputDir: ".lib/filter-email-links",
	assetDir: "./src",
	memorySize: 256,
	timeout: FILTER_EMAIL_LINKS_TIMEOUTS.lambdaSeconds,
	environmentNames: FILTER_EMAIL_LINKS_ENV,
	environment: {
		DYNAMODB_USER_ARTICLES_TABLE: userArticlesTableName,
		DYNAMODB_ARTICLES_TABLE: articlesTableName,
		DYNAMODB_INBOX_EMAIL_LINKS_TABLE: inboxEmailLinksTableName,
		DYNAMODB_SUBSCRIPTION_PROVIDERS_TABLE: subscriptionProvidersTableName,
		DEEPSEEK_API_KEY: deepseekApiKey,
		EVENT_BUS_NAME: eventBus.eventBusName,
		READLIST_FIT_ENGINE: readlistFitEngine,
	},
	policies: [
		...filterEmailLinksUserArticlesDynamodb.policies,
		...filterEmailLinksInboxEmailLinksDynamodb.policies,
		...filterEmailLinksSubscriptionProvidersDynamodb.policies,
		...filterEmailLinksArticlesDynamodb.policies,
	],
});

eventBus.grantPublish(filterEmailLinksLambda);

const filterEmailLinksLambdaWithSQS = new SqsBackedLambda("filter-email-links", {
	lambda: filterEmailLinksLambda,
	queue: filterEmailLinksQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribe(EmailLinksTriagedEvent, filterEmailLinksLambdaWithSQS);

const matchSmartReadlistsQueue = new Sqs(SAVE_LINK_DLQ_SOURCES.matchSmartReadlists, {
	visibilityTimeoutSeconds: MATCH_SMART_READLISTS_TIMEOUTS.sqsVisibilitySeconds,
	dlqMaxReceiveCount: MATCH_SMART_READLISTS_MAX_RECEIVE_COUNT,
});

const matchSmartReadlistsLambda = createSmartReadlistMatcherLambda({
	lambdaPackage: {
		entryPoint: "./src/runtime/match-smart-readlists.main.ts",
		outputDir: ".lib/match-smart-readlists",
		assetDir: "./src",
	},
	timeoutSeconds: MATCH_SMART_READLISTS_TIMEOUTS.lambdaSeconds,
	environmentNames: MATCH_SMART_READLISTS_ENV,
	environment: {
		DYNAMODB_USER_ARTICLES_TABLE: userArticlesTableName,
		DYNAMODB_ARTICLES_TABLE: articlesTableName,
		DYNAMODB_SUBSCRIPTION_PROVIDERS_TABLE: subscriptionProvidersTableName,
		DEEPSEEK_API_KEY: deepseekApiKey,
		EVENT_BUS_NAME: eventBus.eventBusName,
		READLIST_FIT_ENGINE: readlistFitEngine,
	},
	tables: { userArticlesTableArn, subscriptionProvidersTableArn, articlesTableArn },
});

eventBus.grantPublish(matchSmartReadlistsLambda);

const matchSmartReadlistsLambdaWithSQS = new SqsBackedLambda("match-smart-readlists", {
	lambda: matchSmartReadlistsLambda,
	queue: matchSmartReadlistsQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribe(MatchSmartReadlistsCommand, matchSmartReadlistsLambdaWithSQS);

const checkUnreadSavesQueue = new Sqs(SAVE_LINK_DLQ_SOURCES.checkUnreadSaves, {
	visibilityTimeoutSeconds: CHECK_UNREAD_SAVES_TIMEOUTS.sqsVisibilitySeconds,
	dlqMaxReceiveCount: CHECK_UNREAD_SAVES_MAX_RECEIVE_COUNT,
});

const checkUnreadSavesLambda = createUnreadSavesCheckLambda({
	lambdaPackage: {
		entryPoint: "./src/runtime/check-unread-saves.main.ts",
		outputDir: ".lib/check-unread-saves",
		assetDir: "./src",
	},
	timeoutSeconds: CHECK_UNREAD_SAVES_TIMEOUTS.lambdaSeconds,
	environmentNames: CHECK_UNREAD_SAVES_ENV,
	environment: {
		DYNAMODB_USER_ARTICLES_TABLE: userArticlesTableName,
		DYNAMODB_ARTICLES_TABLE: articlesTableName,
		DYNAMODB_SUBSCRIPTION_PROVIDERS_TABLE: subscriptionProvidersTableName,
		DEEPSEEK_API_KEY: deepseekApiKey,
		EVENT_BUS_NAME: eventBus.eventBusName,
		READLIST_FIT_ENGINE: readlistFitEngine,
	},
	tables: { userArticlesTableArn, subscriptionProvidersTableArn, articlesTableArn },
});

eventBus.grantPublish(checkUnreadSavesLambda);

const checkUnreadSavesLambdaWithSQS = new SqsBackedLambda("check-unread-saves", {
	lambda: checkUnreadSavesLambda,
	queue: checkUnreadSavesQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribeAll([CheckUnreadSavesCommand, UnreadSavesCheckProgressedEvent], checkUnreadSavesLambdaWithSQS, {
	name: "check-unread-saves",
});

const fileArticleIntoReadlistQueue = new Sqs("file-article-into-readlist", {
	visibilityTimeoutSeconds: 300,
	dlqMaxReceiveCount: FILE_ARTICLE_MAX_RECEIVES,
});

const fileArticleIntoReadlistArticlesDynamodb = new DynamoDBAccess("file-article-into-readlist-articles-dynamodb", {
	tables: [{ arn: articlesTableArn, includeIndexes: true }],
	actions: ["dynamodb:GetItem", "dynamodb:UpdateItem", "dynamodb:Query"],
});

const fileArticleIntoReadlistUserArticlesDynamodb = new DynamoDBAccess("file-article-into-readlist-user-articles-dynamodb", {
	tables: [{ arn: userArticlesTableArn, includeIndexes: false }],
	actions: ["dynamodb:GetItem", "dynamodb:UpdateItem", "dynamodb:Query", "dynamodb:BatchGetItem", "dynamodb:ConditionCheckItem"],
});

const fileArticleIntoReadlistLambda = new Lambda("file-article-into-readlist", {
	entryPoint: "./src/runtime/file-article-into-readlist.main.ts",
	outputDir: ".lib/file-article-into-readlist",
	assetDir: "./src",
	memorySize: 256,
	timeout: 60,
	environmentNames: FILE_ARTICLE_INTO_READLIST_ENV,
	environment: {
		DYNAMODB_ARTICLES_TABLE: articlesTableName,
		DYNAMODB_USER_ARTICLES_TABLE: userArticlesTableName,
		EVENT_BUS_NAME: eventBus.eventBusName,
	},
	policies: [
		...fileArticleIntoReadlistArticlesDynamodb.policies,
		...fileArticleIntoReadlistUserArticlesDynamodb.policies,
	],
});

eventBus.grantPublish(fileArticleIntoReadlistLambda);

const fileArticleIntoReadlistLambdaWithSQS = new SqsBackedLambda("file-article-into-readlist", {
	lambda: fileArticleIntoReadlistLambda,
	queue: fileArticleIntoReadlistQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribe(FileArticleIntoReadlistCommand, fileArticleIntoReadlistLambdaWithSQS);

// --- RecrawlLinkInitiated handler ---

const recrawlLinkInitiatedDynamodb = new DynamoDBAccess("recrawl-link-initiated-dynamodb", {
	tables: [{ arn: articlesTableArn, includeIndexes: false }],
	actions: ["dynamodb:GetItem", "dynamodb:UpdateItem"],
});

const recrawlLinkInitiatedLambda = new Lambda(SAVE_LINK_LAMBDA_NAMES.recrawlLinkInitiated, {
	entryPoint: "./src/runtime/recrawl-link-initiated.main.ts",
	outputDir: ".lib/recrawl-link-initiated",
	assetDir: "./src",
			// 3008 MB — the account's per-function memory ceiling.
	memorySize: 3008,
	timeout: 360,
	layers: [curlImpersonateLayerArn],
	environmentNames: RECRAWL_LINK_INITIATED_ENV,
	environment: {
		COVERAGE_RULE_MODES: coverageRuleModes,
		DYNAMODB_ARTICLES_TABLE: articlesTableName,
		CONTENT_BUCKET_NAME: contentBucketName,
		EVENT_BUS_NAME: eventBus.eventBusName,
		IMAGES_CDN_BASE_URL: contentMediaCdn.baseUrl,
		GENERATE_SUMMARY_QUEUE_URL: generateSummaryFifoQueue.queueUrl,
	},
	policies: [
		...recrawlLinkInitiatedDynamodb.policies,
		// readTierSnapshot HEAD-checks tier-0 source when logging the crawl outcome.
		...contentBucket.readPolicies("recrawl-link-initiated-content-read"),
		...contentBucket.writePolicies("recrawl-link-initiated-s3"),
		...renamePolicies(generateSummaryQueue.policies, "recrawl-link-initiated"),
		...renamePolicies(generateSummaryFifoQueue.policies, "recrawl-link-initiated"),
	],
});

eventBus.grantPublish(recrawlLinkInitiatedLambda);

const recrawlLinkInitiatedLambdaWithSQS = new SqsBackedLambda("recrawl-link-initiated", {
	lambda: recrawlLinkInitiatedLambda,
	queue: recrawlLinkInitiatedQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribe(RecrawlLinkInitiatedEvent, recrawlLinkInitiatedLambdaWithSQS);

// --- RecrawlContentExtracted handler ---
// Always dispatches GenerateSummaryCommand regardless of canonical change —
// recrawl is the operator opting out of the user-save dedup gate.

const recrawlContentExtractedDynamodb = new DynamoDBAccess("recrawl-content-extracted-dynamodb", {
	tables: [{ arn: articlesTableArn, includeIndexes: false }],
	actions: ["dynamodb:GetItem", "dynamodb:UpdateItem"],
});

const recrawlContentExtractedLambda = new Lambda("recrawl-content-extracted", {
			entryPoint: "./src/runtime/recrawl-content-extracted.main.ts",
		outputDir: ".lib/recrawl-content-extracted",
		assetDir: "./src",
		// 3008 MB (this AWS account's Lambda memory ceiling — the 10240 MB
		// platform max needs a quota increase AWS rejected with a 3008 cap):
		// this finalize handler loads the full tier-source HTML from S3, so a
		// page carrying many MB of inline base64 images OOM'd at 256 MB.
	memorySize: 3008,
	timeout: SELECT_CONTENT_TIMEOUTS.lambdaSeconds,
	environmentNames: RECRAWL_CONTENT_EXTRACTED_ENV,
	environment: {
		COVERAGE_RULE_MODES: coverageRuleModes,
		DYNAMODB_ARTICLES_TABLE: articlesTableName,
		CONTENT_BUCKET_NAME: contentBucketName,
		EVENT_BUS_NAME: eventBus.eventBusName,
		DEEPSEEK_API_KEY: deepseekApiKey,
		GENERATE_SUMMARY_QUEUE_URL: generateSummaryFifoQueue.queueUrl,
	},
	policies: [
		...recrawlContentExtractedDynamodb.policies,
		...contentBucket.readPolicies("recrawl-content-extracted-content-read"),
		...contentBucket.writePolicies("recrawl-content-extracted-content-write"),
		...renamePolicies(generateSummaryQueue.policies, "recrawl"),
		...renamePolicies(generateSummaryFifoQueue.policies, "recrawl"),
	],
});

eventBus.grantPublish(recrawlContentExtractedLambda);

const recrawlContentExtractedLambdaWithSQS = new SqsBackedLambda("recrawl-content-extracted", {
	lambda: recrawlContentExtractedLambda,
	queue: recrawlContentExtractedQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribe(RecrawlContentExtractedEvent, recrawlContentExtractedLambdaWithSQS);

// --- SummaryGenerated handler ---

const summaryGeneratedLambda = new Lambda("summary-generated", {
	entryPoint: "./src/runtime/summary-generated.main.ts",
	outputDir: ".lib/summary-generated",
	assetDir: "./src",
	memorySize: 128,
	timeout: 10,
	environmentNames: SUMMARY_GENERATED_ENV,
	environment: {},
	policies: [],
});

const summaryGeneratedLambdaWithSQS = new SqsBackedLambda("summary-generated", {
	lambda: summaryGeneratedLambda,
	queue: summaryGeneratedQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribe(SummaryGeneratedEvent, summaryGeneratedLambdaWithSQS);

// --- SummaryGenerationFailed handler ---

const summaryGenerationFailedLambda = new Lambda(SAVE_LINK_LAMBDA_NAMES.summaryGenerationFailed, {
	entryPoint: "./src/runtime/summary-generation-failed.main.ts",
	outputDir: ".lib/summary-generation-failed",
	assetDir: "./src",
	memorySize: 128,
	timeout: 10,
	environmentNames: SUMMARY_GENERATION_FAILED_ENV,
	environment: {},
	policies: [],
});

const summaryGenerationFailedLambdaWithSQS = new SqsBackedLambda("summary-generation-failed", {
	lambda: summaryGenerationFailedLambda,
	queue: summaryGenerationFailedQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribe(SummaryGenerationFailedEvent, summaryGenerationFailedLambdaWithSQS);

// --- RefreshArticleContent handler ---
// Writes the freshly-fetched HTML as a tier-1 source and publishes
// RefreshContentExtractedEvent; the selector + transition step lives in the
// refresh-content-extracted handler below (same shape as the recrawl path).

const refreshArticleContentQueue = new Sqs("refresh-article-content", {
	visibilityTimeoutSeconds: 60,
});

const refreshArticleContentDynamodb = new DynamoDBAccess("refresh-article-content-dynamodb", { tables: [{ arn: articlesTableArn, includeIndexes: false }], actions: ["dynamodb:GetItem"] });

const refreshArticleContentLambda = new Lambda("refresh-article-content", {
	entryPoint: "./src/runtime/refresh-article-content.main.ts",
	outputDir: ".lib/refresh-article-content",
	assetDir: "./src",
	// Bumped 256→512 MB: handler now holds the S3 GetObject buffer (the refreshed
	// HTML staged under refresh-html/) plus the same bytes passed to putTierSource.
	memorySize: 512,
	timeout: 30,
	environmentNames: REFRESH_ARTICLE_CONTENT_ENV,
	environment: {
		EVENT_BUS_NAME: eventBus.eventBusName,
		DYNAMODB_ARTICLES_TABLE: articlesTableName,
		CONTENT_BUCKET_NAME: contentBucketName,
		PENDING_HTML_BUCKET_NAME: pendingHtmlBucketName,
	},
	policies: [
		...refreshArticleContentDynamodb.policies,
		...contentBucket.readPolicies("refresh-article-content-content-read"),
		...contentBucket.writePolicies("refresh-article-content-content-write"),
		...pendingHtmlBucket.readPolicies("refresh-article-content-refresh-html"),
	],
});

eventBus.grantPublish(refreshArticleContentLambda);

const refreshArticleContentWithSQS = new SqsBackedLambda("refresh-article-content", {
	lambda: refreshArticleContentLambda,
	queue: refreshArticleContentQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribe(RefreshArticleContentCommand, refreshArticleContentWithSQS);

// --- RefreshContentExtracted handler ---

const refreshContentExtractedQueue = new Sqs("refresh-content-extracted", {
	visibilityTimeoutSeconds: SELECT_CONTENT_TIMEOUTS.sqsVisibilitySeconds,
});

const refreshContentExtractedDynamodb = new DynamoDBAccess("refresh-content-extracted-dynamodb", {
	tables: [{ arn: articlesTableArn, includeIndexes: false }],
	actions: ["dynamodb:GetItem", "dynamodb:UpdateItem"],
});

const refreshContentExtractedLambda = new Lambda("refresh-content-extracted", {
			entryPoint: "./src/runtime/refresh-content-extracted.main.ts",
		outputDir: ".lib/refresh-content-extracted",
		assetDir: "./src",
		// 3008 MB (this AWS account's Lambda memory ceiling — the 10240 MB
		// platform max needs a quota increase AWS rejected with a 3008 cap):
		// this finalize handler loads the full tier-source HTML from S3, so a
		// page carrying many MB of inline base64 images OOM'd at 256 MB.
	memorySize: 3008,
	timeout: SELECT_CONTENT_TIMEOUTS.lambdaSeconds,
	environmentNames: REFRESH_CONTENT_EXTRACTED_ENV,
	environment: {
		COVERAGE_RULE_MODES: coverageRuleModes,
		DYNAMODB_ARTICLES_TABLE: articlesTableName,
		CONTENT_BUCKET_NAME: contentBucketName,
		EVENT_BUS_NAME: eventBus.eventBusName,
		DEEPSEEK_API_KEY: deepseekApiKey,
		GENERATE_SUMMARY_QUEUE_URL: generateSummaryFifoQueue.queueUrl,
	},
	policies: [
		...refreshContentExtractedDynamodb.policies,
		...contentBucket.readPolicies("refresh-content-extracted-content-read"),
		...contentBucket.writePolicies("refresh-content-extracted-content-write"),
		...renamePolicies(generateSummaryQueue.policies, "refresh-content-extracted"),
		...renamePolicies(generateSummaryFifoQueue.policies, "refresh-content-extracted"),
	],
});

eventBus.grantPublish(refreshContentExtractedLambda);

const refreshContentExtractedLambdaWithSQS = new SqsBackedLambda("refresh-content-extracted", {
	lambda: refreshContentExtractedLambda,
	queue: refreshContentExtractedQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribe(RefreshContentExtractedEvent, refreshContentExtractedLambdaWithSQS);

// --- UpdateFetchTimestamp handler ---

const updateFetchTimestampQueue = new Sqs("update-fetch-timestamp", {
	visibilityTimeoutSeconds: 60,
});

const updateFetchTimestampDynamodb = new DynamoDBAccess("update-fetch-timestamp-dynamodb", {
	tables: [{ arn: articlesTableArn, includeIndexes: false }],
	actions: ["dynamodb:UpdateItem"],
});

const updateFetchTimestampLambda = new Lambda("update-fetch-timestamp", {
	entryPoint: "./src/runtime/update-fetch-timestamp.main.ts",
	outputDir: ".lib/update-fetch-timestamp",
	assetDir: "./src",
	memorySize: 128,
	timeout: 10,
	environmentNames: UPDATE_FETCH_TIMESTAMP_ENV,
	environment: {
		DYNAMODB_ARTICLES_TABLE: articlesTableName,
	},
	policies: [
		...updateFetchTimestampDynamodb.policies,
	],
});

const updateFetchTimestampWithSQS = new SqsBackedLambda("update-fetch-timestamp", {
	lambda: updateFetchTimestampLambda,
	queue: updateFetchTimestampQueue,
	alertEmailDLQEntry: alertEmail,
	batchSize: 1,
});

eventBus.subscribe(UpdateFetchTimestampCommand, updateFetchTimestampWithSQS);
