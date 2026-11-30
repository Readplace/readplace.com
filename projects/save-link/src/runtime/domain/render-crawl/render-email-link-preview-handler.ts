import type { Handler, SQSBatchResponse, SQSEvent } from "aws-lambda";
import { MAX_HTML_BYTES, type CrawlArticle } from "@packages/crawl-article";
import { initCrawlAndFinalizeArticle, finalizeInputOfFetchedPage, type FinalizeArticle } from "@packages/finalize-article";
import { CandidateIdSchema } from "@packages/domain/article";
import {
	type PreviewAttemptKey,
	type PreviewAttemptResult,
	type StoredInboxEmailLink,
	verifiedPublisherDestination,
} from "@packages/domain/inbox";
import { EmailLinkPreviewDeferredToComprehensiveEvent, EmailLinkPreviewDeferredToRenderEvent } from "@packages/infra-components";
import { initSqsRecordHandler, type PublishEvent } from "@packages/infra-components/runtime";
import type { PaidLegPermit } from "@packages/provider-contracts/metered-leg-ledger";
import { deferJavascriptShells } from "../save-link/javascript-shell";
import { terminalUnsupportedReason } from "../save-link/terminal-unsupported-reason";
import { fetchedPreviewResult } from "../email-link-preview/fetched-preview-result";
import type { LoadPreviewAttempt } from "../email-link-preview/load-preview-attempt";
import { previewLedgerKey } from "../email-link-preview/preview-ledger-key";
import type { SettlePreviewAttempt } from "../email-link-preview/settle-preview-attempt";
import type { CandidateReference } from "../select-content/list-available-tier-sources";
import type { RenderPage, ResidentialEgress, WebUnlockerEgress } from "./render-page.types";
import type { Escalation, LadderRender, ProxiedFetchAttempt, RenderCommit, RenderLadderResult } from "./render-ladder";
import { runRenderLadder } from "./render-ladder";
import { initRenderLegLedger, type RenderLegLedgerDeps } from "./render-leg-ledger";

const logPrefix = "[RenderEmailLinkPreview]";

type Unrendered = Extract<RenderLadderResult, { kind: "unrendered" }>;

type PreviewTarget = {
	attempt: PreviewAttemptKey;
	link: StoredInboxEmailLink;
	fetchUrl: string;
	finalUrl: string | undefined;
};

function attemptFields(attempt: PreviewAttemptKey) {
	return {
		receivedAtMessageId: attempt.receivedAtMessageId,
		ordinal: attempt.ordinal,
		generation: attempt.generation,
		attemptId: attempt.attemptId,
		stage: "render",
	};
}

function answeredSuccess(httpStatus: number | undefined): boolean {
	return httpStatus === undefined || (httpStatus >= 200 && httpStatus < 300);
}

function destinationOnly(destination: string | undefined): PreviewAttemptResult {
	return destination === undefined
		? { kind: "unavailable", outcome: "unreadable" }
		: { kind: "resolved", destination, metadata: undefined };
}

function unrenderedOutcome(rendered: Unrendered): "blocked" | "crawl-failed" {
	const { direct, residential, webUnlockerRender } = rendered;
	const blocked = [webUnlockerRender, residential, direct].some((leg) => leg.kind === "blocked");
	const paidRenderDeferred = webUnlockerRender.kind === "skipped" && webUnlockerRender.reason === "deferred";
	return blocked || paidRenderDeferred ? "blocked" : "crawl-failed";
}

