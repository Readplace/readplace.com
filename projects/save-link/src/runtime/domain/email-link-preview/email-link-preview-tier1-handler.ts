import assert from "node:assert";
import type { Handler, SQSBatchResponse, SQSEvent } from "aws-lambda";
import type { Logger } from "@packages/logger";
import type { UserId } from "@packages/domain/user";
import { isWrapperUrl } from "@packages/domain/article";
import {
	type InboxEmailLinkStore,
	type PreviewAttemptEligibility,
	type PreviewAttemptKey,
	type PreviewAttemptOutcome,
	type PreviewAttemptResult,
	previewAttemptEligibility,
} from "@packages/domain/inbox";
import type { CrawlAndFinalizeArticle, CrawlAndFinalizeResult } from "@packages/finalize-article";
import type { ResolveWrapperTarget } from "@packages/save-article";
import {
	EmailLinkPreviewAttemptClaimedEvent,
	EmailLinkPreviewDeferredToComprehensiveEvent,
	EmailLinkPreviewDeferredToRenderEvent,
} from "@packages/infra-components";
import { initSqsRecordHandler, type PublishEvent } from "@packages/infra-components/runtime";
import { deferredUnsupportedKind } from "../save-link/save-link-work";
import { terminalUnsupportedReason } from "../save-link/terminal-unsupported-reason";
import { changedFetchTarget } from "../save-link/changed-fetch-target";
import { CRAWL_FAILED_REASON, isDeferrableTransportFailure } from "../save-link/tier-1-transport-failure";
import { fetchedPreviewResult } from "./fetched-preview-result";
import { refusedAsUnsafe } from "./refused-as-unsafe";
import type { LoadPreviewAttempt } from "./load-preview-attempt";
import type { SettlePreviewAttempt } from "./settle-preview-attempt";

const logPrefix = "[EmailLinkPreviewTier1]";

type NotNeededReason = Extract<PreviewAttemptEligibility, { kind: "not-needed" }>["reason"];

const NOT_NEEDED_RESULT = {
	excluded: { kind: "unavailable", outcome: "prohibited" },
	"not-saveable": { kind: "unavailable", outcome: "prohibited" },
	"non-article-host": { kind: "unavailable", outcome: "prohibited" },
	"action-link": { kind: "unavailable", outcome: "prohibited" },
	resolved: { kind: "resolved", destination: undefined, metadata: undefined },
	"direct-success": { kind: "resolved", destination: undefined, metadata: undefined },
	terminal: { kind: "unavailable", outcome: "not-found" },
} satisfies Record<NotNeededReason, PreviewAttemptResult>;

type Tier1PreviewDecision =
	| { kind: "settle"; result: PreviewAttemptResult }
	| { kind: "render"; unsupportedReason: "blocked" | "javascript-required"; finalUrl: string | undefined }
	| { kind: "comprehensive"; finalUrl: string | undefined };

function unavailable(outcome: Exclude<PreviewAttemptOutcome, "resolved">): Tier1PreviewDecision {
	return { kind: "settle", result: { kind: "unavailable", outcome } };
}

function recheckedResult(eligibility: PreviewAttemptEligibility): PreviewAttemptResult | undefined {
	if (eligibility.kind === "eligible" || eligibility.kind === "in-flight") return undefined;
	assert(eligibility.kind === "not-needed", `an attempt held in flight cannot read ${eligibility.kind}`);
	return NOT_NEEDED_RESULT[eligibility.reason];
}

function decide(params: { linkUrl: string; fetchUrl: string; crawled: CrawlAndFinalizeResult }): Tier1PreviewDecision {
	const { linkUrl, fetchUrl, crawled } = params;
	assert(crawled.status !== "not-modified", "a preview fetch sends no conditional headers");
	if (crawled.status === "fetched") return { kind: "settle", result: fetchedPreviewResult({ linkUrl, fetchUrl, fetched: crawled }) };
	const finalUrl = changedFetchTarget({ requestedUrl: fetchUrl, finalUrl: crawled.finalUrl });
	if (crawled.status === "blocked") return { kind: "render", unsupportedReason: "blocked", finalUrl };
	if (crawled.status === "not-found") return unavailable("not-found");
	if (crawled.status === "unsupported") {
		if (terminalUnsupportedReason(crawled.unsupportedReason) !== undefined) return unavailable("unreadable");
		const kind = deferredUnsupportedKind(crawled.unsupportedReason);
		return kind === "javascript-required" ? { kind: "render", unsupportedReason: kind, finalUrl } : { kind: "comprehensive", finalUrl };
	}
	if (isDeferrableTransportFailure(crawled)) return { kind: "render", unsupportedReason: "blocked", finalUrl };
	if (refusedAsUnsafe(crawled)) return unavailable("prohibited");
	return unavailable(crawled.reason === CRAWL_FAILED_REASON ? "crawl-failed" : "unreadable");
}

