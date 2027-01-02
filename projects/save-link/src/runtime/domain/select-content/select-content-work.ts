import assert from "node:assert";
import { setTimeout } from "node:timers/promises";
import type { Handler, SQSBatchItemFailure, SQSBatchResponse, SQSEvent, SQSRecord } from "aws-lambda";
import type { RenderCrawlDetail, SelectionSourceKind } from "@packages/infra-components";
import { type CoverageRuleModes, type SaveAttemptId, hasWrapperShape } from "@packages/domain/article";
import { blockedCauseForStatus, type CrawlFailureReason, type UserId } from "@packages/article-state-types";
import { type FetchRedditPostCard, type FetchYouTubeVideoCard, isBlockClassStatus, socialPostCardOf } from "@packages/crawl-article";
import { estimatedReadTimeFromWordCount } from "@packages/finalize-article";
import { formatErrorLogLine, type Logger } from "@packages/logger";
import { type DeepseekCallFailedLogLine, describeAiProviderError, deepseekCallFailedLogLine } from "@packages/ai-message";
import type { VerifyWrapperSource } from "@packages/save-article";
import {
	type LoadArticle,
	type SelectionConflict,
	SelectionSnapshotChangedError,
	type TransitionAndPersist,
	markCrawlAwaitingReader,
	markCrawlExhausted,
	promoteTier,
	recrawlPromoteTier,
	recrawlTieKeptCanonical,
	refreshContent,
	shownMetadataOf,
} from "@packages/domain/article-aggregate";
import type { ListAvailableTierSources, CandidateReference } from "./list-available-tier-sources";
import type { SelectMostCompleteContent } from "./select-content";
import type { WriteCanonicalContent } from "./tier-source-access.types";
import type { RecordCrawlVersion } from "./crawl-versions";
import { computeCanonicalContentHash } from "../generate-summary/compute-canonical-content-hash";
import { stripHtml } from "../generate-summary/strip-html";
import { resolveCanonicalImageUrl } from "./resolve-canonical-image-url";
import { resolveCanonicalPublishedOn } from "./resolve-canonical-published-on";
import { type LiveAttempt, type PreparedContentSelection, type SelectionMode, LONE_BODY_MIN_WORDS, initLogContentSelection, initPrepareContentSelection, isSuccessStatus } from "./prepare-content-selection";
import { markNoReadableArticle } from "./mark-no-readable-article";
import { keepUncomparableCanonical } from "./keep-uncomparable-canonical";
import { SELECT_CONTENT_MAX_RECEIVE_COUNT } from "./max-receive-count";
import { SELECT_CONTENT_TIMEOUTS } from "./timeouts";
import { ContentJudgeClaimHeldError, ContentJudgeInFlightError, initJudgeUnderLedger } from "./judge-under-ledger";
import type { RunMeteredLeg } from "../metered-leg/run-metered-leg";
import type { FindArticleContent } from "../save-link/article-content.types";
import { candidateProvenance, type PutTierSource, type VerifiedTierSource } from "@packages/tier-source";

export interface SelectContentDependencies {
	listAvailableTierSources: ListAvailableTierSources;
	selectMostCompleteContent: SelectMostCompleteContent;
	runMeteredLeg: RunMeteredLeg;
	writeCanonicalContent: WriteCanonicalContent;
	recordCrawlVersion: RecordCrawlVersion;
	loadArticle: LoadArticle;
	readCanonicalContent: FindArticleContent;
	readServedBody: (url: string) => Promise<string | undefined>;
	transitionAndPersist: TransitionAndPersist;
	resolveOriginalUrl: (url: string) => Promise<string>;
	verifyWrapperSource: VerifyWrapperSource;
	fetchYouTubeVideoCard: FetchYouTubeVideoCard;
	fetchRedditPostCard: FetchRedditPostCard;
	putTierSource: PutTierSource;
	publishRenderCrawlCommand: (command: RenderCrawlDetail) => Promise<void>;
	now: () => Date;
	logger: Logger;
	coverageRuleModes: CoverageRuleModes;
}

