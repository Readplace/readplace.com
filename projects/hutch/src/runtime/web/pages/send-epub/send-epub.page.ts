import assert from "node:assert";
import express, { type Request, type RequestHandler, type Response, type Router } from "express";
import { z } from "zod";
import {
	ANALYTICS_EVENTS,
	STREAMS,
	articleHostFrom,
	type AnalyticsEvent,
	type EpubSentOutcome,
	type RecordAudienceEvent,
} from "@packages/web-analytics";
import { surfaceOf, withSurface } from "@packages/web-shell";
import { parseReturnUrl } from "../../auth/parse-return-url";
import { generatedContentOf } from "../../generated-content-of";
import type { SendArticleEpub, SendArticleEpubOutcome } from "../../shared/epub/send-article-epub";
import type { SendEpubDestination } from "../../shared/epub/send-epub-email";
import { ACCOUNT_KINDLE_SECTION_HREF } from "../account/account.url";
import {
	SEND_EPUB_DESTINATION_QUERY,
	SEND_EPUB_PATH,
	SEND_EPUB_READY_QUERY,
	SEND_EPUB_STATUS_QUERY,
	type SendEpubStatus,
} from "./send-epub.url";

const SendEpubBodySchema = z.object({
	url: z.string().refine((value) => URL.canParse(value)),
	destination: z.enum(["kindle", "self"]),
	return: z.string(),
	after_signup: z.literal("1").optional(),
});

interface SendEpubDependencies {
	sendArticleEpub: SendArticleEpub;
	requireNotLocked: RequestHandler;
	recordAnalyticsEvent: RecordAudienceEvent<AnalyticsEvent>;
	now: () => Date;
}

type SendEpubBody = z.infer<typeof SendEpubBodySchema>;

const STATUS_OF: Record<SendArticleEpubOutcome["kind"], SendEpubStatus | undefined> = {
	sent: "sent",
	rejected: "rejected",
	"provider-failed": "failed",
	"not-an-article": "failed",
	"verify-email": "verify-email",
	"no-kindle-address": undefined,
};

const ANALYTICS_OUTCOME_OF: Record<SendArticleEpubOutcome["kind"], EpubSentOutcome> = {
	sent: "sent",
	rejected: "rejected",
	"provider-failed": "failed",
	"not-an-article": "not-an-article",
	"verify-email": "verify-email",
	"no-kindle-address": "no-kindle-address",
};

function withQuery(path: string, params: Record<string, string>): string {
	const base = "https://return-url.invalid";
	const url = new URL(path, base);
	for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
	return `${url.pathname}${url.search}${url.hash}`;
}

export function initSendEpubRoutes(deps: SendEpubDependencies): Router {
	const router = express.Router();

	const record = (input: { req: Request; body: SendEpubBody; outcome: EpubSentOutcome }) => {
		assert(input.req.visitorId, "visitor-id middleware must run before the send-epub router");
		deps.recordAnalyticsEvent(input.req, {
			stream: STREAMS.analytics,
			event: ANALYTICS_EVENTS.epubSent,
			timestamp: deps.now().toISOString(),
			path: SEND_EPUB_PATH,
			destination: input.body.destination,
			outcome: input.outcome,
			article_host: articleHostFrom(input.body.url),
			after_signup: input.body.after_signup === "1" ? 1 : 0,
			visitor_id: input.req.visitorId,
			is_authenticated: input.req.userId ? 1 : 0,
		});
	};

	const parseBody: RequestHandler = (req, res, next) => {
		if (!SendEpubBodySchema.safeParse(req.body).success) {
			res.status(400).end();
			return;
		}
		next();
	};

	const bodyOf = (req: Request): SendEpubBody => SendEpubBodySchema.parse(req.body);

	const redirectAnonymousToSignup: RequestHandler = (req, res, next) => {
		if (req.userId) {
			next();
			return;
		}
		const body = bodyOf(req);
		record({ req, body, outcome: "signup-required" });
		const returnPath = withQuery(parseReturnUrl({ return: body.return }), { [SEND_EPUB_READY_QUERY]: body.destination });
		res.redirect(303, `/signup?return=${encodeURIComponent(returnPath)}`);
	};

	router.post(
		SEND_EPUB_PATH,
		parseBody,
		redirectAnonymousToSignup,
		deps.requireNotLocked,
		async (req: Request, res: Response) => {
			assert(req.userId, "redirectAnonymousToSignup guarantees an authenticated identity here");
			const body = bodyOf(req);
			const destination: SendEpubDestination = body.destination;
			const outcome = await deps.sendArticleEpub({
				userId: req.userId,
				articleUrl: body.url,
				destination,
				generatedContent: generatedContentOf(req),
			});
			record({ req, body, outcome: ANALYTICS_OUTCOME_OF[outcome.kind] });
			const status = STATUS_OF[outcome.kind];
			if (status === undefined) {
				res.redirect(303, withSurface(ACCOUNT_KINDLE_SECTION_HREF, surfaceOf(req)));
				return;
			}
			res.redirect(
				303,
				withQuery(parseReturnUrl({ return: body.return }), {
					[SEND_EPUB_STATUS_QUERY]: status,
					[SEND_EPUB_DESTINATION_QUERY]: destination,
				}),
			);
		},
	);

	return router;
}
