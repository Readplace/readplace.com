import assert from "node:assert";
import express, { type Request, type Response, type Router } from "express";
import { z } from "zod";
import { ANALYTICS_EVENTS, EPUB_FORM_STEPS, STREAMS } from "@packages/web-analytics";
import type { AnalyticsEvent, RecordAudienceEvent } from "@packages/web-analytics";
import { EPUB_FORM_STEP_FIELD, EPUB_FORM_STEP_PATH } from "./epub-form-step-tracking";

const EpubFormStepQuerySchema = z.object({ [EPUB_FORM_STEP_FIELD]: z.enum(EPUB_FORM_STEPS) });

export function initEpubFormStepRoute(deps: {
	recordAnalyticsEvent: RecordAudienceEvent<AnalyticsEvent>;
	now: () => Date;
}): Router {
	const router = express.Router();

	router.post(EPUB_FORM_STEP_PATH, (req: Request, res: Response) => {
		const parsed = EpubFormStepQuerySchema.safeParse(req.query);
		if (parsed.success) {
			const visitorId = req.visitorId;
			assert(visitorId, "visitor-id middleware must run before the form-step route");
			deps.recordAnalyticsEvent(req, {
				stream: STREAMS.analytics,
				event: ANALYTICS_EVENTS.epubFormStep,
				timestamp: deps.now().toISOString(),
				step: parsed.data[EPUB_FORM_STEP_FIELD],
				visitor_id: visitorId,
			});
		}
		res.status(204).end();
	});

	return router;
}
