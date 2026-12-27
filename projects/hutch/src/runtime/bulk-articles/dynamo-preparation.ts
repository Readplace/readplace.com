import assert from "node:assert";
import { HAND_PICKED_SCOPE } from "@packages/domain/readlist";
import { z } from "zod";
import { defineDynamoTable, dynamoField, type DynamoDBDocumentClient } from "@packages/storage-client";
import { NEWSLETTER_SAVE_FILTER, UNKNOWN_ORIGIN_FILTER, readlistPartitionValue } from "@packages/article-store";
import { discoveryCandidateOf, isSavedFromSelectedSender, matchesArticleDiscovery, personalReadlistPartition, ReaderArticleHashId, readlistFilterOf, resolveArticleDiscovery, type SavedArticle, SaveProvenanceSchema, searchableTextOf } from "@packages/domain/article";
import type { FindArticleById, FindReadlistArticleById, FindSearchableText } from "@packages/provider-contracts/article-store";
import { BULK_CHUNK_SIZE, namedOrigin, selectedSenders, selectionTarget, type BulkSelection, type SelectionTarget } from "./selection";

const Cursor = z.object({ key: z.record(z.string(), z.string()).optional() });

const SENDER_PAGE_ROWS = 256;

export function initBulkPreparation(deps: {
	client: DynamoDBDocumentClient; saves: string; findReadlistArticleById: FindReadlistArticleById; findArticleById: FindArticleById;
	findSearchableText: FindSearchableText;
}) {
	const saves = defineDynamoTable({ client: deps.client, tableName: deps.saves, schema: z.object({
		url: z.string().optional(), savedAt: z.string().optional(), personalOrder: z.string().optional(),
		provenance: dynamoField(SaveProvenanceSchema), emailSenders: dynamoField(z.set(z.string())),
	}) });
	return async (job: BulkSelection, remainingMs: () => number) => {
		const { userId, spec } = job;
		const named = namedOrigin(spec);
		const personal = spec.origin?.slug === HAND_PICKED_SCOPE;
		const partition = named ? readlistPartitionValue({ userId, readlist: named.slug }) : userId;
		const cursor = Cursor.parse(job.cursor ? JSON.parse(job.cursor) : {});
		const discovery = spec.discovery && resolveArticleDiscovery({ ...readlistFilterOf(spec.discovery), q: spec.discovery.q, now: new Date(job.createdAt), generatedContent: spec.discovery.generatedContent });
		const targets: SelectionTarget[] = [];
		async function isDiscovered(article: SavedArticle) {
			if (!discovery) return true;
			const text = discovery.terms.length > 0
				? await deps.findSearchableText({ userId, article, generatedContent: discovery.generatedContent })
				: searchableTextOf({ article, highlights: [], summary: undefined, words: undefined });
			return matchesArticleDiscovery(discoveryCandidateOf({ article, text }), discovery);
		}
		async function collect(id: ReaderArticleHashId) {
			const article = named ? await deps.findReadlistArticleById({ userId, readlist: named.slug, id }) : await deps.findArticleById(id, userId);
			if (!article) return false;
			const pick = named && (spec.source === "picked" || spec.source === "sender") ? (await deps.findArticleById(id, userId))?.personalPickedAt : article.personalPickedAt;
			if (article.savedAt.toISOString() <= job.createdAt && article.status === spec.status
				&& ((!personal && spec.source !== "picked") || pick && pick.toISOString() < job.createdAt)
				&& (spec.source !== "bulk" || article.bulkSave || article.provenance?.kind === "import")
				&& await isDiscovered(article)) targets.push({ ...selectionTarget(article), ...(pick ? { picked: true } : {}) });
			return true;
		}
		const senders = spec.source === "sender" ? selectedSenders(spec) : undefined;
		assert(spec.source !== "sender" || senders, "a sender job always names its senders");
		const pickedScope = (personal && spec.source === "all" || spec.source === "picked" && !named) ? personalReadlistPartition(userId, "picked", spec.status) : undefined;
		const rawUnknownOrigin = spec.source === "unknown";
		const index = pickedScope ? {
			IndexName: "personalScope-personalOrder-index",
			KeyConditionExpression: "personalScope = :scope AND personalOrder <= :cutoff",
			ExpressionAttributeValues: { ":scope": pickedScope, ":cutoff": `${job.createdAt}#\uffff` },
		} : {
			IndexName: "userId-savedAt-index",
			KeyConditionExpression: "userId = :user AND savedAt <= :cutoff",
			...(rawUnknownOrigin ? { FilterExpression: UNKNOWN_ORIGIN_FILTER } : {}),
			...(senders ? { FilterExpression: `(${NEWSLETTER_SAVE_FILTER.expression}) AND #status = :status`, ExpressionAttributeNames: { ...NEWSLETTER_SAVE_FILTER.names, "#status": "status" } } : {}),
			ExpressionAttributeValues: { ":user": partition, ":cutoff": job.createdAt, ...(rawUnknownOrigin ? { ":flag": true } : {}),
				...(senders ? { ...NEWSLETTER_SAVE_FILTER.values, ":status": spec.status } : {}) },
		};
		let start: Record<string, unknown> | undefined = senders && !cursor.key?.savedAt ? undefined : cursor.key;
		let last: Record<string, unknown> | undefined;
		for (;;) {
			const page = await saves.query({ ...index, Limit: senders ? SENDER_PAGE_ROWS : BULK_CHUNK_SIZE, ExclusiveStartKey: start });
			for (const row of page.items) {
				if (remainingMs() < 10_000) {
					if (!last) throw new Error("bulk preparation needs more time");
					return { targets, next: JSON.stringify({ key: last }) };
				}
				if (!row.url || !row.savedAt) throw new Error("save index returned an incomplete key");
				if (!senders || isSavedFromSelectedSender({ senders, row: { emailSenders: [...(row.emailSenders ?? [])], provenance: row.provenance } })) await collect(ReaderArticleHashId.fromResourceUniqueId(row.url));
				if (pickedScope && !row.personalOrder) throw new Error("personal index returned an incomplete key");
				last = pickedScope && row.personalOrder
					? { userId, url: row.url, personalScope: pickedScope, personalOrder: row.personalOrder }
					: { userId: partition, url: row.url, savedAt: row.savedAt };
				if (senders && targets.length === BULK_CHUNK_SIZE) return { targets, next: JSON.stringify({ key: last }) };
			}
			if (!senders || !page.lastEvaluatedKey) return { targets, next: page.lastEvaluatedKey && JSON.stringify({ key: page.lastEvaluatedKey }) };
			start = last = page.lastEvaluatedKey;
			if (remainingMs() < 10_000) return { targets, next: JSON.stringify({ key: last }) };
		}
	};
}