export type SelectContentRequest = {
	url: string;
	saveAttemptId: SaveAttemptId;
	userId?: UserId;
	liveAttempt?: LiveAttempt;
	extractedAt?: string;
} & (
	| { mode: Extract<SelectionMode, "save">; candidates?: readonly CandidateReference[] }
	| { mode: Extract<SelectionMode, "recrawl">; candidates: readonly CandidateReference[] }
	| { mode: Extract<SelectionMode, "refresh">; candidates?: readonly CandidateReference[]; refresh: { etag?: string; lastModified?: string; contentFetchedAt: string; bodyHash: string } }
);

type DecidedSelection =
	| { kind: "refused" }
	| { kind: "settled"; selection: PreparedContentSelection }
	| { kind: "committed"; selection: PreparedContentSelection; version: Parameters<RecordCrawlVersion>[0] | undefined };

const MAX_DECISION_ATTEMPTS = 3;
const DECISION_RETRY_DELAY_MS = 25;
const COMMIT_RESERVE_MS = 5_000;
const HOLDER_WAIT: HolderWait = { delayMs: 1_000, maxWaits: 15, sleep: setTimeout };

type HolderWait = { delayMs: number; maxWaits: number; sleep: (delayMs: number) => Promise<unknown> };

type JudgeLease = { judgeClaimTtlMs: number } & ({ heldClaim: "raise-ownership-anomaly" } | { heldClaim: "wait-for-holder"; holderWait: HolderWait });

function freshTierOneDisplay(params: { selection: PreparedContentSelection; candidates: readonly CandidateReference[] }) {
	const { selection } = params;
	const candidateIds = new Set(params.candidates.map((candidate) => candidate.id));
	const fresh = selection.selectionRule === "unchanged-content" && selection.selected?.tier === "tier-1"
		? selection.sources.find((source) => source.tier === "tier-1" && candidateIds.has(source.metadata.id) && !hasWrapperShape(source.metadata.sourceUrl))
		: undefined;
	return fresh === undefined
		? { kind: "row" } as const
		: { kind: "fresh", shown: shownMetadataOf(fresh.metadata) } as const;
}

function noReadableReason(params: { selection: PreparedContentSelection; saveAttemptId: SaveAttemptId; liveAttempt?: LiveAttempt; videoNotFound: boolean }): CrawlFailureReason {
	const { selection, saveAttemptId } = params;
	const detail = `no readable article candidate: ${selection.reason}`;
	if (selection.sources.some((source) => source.tier === "tier-0" && source.metadata.captureTrigger !== "automatic" && source.metadata.attemptId === saveAttemptId)) return { kind: "capture-unreadable", detail };
	const live = selection.sources.filter((source) => source.metadata.kind === "live" && source.metadata.attemptId === saveAttemptId);
	const httpStatus = live[0]?.metadata.httpStatus;
	if (httpStatus === 404 || httpStatus === 410) return { kind: "not-found", httpStatus };
	if (params.videoNotFound) return { kind: "not-found", httpStatus: 404 };
	if (httpStatus !== undefined && (httpStatus === 429 || isBlockClassStatus(httpStatus))) return { kind: "blocked", cause: blockedCauseForStatus(httpStatus) };
	if (httpStatus === undefined && params.liveAttempt?.failureReason !== undefined) return params.liveAttempt.failureReason;
	const renderedThrough = live.find((source) => source.metadata.renderedThrough !== undefined)?.metadata.renderedThrough;
	if (renderedThrough !== undefined) return { kind: "parse-error", detail: `no readable article candidate after render (${renderedThrough}): ${selection.reason}` };
	return { kind: "parse-error", detail };
}

