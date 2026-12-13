import assert from "node:assert/strict";
import {
	ConditionalCheckFailedException,
	type DynamoDBDocumentClient,
	TransactionCanceledException,
} from "@packages/storage-client";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { MinutesSchema, ReaderArticleHashId, type SaveProvenance } from "@packages/domain/article";
import { DEFAULT_READLIST_SLUG, ReadlistSlugSchema, type ReadlistSlug } from "@packages/domain/readlist";
import { UserIdSchema } from "@packages/domain/user";
import { Logger, noopLogger } from "@packages/logger";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-store";
import { initDynamoDbSavedArticleStore } from "./dynamodb-saved-article-store";
import { readlistDefinitionKey, readlistPartitionValue } from "./user-readlist-partition";

const USER = UserIdSchema.parse("sender-contract-user");
const URL = "https://example.com/newsletter-article";
const WORK = ReadlistSlugSchema.parse("work");
const SAVED_AT = new Date("2026-05-30T09:00:00.000Z");
const LATER = new Date("2026-05-30T10:00:00.000Z");
const SENDER = "news@example.com";
const OTHER = "alpha@example.com";
const emailFrom = (senderEmail: string): SaveProvenance => ({ kind: "email", senderEmail });
const WEB: SaveProvenance = { kind: "client", clientName: "chrome" };

type Seed = { readlist?: ReadlistSlug; provenance: SaveProvenance; status: "unread" | "read" };

type SenderStore = Pick<
	ReturnType<typeof initDynamoDbSavedArticleStore>,
	| "saveArticleAsRequested"
	| "saveArticleKeepingPosition"
	| "fileIntoLiveReadlist"
	| "recordEmailSender"
	| "assignSavedArticleToReadlist"
>;

interface SenderHarness {
	store: SenderStore;
	createReadlist: (readlist: ReadlistSlug) => Promise<void>;
	seed: (seed: Seed) => Promise<void>;
	sendersOn: (readlist?: ReadlistSlug) => Promise<readonly string[] | undefined>;
}

const saveParams = (provenance: SaveProvenance) => ({
	userId: USER,
	url: URL,
	metadata: { title: "Issue", siteName: "example.com", excerpt: "", wordCount: 120 },
	estimatedReadTime: MinutesSchema.parse(1),
	provenance,
	savedAt: SAVED_AT,
	saveTrigger: "manual" as const,
});

type Item = Record<string, unknown>;
type WriteInput = {
	TableName: string;
	Key?: Item;
	Item?: Item;
	UpdateExpression?: string;
	ConditionExpression?: string;
	ExpressionAttributeValues?: Item;
};

