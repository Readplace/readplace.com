import assert from "node:assert";
import { createHash } from "node:crypto";
import type { Request, Response } from "express";
import { z } from "zod";
import { isPubliclyWithheld, offersEpubDownload, viewerFor } from "@packages/domain/article";
import { ANALYTICS_EVENTS, isCountableBrowserRequest, STREAMS } from "@packages/web-analytics";
import { MAX_POLLS, NotFoundPage, parsePollParam, sendComponent, withInternalTracking } from "@packages/web-shell";
import { Base } from "../../../base.component";
import { generatedContentOf } from "../../../generated-content-of";
import { initResolveStoredArticle } from "../../../shared/resolve-stored-article";
import { isPrefetchRequest } from "../../../shared/prefetch-request";
import { markSaveTipSeen } from "../../../shared/save-tip/save-tip";
import { epubImageBudgetFor, EPUB_DOWNLOAD_RAW_BYTE_LIMIT } from "../../../shared/epub/epub-image-budget";
import { type BookChapter, type BuildBookEpub, deflatedBookTextBytes } from "../../../shared/epub/book-epub";
import { retryWaitFor } from "../view-crawl-limit.component";
import type { AllowanceNotice } from "@packages/domain/rate-limit";
import { renderDailySaveNotice } from "../../readlist/daily-save-notice";
import { viewPathFor } from "../view-path";
import type { FirstVisitOutcome, StartFirstVisit, ViewDependencies } from "../view.page";
import { BOOK_LINK_CAP, BOOK_PATH, bookPathFor, parseBookLinks } from "../../../../domain/epub-book/book-links";
import {
	type BookEntry,
	type BookLinkAction,
	bookCopy,
	bookEpubTitle,
	renderBookStatus,
	ViewBookPage,
	ViewBookRefusedPage,
} from "./book.component";

export const BOOK_SOURCE = "epub-book";

const QueryValuesSchema = z.union([z.string(), z.array(z.string())]);

type BookDependencies = ViewDependencies & { startFirstVisit: StartFirstVisit; buildBookEpub: BuildBookEpub };

type ReadyLink = { kind: "ready"; chapter: BookChapter };

type LinkRead = ReadyLink | { kind: "entry"; entry: BookEntry };

function signupActions(req: Request): BookLinkAction[] {
	if (req.userId !== undefined) return [];
	return [
		{ key: "signup", label: bookCopy().signup, href: withInternalTracking("/signup", { source: BOOK_SOURCE, content: "signup" }) },
		{ key: "login", label: bookCopy().login, href: withInternalTracking("/login", { source: BOOK_SOURCE, content: "login" }) },
	];
}

function waitingNotesFor(input: { req: Request; visit: Extract<FirstVisitOutcome, { retryAfterSeconds: number }> }): string[] {
	const retry = bookCopy().retry(retryWaitFor(input.visit.retryAfterSeconds));
	if (input.visit.kind === "daily-limited") return [bookCopy().dailyLimit, retry];
	return input.req.userId === undefined ? [bookCopy().network, retry] : [retry];
}

function viewHrefFor(articleUrl: string): string {
	return withInternalTracking(viewPathFor(articleUrl), { source: BOOK_SOURCE, content: "open-article" });
}

function entry(input: { label: string; href: string | undefined; state: BookEntry["state"]; notes?: string[]; actions?: BookLinkAction[] }): LinkRead {
	return { kind: "entry", entry: { label: input.label, href: input.href, state: input.state, notes: input.notes ?? [], actions: input.actions ?? [] } };
}

function initReadBookLink(deps: BookDependencies) {
	const resolveStoredArticle = initResolveStoredArticle(deps);
	return async (input: { req: Request; url: string; visit: FirstVisitOutcome | undefined; pollsSpent: boolean }): Promise<LinkRead> => {
		const { req, url, visit } = input;
		const viewer = viewerFor(req.userId);
		if (visit?.kind === "limited" || visit?.kind === "daily-limited") {
			return entry({ label: url, href: viewHrefFor(url), state: "waiting", notes: waitingNotesFor({ req, visit }), actions: visit.kind === "limited" ? signupActions(req) : [] });
		}
		if (visit?.kind === "unresolved" || visit?.kind === "purged" || visit?.kind === "withheld") {
			return entry({ label: url, href: undefined, state: "failed" });
		}
		const articleUrl = visit === undefined ? (await resolveStoredArticle(url, viewer)).articleUrl : visit.articleUrl;
		const existing = await deps.findArticleByUrl(articleUrl, viewer);
		if (existing === null) {
			return entry({ label: url, href: viewHrefFor(url), state: "waiting", notes: [bookCopy().later], actions: signupActions(req) });
		}
		const label = existing.metadata.title;
		if (existing.purgedAt !== undefined || isPubliclyWithheld(articleUrl)) return entry({ label, href: undefined, state: "failed" });
		const href = viewHrefFor(articleUrl);
		const crawl = await deps.findArticleCrawlStatus(articleUrl);
		if (crawl?.status === "failed" || crawl?.status === "unsupported") return entry({ label, href, state: "failed" });
		if (crawl?.status === "pending") return entry({ label, href, state: input.pollsSpent ? "stalled" : "reading" });
		if (!offersEpubDownload(existing)) return entry({ label, href, state: "not-epub" });
		const stored = await deps.readArticleContent({ url: articleUrl, viewer });
		if (stored.kind !== "article") return entry({ label, href, state: "failed" });
		const summary = await deps.findGeneratedSummary({ url: articleUrl, viewer, generatedContent: generatedContentOf(req) });
		return {
			kind: "ready",
			chapter: {
				articleUrl,
				title: existing.metadata.title,
				siteName: existing.metadata.siteName,
				sourceUrl: existing.destinationUrl,
				excerpt: existing.metadata.excerpt,
				summary,
				contentHtml: stored.body,
			},
		};
	};
}

