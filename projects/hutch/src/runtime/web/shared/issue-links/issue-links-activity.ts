import { createHash } from "node:crypto";
import {
	type LinkSweepState,
	linkSweepClaimable,
	previewAttemptEligibility,
	safeIssueLinkHref,
	type StoredInboxEmailLink,
} from "@packages/domain/inbox";

export type IssueLinksExtraction = "pending" | "failed" | "finished";

export interface IssueLinksActivity {
	outstanding: boolean;
	settled: boolean;
	revision: string;
}

function attemptInFlight(link: StoredInboxEmailLink, nowIso: string): boolean {
	const attempt = link.previewAttempt;
	return attempt !== undefined && attempt.state === "in-flight" && attempt.leaseUntil > nowIso;
}

function revisionOf(params: { links: readonly StoredInboxEmailLink[]; extraction: IssueLinksExtraction; sweep: LinkSweepState | undefined }): string {
	const hash = createHash("sha256");
	const fields = [
		params.extraction,
		params.sweep?.leaseUntil ?? "",
		params.sweep?.completedAt ?? "",
		...params.links.flatMap((link) => [
			link.ordinal,
			link.status,
			safeIssueLinkHref(link),
			link.title ?? "",
			String(link.previewAttempt?.generation ?? ""),
			link.previewAttempt?.state ?? "",
			link.previewAttempt?.outcome ?? "",
		]),
	];
	for (const field of fields) {
		hash.update(field);
		hash.update("|");
	}
	return hash.digest("hex").slice(0, 16);
}

export function issueLinksActivity(params: {
	links: readonly StoredInboxEmailLink[];
	extraction: IssueLinksExtraction;
	sweep: LinkSweepState | undefined;
	sweepAdmissible: boolean;
	now: Date;
}): IssueLinksActivity {
	const { links, extraction, sweep, sweepAdmissible, now } = params;
	const nowIso = now.toISOString();
	const needs = links.map((link) => previewAttemptEligibility({ link, now }).kind);
	const outstanding =
		extraction === "pending" ||
		(sweep?.leaseUntil ?? "") > nowIso ||
		links.some((link) => attemptInFlight(link, nowIso)) ||
		needs.includes("import-pending");
	const revalidates = sweepAdmissible && needs.includes("eligible") && linkSweepClaimable({ sweep, now });
	return { outstanding, settled: !outstanding && !revalidates, revision: revisionOf({ links, extraction, sweep }) };
}
