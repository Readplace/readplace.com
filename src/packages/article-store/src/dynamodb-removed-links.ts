import { prepareCanonicalRestore } from "./personal-membership";
import assert from "node:assert";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import {
	ArticleStatusSchema,
	type HeldLink,
	type HoldOutcome,
	type NewsletterLinkCandidate,
	type NewsletterLinkRow,
	type NewsletterRowKind,
	type RemovalClassification,
	type RemovalSenders,
	SaveProvenanceSchema,
	SavedLinksJobIdSchema,
	classifyForRemoval,
	decideHold,
	heldLinkExpiresAt,
	isHeldLinkLive,
	isNewsletterLink,
	summariseNewsletterLinkRows,
} from "@packages/domain/article";
import { emailIssueKeyPrefix } from "@packages/domain/inbox";
import type { UserId } from "@packages/domain/user";
import type {
	FindHeldLink,
	FindOriginalUrls,
	FindKeysInAll,
	FindNewsletterIssueStates,
	FindUnrestorableArticles,
	ForEachHeldLinkPage,
	ForEachRemovalCandidatePage,
	HasHeldLinks,
	HasNewsletterLink,
	MoveNewsletterLinkToHold,
	RestoreHeldLink,
	SummariseNewsletterLinks,
} from "@packages/provider-contracts/article-store";
import {
	type DynamoDBDocumentClient,
	TransactWriteCommand,
	TransactionCanceledException,
	batchGetFromTable,
	defineDynamoTable,
	dynamoField,
	forEachQueryPage,
} from "@packages/storage-client";
import { z } from "zod";
import { CanonicalAliasRow } from "./canonical-alias";
import {
	canonicalRemovalKey,
	decodeUserArticlePartition,
	HIGHLIGHT_KEY_PREFIX,
	readlistDefinitionKey,
	readlistPartitionValue,
	removedLinkKey,
	removedLinksPartition,
} from "./user-readlist-partition";

const PartitionItem = z.looseObject({ url: z.string() });

const NewsletterLinkItem = z.object({
	url: z.string(),
	status: ArticleStatusSchema,
	savedAt: z.string(),
	provenance: dynamoField(SaveProvenanceSchema),
	restoredAt: dynamoField(z.string()),
});

const HeldLinkItem = z.object({
	url: z.string(),
	removedUrl: z.string(),
	removedByJobId: SavedLinksJobIdSchema,
	removedAt: z.string(),
	expiresAt: z.number(),
	provenance: z.object({ senderEmail: z.string() }),
});

const SharedArticleItem = CanonicalAliasRow.pick({ rowKind: true, aliasTargetUrl: true, purgedAt: true });

const AllKeyItem = z.object({ url: z.string() });
const PurgedArticleItem = z.object({ url: z.string(), purgedAt: dynamoField(z.string()) });

const OriginalUrlItem = CanonicalAliasRow.pick({
	rowKind: true,
	originalUrl: true,
	aliasOriginalUrl: true,
	aliasTargetUrl: true,
}).extend({ url: z.string() });

const NEWSLETTER_LINK_PAGE_ROWS = 300;

const HELD_LINK_ATTRIBUTES = ["url", "removedUrl", "removedByJobId", "removedAt", "expiresAt", "provenance"];

const HOLD_ATTRIBUTES = ["removedUrl", "removedByJobId", "removedAt", "expiresAt"] as const;

const RETRIED_CANCELLATION_CODES = new Set([
	"TransactionConflict",
	"ThrottlingError",
	"ProvisionedThroughputExceeded",
	"RequestLimitExceeded",
]);

const MAX_TRANSACTION_ATTEMPTS = 5;

const HighlightItem = z.object({ highlightOf: z.string() });

const ReadlistCopyItem = z.looseObject({ userId: z.string(), url: z.string() });

const HeldReadlistRowsItem = z.object({ heldReadlistRows: dynamoField(z.array(ReadlistCopyItem)) });

const RESTORE_REMOVAL_FIRST_INDEX = 2;

const RESERVED_KEY_PREFIX = "readplace:";

const LINK_ATTRIBUTES = [
	"url",
	"status",
	"savedAt",
	"provenance",
	"restoredAt",
];