function linksOf(req: Request): string[] | undefined {
	const parsed = QueryValuesSchema.safeParse(req.query.url);
	if (!parsed.success) return undefined;
	return typeof parsed.data === "string" ? [parsed.data] : parsed.data;
}

function readyEntry(chapter: BookChapter): BookEntry {
	return { label: chapter.title, href: viewHrefFor(chapter.articleUrl), state: "ready", notes: [], actions: [] };
}

function notLinkEntry(text: string): BookEntry {
	return { label: text, href: undefined, state: "not-link", notes: [], actions: [] };
}

function statusPathFor(input: { links: readonly string[]; poll: number }): string {
	return `${BOOK_PATH}/status?${new URLSearchParams([...input.links.map((link): [string, string] => ["url", link]), ["poll", String(input.poll)]]).toString()}`;
}

function downloadParamsFor(links: readonly string[]): [string, string][] {
	const tracked = new URL(withInternalTracking(`${bookPathFor(links)}&format=epub`, { source: BOOK_SOURCE, content: "download" }), "https://internal.invalid");
	return Array.from(tracked.searchParams);
}

function statusHtml(input: { links: readonly string[]; reads: readonly LinkRead[]; notLinks: readonly string[]; poll: number }): string {
	const entries = [
		...input.reads.map((read) => (read.kind === "ready" ? readyEntry(read.chapter) : read.entry)),
		...input.notLinks.map(notLinkEntry),
	];
	const reading = entries.some((item) => item.state === "reading");
	return renderBookStatus({
		entries,
		pollUrl: reading ? statusPathFor({ links: input.links, poll: input.poll + 1 }) : undefined,
		downloadParams: downloadParamsFor(input.links),
	});
}

function uniqueChapters(reads: readonly LinkRead[]): BookChapter[] {
	const chapters: BookChapter[] = [];
	for (const read of reads) {
		if (read.kind === "ready" && !chapters.some((chapter) => chapter.articleUrl === read.chapter.articleUrl)) chapters.push(read.chapter);
	}
	return chapters;
}

function originalPathOf(req: Request): string {
	const queryIndex = req.originalUrl.indexOf("?");
	return queryIndex === -1 ? req.originalUrl : req.originalUrl.slice(0, queryIndex);
}

