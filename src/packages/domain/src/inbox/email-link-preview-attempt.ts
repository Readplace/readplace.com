import { z } from "zod";
import {
	isNonArticleHost,
	isWrapperUrl,
	resolutionOnViewCoolDownCutoff,
	validateSaveableUrl,
	withPrivateItemRefusal,
} from "../article";
import type { UserId } from "../user";
import { classifyEmailLink } from "./classify-email-link";
import type { EmailLinkOrdinal } from "./inbox-email-link.schema";
import type { InboxEmailLinkEntry } from "./inbox-email-link.types";
import { parseHttpUrl } from "./parse-http-url";

export const PreviewAttemptGenerationSchema = z.number().int().nonnegative().brand<"PreviewAttemptGeneration">();
export type PreviewAttemptGeneration = z.infer<typeof PreviewAttemptGenerationSchema>;

export const IMPORT_PREVIEW_GENERATION: PreviewAttemptGeneration = PreviewAttemptGenerationSchema.parse(0);

export const PreviewAttemptIdSchema = z.uuid().brand<"PreviewAttemptId">();
export type PreviewAttemptId = z.infer<typeof PreviewAttemptIdSchema>;

export const LinkSweepIdSchema = z.uuid().brand<"LinkSweepId">();
export type LinkSweepId = z.infer<typeof LinkSweepIdSchema>;

export const LINK_SWEEP_LEASE_MS = 45 * 60 * 1000;

export const PREVIEW_ATTEMPT_LEASE_MS = 3 * 60 * 60 * 1000;

export const PreviewAttemptOutcomeSchema = z.enum([
	"resolved",
	"not-found",
	"prohibited",
	"blocked",
	"budget-exhausted",
	"crawl-failed",
	"unreadable",
	"retries-exhausted",
	"not-entitled",
	"tracker-unresolved",
]);
export type PreviewAttemptOutcome = z.infer<typeof PreviewAttemptOutcomeSchema>;

const TERMINAL_OUTCOMES: ReadonlySet<PreviewAttemptOutcome> = new Set(["not-found", "prohibited"]);

export interface LinkPreviewAttempt {
	generation: PreviewAttemptGeneration;
	attemptId: PreviewAttemptId;
	sweepId: LinkSweepId;
	state: "in-flight" | "settled";
	claimedAt: string;
	leaseUntil: string;
	settledAt: string | undefined;
	outcome: PreviewAttemptOutcome | undefined;
}

export type StoredInboxEmailLink = InboxEmailLinkEntry & { previewAttempt: LinkPreviewAttempt | undefined };

export interface PreviewAttemptKey {
	userId: UserId;
	receivedAtMessageId: string;
	ordinal: EmailLinkOrdinal;
	generation: PreviewAttemptGeneration;
	attemptId: PreviewAttemptId;
}

export interface LinkSweepState {
	sweepId: LinkSweepId;
	leaseUntil: string | undefined;
	completedAt: string | undefined;
	cursor: EmailLinkOrdinal | undefined;
}

export type PreviewAttemptEligibility =
	| { kind: "eligible" }
	| { kind: "import-pending" }
	| { kind: "in-flight" }
	| { kind: "cooling-down" }
	| { kind: "not-needed"; reason: "excluded" | "not-saveable" | "non-article-host" | "action-link" | "resolved" | "direct-success" | "terminal" };

const validateSaveableIssueLink = withPrivateItemRefusal(validateSaveableUrl);

function stripHash(url: URL): string {
	const copy = new URL(url.href);
	copy.hash = "";
	return copy.href;
}

function isPublisherPage(final: URL | undefined): final is URL {
	return final !== undefined && !isWrapperUrl(final.href) && validateSaveableIssueLink(final.href).status === "SUCCESS";
}

function isSameDocument(params: { url: string; final: URL }): boolean {
	const original = parseHttpUrl(params.url);
	return original !== undefined && stripHash(original) === stripHash(params.final);
}

export function verifiedPublisherDestination(params: { url: string; finalUrl: string | undefined }): string | undefined {
	const final = params.finalUrl === undefined ? undefined : parseHttpUrl(params.finalUrl);
	if (!isPublisherPage(final) || isSameDocument({ url: params.url, final })) return undefined;
	return final.href;
}

export function safeIssueLinkHref(link: Pick<InboxEmailLinkEntry, "url" | "resolvedUrl">): string {
	if (link.resolvedUrl === undefined) return link.url;
	const resolved = parseHttpUrl(link.resolvedUrl);
	if (resolved === undefined || validateSaveableIssueLink(resolved.href).status !== "SUCCESS") return link.url;
	return link.resolvedUrl;
}

function hasVerifiedDestination(link: StoredInboxEmailLink): boolean {
	return link.resolvedUrl !== undefined && verifiedPublisherDestination({ url: link.url, finalUrl: link.resolvedUrl }) !== undefined;
}

function settledOutcomeNeed(link: StoredInboxEmailLink, now: Date): PreviewAttemptEligibility | undefined {
	const attempt = link.previewAttempt;
	if (attempt === undefined) return undefined;
	if (attempt.state === "in-flight") return attempt.leaseUntil > now.toISOString() ? { kind: "in-flight" } : undefined;
	if (attempt.outcome !== undefined && TERMINAL_OUTCOMES.has(attempt.outcome)) return { kind: "not-needed", reason: "terminal" };
	const settledAt = attempt.settledAt ?? attempt.claimedAt;
	return settledAt >= resolutionOnViewCoolDownCutoff(now) ? { kind: "cooling-down" } : undefined;
}

function rowNeed(link: StoredInboxEmailLink): PreviewAttemptEligibility {
	if (hasVerifiedDestination(link)) return { kind: "not-needed", reason: "resolved" };
	if (link.status === "crawled") return isWrapperUrl(link.url) ? { kind: "eligible" } : { kind: "not-needed", reason: "direct-success" };
	if (link.failureReason === "not-found") return { kind: "not-needed", reason: "terminal" };
	return { kind: "eligible" };
}

export function previewAttemptEligibility(params: { link: StoredInboxEmailLink; now: Date }): PreviewAttemptEligibility {
	const { link, now } = params;
	if (link.status === "skipped") return { kind: "not-needed", reason: "excluded" };
	if (validateSaveableIssueLink(link.url).status !== "SUCCESS") return { kind: "not-needed", reason: "not-saveable" };
	if (isNonArticleHost(link.url)) return { kind: "not-needed", reason: "non-article-host" };
	if (classifyEmailLink({ url: link.url, listUnsubscribeUrls: [] }).action === "skip") return { kind: "not-needed", reason: "action-link" };
	if (link.status === "pending") return link.previewAttempt === undefined ? { kind: "import-pending" } : { kind: "in-flight" };
	return settledOutcomeNeed(link, now) ?? rowNeed(link);
}

export function linkSweepClaimable(params: { sweep: LinkSweepState | undefined; now: Date }): boolean {
	const { sweep, now } = params;
	if (sweep === undefined) return true;
	if (sweep.leaseUntil !== undefined && sweep.leaseUntil > now.toISOString()) return false;
	return sweep.completedAt === undefined || sweep.completedAt < resolutionOnViewCoolDownCutoff(now);
}