export function initRenderEmailLinkPreviewHandler(deps: RenderLegLedgerDeps & {
	loadPreviewAttempt: LoadPreviewAttempt;
	settlePreviewAttempt: SettlePreviewAttempt;
	proxiedCrawlArticle: CrawlArticle;
	finalizeArticle: FinalizeArticle;
	renderPage: RenderPage;
	residentialEgress: (permit: PaidLegPermit) => ResidentialEgress;
	webUnlockerEgress: WebUnlockerEgress;
	publishEvent: PublishEvent;
}): Handler<SQSEvent, SQSBatchResponse> {
	const { logger } = deps;

	const proxiedCrawlAndFinalize = deferJavascriptShells({
		crawlAndFinalizeArticle: initCrawlAndFinalizeArticle({ crawlArticle: deps.proxiedCrawlArticle, finalizeArticle: deps.finalizeArticle }),
	});

	const settle = (attempt: PreviewAttemptKey, result: PreviewAttemptResult) =>
		deps.settlePreviewAttempt({ attempt, stage: "render", result });

	const committedCandidate = (attempt: PreviewAttemptKey): CandidateReference => ({
		id: CandidateIdSchema.parse(`email-link-preview#${attempt.attemptId}`),
		tier: "tier-1",
	});

	const deferToComprehensive = async (target: PreviewTarget): Promise<void> => {
		const { attempt } = target;
		await deps.publishEvent(EmailLinkPreviewDeferredToComprehensiveEvent, {
			userId: attempt.userId,
			receivedAtMessageId: attempt.receivedAtMessageId,
			ordinal: attempt.ordinal,
			generation: attempt.generation,
			attemptId: attempt.attemptId,
			fetchUrl: target.fetchUrl,
			finalUrl: target.finalUrl,
		});
		logger.info(`${logPrefix} deferred`, { ...attemptFields(attempt), to: "comprehensive" });
	};

	const commitRender = async (render: LadderRender, escalation: Escalation, target: PreviewTarget): Promise<RenderCommit> => {
		const { attempt, link, fetchUrl } = target;
		const { renderedThrough } = render;
		logger.info(`${logPrefix} rendered`, { ...attemptFields(attempt), leg: renderedThrough, httpStatus: render.httpStatus });
		const destination = verifiedPublisherDestination({ url: link.url, finalUrl: render.finalUrl });
		if (Buffer.byteLength(render.html) > MAX_HTML_BYTES.bytes) {
			await settle(attempt, destinationOnly(destination));
			return { kind: "settled" };
		}
		const finalized = await deps.finalizeArticle(
			finalizeInputOfFetchedPage({
				savedUrl: fetchUrl,
				requestedUrl: fetchUrl,
				fetched: { html: render.html, finalUrl: render.finalUrl, renderedThrough },
			}),
		);
		if (!finalized.ok) {
			const detail = `no readable article after render (${renderedThrough}): ${finalized.reason}`;
			if (escalation === "available") return { kind: "unreadable", detail };
			await settle(attempt, destinationOnly(destination));
			return { kind: "settled" };
		}
		await settle(attempt, fetchedPreviewResult({
			linkUrl: link.url,
			fetchUrl,
			fetched: { article: finalized.article, finalUrl: render.finalUrl, httpStatus: render.httpStatus },
		}));
		return { kind: "committed", candidate: committedCandidate(attempt) };
	};

	const fetchThroughWebUnlocker = async (target: PreviewTarget): Promise<ProxiedFetchAttempt> => {
		const { attempt, link, fetchUrl } = target;
		const result = await proxiedCrawlAndFinalize({ url: fetchUrl, retainResponseBody: true });
		if (result.status === "unsupported") {
			const reason = result.unsupportedReason;
			if (reason?.kind === "javascript-required") return { kind: "no-body", outcome: reason.kind };
			if (terminalUnsupportedReason(reason) === undefined) await deferToComprehensive(target);
			else await settle(attempt, { kind: "unavailable", outcome: "unreadable" });
			return { kind: "settled" };
		}
		if (result.status !== "fetched") return { kind: "no-body", outcome: result.status };
		if (result.parseFailure !== undefined || !answeredSuccess(result.httpStatus)) return { kind: "no-body", outcome: "unreadable" };
		logger.info(`${logPrefix} fetched`, { ...attemptFields(attempt), leg: "web-unlocker-fetch", httpStatus: result.httpStatus });
		await settle(attempt, fetchedPreviewResult({ linkUrl: link.url, fetchUrl, fetched: result }));
		return { kind: "committed", candidate: committedCandidate(attempt) };
	};

	const resolveLadder = async (rendered: RenderLadderResult, attempt: PreviewAttemptKey): Promise<void> => {
		const fields = attemptFields(attempt);
		if (rendered.kind === "settled") {
			logger.info(`${logPrefix} ladder settled`, { ...fields, leg: rendered.settledThrough });
			return;
		}
		if (rendered.kind === "in-flight" || rendered.kind === "recorded" || rendered.kind === "deferred") {
			logger.info(`${logPrefix} ladder stopped`, { ...fields, leg: rendered.kind === "deferred" ? rendered.awaiting : rendered.leg, outcome: rendered.kind });
			return;
		}
		if (rendered.kind === "budget-exhausted") {
			logger.warn(`${logPrefix} render-crawl budget exhausted`, { ...fields, leg: rendered.gate });
			await settle(attempt, { kind: "unavailable", outcome: "budget-exhausted" });
			return;
		}
		const outcome = unrenderedOutcome(rendered);
		logger.info(`${logPrefix} not rendered on any leg`, { ...fields, outcome });
		await settle(attempt, { kind: "unavailable", outcome });
	};

	return (event, context, callback) =>
		initSqsRecordHandler({
			definition: EmailLinkPreviewDeferredToRenderEvent,
			logger,
			failure: { message: `${logPrefix} record failed` },
			malformed: { policy: "retry" },
			handle: async (detail, record) => {
				const loaded = await deps.loadPreviewAttempt(detail);
				if (loaded.kind === "stale") {
					logger.info(`${logPrefix} attempt no longer current`, attemptFields(loaded.attempt));
					return;
				}
				const { attempt, link } = loaded;
				const target: PreviewTarget = { attempt, link, fetchUrl: detail.fetchUrl, finalUrl: detail.finalUrl };
				logger.info(`${logPrefix} processing`, { ...attemptFields(attempt), unsupportedReason: detail.unsupportedReason });
				const rendered = await runRenderLadder({
					renderPage: deps.renderPage,
					url: detail.fetchUrl,
					residentialEgress: deps.residentialEgress,
					webUnlockerEgress: () => deps.webUnlockerEgress,
					unsupportedReason: detail.unsupportedReason,
					commitRender: (render, escalation) => commitRender(render, escalation, target),
					fetchThroughWebUnlocker: () => fetchThroughWebUnlocker(target),
					...initRenderLegLedger(deps, { url: previewLedgerKey(attempt.attemptId), inputs: [detail.fetchUrl, ""], claimId: record.messageId }),
					remainingMilliseconds: () => context.getRemainingTimeInMillis(),
				});
				await resolveLadder(rendered, attempt);
			},
		})(event, context, callback);
}
