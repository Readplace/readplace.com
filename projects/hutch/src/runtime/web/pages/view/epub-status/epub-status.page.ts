import assert from "node:assert";
import type { Request, Response } from "express";
import { z } from "zod";
import type { ValidateSaveableUrl } from "@packages/domain/article";
import { isNonArticleHost, isPubliclyWithheld, offersEpubDownload, viewerFor } from "@packages/domain/article";
import type { FindArticleByUrl, ReadArticleContent } from "@packages/provider-contracts/article-store";
import type { FindArticleCrawlStatus } from "@packages/provider-contracts/article-crawl";
import type { FindGeneratedSummary } from "@packages/provider-contracts/article-summary";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchReader } from "@packages/translations/hutch-reader";
import { HtmlPage, MAX_POLLS, sendComponent } from "@packages/web-shell";
import { generatedContentOf } from "../../../generated-content-of";
import { shouldKeepPollingReader } from "../../../shared/article-reader/article-reader";
import { failedCrawlNotice } from "../../../shared/article-body/reader-slot/failed-crawl-notice";
import { readerFailedExplanation } from "../../../shared/article-body/reader-slot/reader-failed.component";
import { isPrefetchRequest } from "../../../shared/prefetch-request";
import { initResolveStoredArticle } from "../../../shared/resolve-stored-article";
import type { SaveOnFirstVisit } from "../first-visit-save.types";
import { retryWaitFor } from "../view-crawl-limit.component";
import { EPUB_STATUS_PATH } from "./epub-status-path";
import { EPUB_STATUS_FORMS, type EpubStatus, type EpubStatusForm, renderEpubStatus } from "./epub-status.component";

export const SUMMARY_WAIT_POLLS = 10;

const { t } = readerTranslator(hutchReader);

const PollCountSchema = z.coerce.number().int().min(0).default(0);

const EpubStatusQuerySchema = z.object({
	url: z.unknown(),
	form: z.enum(EPUB_STATUS_FORMS),
	poll: PollCountSchema,
	wait: PollCountSchema,
});

export interface EpubStatusDependencies {
	validateSaveableUrl: ValidateSaveableUrl;
	resolveCanonicalIdentity: (url: string) => Promise<string>;
	findArticleByUrl: FindArticleByUrl;
	readArticleContent: ReadArticleContent;
	findArticleCrawlStatus: FindArticleCrawlStatus;
	findGeneratedSummary: FindGeneratedSummary;
	saveOnFirstVisit: SaveOnFirstVisit;
}

function pollUrlFor(input: { articleUrl: string; form: EpubStatusForm; poll: number; wait: number }): string {
	const params = new URLSearchParams({ url: input.articleUrl, form: input.form, poll: String(input.poll) });
	if (input.wait > 0) params.set("wait", String(input.wait));
	return `${EPUB_STATUS_PATH}?${params.toString()}`;
}

function failed(input: { explanation: string; readerArticleUrl: string | undefined }): EpubStatus {
	return { kind: "refused", refusal: "failed", message: input.explanation, detail: undefined, readerArticleUrl: input.readerArticleUrl };
}

function invalid(): EpubStatus {
	return { kind: "refused", refusal: "invalid", message: t("articleToEpub.status.invalid"), detail: undefined, readerArticleUrl: undefined };
}

function noText(): EpubStatus {
	return { kind: "refused", refusal: "no-text", message: t("articleToEpub.status.noText"), detail: undefined, readerArticleUrl: undefined };
}

function notFound(): EpubStatus {
	return failed({ explanation: readerFailedExplanation("not-found"), readerArticleUrl: undefined });
}

function notAnArticle(): EpubStatus {
	return failed({ explanation: readerFailedExplanation("not-an-article"), readerArticleUrl: undefined });
}

function unresolved(): EpubStatus {
	return failed({ explanation: readerFailedExplanation("failed"), readerArticleUrl: undefined });
}

