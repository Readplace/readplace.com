import { newSaveAttemptId, SaveAttemptIdSchema, type PersonalPickRequest } from "@packages/domain/article";
import { z } from "zod";
import { safeJsonParse } from "../../../safe-json-parse";

const PickGestureSchema = z.object({
	requestedAt: z.iso.datetime(),
	attemptId: z.uuid().pipe(SaveAttemptIdSchema),
	observedDecision: z.string().max(200).nullable(),
});

export function readPickGesture(raw: unknown, now: string): PersonalPickRequest | undefined {
	if (typeof raw !== "string") return undefined;
	const gesture = PickGestureSchema.safeParse(safeJsonParse(raw));
	if (gesture.success && Date.parse(gesture.data.requestedAt) <= Date.parse(now)) return gesture.data;
	return undefined;
}

export function serializedPickGesture(now: Date, observedDecision: string | null): string {
	return JSON.stringify({ attemptId: newSaveAttemptId(), requestedAt: now.toISOString(), observedDecision });
}

export function pickGestureFields(now: Date, decision?: string) {
	return [{ name: "pickGesture", type: "hidden", value: serializedPickGesture(now, decision ?? null) }];
}

export function submittedPickRequest(raw: unknown, now: Date, options: { undo?: boolean } = {}): PersonalPickRequest {
	return readPickGesture(raw, now.toISOString()) ?? {
		attemptId: newSaveAttemptId(),
		requestedAt: now.toISOString(),
		// A legacy Undo can reverse an unversioned pick. It never observed a later explicit choice.
		...(options.undo ? { observedDecision: null } : {}),
	};
}
