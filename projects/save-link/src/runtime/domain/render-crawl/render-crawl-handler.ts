import assert from "node:assert";
import { createHash } from "node:crypto";
import type { Handler, SQSBatchResponse, SQSEvent } from "aws-lambda";
import type { PrepareArticleIdentity, VerifyWrapperSource } from "@packages/save-article";
import { initCrawlAndFinalizeArticle, type FinalizeArticle } from "@packages/finalize-article";
import type { Logger } from "@packages/logger";
import { type CrawlArticle, type CrawlUnsupportedReason, type DeferredPdf, isPDF, MAX_HTML_BYTES, parseRedditPostUrl } from "@packages/crawl-article";
import { initSqsRecordHandler, type PublishEvent } from "@packages/infra-components/runtime";
import {
	type TransitionAndPersist,
	markCrawlAwaitingReader,
	markCrawlBlocked,
	markCrawlExhausted,
	markCrawlUnsupported,
} from "@packages/domain/article-aggregate";
import { CandidateIdSchema } from "@packages/domain/article";
import { blockedCauseForStatus, ContentTierSchema } from "@packages/article-state-types";
import type {
	ClaimMeteredLeg,
	PaidLegPermit,
	ReleaseMeteredLeg,
	SettleMeteredLeg,
} from "@packages/provider-contracts/metered-leg-ledger";
import { z } from "zod";
import { ComprehensiveCrawlCommand, RenderCrawlCommand, type LogCrawlOutcome, type LogParseError } from "@packages/infra-components";
import { initCrawlArchiveCapture } from "../save-link/crawl-archive-capture";
import { deferJavascriptShells } from "../save-link/javascript-shell";
import { terminalUnsupportedReason } from "../save-link/terminal-unsupported-reason";
import type { MarkCrawlStage } from "../../domain/crawl-article-state/crawl-stage.types";
import type { ConsumePaidCrawlBudget } from "../comprehensive-crawl/paid-crawl-budget.types";
import type { StagePdfToS3 } from "../article-parser/pdf-page-ocr-invoker.types";
import type { PutTierSource } from "@packages/tier-source";
import type { UpdateFetchTimestamp } from "../save-link/update-fetch-timestamp-handler";
import type { ReadTierSnapshot } from "../crawl-article-state/read-tier-snapshot";
import {
	type CrawlTermination,
	type DeferredCrawlContext,
	initCommitDeferredCrawl,
} from "../crawl-article-state/commit-deferred-crawl";
import type { AdoptCanonicalIdentity } from "../save-link/adopt-canonical-identity";
import type { BrowserEgress, RenderOutcome, RenderPage, ResidentialEgress, WebUnlockerEgress } from "./render-page.types";
import {
	type Escalation,
	type FetchLegReport,
	type LadderRender,
	type ProxiedFetchAttempt,
	type RenderCommit,
	type RenderLadderLegs,
	type RenderLegReport,
	runRenderLadder,
} from "./render-ladder";
import { initRenderLegLedger } from "./render-leg-ledger";
import { renderInChromeWhenUnopened } from "./render-in-chrome-when-unopened";
import { type OnViewLadderResult, renderResidentiallyOnView } from "./render-residentially-on-view";
import type { ProxiedRenderLeg, ReportProxiedRenderAttempt } from "./report-proxied-render-attempt";
import { settlesArticleIdentityRefusals, verifiedArticleIdentity } from "../save-link/article-identity-policy";
import { CRAWL_COMMAND_MAX_RECEIVE_COUNT } from "../save-link/max-receive-count";

const PROXIED_RENDER_LEG: Record<Exclude<BrowserEgress["kind"], "direct">, ProxiedRenderLeg> = {
	residential: "residential-per-gb",
	"web-unlocker": "web-unlocker-render",
};

function withoutResourceHosts({ resourceHosts: _resourceHosts, ...outcome }: RenderOutcome) {
	return outcome;
}

const loggedLeg = (report: RenderLegReport) => (report.kind === "skipped" ? report : withoutResourceHosts(report));

type Unrendered = Extract<OnViewLadderResult, { kind: "unrendered" }>;

const RecordedCandidateSchema = z.object({ id: CandidateIdSchema, tier: ContentTierSchema });