function attemptFields(attempt: PreviewAttemptKey) {
	return {
		receivedAtMessageId: attempt.receivedAtMessageId,
		ordinal: attempt.ordinal,
		generation: attempt.generation,
		attemptId: attempt.attemptId,
	};
}

export function initEmailLinkPreviewTier1Handler(deps: {
	loadPreviewAttempt: LoadPreviewAttempt;
	startLinkPreviewAttempt: InboxEmailLinkStore["startLinkPreviewAttempt"];
	settlePreviewAttempt: SettlePreviewAttempt;
	hasPreviewAccess: (userId: UserId) => Promise<boolean>;
	resolveWrapperTarget: ResolveWrapperTarget;
	crawlAndFinalizeArticle: CrawlAndFinalizeArticle;
	publishEvent: PublishEvent;
	now: () => Date;
	logger: Logger;
}): Handler<SQSEvent, SQSBatchResponse> {
	const { logger } = deps;

	const previewTarget = async (url: string): Promise<string | undefined> => {
		const resolved = await deps.resolveWrapperTarget(url);
		if (resolved === undefined || "unresolved" in resolved) return isWrapperUrl(url) ? undefined : url;
		return "ownOriginal" in resolved ? url : resolved.url;
	};

	const settle = (attempt: PreviewAttemptKey, result: PreviewAttemptResult) =>
		deps.settlePreviewAttempt({ attempt, stage: "tier-1", result });

	return initSqsRecordHandler({
		definition: EmailLinkPreviewAttemptClaimedEvent,
		logger,
		failure: { message: `${logPrefix} record failed` },
		malformed: { policy: "retry" },
		handle: async (ids, record) => {
			const loaded = await deps.loadPreviewAttempt(ids);
			if (loaded.kind === "stale") {
				logger.info(`${logPrefix} attempt no longer current`, attemptFields(loaded.attempt));
				return;
			}
			const { link, attempt } = loaded;

			const started = await deps.startLinkPreviewAttempt({ attempt, messageId: record.messageId, startedAt: deps.now().toISOString() });
			if (started === "taken") {
				logger.info(`${logPrefix} attempt already started by another message`, attemptFields(attempt));
				return;
			}

			const rechecked = recheckedResult(previewAttemptEligibility({ link, now: deps.now() }));
			if (rechecked !== undefined) {
				await settle(attempt, rechecked);
				return;
			}

			if (!(await deps.hasPreviewAccess(attempt.userId))) {
				await settle(attempt, { kind: "unavailable", outcome: "not-entitled" });
				return;
			}

			const fetchUrl = await previewTarget(link.url);
			if (fetchUrl === undefined) {
				await settle(attempt, { kind: "unavailable", outcome: "tracker-unresolved" });
				return;
			}

			const crawled = await deps.crawlAndFinalizeArticle({ url: fetchUrl });
			const decision = decide({ linkUrl: link.url, fetchUrl, crawled });
			if (decision.kind === "settle") {
				await settle(attempt, decision.result);
				return;
			}

			const deferred = { ...attempt, fetchUrl, finalUrl: decision.finalUrl };
			if (decision.kind === "render") {
				await deps.publishEvent(EmailLinkPreviewDeferredToRenderEvent, { ...deferred, unsupportedReason: decision.unsupportedReason });
			} else {
				await deps.publishEvent(EmailLinkPreviewDeferredToComprehensiveEvent, deferred);
			}
			logger.info(`${logPrefix} deferred`, { ...attemptFields(attempt), to: decision.kind });
		},
	});
}
