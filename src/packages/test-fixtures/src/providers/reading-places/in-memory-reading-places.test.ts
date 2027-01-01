import assert from "node:assert/strict";
import { UserIdSchema } from "@packages/domain/user";
import { initInMemoryReadingPlaces } from "./in-memory-reading-places";

const READER = UserIdSchema.parse("reader");
const OTHER = UserIdSchema.parse("other");
const URL = "https://example.com/post";
const PLACE = { words: "The paragraph the reader stopped at", block: 4, within: 30 };

describe("initInMemoryReadingPlaces", () => {
	it("keeps one place per reader and article until it is deleted", async () => {
		const store = initInMemoryReadingPlaces();
		await store.saveReadingPlace({ userId: READER, url: URL, place: { ...PLACE, block: 1 } });
		await store.saveReadingPlace({ userId: READER, url: `${URL}?utm_source=x`, place: PLACE });

		assert.deepEqual((await store.loadReadingPlaces(READER))(URL), PLACE);
		assert.equal((await store.loadReadingPlaces(OTHER))(URL), undefined);

		await store.deleteReadingPlace({ userId: READER, url: URL });

		assert.equal((await store.loadReadingPlaces(READER))(URL), undefined);
	});

	it("deletes all of one reader's places and none of another's", async () => {
		const store = initInMemoryReadingPlaces();
		await store.saveReadingPlace({ userId: READER, url: URL, place: PLACE });
		await store.saveReadingPlace({ userId: OTHER, url: URL, place: PLACE });

		await store.deleteAllReadingPlaces(READER);

		assert.equal((await store.loadReadingPlaces(READER))(URL), undefined);
		assert.deepEqual((await store.loadReadingPlaces(OTHER))(URL), PLACE);
	});
});
