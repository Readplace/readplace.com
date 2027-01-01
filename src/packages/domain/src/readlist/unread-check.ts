import { z } from "zod";
import { fixedWindowStartSeconds, type RateLimitRule } from "../rate-limit";
import type { ReadlistSlug } from "./readlist-name.schema";

export const UNREAD_CHECK_RULE: RateLimitRule = { limit: 1000, windowSeconds: 86_400 };

const LEASE_MS = 15 * 60 * 1000;

export const UnreadCheckRunIdSchema = z.string().min(1).brand<"UnreadCheckRunId">();
export type UnreadCheckRunId = z.infer<typeof UnreadCheckRunIdSchema>;

export const UnreadCheckStateSchema = z.enum(["running", "done", "limit", "stopped"]);
export type UnreadCheckState = z.infer<typeof UnreadCheckStateSchema>;

export interface UnreadSavesCursor {
	savedAt: string;
	url: string;
}

interface UnreadCheckNumbers {
	total?: number;
	leftOut: number;
	checked: number;
	added: number;
	unchecked: number;
}

export interface UnreadCheckStep extends UnreadCheckNumbers {
	state: UnreadCheckState;
	cursor?: UnreadSavesCursor;
	checksDay: number;
	checksUsed: number;
}

export interface UnreadCheck extends UnreadCheckStep {
	runId: UnreadCheckRunId;
	readlist: ReadlistSlug;
	revision: number;
	pressedAt: Date;
	leaseUntil: Date;
	generation: number;
}

export type UnreadCheckView =
	| { kind: "ready"; limitResetsAt?: Date }
	| { kind: "busy" }
	| ({ kind: "running" } & UnreadCheckNumbers)
	| ({ kind: Exclude<UnreadCheckState, "running">; limitResetsAt?: Date } & UnreadCheckNumbers);

export function unreadCheckDay(at: Date): number {
	return fixedWindowStartSeconds({ nowMs: at.getTime(), windowSeconds: UNREAD_CHECK_RULE.windowSeconds });
}

export function unreadCheckLeaseUntil(at: Date): Date {
	return new Date(at.getTime() + LEASE_MS);
}

export function unreadChecksUsed(params: {
	check: Pick<UnreadCheck, "checksDay" | "checksUsed"> | undefined;
	now: Date;
}): number {
	return params.check?.checksDay === unreadCheckDay(params.now) ? params.check.checksUsed : 0;
}

function limitReset(params: { check: UnreadCheck; now: Date }): { limitResetsAt?: Date } {
	if (unreadChecksUsed(params) < UNREAD_CHECK_RULE.limit) return {};
	return { limitResetsAt: new Date((unreadCheckDay(params.now) + UNREAD_CHECK_RULE.windowSeconds) * 1000) };
}

function numbersOf(check: UnreadCheck): UnreadCheckNumbers {
	const { total, leftOut, checked, added, unchecked } = check;
	return { ...(total === undefined ? {} : { total }), leftOut, checked, added, unchecked };
}

export function unreadCheckView(params: {
	check: UnreadCheck | undefined;
	readlist: ReadlistSlug;
	revision: number;
	now: Date;
}): UnreadCheckView {
	const { check, readlist, revision, now } = params;
	if (check === undefined) return { kind: "ready" };
	const live = check.state === "running" && check.leaseUntil > now;
	if (live && check.readlist !== readlist) return { kind: "busy" };
	if (check.readlist !== readlist || check.revision !== revision) return { kind: "ready", ...limitReset({ check, now }) };
	if (live) return { kind: "running", ...numbersOf(check) };
	return {
		kind: check.state === "running" ? "stopped" : check.state,
		...numbersOf(check),
		...limitReset({ check, now }),
	};
}