function projectionOf(attributes: readonly string[]) {
	return {
		ProjectionExpression: attributes.map((attribute) => `#${attribute}`).join(", "),
		ExpressionAttributeNames: Object.fromEntries(attributes.map((attribute) => [`#${attribute}`, attribute])),
	};
}

function toNewsletterLinkRow(item: z.infer<typeof NewsletterLinkItem>): NewsletterLinkRow {
	return {
		storedKey: item.url,
		status: item.status,
		savedAt: new Date(item.savedAt),
		...(item.provenance === undefined ? {} : { provenance: item.provenance }),
		...(item.restoredAt === undefined ? {} : { restoredAt: new Date(item.restoredAt) }),
	};
}

function toHeldLink(item: z.infer<typeof HeldLinkItem>): HeldLink {
	return {
		heldKey: item.url,
		storedKey: item.removedUrl,
		jobId: item.removedByJobId,
		removedAt: new Date(item.removedAt),
		expiresAt: new Date(item.expiresAt * 1000),
		senderEmail: item.provenance.senderEmail,
	};
}

function holdOutcomeOf(params: {
	item: Record<string, unknown> | undefined;
	userId: UserId;
	cutoff: Date;
	senders: RemovalSenders;
	kind: NewsletterRowKind;
}): HoldOutcome {
	if (params.item === undefined) return { outcome: "not-selected" };
	const parsed = NewsletterLinkItem.safeParse(params.item);
	if (!parsed.success) return { outcome: "skipped", reason: "unreadable" };
	const decision = decideHold({ ...params, row: toNewsletterLinkRow(parsed.data) });
	if (decision.kind === "hold") return { outcome: "held" };
	if (decision.kind === "skipped") return { outcome: "skipped", reason: decision.reason };
	return { outcome: "not-selected" };
}

type TransactionResult = { kind: "written" } | { kind: "condition-failed"; failedAt: number };

async function transactWithRetry(params: {
	client: DynamoDBDocumentClient;
	transactItems: NonNullable<TransactWriteCommand["input"]["TransactItems"]>;
}): Promise<TransactionResult> {
	for (let attempt = 1; ; attempt++) {
		try {
			await params.client.send(new TransactWriteCommand({ TransactItems: params.transactItems }));
			return { kind: "written" };
		} catch (error) {
			if (!(error instanceof TransactionCanceledException)) throw error;
			const reasons = error.CancellationReasons;
			assert(reasons, "a cancelled transaction names a reason for each item");
			const codes = reasons.map((reason) => String(reason.Code));
			const failedAt = codes.indexOf("ConditionalCheckFailed");
			if (failedAt !== -1 && codes.every((code) => code === "None" || code === "ConditionalCheckFailed")) {
				return { kind: "condition-failed", failedAt };
			}
			if (attempt === MAX_TRANSACTION_ATTEMPTS || !codes.some((code) => RETRIED_CANCELLATION_CODES.has(code))) {
				throw error;
			}
		}
	}
}

