import assert from "node:assert";
import { setTimeout as delay } from "node:timers/promises";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import {
	bookmarkKey, type BookmarkRecovery, keepsProvenanceAgainstAutomaticSave, nextPersonalDecision, SavedBookmarkSchema, SaveProvenanceSchema,
	type SavedArticle, type SavedBookmark, type SaveTrigger,
} from "@packages/domain/article";
import { DEFAULT_READLIST_SLUG, type ReadlistSlug } from "@packages/domain/readlist";
import type { UserId } from "@packages/domain/user";
import { ArticlePurgedAfterRequest, type SaveArticle, type SaveArticleParams } from "@packages/provider-contracts/article-store";
import {
	conflictRetryDelayMs, defineDynamoTable, type DynamoDBDocumentClient, writeIfCondition, TransactionCanceledException, type TransactWriteCommand, withoutUndefinedAttributes,
} from "@packages/storage-client";
import { z } from "zod";
import { initCommitMembership } from "./dynamodb-commit-membership";
import { pickedFields } from "./personal-membership";
import { listOwnedReadlistSlugs } from "./readlist-definition-rows";
import { readlistRemovedAtAttribute } from "./readlist-removal-marker";
import { canonicalRemovalKey, partitionFor, readlistDefinitionKey, readlistDefinitionsRevisionKey, readlistOpenCheck } from "./user-readlist-partition";

const Membership = z.looseObject({
	userId: z.string(), url: z.string(), bookmark: SavedBookmarkSchema.optional(),
	bookmarkTarget: z.string().optional(), resolvedAttempt: z.string().optional(),
	savedAt: z.string().optional(), readAt: z.string().optional(), status: z.enum(["unread", "read"]).optional(),
	statusRevision: z.number().optional(), personalDecision: z.string().optional(), personalPickedAt: z.string().optional(),
	personalUnreadOrderAt: z.string().optional(), provenance: SaveProvenanceSchema.optional(), emailSenders: z.set(z.string()).optional(),
});
type Row = z.infer<typeof Membership>;
type Writes = NonNullable<ConstructorParameters<typeof TransactWriteCommand>[0]["TransactItems"]>;

const MAX_SAVE_ATTEMPTS = 5;

function unchanged(row: Row | undefined, slugs: readonly ReadlistSlug[] = []) {
	if (!row) return { ConditionExpression: "attribute_not_exists(#url)", ExpressionAttributeNames: { "#url": "url" } };
	const fields = new Set(["savedAt", "statusRevision", "readAt", "personalDecision", "personalPickedAt", "bookmark", "bookmarkTarget", "emailSenders",
		"viewedAt", "lastSummaryOpenedAt", "lastSummaryClosedAt", "relatedDismissedAt", "personalScope", "handPickedAt",
		...slugs.map(readlistRemovedAtAttribute), ...Object.keys(row)]);
	const names: Record<string, string> = {};
	const values: Record<string, unknown> = {};
	const conditions = Array.from(fields, (field, n) => {
		names[`#f${n}`] = field;
		if (row[field] === undefined) return `attribute_not_exists(#f${n})`;
		values[`:v${n}`] = row[field];
		return `#f${n} = :v${n}`;
	});
	return { ConditionExpression: conditions.join(" AND "), ExpressionAttributeNames: names, ExpressionAttributeValues: values };
}

function acceptedRow(params: SaveArticleParams, prior: Row | undefined, bookmark: SavedBookmark, keepPosition: boolean): Row {
	const { userId, provenance, saveTrigger, personalPick } = params;
	const savedAt = keepPosition && prior?.savedAt ? prior.savedAt : params.savedAt.toISOString();
	const url = bookmarkKey(userId, bookmark.submittedUrl);
	const keepSource = prior && saveTrigger === "automatic" &&
		(prior.handPickedAt || prior.personalPickedAt || keepsProvenanceAgainstAutomaticSave(prior.provenance?.kind));
	const row: Row = {
		status: "unread", ...prior, userId, url, bookmark, savedAt,
		provenance: keepSource ? prior.provenance : provenance,
	};
	if (params.bulkSave) row.bulkSave = true;
	if (saveTrigger === "manual") row.handPickedAt ??= savedAt;
	if (provenance.kind === "email") row.emailSenders = new Set([...(prior?.emailSenders ?? []), provenance.senderEmail]);
	const decision = personalPick && nextPersonalDecision({
		request: personalPick, latest: prior?.personalDecision, picked: true, currentlyPicked: Boolean(prior?.personalPickedAt),
	});
	if (decision) {
		row.personalDecision = decision;
		Object.assign(row, pickedFields({ userId, url, status: prior?.status ?? "unread", readAt: row.readAt, savedAt,
			admittedAt: row.personalPickedAt ?? savedAt, unreadOrderAt: row.personalUnreadOrderAt ?? savedAt }));
	}
	return row;
}

