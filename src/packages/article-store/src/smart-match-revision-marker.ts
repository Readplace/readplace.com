import { type ReadlistSlug, ReadlistSlugSchema } from "@packages/domain/readlist";
import type {
	FindSmartMatchRevisions,
	RecordSmartMatchRevision,
	SmartFilingIntent,
} from "@packages/provider-contracts/article-store";
import { type DynamoDBDocumentClient, defineDynamoTable, writeIfCondition } from "@packages/storage-client";
import { z } from "zod";

const SMART_MATCH_REVISION_PREFIX = "smartMatchRevision#";

export function smartMatchRevisionAttribute(readlist: ReadlistSlug): string {
	return `${SMART_MATCH_REVISION_PREFIX}${readlist}`;
}

const SMART_FILING_PREFIX = "smartFiling#";

export function smartFilingAttribute(params: { readlist: ReadlistSlug; revision: number }): string {
	return `${SMART_FILING_PREFIX}${params.readlist}#${params.revision}`;
}

export const SmartFilingMarker = z.object({
	requestedAt: z.iso.datetime(),
	membershipSavedAt: z.iso.datetime(),
	sharedSavedAt: z.iso.datetime(),
});

export function smartFilingMarker(intent: SmartFilingIntent): z.infer<typeof SmartFilingMarker> {
	return {
		requestedAt: intent.requestedAt.toISOString(),
		membershipSavedAt: intent.membershipSavedAt.toISOString(),
		sharedSavedAt: intent.sharedSavedAt.toISOString(),
	};
}

function smartFilingFrom(attribute: string, value: unknown): SmartFilingIntent {
	const [readlist, revision] = attribute.slice(SMART_FILING_PREFIX.length).split("#");
	const marker = SmartFilingMarker.parse(value);
	return {
		readlist: ReadlistSlugSchema.parse(readlist),
		revision: z.coerce.number().int().parse(revision),
		requestedAt: new Date(marker.requestedAt),
		membershipSavedAt: new Date(marker.membershipSavedAt),
		sharedSavedAt: new Date(marker.sharedSavedAt),
	};
}

const AllRowMarkers = z.looseObject({ savedAt: z.string().optional() });

export function initFindSmartMatchRevisions(deps: {
	client: DynamoDBDocumentClient;
	userArticlesTableName: string;
}): FindSmartMatchRevisions {
	const allRows = defineDynamoTable({
		client: deps.client,
		tableName: deps.userArticlesTableName,
		schema: AllRowMarkers,
	});
	return async ({ userId, storedKey }) => {
		const row = await allRows.get({ userId, url: storedKey }, { consistentRead: true });
		if (row?.savedAt === undefined) return { kind: "not-in-all" };
		const revisions = new Map<ReadlistSlug, number>();
		const filings: SmartFilingIntent[] = [];
		for (const [attribute, value] of Object.entries(row)) {
			if (attribute.startsWith(SMART_FILING_PREFIX)) filings.push(smartFilingFrom(attribute, value));
			if (!attribute.startsWith(SMART_MATCH_REVISION_PREFIX)) continue;
			revisions.set(
				ReadlistSlugSchema.parse(attribute.slice(SMART_MATCH_REVISION_PREFIX.length)),
				z.number().parse(value),
			);
		}
		return { kind: "in-all", savedAt: new Date(row.savedAt), revisions, filings };
	};
}

export function initRecordSmartMatchRevision(deps: {
	client: DynamoDBDocumentClient;
	userArticlesTableName: string;
}): RecordSmartMatchRevision {
	const allRows = defineDynamoTable({
		client: deps.client,
		tableName: deps.userArticlesTableName,
		schema: z.object({ userId: z.string(), url: z.string() }),
	});
	return async ({ userId, storedKey, readlist, revision, resolvedFiling }) => {
		const unrecorded = "attribute_exists(savedAt) AND (attribute_not_exists(#marker) OR #marker < :revision)";
		const filing =
			resolvedFiling === undefined
				? { update: "SET #marker = :revision", condition: "attribute_not_exists(#filing)", values: {} }
				: {
						update: "SET #marker = :revision REMOVE #filing",
						condition: "(attribute_not_exists(#filing) OR #filing.requestedAt = :requestedAt)",
						values: { ":requestedAt": resolvedFiling.requestedAt.toISOString() },
					};
		const outcome = await writeIfCondition(() =>
			allRows.update({
				Key: { userId, url: storedKey },
				UpdateExpression: filing.update,
				ConditionExpression: `${unrecorded} AND ${filing.condition}`,
				ExpressionAttributeNames: {
					"#marker": smartMatchRevisionAttribute(readlist),
					"#filing": smartFilingAttribute({ readlist, revision }),
				},
				ExpressionAttributeValues: { ":revision": revision, ...filing.values },
			}),
		);
		return { recorded: outcome.kind === "written" };
	};
}
