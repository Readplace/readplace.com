import assert from "node:assert";
import type { Router } from "express";
import express from "express";
import { z } from "zod";
import { Base } from "../../base.component";
import type { BuildBannerState } from "../../banner-state";
import { sendComponent } from "@packages/web-shell";
import { collectUtmParams } from "../../shared/utm";
import { buildSaveIntentEvent, deriveSaveSurface, isBotUserAgent, isCountableBrowserRequest, type AnalyticsEvent, type RecordAudienceEvent } from "@packages/web-analytics";
import { SAVE_OUTCOMES } from "@packages/web-analytics";
import { saveClientOf } from "../../shared/save-client";
import { setPendingSaveId } from "../../pending-save";
import { readerErrorLink, SaveErrorPage } from "./save-error.component";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchReader } from "@packages/translations/hutch-reader";

const { t } = translator(hutchReader, DEFAULT_LOCALE);

const SaveUrlSchema = z.url();

function parseUrl(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const parsed = SaveUrlSchema.safeParse(raw);
	return parsed.success ? parsed.data : undefined;
}

export function initSaveRoutes(deps: {
	buildBannerState: BuildBannerState;
	recordAnalyticsEvent: RecordAudienceEvent<AnalyticsEvent>;
	salt: string;
	now: () => Date;
	secureCookies: boolean;
	generatePendingSaveId: () => string;
	ownHost: string;
}): Router {
	const router = express.Router();

	router.get("/", async (req, res) => {
		const url = parseUrl(typeof req.query.url === "string" ? req.query.url : undefined);

		if (!url) {
			const link = readerErrorLink({ signedIn: req.userId !== undefined, source: "save-error" });
			sendComponent(req, res, Base(SaveErrorPage({ ...link, title: t("saveError.noArticleUrl") }), await deps.buildBannerState(req)));
			return;
		}

		if (!req.userId) {
			if (!isBotUserAgent(req.get("user-agent"))) {
				assert(req.visitorId, "visitor-id middleware must run before /save");
				const pendingSaveId = deps.generatePendingSaveId();
				setPendingSaveId({ res, secure: deps.secureCookies }, pendingSaveId);
				// The cookie above is minted for every non-bot so signup attribution
				// survives a client the analytics gate rejects; only the measurement is
				// gated, and the 303 below is unconditional either way.
				if (isCountableBrowserRequest({ req, ownHost: deps.ownHost })) {
					deps.recordAnalyticsEvent(
						req,
						buildSaveIntentEvent(
							{ now: deps.now, salt: deps.salt },
							{
								req,
								url,
								path: req.baseUrl,
								surface: deriveSaveSurface(req),
								outcome: SAVE_OUTCOMES.promptedToSignUp,
								client: saveClientOf(req),
								pendingSaveId,
							},
						),
					);
				}
			}
			res.redirect(303, `/signup?return=${encodeURIComponent(req.originalUrl)}`);
			return;
		}

		const utm = collectUtmParams(req.query);
		const qs = new URLSearchParams([["url", url], ...utm]).toString();
		res.redirect(303, `/queue?${qs}`);
	});

	return router;
}