function renderCommandForRejectedPage(params: { request: SelectContentRequest; selection: PreparedContentSelection; videoNotFound: boolean }): RenderCrawlDetail | undefined {
	const { request, selection } = params;
	const [page, ...others] = selection.sources;
	if (request.mode === "refresh" || page === undefined) return undefined;
	const { metadata } = page;
	const rendersOnce = request.candidates !== undefined &&
		request.liveAttempt?.outcome === "body" &&
		selection.selectionRule === "judge" &&
		selection.article.crawl.kind !== "ready" &&
		!params.videoNotFound &&
		others.length === 0 &&
		page.tier === "tier-1" &&
		metadata.attemptId === request.saveAttemptId &&
		metadata.renderedThrough === undefined &&
		metadata.directResourceKind === undefined &&
		!hasWrapperShape(metadata.sourceUrl) &&
		isSuccessStatus(metadata.httpStatus);
	return rendersOnce
		? { url: request.url, saveAttemptId: request.saveAttemptId, trigger: request.mode, unsupportedReason: "judged-unreadable", finalUrl: metadata.sourceUrl, userId: request.userId, candidates: [{ id: metadata.id, tier: page.tier }] }
		: undefined;
}

function liveErrorReason(httpStatus: number | undefined): CrawlFailureReason {
	if (httpStatus === 404 || httpStatus === 410) return { kind: "not-found", httpStatus };
	if (httpStatus !== undefined && (httpStatus === 429 || isBlockClassStatus(httpStatus))) return { kind: "blocked", cause: blockedCauseForStatus(httpStatus) };
	return { kind: "fetch-failed", httpStatus };
}

function keptCopyOutcome(params: { selection: PreparedContentSelection; saveAttemptId: SaveAttemptId; liveAttempt?: LiveAttempt }) {
	const { selection, liveAttempt } = params;
	const live = selection.sources.filter((source) => source.metadata.kind === "live" && source.metadata.attemptId === params.saveAttemptId);
	const errored = live.find((source) => selection.liveErrorExcludedIds.includes(source.metadata.id));
	if (errored !== undefined) return { kind: "failed", reason: liveErrorReason(errored.metadata.httpStatus) } as const;
	if (liveAttempt?.outcome === "no-body" && live.length === 0) {
		return { kind: "failed", reason: liveAttempt.failureReason ?? { kind: "fetch-failed", detail: "the live crawl returned no body" } } as const;
	}
	return { kind: "kept", comparison: "compared" } as const;
}

type FallbackCard = { selectionRule: "video-card-fallback" | "post-card-fallback" | "social-card-fallback"; served: string; siteName: string; title: string; excerpt: string; wordCount: number; sourceUrl: string; imageUrl: string | undefined; html: string };

type CardRequest = { url: string; saveAttemptId: SaveAttemptId; originalUrl: string; mode: SelectionMode; sources: readonly VerifiedTierSource[] };

function socialCardFrom(params: { sources: readonly VerifiedTierSource[]; saveAttemptId: SaveAttemptId }): FallbackCard | undefined {
	const [card] = params.sources
		.filter((source) => source.tier === "tier-1" && source.metadata.attemptId === params.saveAttemptId && isSuccessStatus(source.metadata.httpStatus))
		.flatMap(({ metadata: { sourceUrl, title, excerpt, imageUrl } }) => socialPostCardOf({ sourceUrl, title, excerpt, imageUrl }) ?? []);
	return card === undefined ? undefined : { selectionRule: "social-card-fallback", served: "social post card", siteName: card.siteName, title: card.title, excerpt: card.excerpt, wordCount: card.wordCount, sourceUrl: card.sourceUrl, imageUrl: card.imageUrl, html: card.html };
}

const CAPTION_OPENING_LENGTH = 40;
const withoutWhitespace = (text: string) => text.replace(/\s+/g, "");

function lacksPostCaption(params: { selected: VerifiedTierSource | undefined; sources: readonly VerifiedTierSource[]; saveAttemptId: SaveAttemptId }): boolean {
	const { selected } = params;
	if (selected?.tier !== "tier-1" || selected.metadata.wordCount >= LONE_BODY_MIN_WORDS) return false;
	const card = socialCardFrom(params);
	if (card === undefined) return false;
	const captionOpening = withoutWhitespace(stripHtml(card.html)).replace(/(\.\.\.|…)$/, "").slice(0, CAPTION_OPENING_LENGTH);
	return !withoutWhitespace(stripHtml(selected.html)).includes(captionOpening);
}