export function initDynamoDbRemovedLinks(deps: {
	client: DynamoDBDocumentClient;
	userArticlesTableName: string;
	articlesTableName: string;
}): {
	hasNewsletterLink: HasNewsletterLink;
	summariseNewsletterLinks: SummariseNewsletterLinks;
	findNewsletterIssueStates: FindNewsletterIssueStates;
	moveNewsletterLinkToHold: MoveNewsletterLinkToHold;
	restoreHeldLink: RestoreHeldLink;
	forEachHeldLinkPage: ForEachHeldLinkPage;
	hasHeldLinks: HasHeldLinks;
	findHeldLink: FindHeldLink;
	forEachRemovalCandidatePage: ForEachRemovalCandidatePage;
	findOriginalUrls: FindOriginalUrls;
	findUnrestorableArticles: FindUnrestorableArticles;
	findKeysInAll: FindKeysInAll;
} {
	const userArticles = defineDynamoTable({
		client: deps.client,
		tableName: deps.userArticlesTableName,
		schema: PartitionItem,
	});

	const allPartitionQuery = (params: { userId: UserId; attributes: readonly string[] }) => ({
		KeyConditionExpression: "userId = :userId",
		ExpressionAttributeValues: { ":userId": params.userId },
		...projectionOf(params.attributes),
	});

	const hasNewsletterLink: HasNewsletterLink = async ({ userId }) => {
		const input = allPartitionQuery({ userId, attributes: LINK_ATTRIBUTES });
		let exclusiveStartKey: Record<string, unknown> | undefined;
		do {
			const page = await userArticles.query({ ...input, Limit: NEWSLETTER_LINK_PAGE_ROWS, ExclusiveStartKey: exclusiveStartKey });
			const found = page.items.some((item) => {
				const parsed = NewsletterLinkItem.safeParse(item);
				return parsed.success && isNewsletterLink({ row: toNewsletterLinkRow(parsed.data), userId });
			});
			if (found) return true;
			exclusiveStartKey = page.lastEvaluatedKey;
		} while (exclusiveStartKey);
		return false;
	};

	const isLinkKey = (params: { url: string; issuePrefix: string }) =>
		!params.url.startsWith(RESERVED_KEY_PREFIX) && !params.url.startsWith(params.issuePrefix);

	const candidateOf = (item: Record<string, unknown>): NewsletterLinkCandidate => {
		const parsed = NewsletterLinkItem.safeParse(item);
		return parsed.success ? { kind: "row", row: toNewsletterLinkRow(parsed.data) } : { kind: "unreadable" };
	};

	const summariseNewsletterLinks: SummariseNewsletterLinks = async ({ userId, cutoff }) => {
		const issuePrefix = emailIssueKeyPrefix(userId);
		const candidates: NewsletterLinkCandidate[] = [];
		const highlighted = new Set<string>();
		await forEachQueryPage(
			userArticles,
			allPartitionQuery({ userId, attributes: [...LINK_ATTRIBUTES, "highlightOf"] }),
			async (items) => {
				for (const item of items) {
					if (item.url.startsWith(HIGHLIGHT_KEY_PREFIX)) {
						const { highlightOf } = HighlightItem.parse(item);
						highlighted.add(highlightOf);
						continue;
					}
					if (isLinkKey({ url: item.url, issuePrefix })) candidates.push(candidateOf(item));
				}
			},
		);
		return summariseNewsletterLinkRows({ candidates, userId, highlighted, cutoff });
	};

	const forEachRemovalCandidatePage: ForEachRemovalCandidatePage = async ({ userId, onPage }) => {
		const issuePrefix = emailIssueKeyPrefix(userId);
		await forEachQueryPage(userArticles, allPartitionQuery({ userId, attributes: LINK_ATTRIBUTES }), async (items) => {
			await onPage(items.filter((item) => isLinkKey({ url: item.url, issuePrefix })).map(candidateOf));
		});
	};

	const prefixQuery = (params: { userId: UserId; prefix: string; attributes: readonly string[] }) => {
		const projection = projectionOf(params.attributes);
		return {
			KeyConditionExpression: "userId = :userId AND begins_with(#url, :keyPrefix)",
			ExpressionAttributeNames: projection.ExpressionAttributeNames,
			ExpressionAttributeValues: { ":userId": params.userId, ":keyPrefix": params.prefix },
			ProjectionExpression: projection.ProjectionExpression,
		};
	};

	const findNewsletterIssueStates: FindNewsletterIssueStates = async ({ userId, cutoff }) => {
		const highlighted = new Set<string>();
		await forEachQueryPage(
			userArticles,
			prefixQuery({ userId, prefix: HIGHLIGHT_KEY_PREFIX, attributes: ["url", "highlightOf"] }),
			async (items) => {
				for (const item of items) highlighted.add(HighlightItem.parse(item).highlightOf);
			},
		);
		const states = new Map<string, RemovalClassification>();
		await forEachQueryPage(
			userArticles,
			prefixQuery({ userId, prefix: emailIssueKeyPrefix(userId), attributes: LINK_ATTRIBUTES }),
			async (items) => {
				for (const item of items) {
					const candidate = candidateOf(item);
					states.set(
						item.url,
						candidate.kind === "unreadable"
							? { kind: "skipped", reason: "unreadable" }
							: classifyForRemoval({ row: candidate.row, userId, highlighted, cutoff, kind: "issue" }),
					);
				}
			},
		);
		return states;
	};

	const sharedArticles = defineDynamoTable({
		client: deps.client,
		tableName: deps.articlesTableName,
		schema: SharedArticleItem,
	});

	const findOriginalUrls: FindOriginalUrls = async ({ storedKeys }) => {
		const rows = await batchGetFromTable({
			client: deps.client,
			tableName: deps.articlesTableName,
			schema: OriginalUrlItem,
			keys: storedKeys.map((url) => ({ url })),
			projection: ["url", "rowKind", "originalUrl", "aliasOriginalUrl", "aliasTargetUrl"],
		});
		return new Map(rows.map((row) => {
			const originalUrl = row.rowKind === "alias" ? row.originalUrl ?? row.aliasOriginalUrl ?? row.aliasTargetUrl : row.originalUrl;
			assert(originalUrl !== undefined, `article row "${row.url}" has no original URL`);
			return [row.url, originalUrl];
		}));
	};

	const findUnrestorableArticles: FindUnrestorableArticles = async ({ storedKeys }) => {
		const rows = await batchGetFromTable({
			client: deps.client,
			tableName: deps.articlesTableName,
			schema: PurgedArticleItem,
			keys: storedKeys.map((url) => ({ url })),
			projection: ["url", "purgedAt"],
		});
		const restorable = new Set(rows.filter((row) => row.purgedAt === undefined).map((row) => row.url));
		return new Set(storedKeys.filter((storedKey) => !restorable.has(storedKey)));
	};

	const findKeysInAll: FindKeysInAll = async ({ userId, storedKeys }) => {
		const rows = await batchGetFromTable({
			client: deps.client,
			tableName: deps.userArticlesTableName,
			schema: AllKeyItem,
			keys: storedKeys.map((url) => ({ userId, url })),
			projection: ["url"],
		});
		return new Set(rows.map((row) => row.url));
	};

	const moveNewsletterLinkToHold: MoveNewsletterLinkToHold = async (params) => {
		const { userId, jobId, storedKey, cutoff, now, readlists } = params;
		const allKey = { userId, url: storedKey };
		const current = await userArticles.get(allKey, { consistentRead: true });
		const decided = holdOutcomeOf({ ...params, item: current });
		if (decided.outcome !== "held") return decided;
		assert(current, "a row chosen for the hold was read");
		const readlistCopies = await batchGetFromTable({
			client: deps.client,
			tableName: deps.userArticlesTableName,
			schema: ReadlistCopyItem,
			keys: readlists.map((readlist) => ({ userId: readlistPartitionValue({ userId, readlist }), url: storedKey })),
			consistentRead: true,
		});
		const { personalScope, personalOrder, ...heldState } = current;
		const result = await transactWithRetry({
			client: deps.client,
			transactItems: [
				{
					Put: {
						TableName: deps.userArticlesTableName,
						Item: {
							...heldState,
							...(personalScope ? { heldPersonalScope: personalScope, heldPersonalOrder: personalOrder } : {}),
							userId: removedLinksPartition(userId),
							url: removedLinkKey({ jobId, storedKey }),
							removedUrl: storedKey,
							removedByJobId: jobId,
							removedAt: now.toISOString(),
							expiresAt: Math.floor(heldLinkExpiresAt(now).getTime() / 1000),
							...(readlistCopies.length === 0 ? {} : { heldReadlistRows: readlistCopies }),
						},
					},
				},
				{
					Delete: {
						TableName: deps.userArticlesTableName,
						Key: allKey,
						ConditionExpression: [
							"savedAt = :readSavedAt",
							"savedAt <= :cutoff",
							"#status = :unread",
							"provenance.kind = :email",
							current.personalDecision === undefined ? "attribute_not_exists(personalDecision)" : "personalDecision = :decision",
							personalScope === undefined ? "attribute_not_exists(personalScope)" : "personalScope = :scope",
							"(attribute_not_exists(restoredAt) OR restoredAt < :cutoff)",
						].join(" AND "),
						ExpressionAttributeNames: { "#status": "status" },
						ExpressionAttributeValues: {
							":readSavedAt": current.savedAt,
							...(current.personalDecision === undefined ? {} : { ":decision": current.personalDecision }),
							...(personalScope === undefined ? {} : { ":scope": personalScope }),
							":cutoff": cutoff.toISOString(),
							":unread": "unread",
							":email": "email",
						},
					},
				},
				{ Update: {
					TableName: deps.userArticlesTableName,
					Key: canonicalRemovalKey(userId, storedKey),
					UpdateExpression: `SET removedAt = :at${current.personalDecision ? ", personalDecision = if_not_exists(personalDecision, :choice), personalDecisionPicked = if_not_exists(personalDecisionPicked, :on)" : ""}`,
					ConditionExpression: "attribute_not_exists(removedAt) OR removedAt <= :at",
					ExpressionAttributeValues: { ":at": now.toISOString(), ...(current.personalDecision ? { ":choice": current.personalDecision, ":on": Boolean(current.personalPickedAt) } : {}) },
				} },
				...readlistCopies.map((copy) => ({
					Delete: {
						TableName: deps.userArticlesTableName,
						Key: { userId: copy.userId, url: copy.url },
					},
				})),
			],
		});
		if (result.kind === "written") return { outcome: "held" };
		const changed = holdOutcomeOf({ ...params, item: await userArticles.get(allKey, { consistentRead: true }) });
		return changed.outcome === "held" ? { outcome: "skipped", reason: "changed" } : changed;
	};

	const restoreHeldLink: RestoreHeldLink = async ({ userId, heldKey, now }) => {
		const heldRowKey = { userId: removedLinksPartition(userId), url: heldKey };
		const held = await userArticles.get(heldRowKey, { consistentRead: true });
		if (held === undefined) return { outcome: "gone" };
		const { removedUrl, removedAt, expiresAt } = HeldLinkItem.parse(held);
		if (expiresAt <= Math.floor(now.getTime() / 1000)) return { outcome: "gone" };
		const storedKey = await findRestorableKey(removedUrl);
		if (storedKey === undefined) return { outcome: "unrestorable" };
		const { heldReadlistRows = [] } = HeldReadlistRowsItem.parse(held);
		const { heldPersonalScope, heldPersonalOrder, heldReadlistRows: _copies, ...heldState } = held;
		const restored: Record<string, unknown> = { ...heldState, ...(heldPersonalScope ? { personalScope: heldPersonalScope, personalOrder: heldPersonalOrder } : {}), userId, url: storedKey, restoredAt: now.toISOString() };
		for (const attribute of HOLD_ATTRIBUTES) delete restored[attribute];
		const prepared = await prepareCanonicalRestore({ client: deps.client, tableName: deps.userArticlesTableName, userId, item: restored, at: now.toISOString() });
		const moved = storedKey !== removedUrl;
		const targetRemoval = checkRemoval({ userId, storedKey, removedAt, comparison: moved ? "<=" : "=" });
		const removalChecks = [
			{ ConditionCheck: {
				...targetRemoval.ConditionCheck,
				ConditionExpression: `(${targetRemoval.ConditionCheck.ConditionExpression}) AND ${prepared.markerFence.ConditionExpression}`,
				ExpressionAttributeValues: { ...targetRemoval.ConditionCheck.ExpressionAttributeValues, ...prepared.markerFence.ExpressionAttributeValues },
			} },
			...(moved ? [checkRemoval({ userId, storedKey: removedUrl, removedAt, comparison: "=" })] : []),
		];
		const firstReadlistIndex = RESTORE_REMOVAL_FIRST_INDEX + removalChecks.length;
		let copies = heldReadlistRows;
		for (;;) {
			const result = await transactWithRetry({
				client: deps.client,
				transactItems: [
					{
						Put: {
							TableName: deps.userArticlesTableName,
							Item: prepared.item,
							ConditionExpression: "attribute_not_exists(#url)",
							ExpressionAttributeNames: { "#url": "url" },
						},
					},
					{
						Delete: {
							TableName: deps.userArticlesTableName,
							Key: heldRowKey,
							ConditionExpression: "attribute_exists(#url)",
							ExpressionAttributeNames: { "#url": "url" },
						},
					},
					...removalChecks,
					...copies.flatMap((copy) => readlistCopyRestore({ userId, copy, storedKey })),
					...prepared.rolloutChecks,
				],
			});
			if (result.kind === "written") return { outcome: "restored", storedKey };
			if (result.failedAt >= firstReadlistIndex + copies.length * 2) return restoreHeldLink({ userId, heldKey, now });
			if (result.failedAt < firstReadlistIndex) {
				if (result.failedAt >= RESTORE_REMOVAL_FIRST_INDEX) return { outcome: "unrestorable" };
				return result.failedAt === 0 ? { outcome: "already-in-all" } : { outcome: "gone" };
			}
			const unavailableCopy = Math.floor((result.failedAt - firstReadlistIndex) / 2);
			copies = copies.filter((_copy, index) => index !== unavailableCopy);
		}
	};

	async function findRestorableKey(storedKey: string) {
		const readArticle = (url: string) => sharedArticles.get(
			{ url },
			{ projection: ["rowKind", "aliasTargetUrl", "purgedAt"], consistentRead: true },
		);
		const row = await readArticle(storedKey);
		if (row === undefined) return undefined;
		if (row.rowKind !== "alias") return row.purgedAt === undefined ? storedKey : undefined;

		assert(row.aliasTargetUrl !== undefined, `alias row "${storedKey}" has no target URL`);
		const targetKey = ArticleResourceUniqueId.parse(row.aliasTargetUrl).value;
		const target = await readArticle(targetKey);
		return target !== undefined && target.rowKind !== "alias" && target.purgedAt === undefined ? targetKey : undefined;
	}

	function checkRemoval(params: { userId: UserId; storedKey: string; removedAt: string; comparison: "=" | "<=" }) {
		return { ConditionCheck: {
			TableName: deps.userArticlesTableName,
			Key: canonicalRemovalKey(params.userId, params.storedKey),
			ConditionExpression: `attribute_not_exists(removedAt) OR removedAt ${params.comparison} :at`,
			ExpressionAttributeValues: { ":at": params.removedAt },
		} };
	}

	const readlistCopyRestore = (params: { userId: UserId; copy: z.infer<typeof ReadlistCopyItem>; storedKey: string }) => {
		const { readlist } = decodeUserArticlePartition(params.copy.userId);
		assert(readlist, "a held readlist copy names its readlist");
		const moved = params.copy.url !== params.storedKey;
		return [
			{ Put: {
				TableName: deps.userArticlesTableName,
				Item: { ...params.copy, url: params.storedKey },
				...(moved ? {
					ConditionExpression: "attribute_not_exists(#url)",
					ExpressionAttributeNames: { "#url": "url" },
				} : {}),
			} },
			{
				ConditionCheck: {
					TableName: deps.userArticlesTableName,
					Key: { userId: params.userId, url: readlistDefinitionKey(readlist) },
					ConditionExpression: "attribute_exists(#url)",
					ExpressionAttributeNames: { "#url": "url" },
				},
			},
		];
	};

	const holdingPartitionQuery = (userId: UserId) => ({
		KeyConditionExpression: "userId = :userId",
		ExpressionAttributeValues: { ":userId": removedLinksPartition(userId) },
		...projectionOf(HELD_LINK_ATTRIBUTES),
	});

	const forEachHeldLinkPage: ForEachHeldLinkPage = async ({ userId, now, onPage }) => {
		await forEachQueryPage(userArticles, holdingPartitionQuery(userId), async (items) => {
			await onPage(
				items.map((item) => toHeldLink(HeldLinkItem.parse(item))).filter((link) => isHeldLinkLive({ link, now })),
			);
		});
	};

	const hasHeldLinks: HasHeldLinks = async ({ userId, now }) => {
		const page = await userArticles.query({ ...holdingPartitionQuery(userId), ScanIndexForward: false, Limit: 1 });
		return page.items.some((item) => isHeldLinkLive({ link: toHeldLink(HeldLinkItem.parse(item)), now }));
	};

	const findHeldLink: FindHeldLink = async ({ userId, storedKey, now }) => {
		const matches: HeldLink[] = [];
		const query = holdingPartitionQuery(userId);
		await forEachQueryPage(
			userArticles,
			{
				...query,
				FilterExpression: "#removedUrl = :storedKey",
				ExpressionAttributeValues: { ...query.ExpressionAttributeValues, ":storedKey": storedKey },
			},
			async (items) => {
				for (const item of items) matches.push(toHeldLink(HeldLinkItem.parse(item)));
			},
		);
		return matches.find((link) => isHeldLinkLive({ link, now }));
	};

	return {
		hasNewsletterLink,
		summariseNewsletterLinks,
		findNewsletterIssueStates,
		moveNewsletterLinkToHold,
		restoreHeldLink,
		forEachHeldLinkPage,
		hasHeldLinks,
		findHeldLink,
		forEachRemovalCandidatePage,
		findOriginalUrls,
		findUnrestorableArticles,
		findKeysInAll,
	};
}
