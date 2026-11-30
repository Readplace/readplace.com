import assert from "node:assert";
import type { Handler, SQSBatchResponse, SQSEvent } from "aws-lambda";
import { EmailIssueLinksSweptEvent, EmailLinkPreviewAttemptClaimedEvent, RecrawlEmailIssueLinksCommand } from "@packages/infra-components";
import {
	type ChangeVisibility,
	initRetryingSqsRecordHandler,
	type PublishEvent,
	type RecordSettlement,
} from "@packages/infra-components/runtime";
import type { Logger } from "@packages/logger";
import { resolutionOnViewCoolDownCutoff } from "@packages/domain/article";
import {
	type EmailLinkOrdinal,
	IMPORT_PREVIEW_GENERATION,
	type InboxEmailLinksMeta,
	type InboxEmailLinkStore,
	type InboxEmailStore,
	LINK_SWEEP_LEASE_MS,
	type LinkSweepId,
	LinkSweepIdSchema,
	PREVIEW_ATTEMPT_LEASE_MS,
	type PreviewAttemptGeneration,
	type PreviewAttemptId,
	previewAttemptEligibility,
	type StoredInboxEmailLink,
} from "@packages/domain/inbox";
import type { UserId } from "@packages/domain/user";

const RECRAWL_EMAIL_ISSUE_LINKS_RETRY_SCHEDULE_SECONDS = [60, 120, 300, 600, 900] as const;

export const RECRAWL_EMAIL_ISSUE_LINKS_MAX_RECEIVES = RECRAWL_EMAIL_ISSUE_LINKS_RETRY_SCHEDULE_SECONDS.length + 1;

const PAGE_SIZE = 25;

const PAGES_PER_RECEIVE = 4;

const SETTLED: RecordSettlement = { kind: "settled" };

const RETRY_LATER: RecordSettlement = { kind: "retry-later" };

type WaitReason = "extraction" | "import-pending" | "continuation";

type IssueKey = { userId: UserId; receivedAtMessageId: string };

type Sweep = IssueKey & { sweepId: LinkSweepId };

type PageScan = { claimed: number; importPending: number; safeCursor: EmailLinkOrdinal | undefined };

function extractionSettled(meta: InboxEmailLinksMeta | undefined): boolean {
	if (meta === undefined) return false;
	if (meta.extractionFailed) return true;
	return meta.extractionWindow === undefined || meta.dispatchedThrough === meta.extractionWindow.end;
}