export function initBookRoutes(deps: BookDependencies) {
	const readBookLink = initReadBookLink(deps);
	const resolveStoredArticle = initResolveStoredArticle(deps);

	async function notFound(req: Request, res: Response): Promise<void> {
		sendComponent(req, res, Base(NotFoundPage({ trackSource: "not-found" }), await deps.buildBannerState(req)));
	}

	async function download(input: { req: Request; res: Response; links: readonly string[]; urls: readonly string[]; notLinks: readonly string[] }): Promise<void> {
		const { req, res } = input;
		if (isPrefetchRequest(req)) {
			res.status(204).end();
			return;
		}
		const reads: LinkRead[] = [];
		for (const url of input.urls) reads.push(await readBookLink({ req, url, visit: undefined, pollsSpent: false }));
		const chapters = uniqueChapters(reads);
		if (chapters.length === 0) {
			await notFound(req, res);
			return;
		}
		const deflatedBodyBytes = deflatedBookTextBytes(chapters);
		if (deflatedBodyBytes > EPUB_DOWNLOAD_RAW_BYTE_LIMIT) {
			sendComponent(req, res, Base(ViewBookPage({
				linkCount: input.urls.length,
				notices: [bookCopy().tooLong],
				status: statusHtml({ links: input.links, reads, notLinks: input.notLinks, poll: 0 }),
			}), await deps.buildBannerState(req)));
			return;
		}
		const modifiedAt = deps.now();
		const build = await deps.buildBookEpub({
			title: bookEpubTitle(chapters.length),
			identifier: `urn:readplace:book:${createHash("sha256").update(input.urls.join("\n")).digest("hex")}`,
			modifiedAt,
			chapters,
			maxImageBytes: epubImageBudgetFor({ deflatedBodyBytes }),
		});
		if (isCountableBrowserRequest({ req, ownHost: deps.ownHost })) {
			assert(req.visitorId, "visitor-id middleware must run before the /view router");
			deps.recordAnalyticsEvent(req, {
				stream: STREAMS.analytics,
				event: ANALYTICS_EVENTS.epubBookDownloaded,
				timestamp: modifiedAt.toISOString(),
				path: originalPathOf(req),
				chapter_count: chapters.length,
				left_out_count: input.urls.length + input.notLinks.length - reads.filter((read) => read.kind === "ready").length,
				skipped_count: build.skippedOverBudget.length,
				skipped_bytes: build.skippedOverBudget.reduce((total, image) => total + image.bytes, 0),
				embedded_bytes: build.embeddedBytes,
				visitor_id: req.visitorId,
				is_authenticated: req.userId ? 1 : 0,
			});
		}
		res
			.status(200)
			.set({
				"Content-Type": "application/epub+zip",
				"Content-Disposition": `attachment; filename="readplace-book-${modifiedAt.toISOString().slice(0, 10)}.epub"`,
				"Cache-Control": "private, no-cache",
				"X-Robots-Tag": "noindex",
				"Content-Signal": "search=no, ai-input=no, ai-train=no",
			})
			.send(Buffer.from(build.bytes));
	}

	async function page(req: Request, res: Response): Promise<void> {
		const pasted = typeof req.query.links === "string" ? req.query.links : undefined;
		const links = pasted ?? linksOf(req);
		if (links === undefined) {
			await notFound(req, res);
			return;
		}
		const parsed = parseBookLinks({ raw: links, validateSaveableUrl: deps.validateSaveableUrl });
		if (parsed.kind === "refused") {
			const refill = typeof links === "string" ? links : links.join("\n");
			sendComponent(req, res, Base(ViewBookRefusedPage({ reason: parsed.reason, cap: BOOK_LINK_CAP, links: refill }), await deps.buildBannerState(req)));
			return;
		}
		if (parsed.kind === "single") {
			markSaveTipSeen(res, { secureCookies: deps.secureCookies });
			res.redirect(302, viewPathFor(parsed.url));
			return;
		}
		const canonicalLinks = [...parsed.urls, ...parsed.notLinks];
		if (pasted !== undefined) {
			res.redirect(302, bookPathFor(canonicalLinks));
			return;
		}
		if (req.query.format === "epub") {
			await download({ req, res, links: canonicalLinks, urls: parsed.urls, notLinks: parsed.notLinks });
			return;
		}
		const reads: LinkRead[] = [];
		let newCrawls = 0;
		let limited = 0;
		let notice: AllowanceNotice | undefined;
		for (const url of parsed.urls) {
			const visit = await deps.startFirstVisit({
				req,
				validatedUrl: url,
				stored: await resolveStoredArticle(url, viewerFor(req.userId)),
			});
			if (visit.kind === "started") newCrawls += 1;
			if ("notice" in visit && visit.notice) notice = visit.notice;
			if (visit.kind === "limited" || visit.kind === "daily-limited") limited += 1;
			reads.push(await readBookLink({ req, url, visit, pollsSpent: false }));
		}
		if (isCountableBrowserRequest({ req, ownHost: deps.ownHost })) {
			assert(req.visitorId, "visitor-id middleware must run before the /view router");
			deps.recordAnalyticsEvent(req, {
				stream: STREAMS.analytics,
				event: ANALYTICS_EVENTS.epubBookStarted,
				timestamp: deps.now().toISOString(),
				path: originalPathOf(req),
				link_count: parsed.urls.length,
				new_crawl_count: newCrawls,
				limited_count: limited,
				visitor_id: req.visitorId,
				is_authenticated: req.userId ? 1 : 0,
			});
		}
		sendComponent(req, res, Base(ViewBookPage({
			linkCount: parsed.urls.length,
			notices: [],
			dailySaveNoticeHtml: renderDailySaveNotice(req, notice),
			status: statusHtml({ links: canonicalLinks, reads, notLinks: parsed.notLinks, poll: 0 }),
		}), await deps.buildBannerState(req)));
	}

	async function status(req: Request, res: Response): Promise<void> {
		const links = linksOf(req);
		const parsed = links === undefined ? undefined : parseBookLinks({ raw: links, validateSaveableUrl: deps.validateSaveableUrl });
		if (parsed?.kind !== "book") {
			res.status(400).type("html").send("");
			return;
		}
		const poll = parsePollParam(req.query.poll, MAX_POLLS);
		const reads: LinkRead[] = [];
		for (const url of parsed.urls) reads.push(await readBookLink({ req, url, visit: undefined, pollsSpent: poll >= MAX_POLLS }));
		res
			.status(200)
			.type("html")
			.send(statusHtml({ links: [...parsed.urls, ...parsed.notLinks], reads, notLinks: parsed.notLinks, poll }));
	}

	return { page, status };
}
