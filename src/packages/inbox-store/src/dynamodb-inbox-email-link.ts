import assert from "node:assert";
import {
	EmailLinkOrdinalSchema,
	EmailLinkSkipReasonSchema,
	EmailLinkStatusSchema,
	type InboxEmailLinkStore,
	type InboxEmailLinksMeta,
	type InboxReadlistOutcome,
	InboxReadlistOutcomeSchema,
	LinkSweepIdSchema,
	type LinkPreviewAttempt,
	PreviewAttemptGenerationSchema,
	PreviewAttemptIdSchema,
	PreviewAttemptOutcomeSchema,
	type PreviewAttemptResult,
	type StoredInboxEmailLink,
} from "@packages/domain/inbox";
import { ReadlistSlugSchema } from "@packages/domain/readlist";
import { type UserId, UserIdSchema } from "@packages/domain/user";
import {
	writeIfCondition,
	type DynamoDBDocumentClient,
	defineDynamoTable,
	dynamoField,
	forEachQueryPage,
} from "@packages/storage-client";
import { z } from "zod";

/** Sort key of the per-email meta item co-located in the links partition. Holds
 * only `truncated`. `^\d{4}$` ordinals sort before `"meta"` lexicographically, so
 * the meta item trails the link rows in a single ascending Query. */
const META_SORT_KEY = "meta";
const READLIST_OUTCOME_PREFIX = "readlist#";

const IMPORT_GENERATION_ONLY = "attribute_not_exists(attemptGeneration)";

const FAILED_UPDATE_EXPRESSION =
	"SET #status = :status, #failureReason = :failureReason REMOVE #title, #excerpt, #siteName, #imageUrl, #resolvedUrl, #skipReason";

const FAILED_UPDATE_NAMES: Record<string, string> = {
	"#status": "status",
	"#failureReason": "failureReason",
	"#title": "title",
	"#excerpt": "excerpt",
	"#siteName": "siteName",
	"#imageUrl": "imageUrl",
	"#resolvedUrl": "resolvedUrl",
	"#skipReason": "skipReason",
};

/** One partition per email so every link (and the meta item) returns from a
 * single Query. `receivedAtMessageId` already embeds the message id, so the
 * composite is unique per email. */
function groupKey(input: {
	userId: UserId;
	receivedAtMessageId: string;
}): string {
	return `${input.userId}#${input.receivedAtMessageId}`;
}

/** A single row schema serves both the link rows and the reserved meta item: the
 * link-only and meta-only columns are all optional (`dynamoField`), and the
 * `ordinal` sort key distinguishes them on read. defineDynamoTable parses every
 * queried item through one ZodObject, so a union schema is not an option. */
const InboxEmailLinkRow = z.object({
	userLinkGroup: z.string(),
	ordinal: z.string(),
	userId: UserIdSchema,
	receivedAtMessageId: z.string(),
	url: dynamoField(z.string()),
	resolvedUrl: dynamoField(z.string()),
	status: dynamoField(EmailLinkStatusSchema),
	title: dynamoField(z.string()),
	excerpt: dynamoField(z.string()),
	siteName: dynamoField(z.string()),
	imageUrl: dynamoField(z.string()),
	failureReason: dynamoField(z.string()),
	skipReason: dynamoField(EmailLinkSkipReasonSchema),
	truncated: dynamoField(z.boolean()),
	extractionFailed: dynamoField(z.boolean()),
	anchorText: dynamoField(z.string()),
	extractionWindow: dynamoField(z.object({ start: z.number(), end: z.number() })),
	dispatchedThrough: dynamoField(z.number()),
	selectedReadlists: dynamoField(
		z.array(
			z.object({ readlist: ReadlistSlugSchema, label: z.string().min(1), qualification: z.enum(["preferences", "route-and-preferences"]).optional() }),
		),
	),
	readlistOutcome: dynamoField(InboxReadlistOutcomeSchema),
	eligibleArticleCount: dynamoField(z.number().int().nonnegative()),
	savesHeld: dynamoField(z.boolean()),
	issueSave: dynamoField(
		z.object({
			readlists: z.array(
				z.object({ readlist: ReadlistSlugSchema, label: z.string().min(1) }),
			),
			held: z.boolean(),
		}),
	),
	attemptGeneration: dynamoField(PreviewAttemptGenerationSchema),
	attemptId: dynamoField(PreviewAttemptIdSchema),
	attemptSweepId: dynamoField(LinkSweepIdSchema),
	attemptState: dynamoField(z.enum(["in-flight", "settled"])),
	attemptClaimedAt: dynamoField(z.string()),
	attemptLeaseUntil: dynamoField(z.string()),
	attemptSettledAt: dynamoField(z.string()),
	attemptOutcome: dynamoField(PreviewAttemptOutcomeSchema),
	attemptStartedBy: dynamoField(z.string()),
	attemptStartedAt: dynamoField(z.string()),
});