function merge(source: Row, current: Row | undefined, params: SaveArticleParams, url: string, requested: string) {
	const newer = current && ((current.savedAt && current.savedAt >= requested) || (current.readAt && current.readAt >= requested));
	const { bookmark: _bookmark, ...saved } = source;
	const preserve = current && (newer || (params.saveTrigger === "automatic" &&
		(current.handPickedAt || current.personalPickedAt || keepsProvenanceAgainstAutomaticSave(current.provenance?.kind))));
	const row: Row = {
		...saved, ...current, url, readAt: current ? current.readAt : source.readAt, savedAt: newer ? current.savedAt : source.savedAt,
		provenance: preserve ? current.provenance : source.provenance,
	};
	if (source.emailSenders) row.emailSenders = new Set([...source.emailSenders, ...(current?.emailSenders ?? [])]);
	const changed = Boolean(source.statusRevision && (!current?.readAt || (source.readAt && source.readAt >= current.readAt)));
	if (!newer && (changed || params.saveTrigger === "manual")) {
		row.status = source.status;
		row.readAt = source.readAt;
		row.statusRevision = Math.max(source.statusRevision ?? 0, current?.statusRevision ?? 0) + 1;
	}
	if (current?.personalDecision && (!source.personalDecision || current.personalDecision >= source.personalDecision)) {
		row.personalPickedAt = current.personalPickedAt;
		row.personalUnreadOrderAt = current.personalUnreadOrderAt;
		row.personalScope = current.personalScope;
		row.personalOrder = current.personalOrder;
	} else if (source.personalDecision) {
		row.personalDecision = source.personalDecision;
		row.personalPickedAt = source.personalPickedAt;
		row.personalUnreadOrderAt = source.personalUnreadOrderAt;
		if (!source.personalPickedAt) {
			delete row.personalScope;
			delete row.personalOrder;
		}
	}
	if (row.personalPickedAt && row.savedAt && row.status) {
		Object.assign(row, pickedFields({ userId: params.userId, url, savedAt: row.savedAt, status: row.status,
			readAt: row.readAt, admittedAt: row.personalPickedAt, unreadOrderAt: row.personalUnreadOrderAt ?? row.savedAt }));
	}
	return row;
}

