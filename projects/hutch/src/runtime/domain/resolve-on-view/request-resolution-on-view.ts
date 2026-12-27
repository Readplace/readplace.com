import {
	type GeneratedContentAccess,
	isPrivateNetworkDestination,
	newSaveAttemptId,
	resolutionOnViewCoolDownCutoff,
	type SaveAttemptId,
	type ShownSummary,
	type Viewer,
} from "@packages/domain/article";
import type { Logger } from "@packages/logger";
import type { ArticleCrawl, FindArticleCrawlStatus } from "@packages/provider-contracts/article-crawl";
import type { ClaimResolutionOnView, ResolutionAxes } from "@packages/provider-contracts/article-resolution-on-view";
import type { FindGeneratedSummary } from "@packages/provider-contracts/article-summary";
import type { PublishResolveArticleOnView, ResolveOnViewSurface } from "@packages/provider-contracts/events";
import { type ResolutionOnViewNeed, needsResolutionOnView } from "./needs-resolution-on-view";

export interface ResolvedOnView {
	crawl: ArticleCrawl | undefined;
	summary: ShownSummary | undefined;
}

export type RequestResolutionOnView = (params: {
	surface: ResolveOnViewSurface;
	viewer: Viewer;
	generatedContent: GeneratedContentAccess;
	viewerCanCapture: boolean;
	articles: readonly { url: string; crawl: ArticleCrawl | undefined; summary: ShownSummary | undefined }[];
}) => Promise<ReadonlyMap<string, ResolvedOnView>>;

type ResolutionOnViewDecision = ResolutionOnViewNeed | "cooling-down" | "private-destination";

const READER_OPENS_A_PAGE: Record<ResolveOnViewSurface, boolean> = {
	"readlist-html": true,
	"readlist-siren": false,
	"readlist-offline-download": false,
	reader: true,
	"reader-capture-gave-up": true,
	"queue-digest": false,
	"weekly-book": false,
};

const COOLS_DOWN: ReadonlySet<ResolutionOnViewNeed> = new Set(["crawl-and-summary", "summary"]);

function coolDownNeed(params: {
	need: ResolutionOnViewNeed;
	crawl: ArticleCrawl | undefined;
	coolDownCutoff: string;
}): ResolutionOnViewDecision {
	const claimedAt = params.crawl?.resolutionOnViewClaimedAt;
	if (claimedAt === undefined || claimedAt < params.coolDownCutoff || !COOLS_DOWN.has(params.need)) return params.need;
	return "cooling-down";
}

function privateDestinationNeed(params: { url: string; decision: ResolutionOnViewDecision }): ResolutionOnViewDecision {
	if (params.decision !== "crawl-and-summary" || !isPrivateNetworkDestination(params.url)) return params.decision;
	return "private-destination";
}

function axesOf(need: ResolutionOnViewDecision): ResolutionAxes[] {
	return need === "crawl-and-summary" || need === "summary" ? [need] : [];
}

export function initRequestResolutionOnView(deps: {
	claimResolutionOnView: ClaimResolutionOnView;
	publishResolveArticleOnView: PublishResolveArticleOnView;
	findArticleCrawlStatus: FindArticleCrawlStatus;
	findGeneratedSummary: FindGeneratedSummary;
	logger: Logger;
	now: () => Date;
}): RequestResolutionOnView {
	const publish = async (params: { url: string; axes: ResolutionAxes; surface: ResolveOnViewSurface; viewer: Viewer; saveAttemptId: SaveAttemptId }) => {
		const { viewer, ...command } = params;
		try {
			await deps.publishResolveArticleOnView({ ...command, userId: viewer.kind === "reader" ? viewer.userId : undefined });
		} catch (error) {
			deps.logger.error("[ResolveOnView] publish failed", { url: command.url, axes: command.axes, surface: command.surface, error });
		}
	};

	return async ({ surface, viewer, generatedContent, viewerCanCapture, articles }) => {
		const coolDownCutoff = resolutionOnViewCoolDownCutoff(deps.now());
		const needs = articles.map((article) => ({
			url: article.url,
			need: privateDestinationNeed({
				url: article.url,
				decision: coolDownNeed({ need: needsResolutionOnView({ ...article, viewerCanCapture }), crawl: article.crawl, coolDownCutoff }),
			}),
		}));
		const privateIgnored = new Set(needs.filter(({ need }) => need === "private-destination").map(({ url }) => url));
		if (privateIgnored.size > 0) {
			deps.logger.warn(JSON.stringify({
				level: "WARN", event: "private-crawl-ignored", reason: "private_network", stage: "before-claim", surface, count: privateIgnored.size,
			}));
		}
		const eligible = needs.flatMap(({ url, need }) => axesOf(need).map((axes) => ({ url, axes })));
		const outcomes = await Promise.all(
			eligible.map(async ({ url, axes }) => {
				const saveAttemptId = newSaveAttemptId();
				const claim = await deps.claimResolutionOnView({ url, axes, viewer, generatedContent, readerOpenedAttemptId: READER_OPENS_A_PAGE[surface] ? saveAttemptId : undefined });
				if (claim.kind === "claimed") {
					await publish({ url, axes, surface, viewer, saveAttemptId });
					return { url, claimed: true, state: { crawl: claim.crawl, summary: claim.summary } };
				}
				const [crawl, summary] = await Promise.all([deps.findArticleCrawlStatus(url), deps.findGeneratedSummary({ url, viewer, generatedContent })]);
				return { url, claimed: false, state: { crawl, summary } };
			}),
		);
		const claimed = outcomes.filter((outcome) => outcome.claimed).length;
		deps.logger.info("[ResolveOnView] requested", {
			surface,
			viewerCanCapture,
			seen: articles.length,
			eligible: eligible.length,
			deviceFirst: needs.filter(({ need }) => need === "device-first").length,
			coolingDown: needs.filter(({ need }) => need === "cooling-down").length,
			claimed,
			lostRace: outcomes.length - claimed,
		});
		return new Map(outcomes.map(({ url, state }) => [url, state]));
	};
}

export function overlayResolution(
	crawlByUrl: ReadonlyMap<string, ArticleCrawl | undefined>,
	summaryByUrl: ReadonlyMap<string, ShownSummary | undefined>,
	resolved: ReadonlyMap<string, ResolvedOnView>,
): { crawlByUrl: ReadonlyMap<string, ArticleCrawl | undefined>; summaryByUrl: ReadonlyMap<string, ShownSummary | undefined> } {
	const crawls = new Map(crawlByUrl);
	const summaries = new Map(summaryByUrl);
	resolved.forEach((state, url) => {
		crawls.set(url, state.crawl);
		summaries.set(url, state.summary);
	});
	return { crawlByUrl: crawls, summaryByUrl: summaries };
}
