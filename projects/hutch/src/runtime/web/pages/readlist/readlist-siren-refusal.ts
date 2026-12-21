import type { Response } from "express";
import { SIREN_MEDIA_TYPE, sirenError } from "../../api/siren";
import { readlistPinLimitMessage, readlistRenameRejections, readlistUnknownArticleMessage, readlistUnknownDestinationMessage } from "./readlist.error";

type ReadlistRefusalCode =
	| "unknown-readlist"
	| "unknown-article"
	| "unknown-destination"
	| "invalid-name"
	| "reserved-name"
	| "name-taken"
	| "invalid-purpose"
	| "limit-reached"
	| "pin-limit-reached";

const REFUSAL_STATUS: Record<ReadlistRefusalCode, 404 | 422> = {
	"unknown-readlist": 404,
	"unknown-article": 404,
	"unknown-destination": 404,
	"invalid-name": 422,
	"reserved-name": 422,
	"name-taken": 422,
	"invalid-purpose": 422,
	"limit-reached": 422,
	"pin-limit-reached": 422,
};

export interface ReadlistRefusal {
	code: ReadlistRefusalCode;
	message: string;
}

export function unknownReadlistRefusal(): ReadlistRefusal {
	return {
		code: "unknown-readlist",
		message: readlistRenameRejections()["unknown-readlist"].message,
	};
}

export function unknownArticleRefusal(): ReadlistRefusal {
	return {
		code: "unknown-article",
		message: readlistUnknownArticleMessage(),
	};
}

export function unknownDestinationRefusal(): ReadlistRefusal {
	return {
		code: "unknown-destination",
		message: readlistUnknownDestinationMessage(),
	};
}

export function pinLimitRefusal(): ReadlistRefusal {
	return {
		code: "pin-limit-reached",
		message: readlistPinLimitMessage(),
	};
}

export function refuseOverSiren(res: Response, refusal: ReadlistRefusal): void {
	res.status(REFUSAL_STATUS[refusal.code]).type(SIREN_MEDIA_TYPE).json(sirenError(refusal));
}
