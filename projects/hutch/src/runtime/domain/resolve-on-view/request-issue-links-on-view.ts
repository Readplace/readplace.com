import { resolutionOnViewCoolDownCutoff, type Viewer } from "@packages/domain/article";
import { type InboxEmailStore, LINK_SWEEP_LEASE_MS, type LinkSweepId, parseEmailIssueArticleUrl } from "@packages/domain/inbox";
import type { UserId } from "@packages/domain/user";
import type { Logger } from "@packages/logger";
import type { IssueLinksOnViewSurface, PublishRecrawlEmailIssueLinks } from "@packages/provider-contracts/events";
import { type GetEffectiveAccess, hasPaidFeatures } from "@packages/subscription-access";

export type RequestIssueLinksOnView = (params: {
	surface: IssueLinksOnViewSurface;
	viewer: Viewer;
	urls: readonly string[];
}) => Promise<void>;

type IssueAdmission = "claimed" | "not-claimed" | "publish-failed" | "failed";

interface OwnedIssue {
	userId: UserId;
	receivedAtMessageId: string;
}

function ownedIssuesOf(params: { urls: readonly string[]; viewer: Viewer }): OwnedIssue[] {
	const readerId = params.viewer.kind === "reader" ? params.viewer.userId : undefined;
	const byKey = new Map<string, OwnedIssue>();
	for (const url of params.urls) {
		const ref = parseEmailIssueArticleUrl(url);
		if (ref !== undefined && ref.userId === readerId) byKey.set(ref.receivedAtMessageId, ref);
	}
	return [...byKey.values()];
}

export type CanRecrawlIssueLinks = (userId: UserId) => Promise<boolean>;

export const neverRecrawlIssueLinks: CanRecrawlIssueLinks = async () => false;

export function initHasPreviewAccess(getEffectiveAccess: GetEffectiveAccess): CanRecrawlIssueLinks {
	return async (userId) => hasPaidFeatures(await getEffectiveAccess(userId));
}

export const skipIssueLinksOnView: RequestIssueLinksOnView = async () => {};

export function initRequestIssueLinksOnView(deps: {
	claimLinkSweep: InboxEmailStore["claimLinkSweep"];
	releaseLinkSweep: InboxEmailStore["releaseLinkSweep"];
	publishRecrawlEmailIssueLinks: PublishRecrawlEmailIssueLinks;
	hasPreviewAccess: CanRecrawlIssueLinks;
	newSweepId: () => LinkSweepId;
	logger: Logger;
	now: () => Date;
}): RequestIssueLinksOnView {
	const admit = async (issue: OwnedIssue & { surface: IssueLinksOnViewSurface }): Promise<IssueAdmission> => {
		const { surface, ...key } = issue;
		const sweepId = deps.newSweepId();
		const now = deps.now();
		const claim = await deps.claimLinkSweep({
			...key,
			sweepId,
			now: now.toISOString(),
			leaseUntil: new Date(now.getTime() + LINK_SWEEP_LEASE_MS).toISOString(),
			cooldownCutoff: resolutionOnViewCoolDownCutoff(now),
		});
		if (claim === "not-claimed") return "not-claimed";
		try {
			await deps.publishRecrawlEmailIssueLinks({ ...key, sweepId, surface });
			return "claimed";
		} catch (error) {
			deps.logger.error("[IssueLinksOnView] publish failed", { receivedAtMessageId: key.receivedAtMessageId, sweepId, surface, error });
			await deps.releaseLinkSweep({ ...key, sweepId });
			return "publish-failed";
		}
	};

	const admitSafely = async (issue: OwnedIssue & { surface: IssueLinksOnViewSurface }): Promise<IssueAdmission> => {
		try {
			return await admit(issue);
		} catch (error) {
			deps.logger.error("[IssueLinksOnView] admission failed", { receivedAtMessageId: issue.receivedAtMessageId, surface: issue.surface, error });
			return "failed";
		}
	};

	return async ({ surface, viewer, urls }) => {
		try {
			const issues = ownedIssuesOf({ urls, viewer });
			const [first] = issues;
			const entitled = first !== undefined && (await deps.hasPreviewAccess(first.userId));
			const outcomes = entitled ? await Promise.all(issues.map((issue) => admitSafely({ ...issue, surface }))) : [];
			const count = (outcome: IssueAdmission) => outcomes.filter((each) => each === outcome).length;
			deps.logger.info("[IssueLinksOnView] requested", {
				surface,
				seen: urls.length,
				issues: issues.length,
				entitled,
				claimed: count("claimed"),
				notClaimed: count("not-claimed"),
				publishFailed: count("publish-failed"),
				failed: count("failed"),
			});
		} catch (error) {
			deps.logger.error("[IssueLinksOnView] request failed", { surface, error });
		}
	};
}