export function initSavedBookmarkStore(deps: {
	client: DynamoDBDocumentClient;
	userArticlesTableName: string;
	rateLimitsTableName?: string;
	now: () => Date;
	hydrate: (row: unknown, userId: UserId) => SavedArticle;
	readResolved: (params: SaveArticleParams, created: boolean, target: string) => ReturnType<SaveArticle>;
}) {
	const { client, userArticlesTableName: tableName, hydrate } = deps;
	const commitMembership = initCommitMembership(deps);
	const rows = defineDynamoTable({ client, tableName, schema: Membership });
	const get = (userId: string, url: string) => rows.get({ userId, url }, { consistentRead: true });
	const put = (writes: Writes, row: Row, prior?: Row, slugs?: readonly ReadlistSlug[]) => {
		writes.push({ Put: { TableName: tableName, Item: withoutUndefinedAttributes(row), ...unchanged(prior, slugs) } });
	};
	const retry = async (named: readonly ReadlistSlug[], operation: (fileInto: readonly ReadlistSlug[]) => ReturnType<SaveArticle>) => {
		for (let attempt = 1; ; attempt++) {
			const attemptsSpent = attempt > MAX_SAVE_ATTEMPTS;
			try {
				return await operation(attemptsSpent ? [] : named);
			} catch (error) {
				if (attemptsSpent || (attempt === MAX_SAVE_ATTEMPTS && named.length === 0) || !(error instanceof TransactionCanceledException) ||
					!error.CancellationReasons?.some(r => r.Code === "ConditionalCheckFailed" || r.Code === "TransactionConflict")) throw error;
				await delay(conflictRetryDelayMs(attempt));
			}
		}
	};
	const readlistsWithout = async (userId: UserId, named: readonly ReadlistSlug[], url: string) => {
		const copies = await Promise.all(named.map(readlist => get(partitionFor({ userId, readlist }), url)));
		return named.filter((_readlist, n) => copies[n]?.savedAt === undefined);
	};
	const openReadlists = async (userId: UserId, named: readonly ReadlistSlug[]) => {
		const definitions = await Promise.all(named.map(readlist => get(userId, readlistDefinitionKey(readlist))));
		return named.filter((_readlist, n) => definitions[n] && definitions[n].deletingAt === undefined);
	};

	const save = (params: SaveArticleParams, bookmark: SavedBookmark, keepPosition: boolean) => {
		const finishing = Boolean(params.resolvingBookmark) || bookmark.status === "exhausted";
		const named = finishing ? [] : (params.readlists ?? []).filter(readlist => readlist !== DEFAULT_READLIST_SLUG);
		return retry(named, fileInto => attemptSave({ params, bookmark, keepPosition, finishing, named, fileInto }));
	};
	const attemptSave = async ({ params, bookmark, keepPosition, finishing, named, fileInto }: {
		params: SaveArticleParams; bookmark: SavedBookmark; keepPosition: boolean; finishing: boolean;
		named: readonly ReadlistSlug[]; fileInto: readonly ReadlistSlug[];
	}): ReturnType<SaveArticle> => {
		const { userId, submission } = params;
		const key = bookmarkKey(userId, bookmark.submittedUrl);
		const url = params.resolvingBookmark ? ArticleResourceUniqueId.parse(params.url).value : key;
		const prior = await get(userId, key);
		const requested = (params.requestedAt ?? params.savedAt).toISOString();
		const resolving = Boolean(params.resolvingBookmark);
		if (prior?.resolvedAttempt === bookmark.attemptId) {
			const target = prior.bookmarkTarget;
			if (target && (!resolving || target === url) && (await get(userId, target))?.savedAt) {
				return { ...await deps.readResolved(params, false, target), notFiledInto: await readlistsWithout(userId, named, target) };
			}
			throw new ArticlePurgedAfterRequest(params.url);
		}
		if (finishing && prior?.bookmark?.attemptId !== bookmark.attemptId) throw new ArticlePurgedAfterRequest(params.url);
		if (!finishing && prior?.bookmark && (prior.bookmark.attemptId === bookmark.attemptId || (prior.savedAt && prior.savedAt > requested))) {
			return { saved: hydrate(prior, userId), createdUserArticle: false, wroteUserArticle: false, notFiledInto: await readlistsWithout(userId, named, key) };
		}
		const markerKey = canonicalRemovalKey(userId, url);
		const marker = await get(markerKey.userId, markerKey.url);
		if (typeof marker?.removedAt === "string" && marker.removedAt >= requested) throw new ArticlePurgedAfterRequest(params.url);
		const writes: Writes = [{ ConditionCheck: {
			TableName: tableName, Key: markerKey, ConditionExpression: "attribute_not_exists(removedAt) OR removedAt < :requested",
			ExpressionAttributeValues: { ":requested": requested },
		} }];
		const current = resolving ? await get(userId, url) : undefined;
		const settled = finishing && prior?.bookmark?.recovery ? { ...bookmark, recovery: prior.bookmark.recovery } : bookmark;
		const owner = finishing && prior ? { ...prior, bookmark: settled } : acceptedRow(params, prior?.bookmark ? prior : undefined, bookmark, keepPosition);
		if (finishing) {
			const revisionKey = readlistDefinitionsRevisionKey(userId);
			const previous = await get(userId, revisionKey.url);
			writes.push({ ConditionCheck: { TableName: tableName, Key: revisionKey, ...unchanged(previous) } });
		}
		const slugs = finishing ? await listOwnedReadlistSlugs({ client, tableName, userId }) : await openReadlists(userId, fileInto);
		const partitions = new Set<ReadlistSlug>([DEFAULT_READLIST_SLUG, ...slugs]);
		const resolvedAt = deps.now().toISOString();
		for (const readlist of partitions) {
			const all = readlist === DEFAULT_READLIST_SLUG;
			const partition = partitionFor({ userId, readlist });
			const before = all ? prior : await get(partition, key);
			if (!all && finishing && !before?.bookmark) {
				writes.push({ ConditionCheck: { TableName: tableName, Key: { userId: partition, url: key }, ...unchanged(before) } });
				continue;
			}
			if (!all) writes.push({ ConditionCheck: finishing ? {
				TableName: tableName, Key: { userId, url: readlistDefinitionKey(readlist) }, ConditionExpression: "attribute_exists(queueSlug)",
			} : readlistOpenCheck({ tableName, userId, readlist }) });
			const row = all ? owner : {
				status: owner.status, savedAt: owner.savedAt, readAt: owner.readAt, provenance: owner.provenance, emailSenders: owner.emailSenders,
				...(before?.bookmark ? before : {}), userId: partition, url: key, bookmark: settled,
			};
			if (resolving) {
				const marker = readlistRemovedAtAttribute(readlist);
				const removedAt = [owner[marker], current?.[marker]].filter(value => typeof value === "string").sort().at(-1);
				if (all || typeof removedAt !== "string" || removedAt < requested) {
					const destination = all ? current : await get(partition, url);
					put(writes, merge(row, destination, params, url, requested), destination, slugs);
				}
				put(writes, { userId: partition, url: key, bookmarkTarget: url, submittedUrl: bookmark.submittedUrl, resolvedAt, resolvedAttempt: bookmark.attemptId }, before, slugs);
			} else put(writes, row, before, slugs);
		}
		if (submission) {
			put(writes, { userId, url: `readplace:submission/${bookmark.attemptId}`, submission: JSON.stringify(submission), attemptedAt: resolvedAt });
		}
		if (finishing || prior?.bookmark) {
			const previous = prior?.bookmark?.attemptId;
			writes.push({ Delete: { TableName: tableName, Key: { userId, url: `readplace:submission/${previous}` } } });
		}
		await commitMembership(writes, userId, prior?.bookmark ? undefined : params.dailySaveCharge);
		if (resolving) return deps.readResolved(params, !current, url);
		return { saved: hydrate(owner, userId), createdUserArticle: !prior?.bookmark, wroteUserArticle: !finishing && !(keepPosition && prior?.bookmark), dispatchStored: true, notFiledInto: named.filter(readlist => !slugs.includes(readlist)) };
	};
	return { save };
}