function dynamoDbHarness(): SenderHarness {
	const rows = new Map<string, Item>();
	const idOf = (table: string, key: Item): string =>
		JSON.stringify([table, ...Object.entries(key).sort(([a], [b]) => a.localeCompare(b))]);
	const keyOf = (input: WriteInput): Item => {
		const key = input.Key ?? (input.Item?.url === undefined ? undefined : input.Item.userId === undefined
			? { url: input.Item.url } : { userId: input.Item.userId, url: input.Item.url });
		assert(key, "a write must name its key");
		return key;
	};
	const partitionOf = (readlist?: ReadlistSlug): string =>
		readlist === undefined ? USER : readlistPartitionValue({ userId: USER, readlist });
	const resourceKey = ArticleResourceUniqueId.parse(URL).value;
	const conditionFailed = () => new ConditionalCheckFailedException({ message: "The conditional request failed", $metadata: {} });

	const conditionHolds = (input: WriteInput): boolean => {
		const row = rows.get(idOf(input.TableName, keyOf(input)));
		const condition = input.ConditionExpression ?? "";
		if (condition.startsWith("attribute_exists(")) return row !== undefined;
		if (condition.startsWith("attribute_not_exists(savedAt)") || condition.startsWith("attribute_not_exists(#url)")) {
			return row === undefined;
		}
		return true;
	};
	const apply = (input: WriteInput): void => {
		const key = keyOf(input);
		const id = idOf(input.TableName, key);
		const row = rows.get(id);
		if (input.UpdateExpression === "ADD emailSenders :sender") {
			assert(row, "a sender stamp only lands on an existing row");
			const added = input.ExpressionAttributeValues?.[":sender"];
			assert(added instanceof Set);
			const existing = row.emailSenders instanceof Set ? row.emailSenders : new Set();
			rows.set(id, { ...row, emailSenders: new Set([...existing, ...added]) });
			return;
		}
		if (row !== undefined) return;
		rows.set(id, input.Item ?? { ...key, status: "unread", savedAt: SAVED_AT.toISOString() });
	};

	type Command = {
		constructor: { name: string };
		input: WriteInput & { TransactItems?: { Put?: WriteInput; Update?: WriteInput; Delete?: WriteInput; ConditionCheck?: WriteInput }[] };
	};
	const send = async (command: Command) => {
		const name = command.constructor.name;
		const { input } = command;
		if (name === "GetCommand") return { Item: rows.get(idOf(input.TableName, keyOf(input))) };
		if (name === "QueryCommand") return { Items: [], Count: 0 };
		if (name === "PutCommand" || name === "UpdateCommand") {
			if (!conditionHolds(input)) throw conditionFailed();
			apply(input);
			return {};
		}
		assert.equal(name, "TransactWriteCommand", `unexpected command ${name}`);
		const items = input.TransactItems ?? [];
		const parts = items.map((item) => item.Put ?? item.Update ?? item.Delete ?? item.ConditionCheck);
		const codes = parts.map((part) => (part !== undefined && conditionHolds(part) ? "None" : "ConditionalCheckFailed"));
		if (codes.includes("ConditionalCheckFailed")) {
			throw new TransactionCanceledException({
				message: "Transaction cancelled",
				$metadata: {},
				CancellationReasons: codes.map((Code) => ({ Code })),
			});
		}
		for (const item of items) {
			const write = item.Put ?? item.Update;
			if (write !== undefined) apply(write);
		}
		return {};
	};
	rows.set(idOf("articles", { url: resourceKey }), {
		url: resourceKey,
		routeId: ReaderArticleHashId.from(URL).value,
		originalUrl: URL,
		title: "Issue",
		siteName: "example.com",
		excerpt: "",
		wordCount: 120,
		estimatedReadTime: 1,
		savedAt: SAVED_AT.toISOString(),
	});
	const client: Partial<DynamoDBDocumentClient> = { send: send as DynamoDBDocumentClient["send"] };
	const store = initDynamoDbSavedArticleStore({
		client: client as DynamoDBDocumentClient,
		tableName: "articles",
		userArticlesTableName: "user-articles",
		logger: Logger.from(noopLogger),
		now: () => LATER,
	});
	return {
		store,
		createReadlist: async (readlist) => {
			const key = { userId: USER, url: readlistDefinitionKey(readlist) };
			rows.set(idOf("user-articles", key), { ...key, slug: readlist, label: "Work" });
		},
		seed: async ({ readlist, provenance, status }) => {
			const key = { userId: partitionOf(readlist), url: resourceKey };
			rows.set(idOf("user-articles", key), {
				...key,
				status,
				savedAt: SAVED_AT.toISOString(),
				...(status === "read" ? { readAt: SAVED_AT.toISOString() } : {}),
				provenance,
				...(provenance.kind === "email" ? { emailSenders: new Set([provenance.senderEmail]) } : {}),
			});
		},
		sendersOn: async (readlist) => {
			const senders = rows.get(idOf("user-articles", { userId: partitionOf(readlist), url: resourceKey }))?.emailSenders;
			return senders instanceof Set ? [...senders].map(String).sort() : undefined;
		},
	};
}

function inMemoryHarness(): SenderHarness {
	const twin = initInMemoryArticleStore();
	const id = ReaderArticleHashId.from(URL);
	return {
		store: twin,
		createReadlist: async (readlist) => {
			await twin.createReadlistDefinition({ userId: USER, slug: readlist, label: "Work", createdAt: SAVED_AT });
		},
		seed: async ({ readlist, provenance, status }) => {
			if (readlist === undefined) {
				await twin.saveArticle(saveParams(provenance));
				if (status === "read") await twin.updateArticleStatus(id, USER, "read");
				return;
			}
			await twin.fileIntoLiveReadlist({
				userId: USER,
				readlist,
				url: URL,
				savedAt: SAVED_AT,
				provenance,
				requestedAt: SAVED_AT,
				landsAs: status === "read" ? { status: "read", readAt: SAVED_AT } : { status: "unread" },
			});
		},
		sendersOn: async (readlist) => {
			const row = readlist === undefined
				? await twin.findArticleById(id, USER)
				: await twin.findReadlistArticleById({ id, userId: USER, readlist });
			return row?.emailSenders;
		},
	};
}

