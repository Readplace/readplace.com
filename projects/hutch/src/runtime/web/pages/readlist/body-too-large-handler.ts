import type { ErrorRequestHandler } from "express";
import { SAVE_REFUSAL_CODES, type SaveRefusalCode } from "@packages/web-analytics";
import type { LogError } from "@packages/logger";
import { wantsSiren } from "../../content-negotiation";
import { SIREN_MEDIA_TYPE, type SirenAction, sirenError } from "../../api/siren";
import { tagSaveRefusal } from "../../shared/save-refusal";
import { megabytesLabel } from "../../shared/bytes-to-mb";
import { READLIST_PATH } from "./readlist.url";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchApi } from "@packages/translations/hutch-api";

const { t } = readerTranslator(hutchApi);

export function saveLinkFallbackAction(): SirenAction {
	return {
		name: "save-article",
		title: t("collection.saveLink"),
		href: READLIST_PATH,
		method: "POST",
		type: "application/json",
		fields: [{ name: "url", type: "url" }, { name: "pickGesture", type: "hidden" }],
	};
}

interface BodyTooLargeRoute {
	logLabel: string;
	sirenError: {
		code: string;
		message: (label: string) => string;
		actions?: () => SirenAction[];
	};
	refusalCode?: SaveRefusalCode;
}

export const SAVE_ARTICLES_TOO_LARGE: BodyTooLargeRoute = {
	logLabel: "save-articles",
	sirenError: {
		code: "save-articles-too-large",
		message: (label) => t("saveError.tabsTooLarge", { limit: label }),
	},
	refusalCode: SAVE_REFUSAL_CODES.tooLarge,
};

export const SAVE_CONTENT_TOO_LARGE: BodyTooLargeRoute = {
	logLabel: "save-content",
	sirenError: {
		code: "content-too-large",
		message: (label) => t("saveError.contentTooLarge", { limit: label }),
		actions: () => [saveLinkFallbackAction()],
	},
};

export function initBodyTooLargeHandler(deps: BodyTooLargeRoute & {
	logError: LogError;
	maxBytes: number;
}): ErrorRequestHandler {
	const { maxBytes } = deps;
	return (err, req, res, next) => {
		if (
			typeof err === "object" &&
			err !== null &&
			"type" in err &&
			err.type === "entity.too.large" &&
			"limit" in err &&
			err.limit === maxBytes &&
			wantsSiren(req)
		) {
			const label = megabytesLabel(maxBytes);
			deps.logError(
				`${deps.logLabel} request body exceeded ${label}`,
				err instanceof Error ? err : undefined,
			);
			if (deps.refusalCode !== undefined) tagSaveRefusal(res, deps.refusalCode);
			res.status(422).type(SIREN_MEDIA_TYPE).json(
				sirenError({
					code: deps.sirenError.code,
					message: deps.sirenError.message(label),
					actions: deps.sirenError.actions?.(),
				}),
			);
			return;
		}
		next(err);
	};
}