async function findFallbackCard(deps: SelectContentDependencies, params: CardRequest): Promise<FallbackCard | "not-found" | undefined> {
	const video = await deps.fetchYouTubeVideoCard({ url: params.originalUrl });
	if (video === "not-found") return video;
	if (video !== undefined) return { selectionRule: "video-card-fallback", served: "oEmbed video card", siteName: "YouTube", title: video.title, excerpt: video.excerpt, wordCount: 0, sourceUrl: video.watchUrl, imageUrl: video.posterUrl, html: video.html };
	const social = socialCardFrom(params);
	if (social !== undefined) return social;
	if (params.mode !== "recrawl") return undefined;
	const post = await deps.fetchRedditPostCard({ url: params.originalUrl });
	if (post !== undefined) return { selectionRule: "post-card-fallback", served: "oEmbed post card", siteName: "Reddit", title: post.title, excerpt: post.excerpt, wordCount: post.wordCount, sourceUrl: post.postUrl, imageUrl: post.posterUrl, html: post.html };
	return undefined;
}

async function recoverFallbackCard(deps: SelectContentDependencies, params: CardRequest): Promise<{ card: FallbackCard; source: VerifiedTierSource } | "not-found" | undefined> {
	const card = await findFallbackCard(deps, params);
	if (card === undefined) return undefined;
	if (card === "not-found") return card;
	const metadata = candidateProvenance({
		metadata: { title: card.title, siteName: card.siteName, excerpt: card.excerpt, wordCount: card.wordCount, estimatedReadTime: estimatedReadTimeFromWordCount(card.wordCount), imageUrl: card.imageUrl },
		html: card.html, evaluationHtml: card.html, attemptId: params.saveAttemptId, originalUrl: params.originalUrl, sourceUrl: card.sourceUrl, kind: "live", fetchedAt: deps.now().toISOString(), httpStatus: 200,
	});
	const persisted = await deps.putTierSource({ url: params.url, tier: "tier-1", html: card.html, evaluationHtml: card.html, metadata });
	return { card, source: { tier: "tier-1", html: card.html, evaluationHtml: card.html, metadata: persisted } };
}

export function initSelectContentWork(deps: SelectContentDependencies) {
	return initSelectContentWorkUnderLease(deps, { judgeClaimTtlMs: SELECT_CONTENT_TIMEOUTS.sqsVisibilitySeconds * 1000, heldClaim: "wait-for-holder", holderWait: HOLDER_WAIT });
}

