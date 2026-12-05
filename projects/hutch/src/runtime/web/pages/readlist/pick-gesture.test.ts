import { readPickGesture, serializedPickGesture, submittedPickRequest } from "./pick-gesture";

const now = new Date("2026-12-04T12:00:00.000Z");

describe("Hand Picked gestures", () => {
	it("preserves the observed decision and gesture identity on a replay", () => {
		const raw = serializedPickGesture(now, "prior-choice");
		const original = submittedPickRequest(raw, now);
		expect(original.observedDecision).toBe("prior-choice");
		expect(submittedPickRequest(raw, new Date(now.getTime() + 1000))).toEqual(original);
	});

	it("withholds evidence of a fresh choice from an absent, malformed or future gesture", () => {
		const future = serializedPickGesture(new Date(now.getTime() + 1), "prior-choice");
		for (const raw of [undefined, "broken", future]) {
			expect(readPickGesture(raw, now.toISOString())).toBeUndefined();
			expect(submittedPickRequest(raw, now).observedDecision).toBeUndefined();
		}
	});
});
