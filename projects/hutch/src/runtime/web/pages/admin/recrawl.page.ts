import { type ReaderSectionRequest, requestedReaderSection } from "../../shared/article-body/reader-slot/section-pages";
import { generatedContentOf } from "../../generated-content-of";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { NextFunction, Request, Response, Router } from "express";
import { requireCspNonce, sendComponent } from "@packages/web-shell";
import express from "express";
import { z } from "zod";
import type {
	FailOperatorRecrawlDispatch,
	FindArticleCrawlStatus,
	FindOperatorRecrawl,
	StartOperatorRecrawl,
} from "@packages/provider-contracts/article-crawl";
import type { FindArticleByUrl, FindArticleCrawlVersions, FindArticleFreshness, FindItemOwner } from "@packages/provider-contracts/article-store";
import type { ReadArticleContent } from "@packages/provider-contracts/article-store";
import type {
	FindGeneratedSummary,
} from "@packages/provider-contracts/article-summary";
import type { PublishRecrawlLinkInitiated } from "@packages/provider-contracts/events";
import { Base } from "../../base.component";
import type { BuildBannerState } from "../../banner-state";
import { extensionInstallUrlIfMissing } from "../../onboarding/extension-install";
import { initArticleReader } from "../../shared/article-reader/article-reader";
import { NO_CAPTURE_WATCH } from "../../shared/article-reader/capture-watch";
import type { PollUrlBuilder } from "../../shared/article-reader/article-reader.types";
import { NO_READER_VIEW_FAILED_OOB } from "../../shared/article-reader/reader-view-failed-oob";
import { initResolveStoredArticle, type ResolveStoredArticle } from "../../shared/resolve-stored-article";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { ABSENT_ENCLOSURE, ANONYMOUS_VIEWER, SaveAttemptIdSchema, type SaveAttemptId, isPrivateItemUrl, newSaveAttemptId, wrapperFamilyOf } from "@packages/domain/article";
import { cleanWrapperTarget, type ResolveWrapperTarget } from "@packages/save-article";
import { SaveErrorPage } from "../save/save-error.component";
import { AdminRecrawlLandingPage } from "./recrawl-landing.component";
import { AdminRecrawlPage, formatRecrawlDocumentTitle, recrawlPathFor } from "./recrawl.component";
import { renderRecrawlAttempt } from "./recrawl-attempt.component";
import { ADMIN_INDEX_STYLES } from "./admin-index.styles";

// Shared article keys omit the scheme. The reserved inbox prefix belongs to saved messages.
const RecrawlUrlSchema = z.url({ protocol: /^https?$/ }).pipe(
	z.string().refine((url) => !ArticleResourceUniqueId.parse(url).value.startsWith("inbox/")),
);

const RECRAWL_REFUSED_TEMPLATE = readFileSync(join(__dirname, "recrawl-refused.template.html"), "utf-8");

export interface AdminRecrawlDependencies {
	appOrigin: string;
	readerSectionThresholdBytes: number;
	now: () => Date;
	findArticleByUrl: FindArticleByUrl;
	findItemOwner: FindItemOwner;
	resolveCanonicalIdentity: (url: string) => Promise<string>;
	resolveWrapperTarget: ResolveWrapperTarget;
	findArticleFreshness: FindArticleFreshness;
	findArticleCrawlVersions: FindArticleCrawlVersions;
	readArticleContent: ReadArticleContent;
	findGeneratedSummary: FindGeneratedSummary;
	findArticleCrawlStatus: FindArticleCrawlStatus;
	startOperatorRecrawl: StartOperatorRecrawl;
	findOperatorRecrawl: FindOperatorRecrawl;
	failOperatorRecrawlDispatch: FailOperatorRecrawlDispatch;
	publishRecrawlLinkInitiated: PublishRecrawlLinkInitiated;
	buildBannerState: BuildBannerState;
}

function pollUrlBuilderFor(articleUrl: string, section: ReaderSectionRequest): PollUrlBuilder {
	const sectionSuffix = section === undefined ? "" : `&section=${section}`;
	return {
		summary: (n) =>
			`/admin/recrawl/summary?url=${encodeURIComponent(articleUrl)}&poll=${n}${sectionSuffix}`,
		reader: (n) =>
			`/admin/recrawl/reader?url=${encodeURIComponent(articleUrl)}&poll=${n}${sectionSuffix}`,
	};
}

function startedPathFor(params: { articleUrl: string; attemptId: SaveAttemptId }): string {
	return `${recrawlPathFor(params.articleUrl)}&started=1&attempt=${params.attemptId}`;
}