type InboxEmailLinkRowType = z.infer<typeof InboxEmailLinkRow>;

function toPreviewAttempt(row: InboxEmailLinkRowType): LinkPreviewAttempt | undefined {
	if (row.attemptGeneration === undefined) return undefined;
	assert(row.attemptId !== undefined, "preview attempt missing id");
	assert(row.attemptSweepId !== undefined, "preview attempt missing sweep");
	assert(row.attemptState !== undefined, "preview attempt missing state");
	assert(row.attemptClaimedAt !== undefined, "preview attempt missing claim time");
	assert(row.attemptLeaseUntil !== undefined, "preview attempt missing lease");
	return {
		generation: row.attemptGeneration,
		attemptId: row.attemptId,
		sweepId: row.attemptSweepId,
		state: row.attemptState,
		claimedAt: row.attemptClaimedAt,
		leaseUntil: row.attemptLeaseUntil,
		settledAt: row.attemptSettledAt,
		outcome: row.attemptOutcome,
	};
}

function settleUpdate(result: PreviewAttemptResult): { sets: string[]; removes: string[]; values: Record<string, unknown> } {
	if (result.kind === "unavailable") return { sets: [], removes: [], values: {} };
	const sets: string[] = [];
	const values: Record<string, unknown> = {};
	if (result.destination !== undefined) {
		sets.push("#resolvedUrl = :resolvedUrl");
		values[":resolvedUrl"] = result.destination;
	}
	if (result.metadata === undefined) return { sets, removes: [], values };
	sets.push("#status = :crawled", "#title = :title", "#excerpt = :excerpt", "#siteName = :siteName");
	Object.assign(values, {
		":crawled": "crawled",
		":title": result.metadata.title,
		":excerpt": result.metadata.excerpt,
		":siteName": result.metadata.siteName,
	});
	const removes = ["#failureReason"];
	if (result.metadata.imageUrl === undefined) {
		removes.push("#imageUrl");
	} else {
		sets.push("#imageUrl = :imageUrl");
		values[":imageUrl"] = result.metadata.imageUrl;
	}
	return { sets, removes, values };
}

function toEntry(row: InboxEmailLinkRowType): StoredInboxEmailLink {
	assert(row.url !== undefined, "link row missing url");
	assert(row.status !== undefined, "link row missing status");
	return {
		userId: row.userId,
		receivedAtMessageId: row.receivedAtMessageId,
		ordinal: EmailLinkOrdinalSchema.parse(row.ordinal),
		url: row.url,
		resolvedUrl: row.resolvedUrl,
		status: row.status,
		title: row.title,
		excerpt: row.excerpt,
		siteName: row.siteName,
		imageUrl: row.imageUrl,
		failureReason: row.failureReason,
		skipReason: row.skipReason,
		anchorText: row.anchorText,
		previewAttempt: toPreviewAttempt(row),
	};
}

