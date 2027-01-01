import assert from "node:assert/strict";
import { ConditionalCheckFailedException, type DynamoDBDocumentClient } from "@packages/storage-client";
import {
	ReadlistSlugSchema,
	type UnreadCheckStep,
	UnreadCheckRunIdSchema,
	unreadCheckDay,
	unreadCheckLeaseUntil,
} from "@packages/domain/readlist";
import { UserIdSchema } from "@packages/domain/user";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-store";
import { initDynamoDbUnreadCheck } from "./dynamodb-unread-check";

const USER = UserIdSchema.parse("unread-check-user");
const WORK = ReadlistSlugSchema.parse("work");
const HOME = ReadlistSlugSchema.parse("home");
const FIRST = UnreadCheckRunIdSchema.parse("run-first");
const SECOND = UnreadCheckRunIdSchema.parse("run-second");
const PRESSED_AT = new Date("2026-12-26T09:00:00.000Z");
const LEASE_END = unreadCheckLeaseUntil(PRESSED_AT);
const BEFORE_LEASE_END = new Date(LEASE_END.getTime() - 1);
const STEP_AT = new Date("2026-12-26T09:05:00.000Z");
const CURSOR = { savedAt: "2026-12-01T00:00:00.000Z", url: "example.com/a" };

const COUNTED: UnreadCheckStep = {
	state: "running",
	cursor: CURSOR,
	total: 30,
	leftOut: 4,
	checked: 10,
	added: 3,
	unchecked: 1,
	checksDay: unreadCheckDay(PRESSED_AT),
	checksUsed: 11,
};

const NO_COUNTS = { leftOut: 0, checked: 0, added: 0, unchecked: 0 };

type UnreadCheckStore = ReturnType<typeof initDynamoDbUnreadCheck>;
type Row = Record<string, unknown>;

type CommandInput = {
	Key: Row;
	ConsistentRead?: boolean;
	UpdateExpression: string;
	ConditionExpression: string;
	ExpressionAttributeNames: Record<string, string>;
	ExpressionAttributeValues: Record<string, unknown>;
};

const COMPARISONS: Record<string, (order: { left: string | number; right: string | number }) => boolean> = {
	"=": ({ left, right }) => left === right,
	"<>": ({ left, right }) => left !== right,
	"<": ({ left, right }) => left < right,
	"<=": ({ left, right }) => left <= right,
	">": ({ left, right }) => left > right,
	">=": ({ left, right }) => left >= right,
};