async function renderAttempt(deps: AdminRecrawlDependencies, params: { articleUrl: string; attempt: unknown; pollCount: number }): Promise<string> {
	const requested = SaveAttemptIdSchema.safeParse(params.attempt);
	if (!requested.success) return "";
	const { articleUrl } = params;
	const attemptId = requested.data;
	return renderRecrawlAttempt({
		requested: attemptId,
		latest: await deps.findOperatorRecrawl(articleUrl),
		pollCount: params.pollCount,
		pageUrl: startedPathFor({ articleUrl, attemptId }),
		pollUrl: (nextPoll) => `/admin/recrawl/attempt?url=${encodeURIComponent(articleUrl)}&attempt=${attemptId}&poll=${nextPoll}`,
	});
}

async function renderNotFound(
	deps: AdminRecrawlDependencies,
	req: Request,
	res: Response,
): Promise<void> {
	const html = Base(SaveErrorPage({
		redirectUrl: "/admin/recrawl",
		linkLabel: "Back to recrawl",
		title: "No article URL provided",
	}), await deps.buildBannerState(req)).to("text/html");
	res.status(404).type("html").send(html.body);
}

/** GET `/admin/recrawl`: the bare form, or — when `?url=` names an article — the
 * recrawl page itself. It renders in place rather than redirecting into the path
 * form, which would collapse an embedded scheme back out of the address. */
function handleLanding(
	deps: AdminRecrawlDependencies,
	reader: ReturnType<typeof initArticleReader>,
	resolveStoredArticle: ResolveStoredArticle,
) {
	return async (req: Request, res: Response): Promise<void> => {
		if (req.query.url === undefined) {
			const html = Base(AdminRecrawlLandingPage(), await deps.buildBannerState(req)).to("text/html");
			res.status(html.statusCode).type("html").send(html.body);
			return;
		}
		await renderRecrawlPage(deps, reader, resolveStoredArticle, req, res);
	};
}

function requestedUrlFrom(req: Request): string | undefined {
	const fromQuery = req.query.url;
	return typeof fromQuery === "string" ? fromQuery : undefined;
}

function refusePrivateItemRecrawl(deps: AdminRecrawlDependencies) {
	return async (
		req: Request,
		res: Response,
		next: NextFunction,
	): Promise<void> => {
		const parsed = RecrawlUrlSchema.safeParse(requestedUrlFrom(req));
		if (!parsed.success || !isPrivateItemUrl(parsed.data)) {
			next();
			return;
		}
		sendComponent(
			req,
			res,
			Base(
				{
					seo: {
						title: "Recrawl refused | Readplace",
						description: "A private upload has no origin to recrawl.",
						canonicalUrl: "/admin/recrawl",
						robots: "noindex, nofollow",
					},
					styles: ADMIN_INDEX_STYLES,
					bodyClass: "page-admin-recrawl-refused",
					content: { html: RECRAWL_REFUSED_TEMPLATE },
					statusCode: 409,
				},
				await deps.buildBannerState(req),
			),
		);
	};
}

async function resolveArticleUrl(
	deps: AdminRecrawlDependencies,
	req: Request,
	res: Response,
): Promise<string | undefined> {
	const parsed = RecrawlUrlSchema.safeParse(requestedUrlFrom(req));
	if (!parsed.success) {
		await renderNotFound(deps, req, res);
		return undefined;
	}
	/* API Gateway HTTP API decodes the path segment once before Express
	 * sees it, so `parsed.data` arrives with literal spaces and brackets
	 * where the rest of the system (save-anonymous-link, stale-check
	 * refresh, /view) carries the URL-encoded form (%20, %5B). DynamoDB
	 * keys articles by URL string — running through `new URL().toString()`
	 * canonicalises to the encoded form so the recrawl writes land on the
	 * same row the view reads. Without this, an admin recrawl of a URL
	 * with spaces creates a parallel "decoded-URL" row that nothing else
	 * in the system ever reads or updates. */
	return new URL(parsed.data).toString();
}