export function initSelectContentWorkUnderLease(deps: SelectContentDependencies, lease: JudgeLease) {
	const judge = initJudgeUnderLedger({ selectMostCompleteContent: deps.selectMostCompleteContent, runMeteredLeg: deps.runMeteredLeg, claimTtlMs: lease.judgeClaimTtlMs, heldClaim: lease.heldClaim });
	const prepare = initPrepareContentSelection({ ...deps, judge });
	const logContentSelection = initLogContentSelection(deps);
	const decideAndCommit = async (params: SelectContentRequest & { claimId: string; beforeProviderCall?: () => void }): Promise<DecidedSelection> => {
		const prepared = await prepare(params);
		if (prepared.outcome === "refused") {
			deps.logger.info("[RefreshContentExtracted] refused", { url: params.url, saveAttemptId: params.saveAttemptId, reason: prepared.reason, rowFetchedAt: prepared.article.freshness.contentFetchedAt, extractedAt: params.extractedAt });
			return { kind: "refused" };
		}
		const keepRow = params.liveAttempt?.outcome === "deferred" || prepared.legacyCanonicalWithheld;
		const uncomparable = prepared.committedBody === "uncomparable";
		const postWithoutCaption = lacksPostCaption({ selected: prepared.selected, sources: prepared.sources, saveAttemptId: params.saveAttemptId });
		const nothingReadable = (prepared.selected === undefined || postWithoutCaption) && !keepRow && !uncomparable && prepared.selectionRule !== "judge-deferred";
		const cardLookup = nothingReadable ? await recoverFallbackCard(deps, { url: params.url, saveAttemptId: params.saveAttemptId, originalUrl: prepared.originalUrl, mode: params.mode, sources: prepared.sources }) : undefined;
		const recovered = cardLookup === "not-found" ? undefined : cardLookup;
		const selection: PreparedContentSelection = recovered === undefined ? prepared : {
			...prepared, selected: recovered.source, outcome: "selected", selectionRule: recovered.card.selectionRule, sources: [...prepared.sources, recovered.source],
			readableIds: new Set([...prepared.readableIds, recovered.source.metadata.id]), reason: `${postWithoutCaption ? "the chosen page lacks the post's caption" : "no readable candidate"} (${prepared.reason}); served the ${recovered.card.served}`,
		};
		const expected = selection.article.contentSelection;
		const source = selection.selected;
		if (source === undefined) {
			if (!keepRow && uncomparable) {
				const kept = params.mode === "refresh" ? { mode: params.mode, refreshed: params.refresh } : { mode: params.mode };
				await deps.transitionAndPersist(keepUncomparableCanonical, { url: params.url, input: { saveAttemptId: params.saveAttemptId, ...kept }, selectionExpected: { snapshot: expected } });
			} else if (!keepRow && selection.selectionRule === "judge-deferred") {
				await deps.transitionAndPersist(markCrawlAwaitingReader, { url: params.url, input: { deferredLeg: "content-judge", saveAttemptId: params.saveAttemptId, withdrawal: "verified-unpublished" }, selectionExpected: { snapshot: expected } });
			} else if (nothingReadable) {
				const renderCommand = renderCommandForRejectedPage({ request: params, selection, videoNotFound: cardLookup === "not-found" });
				if (renderCommand !== undefined) {
					await deps.publishRenderCrawlCommand(renderCommand);
					deps.logger.info("[SelectContent] handed a rejected page to the render tier", { url: params.url, saveAttemptId: params.saveAttemptId, trigger: renderCommand.trigger, reason: selection.reason });
					return { kind: "settled", selection };
				}
				await deps.transitionAndPersist(markNoReadableArticle, { url: params.url, input: { reason: noReadableReason({ selection, saveAttemptId: params.saveAttemptId, liveAttempt: params.liveAttempt, videoNotFound: cardLookup === "not-found" }), saveAttemptId: params.saveAttemptId }, selectionExpected: { snapshot: expected } });
			}
			return { kind: "settled", selection };
		}
		const canonicalContentHash = computeCanonicalContentHash(source.html);
		const crawledAt = deps.now().toISOString();
		const metadata = { ...source.metadata, imageUrl: resolveCanonicalImageUrl({ winner: source, candidates: selection.sources }), publishedOn: resolveCanonicalPublishedOn({ winner: source, candidates: selection.sources }) };
		const display = selection.outcome === "retained" ? { kind: "row" } as const : { kind: "candidate" } as const;
		const canonicalCommit = { ...(await deps.writeCanonicalContent({ url: params.url, source })), originalUrl: selection.originalUrl, expected };
		if (params.mode === "recrawl" && selection.outcome === "retained") {
			await deps.transitionAndPersist(recrawlTieKeptCanonical, { url: params.url, input: { now: crawledAt, publishedOn: metadata.publishedOn, display: freshTierOneDisplay({ selection, candidates: params.candidates }), saveAttemptId: params.saveAttemptId, attemptOutcome: keptCopyOutcome({ selection, saveAttemptId: params.saveAttemptId, liveAttempt: params.liveAttempt }) }, canonicalCommit });
		} else if (params.mode === "recrawl") {
			await deps.transitionAndPersist(recrawlPromoteTier, {
				url: params.url,
				input: { winnerTier: source.tier, metadata, estimatedReadTime: source.metadata.estimatedReadTime, contentFetchedAt: crawledAt, now: crawledAt, canonicalContentHash, saveAttemptId: params.saveAttemptId },
				canonicalCommit,
			});
		} else if (params.mode === "refresh") {
			await deps.transitionAndPersist(refreshContent, {
				url: params.url,
				input: { display, metadata, freshness: params.refresh, estimatedReadTime: source.metadata.estimatedReadTime, now: crawledAt, canonicalContentHash },
				canonicalCommit,
			});
		} else {
			await deps.transitionAndPersist(promoteTier, {
				url: params.url,
				input: { tier: source.tier, display, metadata, estimatedReadTime: source.metadata.estimatedReadTime, contentFetchedAt: crawledAt, now: crawledAt, canonicalChanged: expected?.tier !== source.tier, canonicalContentHash },
				canonicalCommit,
			});
		}
		const freshWinner = source.metadata.attemptId === params.saveAttemptId;
		const changedBody = (selection.outcome === "selected" && (expected?.tier !== source.tier || canonicalContentHash !== selection.article.freshness.canonicalContentHash)) || (selection.outcome === "retained" && freshWinner);
		return { kind: "committed", selection, version: changedBody ? { url: params.url, crawledAt: params.extractedAt ?? crawledAt, authorUserId: source.metadata.authorUserId, canonicalCommit } : undefined };
	};
	const decideWithinBudget = async (params: SelectContentRequest & { claimId: string; remainingTimeMs: () => number }): Promise<DecidedSelection> => {
		const conflicts: SelectionConflict[] = [];
		let holderWaits = 0;
		const judgeCallNeedsMs = SELECT_CONTENT_TIMEOUTS.deepseekMs + COMMIT_RESERVE_MS;
		const beforeProviderCall = () => {
			const remainingMs = params.remainingTimeMs();
			if (remainingMs < judgeCallNeedsMs) {
				throw new Error(`[SelectContent] ${remainingMs} ms left on a re-decided selection (snapshot conflicts: ${conflicts.join(", ")}; waits for another delivery's judge: ${holderWaits}); a fresh content judge call needs ${judgeCallNeedsMs} ms`);
			}
		};
		for (;;) {
			try {
				const decided = await decideAndCommit({ ...params, beforeProviderCall: conflicts.length === 0 && holderWaits === 0 ? undefined : beforeProviderCall });
				if (conflicts.length > 0) deps.logger.info("[SelectContent] recovered a changed selection snapshot", { url: params.url, saveAttemptId: params.saveAttemptId, conflicts, attempts: conflicts.length + 1 });
				if (holderWaits > 0) deps.logger.info("[SelectContent] decided after waiting for another delivery's content judge", { url: params.url, saveAttemptId: params.saveAttemptId, holderWaits });
				return decided;
			} catch (error) {
				if (error instanceof ContentJudgeInFlightError) {
					assert(lease.heldClaim === "wait-for-holder", "only a lease that waits for the holder sees an in-flight content judge");
					const { delayMs, maxWaits, sleep } = lease.holderWait;
					if (holderWaits >= maxWaits || params.remainingTimeMs() < judgeCallNeedsMs + delayMs) {
						deps.logger.info("[SelectContent] stopped waiting for another delivery's content judge", { url: params.url, saveAttemptId: params.saveAttemptId, holderWaits });
						throw error;
					}
					holderWaits += 1;
					await sleep(delayMs);
					continue;
				}
				if (!(error instanceof SelectionSnapshotChangedError) || conflicts.length + 1 >= MAX_DECISION_ATTEMPTS || params.remainingTimeMs() < COMMIT_RESERVE_MS + DECISION_RETRY_DELAY_MS) throw error;
				conflicts.push(error.conflict);
				await setTimeout(DECISION_RETRY_DELAY_MS);
			}
		}
	};
	return async (params: SelectContentRequest & { claimId: string; remainingTimeMs: () => number }): Promise<void> => {
		const decided = await decideWithinBudget(params);
		if (decided.kind === "refused") return;
		if (decided.kind === "committed" && decided.version !== undefined) await deps.recordCrawlVersion(decided.version);
		logContentSelection({ saveAttemptId: params.saveAttemptId, selection: decided.selection, liveAttempt: params.liveAttempt });
	};
}

