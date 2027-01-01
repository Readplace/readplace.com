import assert from "node:assert/strict";
import type { ReadingPlace } from "@packages/domain/article";
import { UserIdSchema } from "@packages/domain/user";
import type { DynamoDBDocumentClient } from "@packages/storage-client";
import { initInMemoryReadingPlaces } from "@packages/test-fixtures/providers/reading-places";
import { initDynamoDbReadingPlaces } from "./dynamodb-reading-places";

const READER = UserIdSchema.parse("reader");
const OTHER = UserIdSchema.parse("other-reader");
const URL = "https://example.com/post";
const PLACE: ReadingPlace = { words: "The paragraph the reader stopped at", block: 4, within: 30 };
const PAGE_ROWS = 2;

type Item = Record<string, unknown>;

function dynamoDbStore() {
	const items = new Map<string, Item>();
	const idOf = (key: Item) => `${key.userId} ${key.url}`;
	const query = (input: Item) => {
		assert.equal(input.ConsistentRead, true, "a place is read with strong consistency");
		const values = Object(input.ExpressionAttributeValues);
		const matching = [...items.values()]
			.filter((item) => item.userId === values[":userId"] && String(item.url).startsWith(values[":prefix"]))
			.sort((a, b) => String(a.url).localeCompare(String(b.url)));
		const start = input.ExclusiveStartKey;
		const startAt = start === undefined ? 0 : matching.findIndex((item) => String(item.url) > String(Object(start).url));
		const rest = startAt === -1 ? [] : matching.slice(startAt);
		const page = rest.slice(0, PAGE_ROWS);
		const last = page.at(-1);
		return { Items: page, Count: page.length, ...(last && rest.length > PAGE_ROWS ? { LastEvaluatedKey: { userId: last.userId, url: last.url } } : {}) };
	};
	const send = async (command: { constructor: { name: string }; input: Item }) => {
		const { input } = command;
		if (command.constructor.name === "QueryCommand") return query(input);
		if (command.constructor.name === "GetCommand") {
			assert.equal(input.ConsistentRead, true, "a place is read with strong consistency");
			return { Item: items.get(idOf(Object(input.Key))) };
		}
		if (command.constructor.name === "PutCommand") {
			const item = Object(input.Item);
			const pageFields = ["heading", "part", "parts"];
			assert.deepEqual(
				Object.keys(item).filter((name) => !pageFields.includes(name)).sort(),
				["block", "url", "userId", "within", "words"],
				"a place carries no index or expiry key",
			);
			assert(Object.values(item).every((value) => value !== undefined), "DynamoDB refuses an undefined value");
			items.set(idOf(item), item);
			return {};
		}
		assert.equal(command.constructor.name, "DeleteCommand");
		items.delete(idOf(Object(input.Key)));
		return {};
	};
	const client: Partial<DynamoDBDocumentClient> = { send };
	return initDynamoDbReadingPlaces({ client: client as DynamoDBDocumentClient, userArticlesTableName: "user-articles" });
}

describe.each([
	{ name: "in-memory", initStore: initInMemoryReadingPlaces },
	{ name: "DynamoDB", initStore: dynamoDbStore },
])("reading places in the $name store", ({ initStore }) => {
	it("keeps the last place written", async () => {
		const store = initStore();
		await store.saveReadingPlace({ userId: READER, url: URL, place: { ...PLACE, block: 1 } });
		await store.saveReadingPlace({ userId: READER, url: URL, place: PLACE });

		assert.deepEqual((await store.loadReadingPlaces(READER))(URL), PLACE);
	});

	it("finds it by an address with a tracking parameter", async () => {
		const store = initStore();
		await store.saveReadingPlace({ userId: READER, url: URL, place: PLACE });

		assert.deepEqual((await store.loadReadingPlaces(READER))(`${URL}?utm_source=newsletter`), PLACE);
	});

	it("finds one article's place, and nothing for another reader", async () => {
		const store = initStore();
		await store.saveReadingPlace({ userId: READER, url: URL, place: PLACE });

		assert.deepEqual(await store.findReadingPlace({ userId: READER, url: `${URL}?utm_source=newsletter` }), PLACE);
		assert.equal(await store.findReadingPlace({ userId: READER, url: `${URL}/2` }), undefined);
		assert.equal(await store.findReadingPlace({ userId: OTHER, url: URL }), undefined);
	});

	it("keeps the page fields, and reads a place without them", async () => {
		const store = initStore();
		const paged: ReadingPlace = { ...PLACE, heading: "section-chapter-2", part: 2, parts: 3 };
		await store.saveReadingPlace({ userId: READER, url: URL, place: paged });
		await store.saveReadingPlace({ userId: READER, url: `${URL}/2`, place: PLACE });

		assert.deepEqual(await store.findReadingPlace({ userId: READER, url: URL }), paged);
		assert.deepEqual(await store.findReadingPlace({ userId: READER, url: `${URL}/2` }), PLACE);
		assert.deepEqual((await store.loadReadingPlaces(READER))(URL), paged);
	});

	it("deletes one article's place", async () => {
		const store = initStore();
		await store.saveReadingPlace({ userId: READER, url: URL, place: PLACE });
		await store.saveReadingPlace({ userId: READER, url: `${URL}/2`, place: PLACE });

		await store.deleteReadingPlace({ userId: READER, url: `${URL}?utm_source=newsletter` });

		const placeOf = await store.loadReadingPlaces(READER);
		assert.equal(placeOf(URL), undefined);
		assert.deepEqual(placeOf(`${URL}/2`), PLACE);
	});

	it("deletes all of one reader's places, none of another's", async () => {
		const store = initStore();
		const urls = [1, 2, 3, 4, 5].map((page) => `${URL}/${page}`);
		for (const url of urls) {
			await store.saveReadingPlace({ userId: READER, url, place: PLACE });
			await store.saveReadingPlace({ userId: OTHER, url, place: PLACE });
		}
		const before = await store.loadReadingPlaces(READER);
		assert.deepEqual(urls.map(before), urls.map(() => PLACE));

		await store.deleteAllReadingPlaces(READER);

		assert.deepEqual(urls.map(await store.loadReadingPlaces(READER)), urls.map(() => undefined));
		assert.deepEqual(urls.map(await store.loadReadingPlaces(OTHER)), urls.map(() => PLACE));
	});
});
