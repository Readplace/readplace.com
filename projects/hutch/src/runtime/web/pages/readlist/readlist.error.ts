import {
	ReaderArticleHashIdSchema,
	SaveableUrlErrorCodeSchema,
	type SaveableUrlErrorCode,
} from "@packages/domain/article";
import {
	DEFAULT_READLIST_SLUG,
	READLIST_LABEL_MAX_LENGTH,
	READLIST_MAX_PER_USER,
	READLIST_PINNED_MAX,
	READLIST_PURPOSE_MAX_LENGTH,
	type ReadlistCreateRejection,
	type ReadlistRef,
	type ReadlistRenameRejection,
	type ReadlistSlug,
} from "@packages/domain/readlist";
import type { Request } from "express";
import { z } from "zod";
import { formatTagOf } from "@packages/translations/locale";
import { currentReaderLocale, readerTranslator } from "@packages/translations/reader-locale";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import { ReadlistDestinationSchema, ReadlistDestinationsSchema } from "./readlist-slugs";
import { HAND_PICKED_SCOPE, shownReadlistName } from "./built-in-readlists";
import { SAVE_REFUSAL_CODES } from "@packages/web-analytics";
import type { AddLinkFormError } from "./readlist-add-link.component";

const { t, tPlural } = readerTranslator(hutchReadlist);

export function saveFailedMessage() {
	return t("readlistErrors.saveFailed");
}

export function dailySaveLimitFormError(): AddLinkFormError {
	return { message: t("readlistSaveLimit.formError") };
}

function saveErrorMessages(): Record<string, string> {
	return {
		save_failed: saveFailedMessage(),
		[SAVE_REFUSAL_CODES.dailySaveLimit]: dailySaveLimitFormError().message,
	};
}

function saveableUrlRejectionCopy(): Record<
	SaveableUrlErrorCode,
	{ fieldMessage: string; skippedLabel: string }
> {
	return {
		malformed_url: {
			fieldMessage: t("readlistErrors.rejection.malformedUrl.field"),
			skippedLabel: t("readlistErrors.rejection.malformedUrl.skipped"),
		},
		unsupported_scheme: {
			fieldMessage: t("readlistErrors.rejection.unsupportedScheme.field"),
			skippedLabel: t("readlistErrors.rejection.unsupportedScheme.skipped"),
		},
		private_network: {
			fieldMessage: t("readlistErrors.rejection.privateNetwork.field"),
			skippedLabel: t("readlistErrors.rejection.privateNetwork.skipped"),
		},
		private_item: {
			fieldMessage: t("readlistErrors.rejection.privateItem.field"),
			skippedLabel: t("readlistErrors.rejection.privateItem.skipped"),
		},
	};
}

export function saveFormRejectionMessage(code: SaveableUrlErrorCode): string {
	return saveableUrlRejectionCopy()[code].fieldMessage;
}

export function skippedLinkReasonLabel(code: SaveableUrlErrorCode): string {
	return saveableUrlRejectionCopy()[code].skippedLabel;
}

export const READLIST_ERROR_LIMIT = "limit";

export const READLIST_ERROR_UNKNOWN_READLIST = "unknown_readlist";

export const READLIST_ERROR_PIN_LIMIT = "pin_limit";

export function readlistPinLimitMessage() {
	return t("readlistNav.pin.alerts.limit.body", { max: READLIST_PINNED_MAX });
}

function readlistNameLengthMessage() {
	return t("readlistErrors.nameLength", { max: READLIST_LABEL_MAX_LENGTH });
}

export function readlistLimitMessage() {
	return t("readlistErrors.limit", { max: READLIST_MAX_PER_USER });
}

export function readlistPurposeInvalidMessage() {
	return t("readlistErrors.purposeInvalid", {
		max: new Intl.NumberFormat(formatTagOf(currentReaderLocale())).format(READLIST_PURPOSE_MAX_LENGTH),
	});
}

export type ReadlistCreateDialogRejection = ReadlistCreateRejection | "name-taken" | "invalid-purpose";

