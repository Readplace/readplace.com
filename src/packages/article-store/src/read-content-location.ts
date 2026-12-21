import { z } from "zod";
import { defineDynamoTable, dynamoField, type DynamoDBDocumentClient } from "@packages/storage-client";
import type { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { ServedBodyFields, servedBodyOf } from "./served-body";

const ContentLocationRow = z.object(ServedBodyFields);

export type ReadContentLocation = (id: ArticleResourceUniqueId) => Promise<{ bucket: string; key: string } | undefined>;

export function initReadContentLocation(deps: { client: Pick<DynamoDBDocumentClient, "send">; tableName: string; bucketName: string }): ReadContentLocation {
	const table = defineDynamoTable({ client: deps.client, tableName: deps.tableName, schema: ContentLocationRow });
	return async (id) => {
		const row = await table.get({ url: id.value }, { consistentRead: true });
		if (row === undefined || servedBodyOf(row).kind === "withheld") return undefined;
		if (row.contentLocation === undefined) return { bucket: deps.bucketName, key: id.toS3ContentKey() };
		const object = new URL(row.contentLocation);
		return { bucket: object.hostname, key: object.pathname.slice(1) };
	};
}

// Section offsets are only valid for the immutable object they were derived from.
// Recheck the same withdrawal and provenance gates as a whole-body read.
export function initReadBookLocation(deps: {
	client: Pick<DynamoDBDocumentClient, "send">;
	tableName: string;
	minimumWords: number;
}): ReadContentLocation {
	const schema = ContentLocationRow.extend({ wordCount: dynamoField(z.number()) });
	const table = defineDynamoTable({ client: deps.client, tableName: deps.tableName, schema });
	return async (id) => {
		const row = await table.get({ url: id.value }, { consistentRead: true });
		if (row === undefined || row.wordCount === undefined || row.wordCount < deps.minimumWords) return undefined;
		const body = servedBodyOf(row);
		if (body.kind !== "committed") return undefined;
		const object = new URL(body.location);
		return { bucket: object.hostname, key: object.pathname.slice(1) };
	};
}