async function renderRecrawlPage(
	deps: AdminRecrawlDependencies,
	reader: ReturnType<typeof initArticleReader>,
	resolveStoredArticle: ResolveStoredArticle,
	req: Request,
	res: Response,
): Promise<void> {
	const requestedUrl = await resolveArticleUrl(deps, req, res);
	if (requestedUrl === undefined) {
		return;
	}

	const { articleUrl, existing } = await resolveStoredArticle(requestedUrl, ANONYMOUS_VIEWER);
	if (!existing) {
		// The endpoint is explicitly for human intervention on an existing
		// saved URL. Do not create a stub; surface 404.
		await renderNotFound(deps, req, res);
		return;
	}

	const state = await reader.resolveReaderState({
		viewer: ANONYMOUS_VIEWER,
		generatedContent: generatedContentOf(req),
		article: {
			url: articleUrl,
			metadata: existing.metadata,
			estimatedReadTime: existing.estimatedReadTime,
		},
		pollUrlBuilder: pollUrlBuilderFor(articleUrl, requestedReaderSection(req.query.section)),
	});

	// `?started=1` is set by the POST-Redirect-GET landing after the recrawl
	// has already been triggered, so the result view must not re-emit the
	// auto-submitting form (which would fire the mutation again on load).
	const recrawlFormAction =
		req.query.started === "1" ? undefined : recrawlPathFor(articleUrl);

	const html = Base(AdminRecrawlPage({
		articleUrl,
		readerSection: { requested: requestedReaderSection(req.query.section), readerPath: recrawlPathFor(articleUrl), thresholdBytes: deps.readerSectionThresholdBytes },
		now: deps.now(),
		destinationUrl: existing.destinationUrl,
		appOrigin: deps.appOrigin,
		metadata: existing.metadata,
		estimatedReadTime: existing.estimatedReadTime,
		content: state.content,
		crawl: state.crawl,
		readerPollUrl: state.readerPollUrl,
		summary: state.summary,
		summaryPollUrl: state.summaryPollUrl,
		contentSourceTier: existing.contentSourceTier,
		extensionInstallUrl: extensionInstallUrlIfMissing(req),
		recrawlFormAction,
		attemptHtml: await renderAttempt(deps, { articleUrl, attempt: req.query.attempt, pollCount: 0 }),
		crawlVersions: state.crawlVersions,
		cspNonce: requireCspNonce(req),
	}), await deps.buildBannerState(req)).to("text/html");
	res.status(html.statusCode).type("html").send(html.body);
}

function handleTriggerRecrawl(deps: AdminRecrawlDependencies, resolveStoredArticle: ResolveStoredArticle) {
	return async (
		req: Request,
		res: Response,
	): Promise<void> => {
		const requestedUrl = await resolveArticleUrl(deps, req, res);
		if (requestedUrl === undefined) {
			return;
		}

		const { articleUrl, existing } = await resolveStoredArticle(requestedUrl, ANONYMOUS_VIEWER);
		if (!existing) {
			// The endpoint is explicitly for human intervention on an existing
			// saved URL. Do not create a stub; surface 404.
			await renderNotFound(deps, req, res);
			return;
		}
		if (articleUrl !== requestedUrl && wrapperFamilyOf(requestedUrl) !== undefined) {
			const target = await deps.resolveWrapperTarget(requestedUrl);
			if (target === undefined || !("url" in target)) {
				res.status(502).type("text/plain").send("The wrapper could not be resolved to an article.");
				return;
			}
			const cleaned = cleanWrapperTarget({ wrapperUrl: requestedUrl, targetUrl: target.url });
			if (cleaned.status === "ERROR") {
				res.status(502).type("text/plain").send(`The wrapper resolved to a URL that cannot be saved: ${cleaned.error.message}.`);
				return;
			}
			const fresh = await deps.resolveCanonicalIdentity(cleaned.url);
			if (ArticleResourceUniqueId.parse(fresh).value !== ArticleResourceUniqueId.parse(articleUrl).value) {
				res.status(409).type("text/plain").send("The wrapper now resolves to a different article than the one it was saved as.");
				return;
			}
		}

		const attemptId = newSaveAttemptId();
		await deps.startOperatorRecrawl({ url: articleUrl, attemptId });
		try {
			await deps.publishRecrawlLinkInitiated({ url: articleUrl, saveAttemptId: attemptId, requester: { kind: "operator" } });
		} catch (error) {
			await deps.failOperatorRecrawlDispatch({ url: articleUrl, attemptId });
			throw error;
		}

		res.redirect(303, startedPathFor({ articleUrl, attemptId }));
	};
}

function handleAttemptPoll(deps: AdminRecrawlDependencies, resolveStoredArticle: ResolveStoredArticle) {
	return async (req: Request, res: Response): Promise<void> => {
		const parsed = RecrawlUrlSchema.safeParse(req.query.url);
		if (!parsed.success) {
			res.status(400).type("html").send("");
			return;
		}
		const { articleUrl } = await resolveStoredArticle(new URL(parsed.data).toString(), ANONYMOUS_VIEWER);
		const html = await renderAttempt(deps, { articleUrl, attempt: req.query.attempt, pollCount: Number(req.query.poll ?? "0") });
		res.status(html === "" ? 400 : 200).type("html").send(html);
	};
}

