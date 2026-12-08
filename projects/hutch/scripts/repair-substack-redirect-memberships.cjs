const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { isDeepStrictEqual, parseArgs } = require("node:util");
const { createRequire } = require("node:module");
const { resolve } = require("node:path");
const { ArticleResourceUniqueId } = require("@packages/article-resource-unique-id");
const { initCanonicalAliasStore, initDynamoDbHighlights } = require("@packages/article-store");
const { isSubstackVersionedRedirect } = require("@packages/domain/article");
const { UserIdSchema } = require("@packages/domain/user");
const { cleanWrapperTarget, initReplaySaveIdentity } = require("@packages/save-article");
const { createDynamoDocumentClient, TransactWriteCommand, TransactionCanceledException } = require("@packages/storage-client");

const storage = createRequire(resolve(__dirname, "../../../src/packages/storage-client/package.json"));
const { GetCommand, QueryCommand, ScanCommand } = storage("@aws-sdk/lib-dynamodb");

const TRACKER_PREFIX = "substack.com/redirect/2/";
const ARTICLE_FIELDS = ["crawlStatus", "purgedAt", "rowKind", "displayUrl", "originalUrl", "sourceOriginalUrl", "contentSourceUrl"];
const MEMBERSHIP_FIELDS = [
	"status", "statusRevision", "savedAt", "readAt", "restoredAt", "provenance", "viewedAt",
	"personalDecision", "personalPickedAt", "personalOrder", "personalUnreadOrderAt", "personalScope",
	"lastSummaryOpenedAt", "lastSummaryClosedAt", "relatedDismissedAt", "relatedDismissedSuggestionId",
];

function digest(value) {
	const json = JSON.stringify(value, (_key, item) => {
		if (item !== null && typeof item === "object" && !Array.isArray(item)) {
			return Object.fromEntries(Object.entries(item).sort(([left], [right]) => left.localeCompare(right)));
		}
		return item;
	});
	return createHash("sha256").update(json).digest("hex");
}

function snapshotCondition(row, fields) {
	const ExpressionAttributeNames = {};
	const ExpressionAttributeValues = {};
	const clauses = fields.map((field, index) => {
		const name = `#f${index}`;
		const value = `:v${index}`;
		ExpressionAttributeNames[name] = field;
		if (row[field] === undefined) return `attribute_not_exists(${name})`;
		ExpressionAttributeValues[value] = row[field];
		return `${name} = ${value}`;
	});
	return { ConditionExpression: clauses.join(" AND "), ExpressionAttributeNames, ExpressionAttributeValues };
}

function membershipCondition(row) {
	const fields = [...new Set([...MEMBERSHIP_FIELDS, ...Object.keys(row)])].filter((field) => field !== "userId" && field !== "url");
	return snapshotCondition(row, fields);
}

async function* pages(client, Command, input) {
	let cursor;
	do {
		const page = await client.send(new Command({ ...input, ExclusiveStartKey: cursor }));
		yield* page.Items ?? [];
		cursor = page.LastEvaluatedKey;
	} while (cursor);
}

function ready(row) {
	return row?.crawlStatus === "ready" && row.rowKind == null && row.purgedAt == null;
}

function isDuplicate(tracker, destination) {
	return typeof tracker?.savedAt === "string" && typeof destination?.savedAt === "string" &&
		tracker.status === "unread" && destination.status === tracker.status &&
		isDeepStrictEqual(tracker.provenance, destination.provenance);
}

