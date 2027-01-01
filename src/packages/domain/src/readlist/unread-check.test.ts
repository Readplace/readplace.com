import assert from "node:assert/strict";
import { ReadlistSlugSchema } from "./readlist-name.schema";
import {
	UNREAD_CHECK_RULE,
	type UnreadCheck,
	UnreadCheckRunIdSchema,
	type UnreadCheckView,
	unreadCheckDay,
	unreadCheckLeaseUntil,
	unreadChecksUsed,
	unreadCheckView,
} from "./unread-check";

const NOW = new Date("2026-12-27T10:00:00.000Z");
const YESTERDAY = new Date("2026-12-26T23:59:59.999Z");
const MIDNIGHT = new Date("2026-12-28T00:00:00.000Z");
const LATER = new Date("2026-12-27T10:00:00.001Z");
const WORK = ReadlistSlugSchema.parse("work");
const HOME = ReadlistSlugSchema.parse("home");

const NUMBERS = { total: 40, leftOut: 3, checked: 12, added: 5, unchecked: 1 };

const LIVE: UnreadCheck = {
	runId: UnreadCheckRunIdSchema.parse("run-1"),
	readlist: WORK,
	revision: 2,
	pressedAt: NOW,
	leaseUntil: LATER,
	generation: 4,
	state: "running",
	...NUMBERS,
	checksDay: unreadCheckDay(NOW),
	checksUsed: 12,
};

const USED_UP = { checksUsed: UNREAD_CHECK_RULE.limit };

describe("unreadCheckView", () => {
	it("shows each state of a check", () => {
		const cases: { name: string; check: UnreadCheck | undefined; view: UnreadCheckView }[] = [
			{ name: "no check", check: undefined, view: { kind: "ready" } },
			{ name: "live, another readlist", check: { ...LIVE, readlist: HOME }, view: { kind: "busy" } },
			{
				name: "live, another readlist, limit used",
				check: { ...LIVE, ...USED_UP, readlist: HOME },
				view: { kind: "busy" },
			},
			{ name: "ended, another readlist", check: { ...LIVE, readlist: HOME, state: "done" }, view: { kind: "ready" } },
			{
				name: "lease passed, another readlist",
				check: { ...LIVE, readlist: HOME, leaseUntil: NOW },
				view: { kind: "ready" },
			},
			{
				name: "ended, another readlist, limit used",
				check: { ...LIVE, ...USED_UP, readlist: HOME, state: "limit" },
				view: { kind: "ready", limitResetsAt: MIDNIGHT },
			},
			{ name: "live, another revision", check: { ...LIVE, revision: 1 }, view: { kind: "ready" } },
			{ name: "ended, another revision", check: { ...LIVE, revision: 1, state: "done" }, view: { kind: "ready" } },
			{ name: "live", check: LIVE, view: { kind: "running", ...NUMBERS } },
			{ name: "live, limit used", check: { ...LIVE, ...USED_UP }, view: { kind: "running", ...NUMBERS } },
			{ name: "lease ends now", check: { ...LIVE, leaseUntil: NOW }, view: { kind: "stopped", ...NUMBERS } },
			{
				name: "lease passed, limit used",
				check: { ...LIVE, ...USED_UP, leaseUntil: YESTERDAY },
				view: { kind: "stopped", ...NUMBERS, limitResetsAt: MIDNIGHT },
			},
			{ name: "done", check: { ...LIVE, state: "done" }, view: { kind: "done", ...NUMBERS } },
			{ name: "stopped", check: { ...LIVE, state: "stopped" }, view: { kind: "stopped", ...NUMBERS } },
			{
				name: "limit used today",
				check: { ...LIVE, ...USED_UP, state: "limit" },
				view: { kind: "limit", ...NUMBERS, limitResetsAt: MIDNIGHT },
			},
			{
				name: "limit used yesterday",
				check: { ...LIVE, ...USED_UP, state: "limit", checksDay: unreadCheckDay(YESTERDAY) },
				view: { kind: "limit", ...NUMBERS },
			},
			{
				name: "one check left today",
				check: { ...LIVE, checksUsed: UNREAD_CHECK_RULE.limit - 1, state: "done" },
				view: { kind: "done", ...NUMBERS },
			},
		];

		for (const { name, check, view } of cases) {
			assert.deepEqual(unreadCheckView({ check, readlist: WORK, revision: 2, now: NOW }), view, name);
		}
	});

	it("leaves the total out until the count has finished", () => {
		const { total: _total, ...counting } = LIVE;
		const { total: _shown, ...numbers } = NUMBERS;

		assert.deepEqual(unreadCheckView({ check: counting, readlist: WORK, revision: 2, now: NOW }), {
			kind: "running",
			...numbers,
		});
	});
});

describe("unreadChecksUsed", () => {
	it("counts the checks of the current UTC day only", () => {
		assert.equal(unreadChecksUsed({ check: undefined, now: NOW }), 0);
		assert.equal(unreadChecksUsed({ check: LIVE, now: NOW }), 12);
		assert.equal(unreadChecksUsed({ check: LIVE, now: MIDNIGHT }), 0);
	});
});

describe("unreadCheckDay", () => {
	it("is the UTC midnight that starts the day, in seconds", () => {
		assert.equal(unreadCheckDay(NOW), Date.parse("2026-12-27T00:00:00.000Z") / 1000);
	});
});

describe("unreadCheckLeaseUntil", () => {
	it("is fifteen minutes later", () => {
		assert.deepEqual(unreadCheckLeaseUntil(NOW), new Date("2026-12-27T10:15:00.000Z"));
	});
});