export function initRecrawlEmailIssueLinksHandler(deps: {
	findLinkSweep: InboxEmailStore["findLinkSweep"];
	recordLinkSweepCursor: InboxEmailStore["recordLinkSweepCursor"];
	completeLinkSweep: InboxEmailStore["completeLinkSweep"];
	releaseLinkSweep: InboxEmailStore["releaseLinkSweep"];
	findLinksMeta: InboxEmailLinkStore["findLinksMeta"];
	listLinksPage: InboxEmailLinkStore["listLinksPage"];
	getLink: InboxEmailLinkStore["getLink"];
	claimLinkPreviewAttempt: InboxEmailLinkStore["claimLinkPreviewAttempt"];
	hasPreviewAccess: (userId: UserId) => Promise<boolean>;
	publishEvent: PublishEvent;
	newAttemptId: () => PreviewAttemptId;
	changeVisibility: ChangeVisibility;
	random: () => number;
	now: () => Date;
	logger: Logger;
}): Handler<SQSEvent, SQSBatchResponse> {
	const {
		findLinkSweep,
		recordLinkSweepCursor,
		completeLinkSweep,
		releaseLinkSweep,
		findLinksMeta,
		listLinksPage,
		getLink,
		claimLinkPreviewAttempt,
		hasPreviewAccess,
		publishEvent,
		newAttemptId,
		changeVisibility,
		random,
		now,
		logger,
	} = deps;

	const publishClaimed = (params: {
		sweep: Sweep;
		ordinal: EmailLinkOrdinal;
		generation: PreviewAttemptGeneration;
		attemptId: PreviewAttemptId;
	}) =>
		publishEvent(EmailLinkPreviewAttemptClaimedEvent, {
			userId: params.sweep.userId,
			receivedAtMessageId: params.sweep.receivedAtMessageId,
			ordinal: params.ordinal,
			generation: params.generation,
			attemptId: params.attemptId,
		});

	const release = async (params: { sweep: Sweep; reason: string; claimed: number }): Promise<RecordSettlement> => {
		const { sweep, reason, claimed } = params;
		const released = await releaseLinkSweep(sweep);
		await publishEvent(EmailIssueLinksSweptEvent, { ...sweep, outcome: "released", claimed });
		logger.info("[recrawl-email-issue-links] released", {
			receivedAtMessageId: sweep.receivedAtMessageId,
			sweepId: sweep.sweepId,
			reason,
			released,
			claimed,
		});
		return SETTLED;
	};

	const wait = async (params: {
		sweep: Sweep;
		reason: WaitReason;
		claimed: number;
		receiveCount: number;
	}): Promise<RecordSettlement> => {
		const { sweep, reason, claimed, receiveCount } = params;
		if (receiveCount >= RECRAWL_EMAIL_ISSUE_LINKS_MAX_RECEIVES) return release({ sweep, reason: `${reason}-wait-exhausted`, claimed });
		logger.info("[recrawl-email-issue-links] waiting", {
			receivedAtMessageId: sweep.receivedAtMessageId,
			sweepId: sweep.sweepId,
			reason,
			claimed,
			receiveCount,
		});
		return RETRY_LATER;
	};

	const republishOwnAttempt = async (params: { sweep: Sweep; link: StoredInboxEmailLink | undefined }): Promise<boolean> => {
		const attempt = params.link?.previewAttempt;
		if (params.link === undefined || attempt === undefined) return false;
		if (attempt.sweepId !== params.sweep.sweepId || attempt.state !== "in-flight") return false;
		await publishClaimed({
			sweep: params.sweep,
			ordinal: params.link.ordinal,
			generation: attempt.generation,
			attemptId: attempt.attemptId,
		});
		return true;
	};

	const claimRow = async (params: { sweep: Sweep; link: StoredInboxEmailLink; at: Date }): Promise<boolean> => {
		const { sweep, link, at } = params;
		const { status } = link;
		assert(status === "crawled" || status === "failed", "an eligible link has a settled import status");
		const attemptId = newAttemptId();
		const claim = await claimLinkPreviewAttempt({
			userId: sweep.userId,
			receivedAtMessageId: sweep.receivedAtMessageId,
			ordinal: link.ordinal,
			expectedGeneration: link.previewAttempt?.generation ?? IMPORT_PREVIEW_GENERATION,
			expectedStatus: status,
			sweepId: sweep.sweepId,
			attemptId,
			claimedAt: at.toISOString(),
			leaseUntil: new Date(at.getTime() + PREVIEW_ATTEMPT_LEASE_MS).toISOString(),
			cooldownCutoff: resolutionOnViewCoolDownCutoff(at),
		});
		if (claim.kind === "claimed") {
			await publishClaimed({ sweep, ordinal: link.ordinal, generation: claim.generation, attemptId });
			return true;
		}
		const current = await getLink({ userId: sweep.userId, receivedAtMessageId: sweep.receivedAtMessageId, ordinal: link.ordinal });
		return republishOwnAttempt({ sweep, link: current });
	};

	const scanRow = async (params: { sweep: Sweep; link: StoredInboxEmailLink; at: Date }) => {
		const eligibility = previewAttemptEligibility({ link: params.link, now: params.at });
		switch (eligibility.kind) {
			case "eligible":
				return { claimed: await claimRow(params), importPending: false };
			case "in-flight":
				return { claimed: await republishOwnAttempt(params), importPending: false };
			case "import-pending":
				return { claimed: false, importPending: true };
			case "cooling-down":
			case "not-needed":
				return { claimed: false, importPending: false };
		}
	};

	const scanPage = async (params: {
		sweep: Sweep;
		links: StoredInboxEmailLink[];
		scan: PageScan;
		at: Date;
	}): Promise<PageScan> => {
		let { claimed, importPending, safeCursor } = params.scan;
		for (const link of params.links) {
			const row = await scanRow({ sweep: params.sweep, link, at: params.at });
			if (row.claimed) claimed += 1;
			if (row.importPending) importPending += 1;
			if (importPending === 0) safeCursor = link.ordinal;
		}
		return { claimed, importPending, safeCursor };
	};

	return initRetryingSqsRecordHandler({
		definition: RecrawlEmailIssueLinksCommand,
		logger,
		failure: { message: "[recrawl-email-issue-links] record failed" },
		malformed: { policy: "retry", message: "[recrawl-email-issue-links] malformed command" },
		changeVisibility,
		random,
		retryScheduleSeconds: RECRAWL_EMAIL_ISSUE_LINKS_RETRY_SCHEDULE_SECONDS,
		visibilityFailureMessage: "[recrawl-email-issue-links] visibility change failed",
		handle: async (detail, { receiveCount }) => {
			const sweep: Sweep = {
				userId: detail.userId,
				receivedAtMessageId: detail.receivedAtMessageId,
				sweepId: LinkSweepIdSchema.parse(detail.sweepId),
			};
			const issue: IssueKey = { userId: sweep.userId, receivedAtMessageId: sweep.receivedAtMessageId };
			const found = await findLinkSweep(issue);
			if (found === undefined) return release({ sweep, reason: "email-missing", claimed: 0 });
			if (found.sweep?.sweepId !== sweep.sweepId || found.sweep.leaseUntil === undefined) {
				logger.info("[recrawl-email-issue-links] stale sweep", {
					receivedAtMessageId: sweep.receivedAtMessageId,
					sweepId: sweep.sweepId,
					receiveCount,
				});
				return SETTLED;
			}
			if (found.removed) return release({ sweep, reason: "email-removed", claimed: 0 });
			if (!(await hasPreviewAccess(sweep.userId))) return release({ sweep, reason: "no-access", claimed: 0 });
			if (!extractionSettled(await findLinksMeta(issue))) return wait({ sweep, reason: "extraction", claimed: 0, receiveCount });

			let scan: PageScan = { claimed: 0, importPending: 0, safeCursor: found.sweep.cursor };
			let after = found.sweep.cursor;
			let next: EmailLinkOrdinal | undefined;
			for (let pages = 0; pages < PAGES_PER_RECEIVE; pages += 1) {
				const at = now();
				const page = await listLinksPage({ ...issue, after, limit: PAGE_SIZE });
				scan = await scanPage({ sweep, links: page.links, scan, at });
				if (scan.safeCursor !== undefined) {
					const recorded = await recordLinkSweepCursor({
						...sweep,
						cursor: scan.safeCursor,
						leaseUntil: new Date(at.getTime() + LINK_SWEEP_LEASE_MS).toISOString(),
					});
					if (recorded === "superseded") {
						logger.info("[recrawl-email-issue-links] lease lost", {
							receivedAtMessageId: sweep.receivedAtMessageId,
							sweepId: sweep.sweepId,
							claimed: scan.claimed,
						});
						return SETTLED;
					}
				}
				next = page.next;
				if (next === undefined) break;
				after = next;
			}

			if (next !== undefined) return wait({ sweep, reason: "continuation", claimed: scan.claimed, receiveCount });
			if (scan.importPending > 0) return wait({ sweep, reason: "import-pending", claimed: scan.claimed, receiveCount });

			const completed = await completeLinkSweep({ ...sweep, completedAt: now().toISOString() });
			if (completed === "superseded") {
				logger.info("[recrawl-email-issue-links] completion superseded", {
					receivedAtMessageId: sweep.receivedAtMessageId,
					sweepId: sweep.sweepId,
					claimed: scan.claimed,
				});
				return SETTLED;
			}
			await publishEvent(EmailIssueLinksSweptEvent, { ...sweep, outcome: "completed", claimed: scan.claimed });
			logger.info("[recrawl-email-issue-links] completed", {
				receivedAtMessageId: sweep.receivedAtMessageId,
				sweepId: sweep.sweepId,
				claimed: scan.claimed,
				receiveCount,
			});
			return SETTLED;
		},
	});
}