function expressionReader(input: CommandInput) {
	const used = new Set<string>();

	const nameOf = (token: string): string => {
		assert.ok(token.startsWith("#"), `attribute name is not aliased: ${token}`);
		const name = input.ExpressionAttributeNames[token];
		assert.ok(name !== undefined, `undeclared name: ${token}`);
		used.add(token);
		return name;
	};
	const operandOf = (params: { row: Row; token: string }): unknown => {
		if (!params.token.startsWith(":")) return params.row[nameOf(params.token)];
		assert.ok(params.token in input.ExpressionAttributeValues, `undeclared value: ${params.token}`);
		used.add(params.token);
		const value = input.ExpressionAttributeValues[params.token];
		assert.notEqual(value, undefined, `undefined value: ${params.token}`);
		return value;
	};
	const tokensOf = (expression: string) => {
		const tokens = expression.match(/<>|<=|>=|[=<>(),]|[#:]?\w+/g) ?? [];
		assert.equal(tokens.join(""), expression.replaceAll(" ", ""), `unparsed expression: ${expression}`);
		let at = 0;
		const peek = () => tokens[at];
		const next = (expected?: string): string => {
			const token = tokens[at];
			assert.ok(token !== undefined, `expression ended early: ${expression}`);
			if (expected !== undefined) assert.equal(token, expected, expression);
			at += 1;
			return token;
		};
		return { peek, next };
	};

	const holds = (row: Row): boolean => {
		const { peek, next } = tokensOf(input.ConditionExpression);
		const comparable = (value: unknown): value is string | number =>
			typeof value === "string" || typeof value === "number";
		const readTerm = (): boolean => {
			if (peek() === "(") {
				next("(");
				const inner = readAny();
				next(")");
				return inner;
			}
			if (peek() === "attribute_exists" || peek() === "attribute_not_exists") {
				const wantsPresent = next() === "attribute_exists";
				next("(");
				const present = row[nameOf(next())] !== undefined;
				next(")");
				return present === wantsPresent;
			}
			const left = operandOf({ row, token: next() });
			const operator = next();
			if (operator === "IN") {
				next("(");
				const options = [operandOf({ row, token: next() })];
				while (peek() === ",") {
					next(",");
					options.push(operandOf({ row, token: next() }));
				}
				next(")");
				return options.includes(left);
			}
			const compare = COMPARISONS[operator];
			assert.ok(compare, `unknown operator: ${operator}`);
			const right = operandOf({ row, token: next() });
			if (!comparable(left) || !comparable(right) || typeof left !== typeof right) return operator === "<>";
			return compare({ left, right });
		};
		const readAll = (): boolean => {
			let result = readTerm();
			while (peek() === "AND") {
				next("AND");
				const term = readTerm();
				result = result && term;
			}
			return result;
		};
		const readAny = (): boolean => {
			let result = readAll();
			while (peek() === "OR") {
				next("OR");
				const all = readAll();
				result = result || all;
			}
			return result;
		};
		const result = readAny();
		assert.equal(peek(), undefined, "condition holds unread tokens");
		return result;
	};

	const updated = (row: Row): Row => {
		const { peek, next } = tokensOf(input.UpdateExpression);
		const result: Row = { ...input.Key, ...row };
		const written = new Set<string>();
		const target = (): string => {
			const name = nameOf(next());
			assert.ok(!written.has(name), `attribute written twice: ${name}`);
			assert.ok(!(name in input.Key), `key attribute written: ${name}`);
			written.add(name);
			return name;
		};
		const assign = () => {
			const name = target();
			next("=");
			if (peek() !== "if_not_exists") {
				result[name] = operandOf({ row, token: next() });
				return;
			}
			next("if_not_exists");
			next("(");
			const stored = row[nameOf(next())];
			next(",");
			const otherwise = operandOf({ row, token: next() });
			next(")");
			result[name] = stored ?? otherwise;
		};
		const remove = () => {
			delete result[target()];
		};
		const clauses: Record<string, () => void> = { SET: assign, REMOVE: remove };
		while (peek() !== undefined) {
			const clause = clauses[next()];
			assert.ok(clause, `unknown clause: ${input.UpdateExpression}`);
			clause();
			while (peek() === ",") {
				next(",");
				clause();
			}
		}
		return result;
	};

	const assertAllUsed = () => {
		const declared = [...Object.keys(input.ExpressionAttributeNames), ...Object.keys(input.ExpressionAttributeValues)];
		assert.deepEqual([...used].sort(), declared.sort(), "every declared name and value is used");
	};

	return { holds, updated, assertAllUsed };
}

function dynamoDbHarness() {
	const rows = new Map<string, Row>();
	const send = async (command: { constructor: { name: string }; input: CommandInput }) => {
		const { input } = command;
		assert.deepEqual(input.Key, { userId: USER, url: `readplace:unread-check/${USER}` });
		const id = JSON.stringify(input.Key);
		if (command.constructor.name === "GetCommand") {
			assert.equal(input.ConsistentRead, true);
			return { Item: rows.get(id) };
		}
		assert.equal(command.constructor.name, "UpdateCommand");
		const reader = expressionReader(input);
		const row = rows.get(id) ?? {};
		const accepted = reader.holds(row);
		const next = reader.updated(row);
		reader.assertAllUsed();
		if (!accepted) {
			throw new ConditionalCheckFailedException({ message: "The conditional request failed", $metadata: {} });
		}
		rows.set(id, next);
		return {};
	};
	const client: Partial<DynamoDBDocumentClient> = { send: send as DynamoDBDocumentClient["send"] };
	return {
		store: initDynamoDbUnreadCheck({
			client: client as DynamoDBDocumentClient,
			userArticlesTableName: "user-articles",
		}),
		rows,
	};
}

const PRESS = { runId: FIRST, readlist: WORK, revision: 2, pressedAt: PRESSED_AT };
const press = { ...PRESS, userId: USER };
const step = { userId: USER, runId: FIRST, generation: 0, at: STEP_AT, step: COUNTED };

describe.each<{ name: string; initStore: () => UnreadCheckStore }>([
	{ name: "DynamoDB", initStore: () => dynamoDbHarness().store },
	{ name: "in-memory", initStore: () => initInMemoryArticleStore() },
])("unread check contract: $name", ({ initStore }) => {
	it("claims, refuses and replaces a check", async () => {
		const store = initStore();
		expect(await store.findUnreadCheck({ userId: USER })).toBeUndefined();

		expect(await store.startUnreadCheck(press)).toEqual({ outcome: "started" });
		const claimed = await store.findUnreadCheck({ userId: USER });
		expect(claimed).toEqual({
			runId: FIRST,
			readlist: WORK,
			revision: 2,
			pressedAt: PRESSED_AT,
			leaseUntil: LEASE_END,
			generation: 0,
			state: "running",
			...NO_COUNTS,
			checksDay: unreadCheckDay(PRESSED_AT),
			checksUsed: 0,
		});

		const second = { ...press, runId: SECOND, pressedAt: BEFORE_LEASE_END };
		for (const refused of [
			second,
			{ ...second, revision: 1 },
			{ ...second, readlist: HOME },
			{ ...second, readlist: HOME, revision: 3 },
		]) {
			expect(await store.startUnreadCheck(refused)).toEqual({ outcome: "busy" });
		}
		expect(await store.findUnreadCheck({ userId: USER })).toEqual(claimed);

		expect(await store.startUnreadCheck({ ...second, revision: 3 })).toEqual({ outcome: "started" });
		expect(await store.findUnreadCheck({ userId: USER })).toMatchObject({
			runId: SECOND,
			revision: 3,
			leaseUntil: unreadCheckLeaseUntil(BEFORE_LEASE_END),
		});
	});

	it("lets another readlist claim a check whose lease ends now", async () => {
		const store = initStore();
		await store.startUnreadCheck(press);

		const other = { ...press, runId: SECOND, readlist: HOME, revision: 1, pressedAt: LEASE_END };
		expect(await store.startUnreadCheck(other)).toEqual({ outcome: "started" });
		expect(await store.findUnreadCheck({ userId: USER })).toMatchObject({ runId: SECOND, readlist: HOME });
	});

	it.each(["done", "limit", "stopped"] as const)("starts afresh over a check that ended %s", async (state) => {
		const store = initStore();
		await store.startUnreadCheck(press);
		expect(await store.recordUnreadCheckStep({ ...step, step: { ...COUNTED, state } })).toEqual({ outcome: "recorded" });

		const pressedAt = new Date("2026-12-26T09:06:00.000Z");
		expect(await store.startUnreadCheck({ ...press, runId: SECOND, readlist: HOME, pressedAt })).toEqual({
			outcome: "started",
		});
		expect(await store.findUnreadCheck({ userId: USER })).toEqual({
			runId: SECOND,
			readlist: HOME,
			revision: 2,
			pressedAt,
			leaseUntil: unreadCheckLeaseUntil(pressedAt),
			generation: 0,
			state: "running",
			cursor: undefined,
			total: undefined,
			...NO_COUNTS,
			checksDay: COUNTED.checksDay,
			checksUsed: COUNTED.checksUsed,
		});
	});

	it("keeps the day a claim found, so a new day starts at nothing used", async () => {
		const store = initStore();
		await store.startUnreadCheck(press);
		await store.recordUnreadCheckStep({ ...step, step: { ...COUNTED, state: "done" } });

		await store.startUnreadCheck({ ...press, runId: SECOND, pressedAt: new Date("2026-12-27T09:00:00.000Z") });
		expect(await store.findUnreadCheck({ userId: USER })).toMatchObject({
			checksDay: unreadCheckDay(PRESSED_AT),
			checksUsed: COUNTED.checksUsed,
		});
	});

	it("moves a check only for the message that holds it", async () => {
		const store = initStore();
		expect(await store.recordUnreadCheckStep(step)).toEqual({ outcome: "stale" });
		expect(await store.findUnreadCheck({ userId: USER })).toBeUndefined();

		await store.startUnreadCheck(press);
		const claimed = await store.findUnreadCheck({ userId: USER });
		for (const stale of [
			{ ...step, runId: SECOND },
			{ ...step, generation: 1 },
		]) {
			expect(await store.recordUnreadCheckStep(stale)).toEqual({ outcome: "stale" });
		}
		expect(await store.findUnreadCheck({ userId: USER })).toEqual(claimed);

		expect(await store.recordUnreadCheckStep(step)).toEqual({ outcome: "recorded" });
		const moved = {
			...PRESS,
			...COUNTED,
			leaseUntil: unreadCheckLeaseUntil(STEP_AT),
			generation: 1,
		};
		expect(await store.findUnreadCheck({ userId: USER })).toEqual(moved);
		expect(await store.recordUnreadCheckStep(step)).toEqual({ outcome: "stale" });
		expect(await store.findUnreadCheck({ userId: USER })).toEqual(moved);
	});

	it("keeps the stored cursor and total when a step brings none", async () => {
		const store = initStore();
		await store.startUnreadCheck(press);
		await store.recordUnreadCheckStep(step);

		const last = { ...COUNTED, state: "done", cursor: undefined, total: undefined, checked: 30 } as const;
		expect(await store.recordUnreadCheckStep({ ...step, generation: 1, step: last })).toEqual({ outcome: "recorded" });
		expect(await store.findUnreadCheck({ userId: USER })).toMatchObject({
			state: "done",
			cursor: CURSOR,
			total: 30,
			checked: 30,
			generation: 2,
		});
	});

	it("resumes a stopped check from the step it holds", async () => {
		const store = initStore();
		await store.startUnreadCheck(press);
		await store.stopUnreadCheck({ userId: USER, runId: FIRST, generation: 0 });

		expect(await store.recordUnreadCheckStep(step)).toEqual({ outcome: "recorded" });
		expect(await store.findUnreadCheck({ userId: USER })).toMatchObject({ state: "running", generation: 1 });
	});

	it("stops only a running check", async () => {
		const store = initStore();
		const stop = { userId: USER, runId: FIRST, generation: 0 };
		expect(await store.stopUnreadCheck(stop)).toEqual({ outcome: "stale" });
		expect(await store.findUnreadCheck({ userId: USER })).toBeUndefined();

		await store.startUnreadCheck(press);
		const claimed = await store.findUnreadCheck({ userId: USER });
		expect(await store.stopUnreadCheck({ ...stop, runId: SECOND })).toEqual({ outcome: "stale" });
		expect(await store.stopUnreadCheck({ ...stop, generation: 1 })).toEqual({ outcome: "stale" });
		expect(await store.findUnreadCheck({ userId: USER })).toEqual(claimed);
		expect(await store.stopUnreadCheck(stop)).toEqual({ outcome: "recorded" });
		expect(await store.findUnreadCheck({ userId: USER })).toEqual({ ...claimed, state: "stopped" });
		expect(await store.stopUnreadCheck(stop)).toEqual({ outcome: "stale" });

		await store.startUnreadCheck(press);
		await store.recordUnreadCheckStep(step);
		const oneAhead = await store.findUnreadCheck({ userId: USER });
		expect(await store.stopUnreadCheck(stop)).toEqual({ outcome: "recorded" });
		expect(await store.findUnreadCheck({ userId: USER })).toEqual({ ...oneAhead, state: "stopped" });

		await store.startUnreadCheck(press);
		await store.recordUnreadCheckStep(step);
		await store.recordUnreadCheckStep({ ...step, generation: 1 });
		const twoAhead = await store.findUnreadCheck({ userId: USER });
		expect(await store.stopUnreadCheck(stop)).toEqual({ outcome: "stale" });
		expect(await store.findUnreadCheck({ userId: USER })).toEqual(twoAhead);

		await store.recordUnreadCheckStep({ ...step, generation: 2, step: { ...COUNTED, state: "done" } });
		const done = await store.findUnreadCheck({ userId: USER });
		expect(await store.stopUnreadCheck({ ...stop, generation: 3 })).toEqual({ outcome: "stale" });
		expect(await store.findUnreadCheck({ userId: USER })).toEqual(done);
	});
});

describe("the stored unread check", () => {
	it("holds ISO dates and none of the attributes a save is listed or expired by", async () => {
		const { store, rows } = dynamoDbHarness();
		await store.startUnreadCheck(press);

		expect([...rows.values()]).toStrictEqual([
			{
				userId: USER,
				url: `readplace:unread-check/${USER}`,
				runId: FIRST,
				readlist: WORK,
				revision: 2,
				pressedAt: "2026-12-26T09:00:00.000Z",
				leaseUntil: "2026-12-26T09:15:00.000Z",
				generation: 0,
				state: "running",
				...NO_COUNTS,
				checksDay: unreadCheckDay(PRESSED_AT),
				checksUsed: 0,
			},
		]);
	});
});
