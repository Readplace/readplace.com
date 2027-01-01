import { nativeSurfaceOf } from "@packages/web-shell";
import assert from "node:assert";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import {
	type CandidateId,
	HIGHLIGHT_NOTE_MAX_LENGTH,
	HighlightIdSchema,
	HighlightNoteSchema,
	type ReaderArticleHashId,
	ReaderArticleHashIdSchema,
	type SavedArticle,
	viewerFor,
} from "@packages/domain/article";
import { HIGHLIGHT_MAX_SELECTION_LENGTH } from "@packages/domain/article/highlight";
import { formatTagOf } from "@packages/translations/locale";
import { currentReaderLocale, readerTranslator } from "@packages/translations/reader-locale";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import { viewerOf } from "@packages/viewer-identity";
import { hashIp } from "@packages/web-analytics";
import type { Request, Response, Router } from "express";
import express from "express";
import { z } from "zod";
import { ANALYTICS_EVENTS, STREAMS } from "@packages/web-analytics";
import { requireNotLocked } from "../../middleware/require-not-locked.middleware";
import {
	HIGHLIGHT_NOTE_DIALOG_ID,
	type HighlightFormScope,
	highlightFormUrl,
	highlightScopeInSection,
	pushesHistory,
	renderHighlightNoteCreateForm,
} from "../../shared/article-body/highlights/highlight-note-dialog.component";
import type { SaveAttempt } from "../../shared/article-body/highlights/create-reader-highlight";
import type { HighlightRefusal } from "../../shared/article-body/highlights/highlight-toolbar.component";
import { prepareReaderContent, WHOLE_DOCUMENT_SECTION } from "../../shared/article-body/reader-slot/reader-content";
import { readerPresentationFor } from "../../shared/article-body/reader-slot/reader-presentation";
import { highlightSectionStarts, type ReaderSectionInput, readerSectionSplitFor } from "../../shared/article-body/reader-slot/section-pages";
import { servedContentHash } from "../../shared/article-body/reader-slot/served-content-hash";
import { bookContentHash } from "../../shared/article-body/reader-slot/section-highlights";
import type { BookHighlightSource } from "../../../providers/reader-book/reader-book";
import type { BookTextIndex } from "../../../providers/reader-book/s3-reader-book";
import { mayReadInSections, readsInSections } from "./book-section-rule";
import { answerHighlightLanding, type HighlightLandingFor, leavesWholeCopy } from "./highlight-landing";
import {
	highlightActionUrl,
	highlightNoteLocation,
	highlightReaderLocation,
} from "./highlight-surface";
import { highlightFormScopeFor } from "./reader-highlight-options";
import type { RenderOwnerReader } from "./reader-page.page";
import type { ReadlistDependencies } from "./readlist-dependencies.types";
import { answerReadlistNaming } from "./readlist-naming-answer";
import { READLIST_PATH } from "./readlist.url";

const CreateHighlightBodySchema = z
	.object({
		exact: z.string().min(1),
		start: z.coerce.number().int().min(0),
		end: z.coerce.number().int().min(0),
		origin: z.enum(["mouse", "tap", "longpress"]),
		note: HighlightNoteSchema.optional(),
		answer: z.literal("dialog").optional(),
		after: z.enum(["", "note"]).optional(),
		attempt: z.union([z.literal(""), HighlightIdSchema]).optional(),
		intent: z.enum(["", "recover"]).optional(),
	})
	.refine((body) => body.start <= body.end);

function saveAttemptOf(body: z.infer<typeof CreateHighlightBodySchema>): SaveAttempt {
	if (body.attempt === undefined || body.attempt === "") return { kind: "untracked" };
	return { kind: body.intent === "recover" ? "recovery" : "gesture", attemptId: body.attempt };
}

const HIGHLIGHT_CREATE_PATH = new RegExp(`^${READLIST_PATH}/[^/]+/highlights$`);

export function isHighlightCreateRequest(req: Request): boolean {
	return req.method === "POST" && HIGHLIGHT_CREATE_PATH.test(req.path);
}

const HighlightOpenedQuerySchema = z.object({
	highlight: HighlightIdSchema,
	origin: z.enum(["mark", "rail"]),
});

const HighlightCopiedQuerySchema = z.object({
	highlight: HighlightIdSchema,
	origin: z.enum(["panel", "rail"]),
});

const HighlightSharedQuerySchema = z.object({
	highlight: HighlightIdSchema,
	method: z.enum(["native-share", "whatsapp", "facebook", "x", "email", "reddit"]),
	linked: z.enum(["view", "original", "none"]),
	fragment: z.enum(["true", "false"]).transform((fragment) => fragment === "true"),
});

