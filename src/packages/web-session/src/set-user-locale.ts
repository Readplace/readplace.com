import {
	type DynamoDBDocumentClient,
	defineDynamoTable,
	forEachQueryPage,
	writeIfCondition,
} from "@packages/storage-client";
import type { RecordSystemLocale, SetUserLocale } from "@packages/provider-contracts/auth";
import { z } from "zod";

type LocaleTables = {
	client: DynamoDBDocumentClient;
	usersTableName: string;
	sessionsTableName: string;
};

export function initSetUserLocale(deps: LocaleTables): SetUserLocale {
	return initWriteLocaleAttribute({ ...deps, attribute: "locale" });
}

export function initRecordSystemLocale(deps: LocaleTables): RecordSystemLocale {
	const writeSystemLocale = initWriteLocaleAttribute({ ...deps, attribute: "systemLocale" });
	return async (input) => {
		await writeSystemLocale(input);
	};
}

function initWriteLocaleAttribute(deps: LocaleTables & { attribute: "locale" | "systemLocale" }): SetUserLocale {
	const userEmails = defineDynamoTable({
		client: deps.client,
		tableName: deps.usersTableName,
		schema: z.object({ email: z.string() }),
	});
	const sessionKeysByUser = defineDynamoTable({
		client: deps.client,
		tableName: deps.sessionsTableName,
		schema: z.object({ sessionId: z.string() }),
	});

	return async ({ userId, locale }) => {
		const localeWrite =
			locale === undefined
				? { UpdateExpression: "REMOVE #locale", localeValues: {}, sessionValues: {} }
				: {
						UpdateExpression: "SET #locale = :locale",
						localeValues: { ":locale": locale },
						sessionValues: { ExpressionAttributeValues: { ":locale": locale } },
					};
		const row = (
			await userEmails.query({
				IndexName: "userId-index",
				KeyConditionExpression: "userId = :userId",
				ExpressionAttributeValues: { ":userId": userId },
				Limit: 1,
			})
		).items[0];
		if (row === undefined) return false;
		const outcome = await writeIfCondition(() =>
			userEmails.update({
				Key: { email: row.email },
				UpdateExpression: localeWrite.UpdateExpression,
				ExpressionAttributeNames: { "#locale": deps.attribute },
				ConditionExpression: "userId = :userId AND attribute_not_exists(deletedAt)",
				ExpressionAttributeValues: { ":userId": userId, ...localeWrite.localeValues },
			}),
		);
		if (outcome.kind === "condition-failed") return false;
		await forEachQueryPage(
			sessionKeysByUser,
			{
				IndexName: "userId-index",
				KeyConditionExpression: "userId = :userId",
				ExpressionAttributeValues: { ":userId": userId },
			},
			async (rows) => {
				await Promise.all(
					rows.map((session) =>
						writeIfCondition(() =>
							sessionKeysByUser.update({
								Key: { sessionId: session.sessionId },
								UpdateExpression: localeWrite.UpdateExpression,
								ExpressionAttributeNames: { "#locale": deps.attribute },
								ConditionExpression: "attribute_exists(sessionId)",
								...localeWrite.sessionValues,
							}),
						),
					),
				);
			},
		);
		return true;
	};
}