export function readlistCreateRejections(): Record<ReadlistCreateDialogRejection, { message: string }> {
	return {
		"invalid-name": {
			message: readlistNameLengthMessage(),
		},
		"reserved-name": {
			message: t("readlistErrors.reservedName"),
		},
		"name-taken": {
			message: t("readlistErrors.nameTaken"),
		},
		"invalid-purpose": {
			message: readlistPurposeInvalidMessage(),
		},
	};
}

export const READLIST_CREATE_ERROR_QUERY = "readlist_error";

export const ReadlistCreateRefusalSchema = z.enum(["invalid-name", "reserved-name", "name-taken", "invalid-purpose", "limit-reached"]);

export type ReadlistCreateRefusal = z.infer<typeof ReadlistCreateRefusalSchema>;

export function readlistCreateRefusalMessages(): Record<ReadlistCreateRefusal, string> {
	const rejections = readlistCreateRejections();
	return {
		"invalid-name": rejections["invalid-name"].message,
		"reserved-name": rejections["reserved-name"].message,
		"name-taken": rejections["name-taken"].message,
		"invalid-purpose": rejections["invalid-purpose"].message,
		"limit-reached": readlistLimitMessage(),
	};
}

export function readlistRenameRejections(): Record<ReadlistRenameRejection, { message: string }> {
	return {
		"unknown-readlist": {
			message: t("readlistErrors.unknownReadlist"),
		},
		"invalid-name": {
			message: readlistNameLengthMessage(),
		},
		"name-taken": {
			message: t("readlistErrors.nameTakenTooLong"),
		},
	};
}

export function readlistUnknownArticleMessage() {
	return t("readlistErrors.unknownArticle");
}

export function readlistUnknownDestinationMessage() {
	return t("readlistErrors.unknownDestination");
}

type HttpErrorMessageMapping = (query: Record<string, unknown>) => string | undefined;

export const httpErrorMessageMapping: HttpErrorMessageMapping = (query) => {
	const errorCode = typeof query.error_code === "string" ? query.error_code : undefined;
	return errorCode ? saveErrorMessages()[errorCode] : undefined;
};

export function saveableUrlErrorCodeMapping(
	query: Record<string, unknown>,
): SaveableUrlErrorCode | undefined {
	const parsed = SaveableUrlErrorCodeSchema.safeParse(query.error_code);
	return parsed.success ? parsed.data : undefined;
}

export interface StatusFlash {
	message: string;
	undoArticleId: string;
	undoStatus: "read" | "unread";
}

/** The confirmation toast a status change earns: message plus an Undo posting
 * the opposite status. Built here from the applied change so the 303 flash path
 * (statusFlashMapping) and the htmx card path (which knows the change directly)
 * can't drift on wording or the undo direction. */
export function statusFlashFor(input: {
	articleId: string;
	changed: "read" | "unread";
}): StatusFlash {
	return {
		message: input.changed === "read" ? t("readlistFlash.markedRead") : t("readlistFlash.markedUnread"),
		undoArticleId: input.articleId,
		undoStatus: input.changed === "read" ? "unread" : "read",
	};
}

/** Reads the one-shot params the POST /:id/status redirect appends so the
 * readlist page can confirm the change with a toast and offer a working Undo
 * that posts the opposite status back. */
export const statusFlashMapping = (
	query: Record<string, unknown>,
): StatusFlash | undefined => {
	const changed = query.status_changed;
	const articleId = query.status_article;
	if (changed !== "read" && changed !== "unread") return undefined;
	if (typeof articleId !== "string" || articleId.length === 0) return undefined;
	return statusFlashFor({ articleId, changed });
};

const FlashParamValuesSchema = z.union([z.string().transform((value) => [value]), z.array(z.string())]);

/** Pulls the one-shot status flash params off the query so an intervening
 * redirect — e.g. the out-of-bounds page clamp in GET /queue — carries the Undo
 * toast across the extra hop. statusFlashMapping renders them. */
export function collectStatusFlashParams(query: Request["query"]): [string, string][] {
	return (["status_changed", "status_article", "moved_article", "moved_from", "moved_to", "picked_decision"] as const).flatMap(
		(key): [string, string][] => {
			const values = FlashParamValuesSchema.safeParse(query[key]);
			return values.success ? values.data.map((value): [string, string] => [key, value]) : [];
		},
	);
}