function toMeta(item: InboxEmailLinkRowType): InboxEmailLinksMeta {
	// Coerced rather than parsed: rows written before the give-up marker
	// existed carry no such column, and their absence means the extraction
	// that wrote them succeeded.
	return {
		truncated: Boolean(item.truncated),
		...(item.extractionWindow && { extractionWindow: item.extractionWindow }),
		...(item.dispatchedThrough !== undefined && { dispatchedThrough: item.dispatchedThrough }),
		extractionFailed: Boolean(item.extractionFailed),
		...(item.eligibleArticleCount === undefined ? {} : { eligibleArticleCount: item.eligibleArticleCount }),
		...(item.savesHeld === undefined ? {} : { savesHeld: item.savesHeld }),
		...(item.issueSave === undefined ? {} : { issueSave: item.issueSave }),
		...(item.selectedReadlists === undefined
			? {}
			: { selectedReadlists: item.selectedReadlists }),
	};
}

export function initDynamoDbInboxEmailLink(deps: {
	client: DynamoDBDocumentClient;
	tableName: string;
}): InboxEmailLinkStore {
	const table = defineDynamoTable({
		client: deps.client,
		tableName: deps.tableName,
		schema: InboxEmailLinkRow,
	});

	const deleteLinksByEmail = async ({
		userId,
		receivedAtMessageId,
	}: {
		userId: UserId;
		receivedAtMessageId: string;
	}): Promise<void> => {
		const group = groupKey({ userId, receivedAtMessageId });
		await forEachQueryPage(
			table,
			{
				KeyConditionExpression: "userLinkGroup = :g",
				ExpressionAttributeValues: { ":g": group },
			},
			async (rows) => {
				await Promise.all(
					rows.map((row) =>
						table.delete({
							Key: { userLinkGroup: row.userLinkGroup, ordinal: row.ordinal },
						}),
					),
				);
			},
		);
	};

	return {
		putLink: async (link) => {
			// A pending link carries no preview fields; the document client does not
			// drop undefined, so write only the columns that are set.
			const Item: Record<string, unknown> = {
				userLinkGroup: groupKey(link),
				ordinal: link.ordinal,
				userId: link.userId,
				receivedAtMessageId: link.receivedAtMessageId,
				url: link.url,
				status: link.status,
			};
			if (link.skipReason !== undefined) Item.skipReason = link.skipReason;
			if (link.anchorText !== undefined) Item.anchorText = link.anchorText;
			const outcome = await writeIfCondition(() => table.put({
				Item,
				ConditionExpression: "attribute_not_exists(ordinal)",
			}));
			if (outcome.kind === "condition-failed") return "duplicate";
			return "stored";
		},
		setLinkOutcome: async ({
			userId,
			receivedAtMessageId,
			ordinal,
			outcome,
		}) => {
			const Key = {
				userLinkGroup: groupKey({ userId, receivedAtMessageId }),
				ordinal,
			};
			if (outcome.status === "crawled") {
				const sets = [
					"#status = :status",
					"#title = :title",
					"#excerpt = :excerpt",
					"#siteName = :siteName",
				];
				const names: Record<string, string> = {
					"#status": "status",
					"#title": "title",
					"#excerpt": "excerpt",
					"#siteName": "siteName",
					"#imageUrl": "imageUrl",
					"#resolvedUrl": "resolvedUrl",
					"#failureReason": "failureReason",
					"#skipReason": "skipReason",
				};
				const values: Record<string, unknown> = {
					":status": "crawled",
					":title": outcome.title,
					":excerpt": outcome.excerpt,
					":siteName": outcome.siteName,
				};
				const removes = ["#failureReason", "#skipReason"];
				if (outcome.imageUrl !== undefined) {
					sets.push("#imageUrl = :imageUrl");
					values[":imageUrl"] = outcome.imageUrl;
				} else {
					removes.push("#imageUrl");
				}
				if (outcome.resolvedUrl !== undefined) {
					sets.push("#resolvedUrl = :resolvedUrl");
					values[":resolvedUrl"] = outcome.resolvedUrl;
				} else {
					removes.push("#resolvedUrl");
				}
				const crawledOutcome = await writeIfCondition(() => table.update({
					Key,
					// Fail closed if the pending row is gone: a bare UpdateItem would
					// upsert a partial item with no url/userId, which then fails the read
					// schema and breaks the whole email's link list.
					ConditionExpression: `attribute_exists(ordinal) AND ${IMPORT_GENERATION_ONLY}`,
					UpdateExpression: `SET ${sets.join(", ")} REMOVE ${removes.join(", ")}`,
					ExpressionAttributeNames: names,
					ExpressionAttributeValues: values,
				}));
				return crawledOutcome.kind === "written" ? "stored" : "superseded";
			}
			const failedValues: Record<string, unknown> = {
				":status": "failed",
				":failureReason": outcome.failureReason,
			};
			const failedSets = ["#status = :status", "#failureReason = :failureReason"];
			const failedRemoves = ["#title", "#excerpt", "#siteName", "#imageUrl", "#skipReason"];
			if (outcome.resolvedUrl !== undefined) {
				failedSets.push("#resolvedUrl = :resolvedUrl");
				failedValues[":resolvedUrl"] = outcome.resolvedUrl;
			} else {
				failedRemoves.push("#resolvedUrl");
			}
			const failedOutcome = await writeIfCondition(() => table.update({
				Key,
				ConditionExpression: `attribute_exists(ordinal) AND ${IMPORT_GENERATION_ONLY}`,
				UpdateExpression: `SET ${failedSets.join(", ")} REMOVE ${failedRemoves.join(", ")}`,
				ExpressionAttributeNames: FAILED_UPDATE_NAMES,
				ExpressionAttributeValues: failedValues,
			}));
			return failedOutcome.kind === "written" ? "stored" : "superseded";
		},
		failPendingLink: async ({
			userId,
			receivedAtMessageId,
			ordinal,
			failureReason,
		}) => {
			const outcome = await writeIfCondition(() => table.update({
				Key: {
					userLinkGroup: groupKey({ userId, receivedAtMessageId }),
					ordinal,
				},
				ConditionExpression:
					`attribute_exists(ordinal) AND #status = :pending AND ${IMPORT_GENERATION_ONLY}`,
				UpdateExpression: FAILED_UPDATE_EXPRESSION,
				ExpressionAttributeNames: FAILED_UPDATE_NAMES,
				ExpressionAttributeValues: {
					":status": "failed",
					":failureReason": failureReason,
					":pending": "pending",
				},
			}));
			if (outcome.kind === "condition-failed") return "already-terminal";
			return "failed";
		},
		putLinksMeta: async ({ userId, receivedAtMessageId, meta }) => {
			const sets = [
				"userId = :userId",
				"receivedAtMessageId = :receivedAtMessageId",
				"truncated = :truncated",
				"extractionFailed = :extractionFailed",
			];
			const values: Record<string, unknown> = {
				":userId": userId,
				":receivedAtMessageId": receivedAtMessageId,
				":truncated": meta.truncated,
				":extractionFailed": meta.extractionFailed,
			};
			if (meta.selectedReadlists !== undefined) {
				sets.push(
					"selectedReadlists = if_not_exists(selectedReadlists, :selectedReadlists)",
				);
				values[":selectedReadlists"] = meta.selectedReadlists;
			}
			for (const field of ["savesHeld", "issueSave"] as const) {
				if (meta[field] !== undefined) {
					sets.push(`${field} = if_not_exists(${field}, :${field})`);
					values[`:${field}`] = meta[field];
				}
			}

			const window = meta.extractionWindow;
			const Key = { userLinkGroup: groupKey({ userId, receivedAtMessageId }), ordinal: META_SORT_KEY };
			if (meta.eligibleArticleCount !== undefined) {
				sets.push(window && window.start > 0
					? "eligibleArticleCount = eligibleArticleCount + :eligible"
					: "eligibleArticleCount = if_not_exists(eligibleArticleCount, :eligible)");
				values[":eligible"] = meta.eligibleArticleCount;
			}
			if (window === undefined) {
				await table.update({ Key, UpdateExpression: `SET ${sets.join(", ")}`, ExpressionAttributeValues: values });
				return;
			}
			sets.push("extractionWindow = :window");
			values[":window"] = window;
			if (window.start > 0) values[":start"] = window.start;
			await writeIfCondition(() => table.update({
				Key,
				ConditionExpression: window.start === 0 ? "attribute_not_exists(extractionWindow)" : "extractionWindow.#end = :start",
				ExpressionAttributeNames: window.start === 0 ? undefined : { "#end": "end" },
				UpdateExpression: `SET ${sets.join(", ")}`,
				ExpressionAttributeValues: values,
			}));
		},
		markWindowDispatched: async ({ userId, receivedAtMessageId, end }) => {
			await writeIfCondition(() => table.update({
				Key: { userLinkGroup: groupKey({ userId, receivedAtMessageId }), ordinal: META_SORT_KEY },
				ConditionExpression: "extractionWindow.#end = :end",
				UpdateExpression: "SET dispatchedThrough = :end",
				ExpressionAttributeNames: { "#end": "end" },
				ExpressionAttributeValues: { ":end": end },
			}));
		},
		markLinksExtractionFailed: async ({ userId, receivedAtMessageId }) => {
			const outcome = await writeIfCondition(() => table.put({
				Item: {
					userLinkGroup: groupKey({ userId, receivedAtMessageId }),
					ordinal: META_SORT_KEY,
					userId,
					receivedAtMessageId,
					truncated: false,
					extractionFailed: true,
				},
				ConditionExpression: "attribute_not_exists(ordinal)",
			}));
			if (outcome.kind === "condition-failed") return "superseded";
			return "stored";
		},
		rescueSkippedLink: async ({ userId, receivedAtMessageId, ordinal }) => {
			const outcome = await writeIfCondition(() => table.update({
				Key: {
					userLinkGroup: groupKey({ userId, receivedAtMessageId }),
					ordinal,
				},
				ConditionExpression: "#status = :skipped",
				UpdateExpression: "SET #status = :pending REMOVE #skipReason",
				ExpressionAttributeNames: { "#status": "status", "#skipReason": "skipReason" },
				ExpressionAttributeValues: { ":skipped": "skipped", ":pending": "pending" },
			}));
			if (outcome.kind === "condition-failed") return "not-skipped";
			return "rescued";
		},
		addEligibleArticle: async ({ userId, receivedAtMessageId }) => {
			await writeIfCondition(() => table.update({
				Key: {
					userLinkGroup: groupKey({ userId, receivedAtMessageId }),
					ordinal: META_SORT_KEY,
				},
				ConditionExpression: "attribute_exists(selectedReadlists)",
				UpdateExpression: "ADD eligibleArticleCount :one",
				ExpressionAttributeValues: { ":one": 1 },
			}));
		},
		mergeReadlistOutcomeFit: async ({
			userId,
			receivedAtMessageId,
			readlist,
			entry,
			startIndex,
		}) => {
			const Key = {
				userLinkGroup: groupKey({ userId, receivedAtMessageId }),
				ordinal: `${READLIST_OUTCOME_PREFIX}${readlist}${startIndex === undefined ? "" : `#${startIndex}`}`,
			};
			const stored = (await table.get(Key, { consistentRead: true }))?.readlistOutcome;
			if (stored?.decision !== "filtered") return "not-filtered";
			if (stored.fit.some((fit) => fit.ordinal === entry.ordinal))
				return "already-decided";
			await table.update({
				Key,
				ConditionExpression:
					"readlistOutcome.decision = :filtered AND size(readlistOutcome.fit) = :size",
				UpdateExpression:
					"SET readlistOutcome.fit = list_append(readlistOutcome.fit, :entry)",
				ExpressionAttributeValues: {
					":filtered": "filtered",
					":size": stored.fit.length,
					":entry": [entry],
				},
			});
			return "merged";
		},
		putReadlistOutcome: async ({ userId, receivedAtMessageId, outcome }) => {
			const { purposeVersion, engine, model, ...decided } = outcome;
			const readlistOutcome: Record<string, unknown> = { ...decided };
			if (purposeVersion !== undefined)
				readlistOutcome.purposeVersion = purposeVersion;
			if (engine !== undefined) readlistOutcome.engine = engine;
			if (model !== undefined) readlistOutcome.model = model;
			const writeOutcome = await writeIfCondition(() => table.put({
				Item: {
					userLinkGroup: groupKey({ userId, receivedAtMessageId }),
					ordinal: `${READLIST_OUTCOME_PREFIX}${outcome.readlist}${outcome.startIndex === undefined ? "" : `#${outcome.startIndex}`}`,
					userId,
					receivedAtMessageId,
					readlistOutcome,
				},
				ConditionExpression:
					"attribute_not_exists(ordinal) OR readlistOutcome.decision = :failed",
				ExpressionAttributeValues: { ":failed": "failed" },
			}));
			if (writeOutcome.kind === "condition-failed") return "duplicate";
			return "stored";
		},
		listLinksByEmail: async ({ userId, receivedAtMessageId }) => {
			const links: StoredInboxEmailLink[] = [];
			let meta: InboxEmailLinksMeta | undefined;
			const readlistOutcomes: InboxReadlistOutcome[] = [];
			await forEachQueryPage(table, {
				ConsistentRead: true,
				KeyConditionExpression: "userLinkGroup = :pk",
				ExpressionAttributeValues: {
					":pk": groupKey({ userId, receivedAtMessageId }),
				},
				ScanIndexForward: true,
			}, async (items) => {
				for (const item of items) {
					if (item.ordinal.startsWith(READLIST_OUTCOME_PREFIX)) {
						assert(item.readlistOutcome, "readlist outcome row missing result");
						readlistOutcomes.push(item.readlistOutcome);
						continue;
					}
					if (item.ordinal === META_SORT_KEY) {
						meta = toMeta(item);
						continue;
					}
					links.push(toEntry(item));
				}
			});
			return {
				links,
				meta:
					meta?.selectedReadlists === undefined
						? meta
						: { ...meta, readlistOutcomes },
			};
		},
		getLink: async ({ userId, receivedAtMessageId, ordinal }) => {
			const row = await table.get({
				userLinkGroup: groupKey({ userId, receivedAtMessageId }),
				ordinal,
			});
			if (row === undefined) return undefined;
			return toEntry(row);
		},
		listLinksPage: async ({ userId, receivedAtMessageId, after, limit }) => {
			const group = groupKey({ userId, receivedAtMessageId });
			const { items, lastEvaluatedKey } = await table.query({
				ConsistentRead: true,
				KeyConditionExpression: "userLinkGroup = :pk AND ordinal < :meta",
				ExpressionAttributeValues: { ":pk": group, ":meta": META_SORT_KEY },
				ScanIndexForward: true,
				Limit: limit + 1,
				ExclusiveStartKey: after === undefined ? undefined : { userLinkGroup: group, ordinal: after },
			});
			const links = items.slice(0, limit).map(toEntry);
			if (lastEvaluatedKey === undefined) return { links, next: undefined };
			const last = links.at(-1);
			assert(last !== undefined, "a link page that reports more rows holds at least one");
			return { links, next: last.ordinal };
		},
		claimLinkPreviewAttempt: async ({
			userId,
			receivedAtMessageId,
			ordinal,
			expectedGeneration,
			expectedStatus,
			sweepId,
			attemptId,
			claimedAt,
			leaseUntil,
			cooldownCutoff,
		}) => {
			const generation = PreviewAttemptGenerationSchema.parse(expectedGeneration + 1);
			const generationMatches = expectedGeneration === 0 ? IMPORT_GENERATION_ONLY : "attemptGeneration = :expectedGeneration";
			const outcome = await writeIfCondition(() => table.update({
				Key: { userLinkGroup: groupKey({ userId, receivedAtMessageId }), ordinal },
				ConditionExpression: `attribute_exists(ordinal) AND #status = :expectedStatus AND ${generationMatches} AND (attribute_not_exists(attemptState) OR (attemptState = :inFlight AND attemptLeaseUntil < :claimedAt) OR (attemptState = :settled AND attemptSettledAt < :cooldownCutoff))`,
				UpdateExpression:
					"SET attemptGeneration = :generation, attemptId = :attemptId, attemptSweepId = :sweepId, attemptState = :inFlight, attemptClaimedAt = :claimedAt, attemptLeaseUntil = :leaseUntil REMOVE attemptSettledAt, attemptOutcome, attemptStartedBy, attemptStartedAt",
				ExpressionAttributeNames: { "#status": "status" },
				ExpressionAttributeValues: {
					":expectedStatus": expectedStatus,
					...(expectedGeneration === 0 ? {} : { ":expectedGeneration": expectedGeneration }),
					":generation": generation,
					":attemptId": attemptId,
					":sweepId": sweepId,
					":inFlight": "in-flight",
					":settled": "settled",
					":claimedAt": claimedAt,
					":leaseUntil": leaseUntil,
					":cooldownCutoff": cooldownCutoff,
				},
			}));
			return outcome.kind === "written" ? { kind: "claimed", generation } : { kind: "lost" };
		},
		startLinkPreviewAttempt: async ({ attempt, messageId, startedAt }) => {
			const outcome = await writeIfCondition(() => table.update({
				Key: { userLinkGroup: groupKey(attempt), ordinal: attempt.ordinal },
				ConditionExpression:
					"attribute_exists(ordinal) AND attemptGeneration = :generation AND attemptId = :attemptId AND attemptState = :inFlight AND (attribute_not_exists(attemptStartedBy) OR attemptStartedBy = :messageId)",
				UpdateExpression: "SET attemptStartedBy = :messageId, attemptStartedAt = if_not_exists(attemptStartedAt, :startedAt)",
				ExpressionAttributeValues: {
					":generation": attempt.generation,
					":attemptId": attempt.attemptId,
					":inFlight": "in-flight",
					":messageId": messageId,
					":startedAt": startedAt,
				},
			}));
			return outcome.kind === "written" ? "started" : "taken";
		},
		settleLinkPreviewAttempt: async ({ attempt, settledAt, result }) => {
			const preview = settleUpdate(result);
			const sets = [
				"attemptState = :settled",
				"attemptSettledAt = :settledAt",
				"attemptOutcome = :outcome",
				...preview.sets,
			];
			const names: Record<string, string> = {};
			for (const clause of [...preview.sets, ...preview.removes]) {
				const name = clause.split(" ")[0];
				names[name] = name.slice(1);
			}
			const outcome = await writeIfCondition(() => table.update({
				Key: { userLinkGroup: groupKey(attempt), ordinal: attempt.ordinal },
				ConditionExpression:
					"attribute_exists(ordinal) AND attemptGeneration = :generation AND attemptId = :attemptId AND attemptState = :inFlight",
				UpdateExpression: `SET ${sets.join(", ")}${preview.removes.length === 0 ? "" : ` REMOVE ${preview.removes.join(", ")}`}`,
				...(Object.keys(names).length === 0 ? {} : { ExpressionAttributeNames: names }),
				ExpressionAttributeValues: {
					":generation": attempt.generation,
					":attemptId": attempt.attemptId,
					":inFlight": "in-flight",
					":settled": "settled",
					":settledAt": settledAt,
					":outcome": result.kind === "resolved" ? "resolved" : result.outcome,
					...preview.values,
				},
			}));
			return outcome.kind === "written" ? "settled" : "superseded";
		},
		findLinksMeta: async ({ userId, receivedAtMessageId }) => {
			const row = await table.get({
				userLinkGroup: groupKey({ userId, receivedAtMessageId }),
				ordinal: META_SORT_KEY,
			}, { consistentRead: true });
			return row === undefined ? undefined : toMeta(row);
		},
		deleteAllLinksByUserId: async (userId, receivedAtMessageIds) => {
			for (const receivedAtMessageId of receivedAtMessageIds) {
				await deleteLinksByEmail({ userId, receivedAtMessageId });
			}
		},
	};
}