function dailySaveLimit(): EpubStatus {
	return {
		kind: "refused",
		refusal: "daily-save-limit",
		message: t("reader.dailySaveLimit.title"),
		detail: t("reader.dailySaveLimit.body"),
		readerArticleUrl: undefined,
	};
}

function signedInLimit(retryAfterSeconds: number): EpubStatus {
	return {
		kind: "refused",
		refusal: "signed-in-limit",
		message: t("articleToEpub.status.signedInLimit", { wait: retryWaitFor(retryAfterSeconds) }),
		detail: undefined,
		readerArticleUrl: undefined,
	};
}

export function initEpubStatusRoute(deps: EpubStatusDependencies) {
	const resolveStoredArticle = initResolveStoredArticle(deps);

	async function statusOf(req: Request, res: Response, query: z.infer<typeof EpubStatusQuerySchema>): Promise<EpubStatus> {
		const validation = deps.validateSaveableUrl(query.url);
		if (validation.status === "ERROR") return invalid();
		const viewer = viewerFor(req.userId);
		const stored = await resolveStoredArticle(validation.url, viewer);
		let { articleUrl, existing } = stored;
		if (existing?.purgedAt) return notFound();
		if (isPubliclyWithheld(articleUrl) || isNonArticleHost(articleUrl)) return notAnArticle();
		if (query.poll === 0 && req.method !== "HEAD" && !isPrefetchRequest(req)) {
			const save = await deps.saveOnFirstVisit({ req, res, submittedUrl: validation.url, articleUrl, existing, path: `${req.baseUrl}${req.path}` });
			if (save.kind === "crawl-limited") return { kind: "crawl-limit", retryAfterSeconds: save.retryAfterSeconds };
			if (save.kind === "signed-in-limited") return signedInLimit(save.retryAfterSeconds);
			if (save.kind === "daily-save-limited") return dailySaveLimit();
			if (save.kind === "unresolved") return unresolved();
			if (save.kind === "purged") return notFound();
			articleUrl = save.articleUrl;
			existing = save.existing ?? (await deps.findArticleByUrl(articleUrl, viewer));
		}
		if (existing !== null && !offersEpubDownload(existing)) return noText();
		const content = await deps.readArticleContent({ url: articleUrl, viewer });
		if (content.kind === "article") {
			const summary = await deps.findGeneratedSummary({ url: articleUrl, viewer, generatedContent: generatedContentOf(req) });
			if ((summary?.status ?? "pending") === "pending" && query.wait < SUMMARY_WAIT_POLLS) {
				return { kind: "pending", waitingFor: "summary", pollUrl: pollUrlFor({ articleUrl, form: query.form, poll: query.poll + 1, wait: query.wait + 1 }) };
			}
			return { kind: "ready", articleUrl };
		}
		const crawl = await deps.findArticleCrawlStatus(articleUrl);
		if (shouldKeepPollingReader(crawl, undefined)) {
			if (query.poll >= MAX_POLLS) return failed({ explanation: readerFailedExplanation("slow"), readerArticleUrl: articleUrl });
			return { kind: "pending", waitingFor: "text", pollUrl: pollUrlFor({ articleUrl, form: query.form, poll: query.poll + 1, wait: 0 }) };
		}
		assert(crawl?.status === "failed" || crawl?.status === "unsupported", "a crawl that stopped polling without content has failed");
		const variant = crawl.status === "failed" ? failedCrawlNotice(crawl.reason).variant : "unsupported";
		return failed({ explanation: readerFailedExplanation(variant), readerArticleUrl: articleUrl });
	}

	return async (req: Request, res: Response): Promise<void> => {
		const query = EpubStatusQuerySchema.safeParse(req.query);
		if (!query.success) {
			res.status(400).type("html").send("");
			return;
		}
		const status = await statusOf(req, res, query.data);
		sendComponent(req, res, HtmlPage(renderEpubStatus({ form: query.data.form, status })));
	};
}