export function initExhaustSavedBookmark(deps: { client: DynamoDBDocumentClient; userArticlesTableName: string }) {
	const { client, userArticlesTableName: tableName } = deps;
	const rows = defineDynamoTable({ client, tableName, schema: Membership });
	return async (input: { userId: UserId; url: string; attemptId: SavedBookmark["attemptId"] }) => {
		const { userId, url, attemptId } = input;
		const key = bookmarkKey(userId, url);
		const slugs = await listOwnedReadlistSlugs({ client, tableName, userId });
		const outcomes = await Promise.all([DEFAULT_READLIST_SLUG, ...slugs].map(readlist => writeIfCondition(() => rows.update({
			Key: { userId: partitionFor({ userId, readlist }), url: key },
			ConditionExpression: "bookmark.attemptId = :attempt",
			UpdateExpression: "SET bookmark.#state = :exhausted",
			ExpressionAttributeNames: { "#state": "status" },
			ExpressionAttributeValues: { ":attempt": attemptId, ":exhausted": "exhausted" },
		}))));
		await rows.delete({ Key: { userId, url: `readplace:submission/${attemptId}` } });
		return outcomes[0].kind !== "condition-failed";
	};
}

export function initClaimSavedBookmarkRecovery(deps: { client: DynamoDBDocumentClient; userArticlesTableName: string }) {
	const { client, userArticlesTableName: tableName } = deps;
	const rows = defineDynamoTable({ client, tableName, schema: Membership });
	return async (input: { userId: UserId; bookmark: SavedBookmark; next: BookmarkRecovery }): Promise<SaveTrigger | undefined> => {
		const { userId, bookmark, next } = input;
		const key = bookmarkKey(userId, bookmark.submittedUrl);
		const seen = bookmark.recovery?.claimedAt;
		const claim = await writeIfCondition(() => rows.update({
			Key: { userId, url: key },
			ConditionExpression: `bookmark.attemptId = :attempt AND bookmark.#state = :exhausted AND ${
				seen ? "bookmark.recovery.claimedAt = :seen" : "attribute_not_exists(bookmark.recovery)"}`,
			UpdateExpression: "SET bookmark.recovery = :next",
			ExpressionAttributeNames: { "#state": "status" },
			ExpressionAttributeValues: { ":attempt": bookmark.attemptId, ":exhausted": "exhausted", ":next": next, ...(seen && { ":seen": seen }) },
			ReturnValues: "ALL_OLD",
		}));
		if (claim.kind === "condition-failed") return undefined;
		const { Attributes: owner } = claim.result;
		assert(owner, "A claimed bookmark row must return its prior attributes");
		const slugs = await listOwnedReadlistSlugs({ client, tableName, userId });
		await Promise.all(slugs.map(readlist => writeIfCondition(() => rows.update({
			Key: { userId: partitionFor({ userId, readlist }), url: key },
			ConditionExpression: "bookmark.attemptId = :attempt",
			UpdateExpression: "SET bookmark.recovery = :next",
			ExpressionAttributeValues: { ":attempt": bookmark.attemptId, ":next": next },
		}))));
		return owner.handPickedAt ? "manual" : "automatic";
	};
}