const { t } = readerTranslator(hutchReadlist);

function dialogErrors(): Record<HighlightRefusal, string> {
	return {
		"passage-changed": t("readlistHighlights.passageChanged"),
		"too-long": t("readlistHighlights.tooLong"),
		"notes-too-long": t("readlistHighlights.notesTooLong", {
			max: HIGHLIGHT_NOTE_MAX_LENGTH.toLocaleString(formatTagOf(currentReaderLocale())),
		}),
		cancelled: t("readlistHighlights.cancelled"),
	};
}

const NEEDS_NEW_SELECTION: Record<HighlightRefusal, boolean> = {
	"passage-changed": true,
	"too-long": true,
	"notes-too-long": false,
	cancelled: false,
};

function viewPath(scope: HighlightFormScope): string {
	return highlightActionUrl({
		path: `${READLIST_PATH}/${scope.articleId}/view`,
		readlist: scope.readlist,
		surface: scope.surface,
	});
}

function scopeForMark(input: {
	scope: HighlightFormScope;
	starts: readonly number[];
	opened: number | undefined;
	markStart: number;
}): HighlightFormScope {
	const section = input.starts.filter((start) => start <= input.markStart).length;
	if (section === 0 || section === input.opened) return input.scope;
	return highlightScopeInSection({ scope: input.scope, section });
}

interface HighlightSource {
	text: string;
	contentHash: string;
	candidateId: CandidateId | undefined;
	starts: readonly number[];
}