function handleSummaryPoll(
	reader: ReturnType<typeof initArticleReader>,
	resolveStoredArticle: ResolveStoredArticle,
	readerSectionThresholdBytes: number,
) {
	return async (req: Request, res: Response): Promise<void> => {
		const parsed = RecrawlUrlSchema.safeParse(req.query.url);
		if (!parsed.success) {
			res.status(400).type("html").send("");
			return;
		}
		const { articleUrl } = await resolveStoredArticle(new URL(parsed.data).toString(), ANONYMOUS_VIEWER);
		const pollCount = Number(req.query.poll ?? "0");
		const component = await reader.handleSummaryPoll({
			articleUrl,
			viewer: ANONYMOUS_VIEWER,
			generatedContent: generatedContentOf(req),
			enclosure: ABSENT_ENCLOSURE,
			articleId: undefined,
			pollCount,
			pollUrlBuilder: pollUrlBuilderFor(articleUrl, requestedReaderSection(req.query.section)),
			readerSection: { requested: requestedReaderSection(req.query.section), readerPath: recrawlPathFor(articleUrl), thresholdBytes: readerSectionThresholdBytes },
			offersFeedLinks: false,
			capture: NO_CAPTURE_WATCH,
			extensionInstallUrl: extensionInstallUrlIfMissing(req),
			summaryToggleUrl: undefined,
			provenance: undefined,
			readerNotice: undefined,
			ocrPagesHold: undefined,
			saved: undefined,
			factsDisclosureFor: undefined,
			readerViewFailedOob: NO_READER_VIEW_FAILED_OOB,
			renderDownloadsOob: undefined,
			renderShareOob: undefined,
			highlightShareFor: undefined,
		});
		const html = component.to("text/html");
		res.status(html.statusCode).type("html").send(html.body);
	};
}

function handleReaderPoll(
	reader: ReturnType<typeof initArticleReader>,
	resolveStoredArticle: ResolveStoredArticle,
	readerSectionThresholdBytes: number,
) {
	return async (req: Request, res: Response): Promise<void> => {
		const parsed = RecrawlUrlSchema.safeParse(req.query.url);
		if (!parsed.success) {
			res.status(400).type("html").send("");
			return;
		}
		const { articleUrl } = await resolveStoredArticle(new URL(parsed.data).toString(), ANONYMOUS_VIEWER);
		const pollCount = Number(req.query.poll ?? "0");
		const component = await reader.handleReaderPoll({
			articleUrl,
			viewer: ANONYMOUS_VIEWER,
			generatedContent: generatedContentOf(req),
			enclosure: ABSENT_ENCLOSURE,
			articleId: undefined,
			pollCount,
			pollUrlBuilder: pollUrlBuilderFor(articleUrl, requestedReaderSection(req.query.section)),
			readerSection: { requested: requestedReaderSection(req.query.section), readerPath: recrawlPathFor(articleUrl), thresholdBytes: readerSectionThresholdBytes },
			offersFeedLinks: false,
			capture: NO_CAPTURE_WATCH,
			extensionInstallUrl: extensionInstallUrlIfMissing(req),
			summaryToggleUrl: undefined,
			provenance: undefined,
			readerNotice: undefined,
			ocrPagesHold: undefined,
			saved: undefined,
			factsDisclosureFor: undefined,
			readerViewFailedOob: NO_READER_VIEW_FAILED_OOB,
			renderDownloadsOob: undefined,
			renderShareOob: undefined,
			highlightShareFor: undefined,
		});
		const html = component.to("text/html");
		res.status(html.statusCode).type("html").send(html.body);
	};
}

export function initAdminRecrawlRoutes(deps: AdminRecrawlDependencies): Router {
	const router = express.Router();
	const reader = initArticleReader({
		findArticleCrawlStatus: deps.findArticleCrawlStatus,
		findGeneratedSummary: deps.findGeneratedSummary,
		readArticleContent: deps.readArticleContent,
		findArticleByUrl: deps.findArticleByUrl,
		findItemOwner: deps.findItemOwner,
		findArticleFreshness: deps.findArticleFreshness,
		findArticleCrawlVersions: deps.findArticleCrawlVersions,
		appOrigin: deps.appOrigin,
		now: deps.now,
		formatDocumentTitle: formatRecrawlDocumentTitle,
		requestResolutionOnView: undefined,
	});

	const resolveStoredArticle = initResolveStoredArticle({
		resolveCanonicalIdentity: deps.resolveCanonicalIdentity,
		findArticleByUrl: deps.findArticleByUrl,
	});

	const refusePrivateItem = refusePrivateItemRecrawl(deps);

	router.get("/", refusePrivateItem, handleLanding(deps, reader, resolveStoredArticle));
	router.get("/summary", refusePrivateItem, handleSummaryPoll(reader, resolveStoredArticle, deps.readerSectionThresholdBytes));
	router.get("/reader", refusePrivateItem, handleReaderPoll(reader, resolveStoredArticle, deps.readerSectionThresholdBytes));
	router.get("/attempt", refusePrivateItem, handleAttemptPoll(deps, resolveStoredArticle));
	router.post("/", refusePrivateItem, handleTriggerRecrawl(deps, resolveStoredArticle));

	return router;
}
