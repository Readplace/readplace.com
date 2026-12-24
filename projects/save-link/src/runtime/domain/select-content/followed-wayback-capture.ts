import type { CandidateId } from "@packages/domain/article";
import { canonicalIdentityOf } from "@packages/article-resource-unique-id";
import { isWrapperUrl, waybackCaptureOriginalOf } from "@packages/domain/article";
import type { Article } from "@packages/domain/article-aggregate";
import type { CandidateProvenance, VerifiedTierSource } from "@packages/tier-source";

export function followsOwnLinkToWaybackCapture(metadata: Pick<CandidateProvenance, "originalUrl" | "sourceUrl">): boolean {
	const archivedUrl = waybackCaptureOriginalOf(metadata.sourceUrl);
	return archivedUrl !== undefined && !isWrapperUrl(archivedUrl) && !isWrapperUrl(metadata.originalUrl) &&
		canonicalIdentityOf(archivedUrl) !== canonicalIdentityOf(metadata.originalUrl);
}

export function awaitsFirstContentUnpinned(params: { article: Article; url: string; originalUrl: string }): boolean {
	const { article, url, originalUrl } = params;
	const selection = article.contentSelection;
	const holdsCommittedContent = article.crawl.kind === "ready" || article.freshness.canonicalContentHash !== undefined ||
		selection?.candidateId !== undefined || selection?.contentLocation !== undefined;
	const isPinned = selection?.displayUrl !== undefined || selection?.contentSourceUrl !== undefined ||
		canonicalIdentityOf(originalUrl) !== canonicalIdentityOf(url);
	return !holdsCommittedContent && !isPinned;
}

export function competitorsBesideFollowedCapture(params: {
	sources: readonly VerifiedTierSource[];
	canonicalId: CandidateId | undefined;
	isFollowedFirstContent: (source: VerifiedTierSource) => boolean;
	isReadersCapture: (source: VerifiedTierSource) => boolean;
	isFreshLiveError: (source: VerifiedTierSource) => boolean;
}): VerifiedTierSource[] {
	const { sources, canonicalId, isFollowedFirstContent, isReadersCapture, isFreshLiveError } = params;
	const captureIsShown = sources.some((source) => source.metadata.id === canonicalId && followsOwnLinkToWaybackCapture(source.metadata));
	if (captureIsShown) {
		return sources.filter((source) => source.metadata.id === canonicalId || source.tier === "tier-0" || isFreshLiveError(source));
	}
	return sources.filter((source) => !isFollowedFirstContent(source) || !sources.some(isReadersCapture));
}
