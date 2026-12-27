import {
	ReadlistSlugSchema,
	type UnreadCheck,
	UnreadCheckRunIdSchema,
	UnreadCheckStateSchema,
	unreadCheckDay,
	unreadCheckLeaseUntil,
} from "@packages/domain/readlist";
import type { UserId } from "@packages/domain/user";
import type {
	FindUnreadCheck,
	RecordUnreadCheckStep,
	StartUnreadCheck,
	StopUnreadCheck,
} from "@packages/provider-contracts/article-store";
import { type DynamoDBDocumentClient, defineDynamoTable, dynamoField, writeIfCondition } from "@packages/storage-client";
import { z } from "zod";
import { unreadCheckKey } from "./user-readlist-partition";

const UnreadCheckItem = z.object({
	runId: UnreadCheckRunIdSchema,
	readlist: ReadlistSlugSchema,
	revision: z.number(),
	pressedAt: z.string(),
	leaseUntil: z.string(),
	generation: z.number(),
	state: UnreadCheckStateSchema,
	cursor: dynamoField(z.object({ savedAt: z.string(), url: z.string() })),
	total: dynamoField(z.number()),
	leftOut: z.number(),
	checked: z.number(),
	added: z.number(),
	unchecked: z.number(),
	checksDay: z.number(),
	checksUsed: z.number(),
});

function toUnreadCheck(item: z.infer<typeof UnreadCheckItem>): UnreadCheck {
	return { ...item, pressedAt: new Date(item.pressedAt), leaseUntil: new Date(item.leaseUntil) };
}

function namesOf(columns: readonly string[]): Record<string, string> {
	return Object.fromEntries(columns.map((column) => [`#${column}`, column]));
}

function assignmentOf(fields: Partial<z.input<typeof UnreadCheckItem>>) {
	const present = Object.entries(fields).filter(([, value]) => value !== undefined);
	return {
		clauses: present.map(([column]) => `#${column} = :${column}`).join(", "),
		names: namesOf(present.map(([column]) => column)),
		values: Object.fromEntries(present.map(([column, value]) => [`:${column}`, value])),
	};
}

export function initDynamoDbUnreadCheck(deps: { client: DynamoDBDocumentClient; userArticlesTableName: string }): {
	startUnreadCheck: StartUnreadCheck;
	recordUnreadCheckStep: RecordUnreadCheckStep;
	stopUnreadCheck: StopUnreadCheck;
	findUnreadCheck: FindUnreadCheck;
} {
	const checks = defineDynamoTable({
		client: deps.client,
		tableName: deps.userArticlesTableName,
		schema: UnreadCheckItem,
	});

	const keyOf = (userId: UserId) => ({ userId, url: unreadCheckKey(userId) });

	const startUnreadCheck: StartUnreadCheck = async ({ userId, runId, readlist, revision, pressedAt }) => {
		const claim = assignmentOf({
			runId,
			readlist,
			revision,
			pressedAt: pressedAt.toISOString(),
			leaseUntil: unreadCheckLeaseUntil(pressedAt).toISOString(),
			generation: 0,
			state: "running",
			leftOut: 0,
			checked: 0,
			added: 0,
			unchecked: 0,
		});
		const outcome = await writeIfCondition(() =>
			checks.update({
				Key: keyOf(userId),
				UpdateExpression: `SET ${claim.clauses}, #checksDay = if_not_exists(#checksDay, :checksDay), #checksUsed = if_not_exists(#checksUsed, :noChecks) REMOVE #cursor, #total`,
				ConditionExpression:
					"attribute_not_exists(#url) OR #state <> :state OR #leaseUntil <= :pressedAt OR (#readlist = :readlist AND #revision < :revision)",
				ExpressionAttributeNames: { ...claim.names, ...namesOf(["url", "checksDay", "checksUsed", "cursor", "total"]) },
				ExpressionAttributeValues: { ...claim.values, ":checksDay": unreadCheckDay(pressedAt), ":noChecks": 0 },
			}),
		);
		return outcome.kind === "written" ? { outcome: "started" } : { outcome: "busy" };
	};

	const recordUnreadCheckStep: RecordUnreadCheckStep = async ({ userId, runId, generation, at, step }) => {
		const moved = assignmentOf({ ...step, leaseUntil: unreadCheckLeaseUntil(at).toISOString(), generation: generation + 1 });
		const outcome = await writeIfCondition(() =>
			checks.update({
				Key: keyOf(userId),
				UpdateExpression: `SET ${moved.clauses}`,
				ConditionExpression: "#runId = :runId AND #generation = :heldGeneration",
				ExpressionAttributeNames: { ...moved.names, ...namesOf(["runId"]) },
				ExpressionAttributeValues: { ...moved.values, ":runId": runId, ":heldGeneration": generation },
			}),
		);
		return outcome.kind === "written" ? { outcome: "recorded" } : { outcome: "stale" };
	};

	const stopUnreadCheck: StopUnreadCheck = async ({ userId, runId, generation }) => {
		const outcome = await writeIfCondition(() =>
			checks.update({
				Key: keyOf(userId),
				UpdateExpression: "SET #state = :stopped",
				ConditionExpression: "#runId = :runId AND #state = :running AND #generation IN (:generation, :oneAhead)",
				ExpressionAttributeNames: namesOf(["runId", "state", "generation"]),
				ExpressionAttributeValues: {
					":stopped": "stopped",
					":running": "running",
					":runId": runId,
					":generation": generation,
					":oneAhead": generation + 1,
				},
			}),
		);
		return outcome.kind === "written" ? { outcome: "recorded" } : { outcome: "stale" };
	};

	const findUnreadCheck: FindUnreadCheck = async ({ userId }) => {
		const item = await checks.get(keyOf(userId), { consistentRead: true });
		return item === undefined ? undefined : toUnreadCheck(item);
	};

	return { startUnreadCheck, recordUnreadCheckStep, stopUnreadCheck, findUnreadCheck };
}