const harnesses: [string, () => SenderHarness][] = [
	["DynamoDB store", dynamoDbHarness],
	["in-memory store", inMemoryHarness],
];

type Existing = { label: string; seed?: Omit<Seed, "readlist">; expected: readonly string[] };
const existingRows: Existing[] = [
	{ label: "does not exist", expected: [SENDER] },
	{ label: "was saved by web", seed: { provenance: WEB, status: "unread" }, expected: [SENDER] },
	{ label: "was saved by another sender", seed: { provenance: emailFrom(OTHER), status: "unread" }, expected: [OTHER, SENDER] },
	{ label: "is already read", seed: { provenance: WEB, status: "read" }, expected: [SENDER] },
];

describe.each(harnesses)("a newsletter save records its sender on the row (%s)", (_name, makeHarness) => {
	describe.each(existingRows)("onto an All row that $label", ({ seed, expected }) => {
		const prepared = async () => {
			const harness = makeHarness();
			if (seed) await harness.seed(seed);
			return harness;
		};

		it("saveArticleAsRequested", async () => {
			const harness = await prepared();
			await harness.store.saveArticleAsRequested({ ...saveParams(emailFrom(SENDER)), requestedAt: LATER });
			assert.deepEqual(await harness.sendersOn(), expected);
		});

		it("saveArticleKeepingPosition", async () => {
			const harness = await prepared();
			await harness.store.saveArticleKeepingPosition(saveParams(emailFrom(SENDER)));
			assert.deepEqual(await harness.sendersOn(), expected);
		});

		it("recordEmailSender", async () => {
			const harness = await prepared();
			if (!seed) await harness.seed({ provenance: WEB, status: "unread" });
			await harness.store.recordEmailSender({ userId: USER, url: URL, readlist: WORK, senderEmail: SENDER });
			assert.deepEqual(await harness.sendersOn(), expected);
		});
	});

	describe.each(existingRows)("onto a readlist row that $label", ({ seed, expected }) => {
		const prepared = async () => {
			const harness = makeHarness();
			await harness.createReadlist(WORK);
			await harness.seed({ provenance: WEB, status: "unread" });
			if (seed) await harness.seed({ ...seed, readlist: WORK });
			return harness;
		};

		it("fileIntoLiveReadlist", async () => {
			const harness = await prepared();
			await harness.store.fileIntoLiveReadlist({
				userId: USER,
				readlist: WORK,
				url: URL,
				savedAt: LATER,
				provenance: emailFrom(SENDER),
				requestedAt: LATER,
				landsAs: { status: "unread" },
			});
			assert.deepEqual(await harness.sendersOn(WORK), expected);
		});

		it("recordEmailSender", async () => {
			const harness = await prepared();
			if (!seed) await harness.seed({ provenance: WEB, status: "unread", readlist: WORK });
			await harness.store.recordEmailSender({ userId: USER, url: URL, readlist: WORK, senderEmail: SENDER });
			assert.deepEqual(await harness.sendersOn(WORK), expected);
		});
	});

	it("leaves a row it cannot find absent when recording a sender", async () => {
		const harness = makeHarness();
		await harness.store.recordEmailSender({ userId: USER, url: URL, readlist: WORK, senderEmail: SENDER });
		assert.equal(await harness.sendersOn(), undefined);
		assert.equal(await harness.sendersOn(WORK), undefined);
	});

	describe("assignment into a readlist carries the senders", () => {
		const prepared = async () => {
			const harness = makeHarness();
			await harness.createReadlist(WORK);
			await harness.seed({ provenance: emailFrom(OTHER), status: "unread" });
			await harness.store.recordEmailSender({ userId: USER, url: URL, readlist: WORK, senderEmail: SENDER });
			return harness;
		};

		it("onto a new readlist copy", async () => {
			const harness = await prepared();
			await harness.store.assignSavedArticleToReadlist({ userId: USER, readlist: WORK, from: DEFAULT_READLIST_SLUG, url: URL, savedAt: LATER });
			assert.deepEqual(await harness.sendersOn(WORK), [OTHER, SENDER]);
		});

		it("into an existing readlist copy", async () => {
			const harness = await prepared();
			await harness.seed({ provenance: WEB, status: "unread", readlist: WORK });
			await harness.store.assignSavedArticleToReadlist({ userId: USER, readlist: WORK, from: DEFAULT_READLIST_SLUG, url: URL, savedAt: LATER });
			assert.deepEqual(await harness.sendersOn(WORK), [OTHER, SENDER]);
		});
	});
});