async function repair({ client, articles, saves, reviewed }) {
	const { findIdentityRow } = initCanonicalAliasStore({ client, tableName: articles });
	const resolveSaveIdentity = initReplaySaveIdentity({ findIdentityRow });
	const { listArticleHighlights } = initDynamoDbHighlights({ client, userArticlesTableName: saves });
	const get = async (TableName, Key) => (await client.send(new GetCommand({ TableName, Key, ConsistentRead: true }))).Item;
	const result = { eligible: [], removed: [], skipped: [] };
	const encountered = new Set();
	const inventory = pages(client, ScanCommand, {
		TableName: articles,
		ConsistentRead: true,
		FilterExpression: "begins_with(#url, :prefix)",
		ProjectionExpression: "#url",
		ExpressionAttributeNames: { "#url": "url" },
		ExpressionAttributeValues: { ":prefix": TRACKER_PREFIX },
	});

	for await (const { url: trackerKey } of inventory) {
		const trackerUrl = `https://${trackerKey}`;
		if (!isSubstackVersionedRedirect(trackerUrl)) continue;
		const trackerArticle = await get(articles, { url: trackerKey });
		if (!ready(trackerArticle)) continue;
		const identity = await resolveSaveIdentity(trackerUrl);
		if (identity.status !== "resolved") continue;
		const destinationKey = ArticleResourceUniqueId.parse(identity.url).value;
		if (destinationKey === trackerKey) continue;
		const recordedUrl = trackerArticle.contentSourceUrl != null && trackerArticle.sourceOriginalUrl != null
			? trackerArticle.sourceOriginalUrl
			: trackerArticle.displayUrl ?? trackerArticle.originalUrl;
		if (recordedUrl == null) continue;
		const recorded = cleanWrapperTarget({ wrapperUrl: trackerUrl, targetUrl: recordedUrl });
		if (recorded.status !== "SUCCESS" || ArticleResourceUniqueId.parse(recorded.url).value !== destinationKey) continue;
		const destinationArticle = await get(articles, { url: destinationKey });
		if (!ready(destinationArticle)) continue;

		const memberships = pages(client, QueryCommand, {
			TableName: saves,
			IndexName: "url-index",
			KeyConditionExpression: "#url = :url",
			ProjectionExpression: "userId",
			ExpressionAttributeNames: { "#url": "url" },
			ExpressionAttributeValues: { ":url": trackerKey },
		});
		for await (const { userId: partition } of memberships) {
			const id = digest([partition, trackerKey, destinationKey]);
			if (reviewed !== undefined && !reviewed.has(id)) continue;
			encountered.add(id);
			const owner = UserIdSchema.parse(partition.split("#queue/")[0]);
			const trackerMembershipKey = { userId: partition, url: trackerKey };
			const destinationMembershipKey = { userId: partition, url: destinationKey };
			const [tracker, destination] = await Promise.all([
				get(saves, trackerMembershipKey),
				get(saves, destinationMembershipKey),
			]);
			if (!isDuplicate(tracker, destination)) {
				if (reviewed !== undefined) result.skipped.push({ id, reason: "membership-changed" });
				continue;
			}
			const articleSnapshot = (row) => ARTICLE_FIELDS.map((field) => row[field]);
			const revision = digest([tracker, destination, articleSnapshot(trackerArticle), articleSnapshot(destinationArticle)]);
			if (reviewed !== undefined && reviewed.get(id) !== revision) {
				result.skipped.push({ id, reason: "membership-or-destination-changed" });
				continue;
			}
			const highlights = await Promise.all([trackerKey, destinationKey].map((url) => listArticleHighlights({ userId: owner, url })));
			if (highlights.some((rows) => rows.length > 0)) {
				result.skipped.push({ id, reason: "highlights" });
				continue;
			}
			if (reviewed === undefined) {
				result.eligible.push({ id, revision, reader: digest(owner), readlist: partition === owner ? "all" : "named" });
				continue;
			}

			const condition = (TableName, Key, row, fields) => ({ TableName, Key, ...snapshotCondition(row, fields) });
			try {
				await client.send(new TransactWriteCommand({ TransactItems: [
					{ ConditionCheck: condition(articles, { url: trackerKey }, trackerArticle, ARTICLE_FIELDS) },
					{ ConditionCheck: condition(articles, { url: destinationKey }, destinationArticle, ARTICLE_FIELDS) },
					{ ConditionCheck: { TableName: saves, Key: destinationMembershipKey, ...membershipCondition(destination) } },
					{ Delete: { TableName: saves, Key: trackerMembershipKey, ...membershipCondition(tracker) } },
				] }));
				result.removed.push(id);
			} catch (error) {
				if (!(error instanceof TransactionCanceledException) ||
					!error.CancellationReasons?.some((reason) => reason.Code === "ConditionalCheckFailed")) throw error;
				result.skipped.push({ id, reason: "concurrent-change" });
			}
		}
	}
	for (const id of reviewed?.keys() ?? []) {
		if (!encountered.has(id)) result.skipped.push({ id, reason: "pair-no-longer-found" });
	}
	return result;
}

async function main() {
	const { values } = parseArgs({ options: {
		profile: { type: "string" },
		articles: { type: "string" },
		saves: { type: "string" },
		apply: { type: "string" },
	} });
	const { profile, articles, saves, apply } = values;
	if (!["hutch-staging", "hutch-production"].includes(profile) || !articles || !saves) {
		throw new Error("Pass --profile hutch-staging or hutch-production, --articles TABLE and --saves TABLE. Omit --apply for a preview.");
	}
	const scope = { profile, articles, saves };
	let reviewed;
	if (apply !== undefined) {
		const preview = JSON.parse(readFileSync(apply, "utf8"));
		if (!isDeepStrictEqual(preview.scope, scope) || !Array.isArray(preview.eligible)) {
			throw new Error("Apply requires a preview from the same profile and tables.");
		}
		reviewed = new Map(preview.eligible.map(({ id, revision }) => [id, revision]));
	}
	for (const name of ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN"]) delete process.env[name];
	process.env.AWS_PROFILE = profile;
	const client = createDynamoDocumentClient({ region: "ap-southeast-2" });
	try {
		const result = await repair({ client, articles, saves, reviewed });
		process.stdout.write(JSON.stringify({ scope, ...result }, null, 2) + "\n");
	} finally {
		client.destroy();
	}
}

module.exports = { repair };

if (require.main === module) {
	main().catch((error) => {
		// SDK error messages can include key values.
		process.stderr.write(`Repair failed (${error.name}).\n`);
		process.exitCode = 1;
	});
}