export function initRenderCrawlHandler(deps: {
	resolveOriginalUrl: (url: string) => Promise<string>;
	prepareArticleIdentity: PrepareArticleIdentity;
	findAdoptedFetchUrl: (url: string) => Promise<string | undefined>;
	verifyWrapperSource: VerifyWrapperSource;
	crawlArticle: CrawlArticle;
	proxiedCrawlArticle: CrawlArticle;
	finalizeArticle: FinalizeArticle;
	putTierSource: PutTierSource;
	updateFetchTimestamp: UpdateFetchTimestamp;
	transitionAndPersist: TransitionAndPersist;
	markCrawlStage: MarkCrawlStage;
	stagePdf: StagePdfToS3;
	consumeRenderCrawlBudget: ConsumePaidCrawlBudget;
	claimMeteredLeg: ClaimMeteredLeg;
	settleMeteredLeg: SettleMeteredLeg;
	releaseMeteredLeg: ReleaseMeteredLeg;
	adoptCanonicalIdentity: AdoptCanonicalIdentity;
	publishEvent: PublishEvent;
	renderPage: RenderPage;
	renderInChrome: RenderPage;
	residentialEgress: (permit: PaidLegPermit) => ResidentialEgress;
	webUnlockerEgress: WebUnlockerEgress;
	reportProxiedRenderAttempt: ReportProxiedRenderAttempt;
	now: () => Date;
	logger: Logger;
	logParseError: LogParseError;
	logCrawlOutcome: LogCrawlOutcome;
	readTierSnapshot: ReadTierSnapshot;
}): Handler<SQSEvent, SQSBatchResponse> {
	const { logger, logParseError, transitionAndPersist } = deps;
	const logPrefix = "[RenderCrawlCommand]";

	const crawlArchiveCapture = initCrawlArchiveCapture({
		crawlAndFinalizeArticle: initCrawlAndFinalizeArticle({ crawlArticle: deps.crawlArticle, finalizeArticle: deps.finalizeArticle }),
		putTierSource: deps.putTierSource,
		readTierSnapshot: deps.readTierSnapshot,
		logCrawlOutcome: deps.logCrawlOutcome,
		publishEvent: deps.publishEvent,
		logger,
		now: deps.now,
		verifyWrapperSource: deps.verifyWrapperSource,
	});

	const {
		commitFetchedBody,
		commitReadableBody,
		resolveUnreadable,
		resolveBudgetExhausted,
		resolveBlocked,
		publishArchiveComparison,
		emitTier1FailureOutcome,
	} = initCommitDeferredCrawl({
		resolveOriginalUrl: deps.resolveOriginalUrl,
		finalizeArticle: deps.finalizeArticle,
		putTierSource: deps.putTierSource,
		updateFetchTimestamp: deps.updateFetchTimestamp,
		transitionAndPersist,
		markCrawlStage: deps.markCrawlStage,
		adoptCanonicalIdentity: deps.adoptCanonicalIdentity,
		publishEvent: deps.publishEvent,
		now: deps.now,
		logger,
		logParseError,
		logCrawlOutcome: deps.logCrawlOutcome,
		readTierSnapshot: deps.readTierSnapshot,
		logPrefix,
	});

	const proxiedCrawlAndFinalize = deferJavascriptShells({
		crawlAndFinalizeArticle: initCrawlAndFinalizeArticle({ crawlArticle: deps.proxiedCrawlArticle, finalizeArticle: deps.finalizeArticle }),
	});

	const backOffRefresh = async (ctx: DeferredCrawlContext): Promise<void> => {
		if (ctx.trigger !== "refresh") return;
		await deps.updateFetchTimestamp({
			url: ctx.url,
			contentFetchedAt: deps.now().toISOString(),
			bodyHash: ctx.previousBodyHash,
		});
	};

	const stageDeferredPdf = async (deferred: { pdf: DeferredPdf | undefined; finalUrl: string | undefined }) => {
		if (deferred.pdf === undefined) return undefined;
		const { key } = await deps.stagePdf(deferred.pdf.buffer);
		return {
			key,
			httpStatus: deferred.pdf.httpStatus,
			finalUrl: deferred.finalUrl,
			etag: deferred.pdf.etag,
			lastModified: deferred.pdf.lastModified,
		};
	};

	const settleProxiedUnsupported = async (
		unsupported: { reason: CrawlUnsupportedReason | undefined; deferredPdf: DeferredPdf | undefined; finalUrl: string | undefined },
		ctx: DeferredCrawlContext,
	): Promise<ProxiedFetchAttempt> => {
		const { url } = ctx;
		const { reason } = unsupported;
		if (reason?.kind === "javascript-required") return { kind: "no-body", outcome: reason.kind };
		const terminalReason = terminalUnsupportedReason(reason);
		if (terminalReason === undefined) {
			const stagedPdf = await stageDeferredPdf({ pdf: unsupported.deferredPdf, finalUrl: unsupported.finalUrl });
			await deps.markCrawlStage({ url, stage: "comprehensive-fetching" });
			await deps.publishEvent(ComprehensiveCrawlCommand, {
				url,
				userId: ctx.userId,
				trigger: ctx.trigger,
				previousBodyHash: ctx.previousBodyHash,
				saveAttemptId: ctx.saveAttemptId,
				candidates: ctx.candidates,
				...(stagedPdf !== undefined ? { stagedPdf } : {}),
			});
			logger.info(`${logPrefix} proxied fetch deferred to comprehensive crawl`, {
				url,
				unsupportedReason: reason?.kind,
				stagedPdfKey: stagedPdf?.key,
			});
			return { kind: "settled" };
		}
		if (ctx.candidates !== undefined) {
			await publishArchiveComparison({ ...ctx, recrawl: ctx.trigger === "recrawl", candidates: ctx.candidates });
		} else {
			await emitTier1FailureOutcome({ url });
			await transitionAndPersist(markCrawlUnsupported, { url, input: { reason: terminalReason, saveAttemptId: ctx.saveAttemptId } });
		}
		await backOffRefresh(ctx);
		return { kind: "settled" };
	};

	const resumableTarget = async (params: { url: string; observedUrl: string | undefined }): Promise<string | undefined> => {
		if (params.observedUrl === undefined) return undefined;
		const pinned = await deps.findAdoptedFetchUrl(params.url);
		return pinned === undefined ? params.observedUrl : undefined;
	};

	const fetchThroughWebUnlocker = async (
		ctx: DeferredCrawlContext,
		target: { fetchUrl: string; resumedAt: string | undefined },
		_permit: PaidLegPermit,
	): Promise<ProxiedFetchAttempt> => {
		const { url } = ctx;
		const result = await proxiedCrawlAndFinalize({
			url: target.fetchUrl,
			writeContext: { url, attemptId: ctx.saveAttemptId },
			retainResponseBody: true,
		});
		if (result.status === "unsupported") {
			return settleProxiedUnsupported(
				{ reason: result.unsupportedReason, deferredPdf: result.deferredPdf, finalUrl: result.finalUrl ?? target.resumedAt },
				ctx,
			);
		}
		if (result.status === "failed" && isPDF({ pathname: new URL(target.fetchUrl).pathname })) {
			return settleProxiedUnsupported({ reason: undefined, deferredPdf: undefined, finalUrl: undefined }, ctx);
		}
		if (result.status !== "fetched") return { kind: "no-body", outcome: result.status };
		const httpStatus = result.httpStatus ?? 0;
		if (result.parseFailure !== undefined || httpStatus < 200 || httpStatus >= 300) return { kind: "no-body", outcome: "unreadable" };
		assert(result.evaluationHtml !== undefined, "a retained proxied fetch carries its response body");
		const fetched = {
			etag: result.etag,
			lastModified: result.lastModified,
			bodyHash: result.bodyHash,
			finalUrl: result.finalUrl ?? target.resumedAt,
			httpStatus,
			renderedThrough: "web-unlocker-fetch" as const,
		};
		const { directResourceKind } = result.article.metadata;
		const committed = await commitReadableBody(
			directResourceKind === "image"
				? { ...fetched, html: result.article.html, mediaType: "image" }
				: directResourceKind === "plain-text"
					? { ...fetched, html: result.evaluationHtml, mediaType: "plain-text", plainText: result.evaluationHtml }
					: directResourceKind === "feed"
						? { ...fetched, html: result.evaluationHtml, mediaType: "feed" }
						: { ...fetched, html: result.evaluationHtml },
			ctx,
		);
		if (committed.via === "unreadable") return { kind: "no-body", outcome: "unreadable" };
		logger.info(`${logPrefix} fetched`, { url, fetchedThrough: "web-unlocker-fetch", httpStatus });
		return { kind: "committed", candidate: committed.candidate };
	};

	const settleTooLarge = async (render: LadderRender, ctx: DeferredCrawlContext): Promise<void> => {
		const { url } = ctx;
		if (ctx.candidates !== undefined) {
			await publishArchiveComparison({ ...ctx, recrawl: ctx.trigger === "recrawl", candidates: ctx.candidates });
			return;
		}
		const bytes = Buffer.byteLength(render.html);
		logParseError({
			url,
			reason: `crawl-unsupported: content body too large after render (${render.renderedThrough}): ${bytes} bytes (cap ${MAX_HTML_BYTES.bytes} bytes)`,
		});
		await emitTier1FailureOutcome({ url });
		await transitionAndPersist(markCrawlUnsupported, { url, input: { reason: { kind: "content-too-large", bytes }, saveAttemptId: ctx.saveAttemptId } });
	};

	const commitRender = async (render: LadderRender, escalation: Escalation, ctx: DeferredCrawlContext): Promise<RenderCommit> => {
		const { url } = ctx;
		const { renderedThrough } = render;
		logger.info(`${logPrefix} rendered`, { url, renderedThrough, httpStatus: render.httpStatus, requests: render.requests, botChecks: render.botChecks });
		const proxiedLeg = renderedThrough === "direct-egress" ? undefined : renderedThrough;
		if (Buffer.byteLength(render.html) > MAX_HTML_BYTES.bytes) {
			if (proxiedLeg !== undefined) deps.reportProxiedRenderAttempt({ outcome: render, readability: "unknown", saveAttemptId: ctx.saveAttemptId, renderedThrough: proxiedLeg });
			await settleTooLarge(render, ctx);
			await backOffRefresh(ctx);
			return { kind: "settled" };
		}
		const body = {
			html: render.html,
			bodyHash: createHash("sha256").update(render.html).digest("hex"),
			finalUrl: render.finalUrl,
			httpStatus: render.httpStatus,
			renderedThrough,
		};
		const committed = escalation === "available" ? await commitReadableBody(body, ctx) : await commitFetchedBody(body, ctx);
		if (proxiedLeg !== undefined) {
			const readability = committed.via === "deferred-to-event" && committed.readable ? "readable" : "unreadable";
			deps.reportProxiedRenderAttempt({ outcome: render, readability, saveAttemptId: ctx.saveAttemptId, renderedThrough: proxiedLeg });
		}
		if (committed.via !== "unreadable") return { kind: "committed", candidate: committed.candidate };
		const detail = `no readable article after render (${renderedThrough}): ${committed.reason}`;
		if (escalation === "available") return { kind: "unreadable", detail };
		await resolveUnreadable({ url, detail, saveAttemptId: ctx.saveAttemptId });
		await backOffRefresh(ctx);
		return { kind: "settled" };
	};

	const legDetail = (report: Exclude<RenderLegReport | FetchLegReport, { kind: "blocked" }>): string =>
		report.kind === "skipped" ? `skipped (${report.reason})` : report.kind === "no-body" ? report.outcome : report.detail;
	const chromeDetail = (report: RenderLegReport): string => (report.kind === "blocked" ? `blocked with HTTP ${report.httpStatus}` : legDetail(report));

	const settleWithoutBody = async (rendered: Unrendered, ctx: DeferredCrawlContext, receiveCount: number, paidLegDeferred: boolean): Promise<CrawlTermination> => {
		const { url } = ctx;
		if (ctx.candidates !== undefined) return publishArchiveComparison({ ...ctx, recrawl: ctx.trigger === "recrawl", candidates: ctx.candidates });
		const { direct, residential, webUnlockerFetch, webUnlockerRender, chrome, residentialOnView } = rendered;
		const blockedLeg = [residentialOnView, webUnlockerRender, residential, direct].find((leg) => leg.kind === "blocked");
		if (!paidLegDeferred && ctx.trigger === "recrawl" && parseRedditPostUrl(url) !== undefined && blockedLeg?.kind === "blocked") {
			return publishArchiveComparison({ ...ctx, recrawl: true, candidates: [], failureReason: { kind: "blocked", cause: blockedCauseForStatus(blockedLeg.httpStatus) } });
		}
		if (residentialOnView.kind === "blocked") return resolveBlocked({ url, httpStatus: residentialOnView.httpStatus, saveAttemptId: ctx.saveAttemptId });
		if (webUnlockerRender.kind === "blocked") return resolveBlocked({ url, httpStatus: webUnlockerRender.httpStatus, saveAttemptId: ctx.saveAttemptId });
		if (residential.kind === "blocked") return resolveBlocked({ url, httpStatus: residential.httpStatus, saveAttemptId: ctx.saveAttemptId });
		if (direct.kind === "blocked") return resolveBlocked({ url, httpStatus: direct.httpStatus, saveAttemptId: ctx.saveAttemptId });
		if (webUnlockerRender.kind === "skipped" && webUnlockerRender.reason === "deferred") {
			logger.info(JSON.stringify({ level: "INFO", event: "paid-render-deferred", url, saveAttemptId: ctx.saveAttemptId, awaiting: "render-web-unlocker-render" }));
			await emitTier1FailureOutcome({ url });
			await transitionAndPersist(markCrawlBlocked, { url, input: { reason: { kind: "blocked", cause: "edge-block" }, saveAttemptId: ctx.saveAttemptId } });
			return { via: "committed-in-process" };
		}
		const renderLegs = [residentialOnView, webUnlockerRender, residential, direct];
		const detail = [
			`render-failed: direct-egress: ${legDetail(direct)}`,
			`residential-per-gb: ${legDetail(residential)}`,
			`web-unlocker-fetch: ${legDetail(webUnlockerFetch)}`,
			`web-unlocker-render: ${legDetail(webUnlockerRender)}`,
			`direct-chrome: ${chromeDetail(chrome)}`,
			`residential-on-view: ${legDetail(residentialOnView)}`,
		].join("; ");
		const latestStatus = renderLegs.find((leg) => leg.kind === "failed" && leg.httpStatus !== undefined);
		const httpStatus = latestStatus?.kind === "failed" ? latestStatus.httpStatus : undefined;
		logger.warn(JSON.stringify({
			level: "WARN", event: "render-crawl-exhausted", url, saveAttemptId: ctx.saveAttemptId, detail, httpStatus,
		}));
		await emitTier1FailureOutcome({ url });
		await transitionAndPersist(markCrawlExhausted, {
			url,
			input: { reason: { kind: "fetch-failed", detail, httpStatus }, receiveCount, saveAttemptId: ctx.saveAttemptId },
		});
		return { via: "committed-in-process" };
	};

	const resolveLadder = async (rendered: OnViewLadderResult, ctx: DeferredCrawlContext, receiveCount: number): Promise<void> => {
		const { url } = ctx;
		if (rendered.kind === "settled") {
			logger.info(`${logPrefix} ladder settled`, { url, saveAttemptId: ctx.saveAttemptId, settledThrough: rendered.settledThrough, residentialSkipped: rendered.residentialSkipped });
			return;
		}
		if (rendered.kind === "in-flight") {
			logger.info(`${logPrefix} leg in flight under another message`, { url, leg: rendered.leg });
			return;
		}
		if (rendered.kind === "recorded") {
			const candidate = RecordedCandidateSchema.parse(JSON.parse(rendered.outcome));
			logger.info(`${logPrefix} replaying a settled render leg`, { url, leg: rendered.leg });
			await publishArchiveComparison({ ...ctx, recrawl: ctx.trigger === "recrawl", candidates: [...(ctx.candidates ?? []), candidate] });
			return;
		}
		if (rendered.kind === "deferred") {
			logger.info(JSON.stringify({ level: "INFO", event: "paid-render-deferred", url, saveAttemptId: ctx.saveAttemptId, awaiting: rendered.awaiting, direct: rendered.direct, chrome: loggedLeg(rendered.chrome) }));
			if (ctx.candidates !== undefined) {
				await publishArchiveComparison({ ...ctx, recrawl: ctx.trigger === "recrawl", candidates: ctx.candidates });
				return;
			}
			await transitionAndPersist(markCrawlAwaitingReader, {
				url,
				input: { deferredLeg: rendered.awaiting, saveAttemptId: ctx.saveAttemptId, withdrawal: "unless-published" },
			});
			return;
		}
		if (rendered.kind === "budget-exhausted") {
			logger.warn(JSON.stringify({ level: "WARN", event: "render-crawl-budget-exhausted", url, saveAttemptId: ctx.saveAttemptId, gate: rendered.gate, direct: withoutResourceHosts(rendered.direct) }));
			await resolveBudgetExhausted(ctx);
			await backOffRefresh(ctx);
			return;
		}
		const { direct, residential, webUnlockerFetch, webUnlockerRender, chrome, residentialOnView } = rendered;
		const paidLegDeferred = [residential, webUnlockerFetch, webUnlockerRender].some((leg) => leg.kind === "skipped" && leg.reason === "deferred");
		const legReport = {
			message: `${logPrefix} not rendered on any leg`,
			saveAttemptId: ctx.saveAttemptId,
			url,
			direct: withoutResourceHosts(direct),
			residential: loggedLeg(residential),
			webUnlockerFetch,
			webUnlockerRender: loggedLeg(webUnlockerRender),
			chrome: loggedLeg(chrome),
			residentialOnView: loggedLeg(residentialOnView),
		};
		if (paidLegDeferred) logger.info(JSON.stringify({ level: "INFO", event: "paid-render-deferred-leg-report", ...legReport }));
		else logger.warn(JSON.stringify({ level: "WARN", event: "render-leg-report", ...legReport }));
		const outOfTime = Object.entries({ residential, webUnlockerFetch, webUnlockerRender, chrome, residentialOnView })
			.filter(([, report]) => report.kind === "skipped" && report.reason === "time-exhausted")
			.map(([leg]) => leg);
		if (outOfTime.length > 0) logger.warn(`${logPrefix} render ladder ran out of time`, { url, skippedLegs: outOfTime });
		await settleWithoutBody(rendered, ctx, receiveCount, paidLegDeferred);
		await backOffRefresh(ctx);
	};

	return (event, context, callback) =>
		initSqsRecordHandler({
			definition: RenderCrawlCommand,
			logger,
			failure: { message: `${logPrefix} record failed` },
			malformed: { policy: "retry" },
			handle: settlesArticleIdentityRefusals({ transitionAndPersist, logger, logPrefix, maxReceiveCount: CRAWL_COMMAND_MAX_RECEIVE_COUNT }, async (detail, record) => {
				const { url, userId, trigger, saveAttemptId, previousBodyHash, unsupportedReason, finalUrl } = detail;
				const identity = verifiedArticleIdentity({ url, identity: await deps.prepareArticleIdentity(url) });
				let candidates = detail.candidates;
				if (candidates === undefined && trigger !== "refresh" && identity.contentSourceUrl !== undefined) {
					const capture = await crawlArchiveCapture({
						url,
						captureUrl: identity.contentSourceUrl,
						sourceOriginalUrl: identity.sourceOriginalUrl,
						saveAttemptId,
					});
					candidates = capture === undefined ? [] : [capture];
				}

				const ctx: DeferredCrawlContext = {
					url,
					originalUrl: identity.originalUrl,
					saveAttemptId,
					candidates,
					judgeReads: unsupportedReason === "judged-unreadable" ? "parsed-article" : undefined,
					trigger,
					userId,
					previousBodyHash,
				};
				const resumedAt = await resumableTarget({ url, observedUrl: trigger === "save" ? finalUrl : undefined });
				const fetchUrl = resumedAt ?? identity.originalUrl;
				logger.info(`${logPrefix} processing`, {
					url,
					saveAttemptId,
					trigger,
					resumedAtObservedPage: resumedAt === undefined ? 0 : 1,
				});
				const { claimOnViewLeg, ...ledger } = initRenderLegLedger(deps, { url, inputs: [fetchUrl, previousBodyHash ?? ""], claimId: record.messageId });
				const reported = (renderPage: RenderPage): RenderPage => async (params) => {
					const outcome = await renderPage(params);
					if (params.egress.kind !== "direct" && outcome.kind !== "rendered") {
						deps.reportProxiedRenderAttempt({ outcome, readability: "unreadable", saveAttemptId, renderedThrough: PROXIED_RENDER_LEG[params.egress.kind] });
					}
					return outcome;
				};
				const legs: RenderLadderLegs = {
					renderPage: reported(deps.renderPage),
					url: fetchUrl,
					residentialEgress: deps.residentialEgress,
					webUnlockerEgress: () => deps.webUnlockerEgress,
					unsupportedReason,
					commitRender: (render, escalation) => commitRender(render, escalation, ctx),
					fetchThroughWebUnlocker: (permit) => fetchThroughWebUnlocker(ctx, { fetchUrl, resumedAt }, permit),
					...ledger,
					remainingMilliseconds: () => context.getRemainingTimeInMillis(),
				};
				const chromeLegs = { ...legs, renderPage: reported(deps.renderInChrome) };
				const triedInChrome = await renderInChromeWhenUnopened(await runRenderLadder(legs), chromeLegs);
				const rendered = await renderResidentiallyOnView(triedInChrome, { ...chromeLegs, claimOnViewLeg: () => claimOnViewLeg(saveAttemptId) });
				await resolveLadder(rendered, ctx, record.receiveCount);
			}),
		})(event, context, callback);
}