export type SelectionSourcePolicy = {
	sourceKind: SelectionSourceKind;
	tag: string;
	feature: "select-most-complete-content" | "recrawl-content-extracted" | "refresh-content-extracted" | "reselect-after-removal";
	onExhaustion: "mark-crawl-exhausted" | "keep-row";
	toRequest: (detail: unknown, workId: string) => SelectContentRequest;
};

export type SelectionRecordDependencies = SelectContentDependencies & { deepseekCallFailedLog: Logger.Typed<DeepseekCallFailedLogLine> };

export type SelectContentWork = ReturnType<typeof initSelectContentWork>;

export async function selectRecord(params: {
	deps: SelectionRecordDependencies;
	selectContent: SelectContentWork;
	policy: SelectionSourcePolicy;
	toRequest: () => SelectContentRequest;
	record: SQSRecord;
	remainingTimeMs: () => number;
	logFields: Record<string, unknown>;
}): Promise<SQSBatchItemFailure | undefined> {
	const { deps, policy, record } = params;
	let failedRequest: Pick<SelectContentRequest, "url" | "saveAttemptId"> | undefined;
	try {
		const request = params.toRequest();
		failedRequest = request;
		await params.selectContent({ ...request, claimId: record.messageId, remainingTimeMs: params.remainingTimeMs });
		return undefined;
	} catch (error) {
		if (error instanceof ContentJudgeClaimHeldError) {
			deps.logger.error(`[${policy.tag}] ownership anomaly: another owner holds the content judge`, {
				...params.logFields,
				url: error.url,
				claimTtlMs: error.claimTtlMs,
			});
			return { itemIdentifier: record.messageId };
		}
		deps.logger.error(`[${policy.tag}] record failed`, { ...params.logFields, error });
		const receiveCount = Number(record.attributes.ApproximateReceiveCount);
		const failure = describeAiProviderError(error);
		if (failure.kind !== "unknown") {
			deps.deepseekCallFailedLog.error(deepseekCallFailedLogLine({
				feature: policy.feature,
				failure,
				receiveCount,
				messageId: record.messageId,
				ids: {},
			}));
		}
		if (policy.onExhaustion === "mark-crawl-exhausted" && failedRequest !== undefined && receiveCount >= SELECT_CONTENT_MAX_RECEIVE_COUNT) {
			const recordUrl = failedRequest.url;
			try {
				await deps.transitionAndPersist(markCrawlExhausted, {
					url: recordUrl,
					input: { reason: { kind: "exhausted-retries", receiveCount } as const, receiveCount, saveAttemptId: failedRequest.saveAttemptId },
				});
				deps.logger.error(formatErrorLogLine({
					message: `[${policy.tag}] dead-lettered after ${receiveCount} receives (messageId ${record.messageId}); marking crawl exhausted`,
					url: recordUrl,
					now: deps.now,
				}));
			} catch (markError) {
				deps.logger.error(formatErrorLogLine({
					message: `[${policy.tag}] exhausted-mark record failed on receive ${receiveCount} (messageId ${record.messageId})`,
					url: recordUrl,
					error: markError instanceof Error ? markError : new Error(String(markError)),
					now: deps.now,
				}));
			}
		}
		return { itemIdentifier: record.messageId };
	}
}

export function initSelectionQueueHandler(policy: SelectionSourcePolicy): (deps: SelectionRecordDependencies) => Handler<SQSEvent, SQSBatchResponse> {
	return (deps) => {
		const selectContent = initSelectContentWork(deps);
		return async (event, context) => {
			const batchItemFailures: SQSBatchItemFailure[] = [];
			for (const record of event.Records) {
				const failure = await selectRecord({
					deps,
					selectContent,
					policy,
					toRequest: () => policy.toRequest(JSON.parse(record.body).detail, record.messageId),
					record,
					remainingTimeMs: () => context.getRemainingTimeInMillis(),
					logFields: { messageId: record.messageId },
				});
				if (failure !== undefined) batchItemFailures.push(failure);
			}
			return { batchItemFailures };
		};
	};
}