interface SingleMoveFlash {
	articleId: string;
	message: string;
	undoFrom: ReadlistSlug;
	undoTo: ReadlistSlug;
}

interface SeveralAddedFlash {
	articleId: string;
	message: string;
	undoQueues: readonly ReadlistSlug[];
}

export type MoveFlash = (SingleMoveFlash | SeveralAddedFlash) & { pickedDecision?: string };

const MoveFlashQuerySchema = z.object({
	picked_decision: z.string().optional(),
	moved_article: ReaderArticleHashIdSchema,
	moved_from: ReadlistDestinationSchema,
	moved_to: ReadlistDestinationsSchema,
});

function moveFlashCopy(move: { from: ReadlistRef; to: ReadlistRef }): Omit<SingleMoveFlash, "articleId"> {
	if (move.from.slug === DEFAULT_READLIST_SLUG) {
		return { message: t("readlistFlash.addedTo", { label: shownReadlistName(move.to) }), undoFrom: move.to.slug, undoTo: DEFAULT_READLIST_SLUG };
	}
	if (move.to.slug === DEFAULT_READLIST_SLUG) {
		return { message: t("readlistFlash.removedFrom", { label: shownReadlistName(move.from) }), undoFrom: DEFAULT_READLIST_SLUG, undoTo: move.from.slug };
	}
	return { message: t("readlistFlash.movedTo", { label: shownReadlistName(move.to) }), undoFrom: move.to.slug, undoTo: move.from.slug };
}

function moveFlashFor(input: {
	articleId: string;
	from: ReadlistSlug;
	to: readonly ReadlistSlug[];
	readlists: readonly ReadlistRef[];
}): MoveFlash | undefined {
	const from = input.readlists.find((readlist) => readlist.slug === input.from);
	const to = input.readlists.filter((readlist) => input.to.includes(readlist.slug));
	if (from === undefined || to.length === 0) return undefined;
	if (from.slug === DEFAULT_READLIST_SLUG && to.length === 1 && to[0].slug === HAND_PICKED_SCOPE) {
		return { articleId: input.articleId, message: t("handPicked.added"), undoQueues: [HAND_PICKED_SCOPE] };
	}
	if (to.length === 1) return { articleId: input.articleId, ...moveFlashCopy({ from, to: to[0] }) };
	return {
		articleId: input.articleId,
		message: tPlural("readlistPicker.added", { count: to.length }),
		undoQueues: to.map((readlist) => readlist.slug),
	};
}

export function moveFlashMapping(
	query: Record<string, unknown>,
	readlists: readonly ReadlistRef[],
): MoveFlash | undefined {
	const parsed = MoveFlashQuerySchema.safeParse(query);
	if (!parsed.success) return undefined;
	const flash = moveFlashFor({
		articleId: parsed.data.moved_article.value,
		from: parsed.data.moved_from,
		to: parsed.data.moved_to,
		readlists,
	});
	return flash && parsed.data.picked_decision ? { ...flash, pickedDecision: parsed.data.picked_decision } : flash;
}

export type ImportFlashMapping = (query: Record<string, unknown>) => string | undefined;

export const importFlashMapping: ImportFlashMapping = (query) => {
	const importedRaw = query.import_imported;
	const totalRaw = query.import_total;
	if (typeof importedRaw !== "string" || typeof totalRaw !== "string") return undefined;
	const imported = Number.parseInt(importedRaw, 10);
	const total = Number.parseInt(totalRaw, 10);
	if (!Number.isFinite(imported) || !Number.isFinite(total)) return undefined;
	const skippedRaw = query.import_skipped;
	const skipped =
		typeof skippedRaw === "string" ? Number.parseInt(skippedRaw, 10) : 0;
	const base = `${imported} of ${total} link${total === 1 ? "" : "s"} imported.`;
	if (Number.isFinite(skipped) && skipped > 0) {
		return `${base} ${skipped} couldn't be imported.`;
	}
	return base;
};