export function initHighlightRoutes(
	deps: Pick<
		ReadlistDependencies,
		| "readArticleContent"
		| "readBookHighlightSource"
		| "readCanonicalSnapshot"
		| "createReaderHighlight"
		| "deleteHighlight"
		| "recordAnalyticsEvent"
		| "salt"
		| "now"
		| "appOrigin"
	>,
	reader: {
		findOwnedArticle: (
			req: Request,
			id: ReaderArticleHashId,
		) => Promise<SavedArticle | null>;
		renderOwnerReader: RenderOwnerReader;
		readerSectionFor: (req: Request, article: SavedArticle, text: BookTextIndex | undefined) => ReaderSectionInput;
		highlightLandingFor: HighlightLandingFor;
	},
): Router {
	const router = express.Router();

	const bookFor = async (req: Request, article: SavedArticle): Promise<BookHighlightSource | undefined> => {
		const request = { req, wordCount: article.metadata.wordCount };
		if (!mayReadInSections(request)) return undefined;
		const book = await deps.readBookHighlightSource(article.url);
		return readsInSections({ ...request, text: book?.index }) ? book : undefined;
	};

	const preparedSourceFor = async (article: SavedArticle, book: BookHighlightSource | undefined): Promise<HighlightSource | undefined> => {
		if (book === undefined) return undefined;
		const identity = bookContentHash({ snapshot: await deps.readCanonicalSnapshot(article.url), index: book.index });
		if (identity === undefined) return undefined;
		return { text: book.text, ...identity, starts: book.index.ranges.map(({ start }) => start) };
	};

	const highlightSourceFor = async (input: {
		req: Request;
		article: SavedArticle;
		section: ReaderSectionInput;
		book: BookHighlightSource | undefined;
	}): Promise<HighlightSource | undefined> => {
		const { req, article, section } = input;
		const prepared = await preparedSourceFor(article, input.book);
		if (prepared !== undefined) return prepared;
		const stored = await deps.readArticleContent({ url: article.url, viewer: viewerFor(req.userId) });
		if (stored.kind !== "article") return undefined;
		const whole = prepareReaderContent({
			content: stored.body,
			appOrigin: deps.appOrigin,
			url: article.url,
			presentation: readerPresentationFor(article.url),
			section: WHOLE_DOCUMENT_SECTION,
		});
		const starts = highlightSectionStarts({
			html: whole.html,
			split: readerSectionSplitFor(article.url),
			thresholdBytes: section.thresholdBytes,
		});
		const snapshot = await deps.readCanonicalSnapshot(article.url);
		return {
			text: whole.text,
			contentHash: snapshot?.canonicalContentHash ?? servedContentHash(whole.text),
			candidateId: snapshot?.canonicalCandidateId,
			starts,
		};
	};

	const ownedArticleOf = async (
		req: Request<{ id: string }>,
	): Promise<SavedArticle | null> => {
		const id = ReaderArticleHashIdSchema.safeParse(req.params.id);
		return id.success ? reader.findOwnedArticle(req, id.data) : null;
	};

	router.post(
		"/:id/highlights",
		requireNotLocked,
		express.urlencoded({ extended: false, limit: "1mb" }),
		async (req: Request<{ id: string }>, res: Response) => {
			assert(
				req.userId,
				"userId required - route must be protected by requireAuth",
			);
			const userId = req.userId;
			const id = ReaderArticleHashIdSchema.safeParse(req.params.id);
			const body = CreateHighlightBodySchema.safeParse(req.body);
			if (!id.success || !body.success) {
				res.status(400).type("html").send("");
				return;
			}
			const article = await reader.findOwnedArticle(req, id.data);
			if (!article) {
				res.status(404).type("html").send("");
				return;
			}
			const scope = highlightFormScopeFor(req, article.id.value);
			const inDialog =
				body.data.answer === "dialog" && req.get("HX-Request") === "true";
			const refuse = async (status: HighlightRefusal): Promise<void> => {
				if (inDialog) {
					answerReadlistNaming(req, res, {
						dialogId: HIGHLIGHT_NOTE_DIALOG_ID,
						naming: {
							refusal: viewPath(scope),
							form: () =>
								renderHighlightNoteCreateForm({
									action: highlightFormUrl({
										scope,
										path: "/highlights",
										source: "highlight-toolbar",
										content: "save-note",
									}),
									hiddenFields: [
										{ name: "exact", value: body.data.exact },
										{ name: "start", value: String(body.data.start) },
										{ name: "end", value: String(body.data.end) },
										{ name: "origin", value: body.data.origin },
										{ name: "answer", value: "dialog" },
									],
									value: body.data.note ?? "",
									error: dialogErrors()[status],
									autofocus: true,
									...(NEEDS_NEW_SELECTION[status]
										? { refusal: "passage" as const }
										: {}),
								}),
						},
					});
					return;
				}
				await reader.renderOwnerReader(req, res, {
					statusCode: 422,
					highlightRefusal: status,
					markViewed: false,
				});
			};
			if (body.data.exact.length > HIGHLIGHT_MAX_SELECTION_LENGTH) {
				await refuse("too-long");
				return;
			}
			const book = await bookFor(req, article);
			const section = reader.readerSectionFor(req, article, book?.index);
			const source = await highlightSourceFor({ req, article, section, book });
			if (source === undefined) {
				await refuse("passage-changed");
				return;
			}
			const { starts } = source;
			// Appending pages keeps the form and the selection relative to the opening section.
			const opened = section.requested ?? 1;
			const offset = starts[opened - 1] ?? 0;
			const outcome = await deps.createReaderHighlight({
				text: source.text,
				contentHash: source.contentHash,
				candidateId: source.candidateId,
				userId,
				url: ArticleResourceUniqueId.parse(article.url).value,
				exact: body.data.exact,
				start: body.data.start + offset,
				end: body.data.end + offset,
				note: body.data.note,
				attempt: saveAttemptOf(body.data),
			});
			if (
				outcome.status === "passage-changed" ||
				outcome.status === "notes-too-long" ||
				outcome.status === "cancelled"
			) {
				await refuse(outcome.status);
				return;
			}
			const landing =
				"highlight" in outcome ? outcome.highlight : outcome.highlights[0];
			const reload = book !== undefined && leavesWholeCopy({ req, article });
			const landingScope = scopeForMark({ scope, starts, opened: reload ? undefined : opened, markStart: landing.start });
			const location = highlightReaderLocation({ ...landingScope, fragment: { highlightId: landing.highlightId } });
			if (outcome.status === "created" || outcome.status === "merged") {
				deps.recordAnalyticsEvent(req, {
					stream: STREAMS.analytics,
					event: ANALYTICS_EVENTS.highlightCreated,
					timestamp: deps.now().toISOString(),
					user_id: userId,
					visitor_hash: hashIp({ ip: viewerOf(req).ip, salt: deps.salt }),
					origin: body.data.origin,
					highlight_id: landing.highlightId,
					pieces: outcome.highlights.length,
					surface: nativeSurfaceOf(req) ?? "web",
				});
			}
			if (body.data.note !== undefined) {
				deps.recordAnalyticsEvent(req, {
					stream: STREAMS.analytics,
					event: ANALYTICS_EVENTS.highlightNoteSaved,
					timestamp: deps.now().toISOString(),
					user_id: userId,
					visitor_hash: hashIp({ ip: viewerOf(req).ip, salt: deps.salt }),
					action: "added",
				});
			}
			if (inDialog && !reload) {
				answerReadlistNaming(req, res, {
					dialogId: HIGHLIGHT_NOTE_DIALOG_ID,
					naming: {
						landing: viewPath(landingScope),
						scroll: "stay-put",
						...(pushesHistory(scope) ? {} : { push: false as const }),
					},
				});
				return;
			}
			if (body.data.after === "note") {
				const noteLanding = highlightNoteLocation({
					...landingScope,
					highlightId: landing.highlightId,
				});
				answerHighlightLanding(res, { location: noteLanding, reload: req.get("HX-Request") === "true" });
				return;
			}
			answerHighlightLanding(res, { location, reload });
		},
	);

	router.post(
		"/:id/highlights/opened",
		async (req: Request<{ id: string }>, res: Response) => {
			assert(
				req.userId,
				"userId required - route must be protected by requireAuth",
			);
			const article = await ownedArticleOf(req);
			if (!article) {
				res.status(404).type("html").send("");
				return;
			}
			const opened = HighlightOpenedQuerySchema.safeParse(req.query);
			if (opened.success) {
				deps.recordAnalyticsEvent(req, {
					stream: STREAMS.analytics,
					event: ANALYTICS_EVENTS.highlightOpened,
					timestamp: deps.now().toISOString(),
					user_id: req.userId,
					visitor_hash: hashIp({ ip: viewerOf(req).ip, salt: deps.salt }),
					origin: opened.data.origin,
					highlight_id: opened.data.highlight,
				});
			}
			res.status(204).end();
		},
	);

	router.post(
		"/:id/highlights/copied",
		async (req: Request<{ id: string }>, res: Response) => {
			assert(
				req.userId,
				"userId required - route must be protected by requireAuth",
			);
			const article = await ownedArticleOf(req);
			if (!article) {
				res.status(404).type("html").send("");
				return;
			}
			const copied = HighlightCopiedQuerySchema.safeParse(req.query);
			if (copied.success) {
				deps.recordAnalyticsEvent(req, {
					stream: STREAMS.analytics,
					event: ANALYTICS_EVENTS.highlightCopied,
					timestamp: deps.now().toISOString(),
					user_id: req.userId,
					visitor_hash: hashIp({ ip: viewerOf(req).ip, salt: deps.salt }),
					origin: copied.data.origin,
					highlight_id: copied.data.highlight,
					surface: nativeSurfaceOf(req) ?? "web",
				});
			}
			res.status(204).end();
		},
	);

	router.post(
		"/:id/highlights/shared",
		async (req: Request<{ id: string }>, res: Response) => {
			assert(
				req.userId,
				"userId required - route must be protected by requireAuth",
			);
			const article = await ownedArticleOf(req);
			if (!article) {
				res.status(404).type("html").send("");
				return;
			}
			const shared = HighlightSharedQuerySchema.safeParse(req.query);
			if (shared.success) {
				deps.recordAnalyticsEvent(req, {
					stream: STREAMS.analytics,
					event: ANALYTICS_EVENTS.highlightShared,
					timestamp: deps.now().toISOString(),
					user_id: req.userId,
					visitor_hash: hashIp({ ip: viewerOf(req).ip, salt: deps.salt }),
					highlight_id: shared.data.highlight,
					method: shared.data.method,
					linked: shared.data.linked,
					fragment: shared.data.fragment,
					surface: nativeSurfaceOf(req) ?? "web",
				});
			}
			res.status(204).end();
		},
	);

	router.post(
		"/:id/highlights/:highlightId/delete",
		requireNotLocked,
		express.urlencoded({ extended: false }),
		async (
			req: Request<{ id: string; highlightId: string }>,
			res: Response,
		) => {
			assert(
				req.userId,
				"userId required - route must be protected by requireAuth",
			);
			const userId = req.userId;
			const highlightId = HighlightIdSchema.safeParse(req.params.highlightId);
			if (!highlightId.success) {
				res.status(400).type("html").send("");
				return;
			}
			const article = await ownedArticleOf(req);
			if (!article) {
				res.status(404).type("html").send("");
				return;
			}
			const landing = await reader.highlightLandingFor(req, { article, highlightId: highlightId.data });
			const { deleted } = await deps.deleteHighlight({
				userId,
				url: ArticleResourceUniqueId.parse(article.url).value,
				highlightId: highlightId.data,
			});
			if (!deleted) {
				res.status(404).type("html").send("");
				return;
			}
			deps.recordAnalyticsEvent(req, {
				stream: STREAMS.analytics,
				event: ANALYTICS_EVENTS.highlightDeleted,
				timestamp: deps.now().toISOString(),
				user_id: userId,
				visitor_hash: hashIp({ ip: viewerOf(req).ip, salt: deps.salt }),
				highlight_id: highlightId.data,
			});
			answerHighlightLanding(res, {
				location: highlightReaderLocation({ ...landing.scope, fragment: "rail" }),
				reload: landing.reload,
			});
		},
	);

	return router;
}
