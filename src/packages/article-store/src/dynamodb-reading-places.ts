import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { type ReadingPlace, ReadingPlaceSchema } from "@packages/domain/article";
import type { UserId } from "@packages/domain/user";
import type {
	DeleteAllReadingPlaces,
	DeleteReadingPlace,
	FindReadingPlace,
	LoadReadingPlaces,
	SaveReadingPlace,
} from "@packages/provider-contracts/reading-places";
import { defineDynamoTable, type DynamoDBDocumentClient, forEachQueryPage } from "@packages/storage-client";
import { z } from "zod";
import { READING_PLACE_KEY_PREFIX, readingPlaceKey } from "./user-readlist-partition";

const ReadingPlaceRow = ReadingPlaceSchema.extend({ userId: z.string(), url: z.string() });
type ReadingPlaceRow = z.infer<typeof ReadingPlaceRow>;

function keyOf(url: string): string {
	return readingPlaceKey(ArticleResourceUniqueId.parse(url).value);
}

function placeOf({ words, block, within }: ReadingPlaceRow): ReadingPlace {
	return { words, block, within };
}

export function initDynamoDbReadingPlaces(deps: { client: DynamoDBDocumentClient; userArticlesTableName: string }): {
	saveReadingPlace: SaveReadingPlace;
	findReadingPlace: FindReadingPlace;
	deleteReadingPlace: DeleteReadingPlace;
	deleteAllReadingPlaces: DeleteAllReadingPlaces;
	loadReadingPlaces: LoadReadingPlaces;
} {
	const places = defineDynamoTable({
		client: deps.client,
		tableName: deps.userArticlesTableName,
		schema: ReadingPlaceRow,
	});

	const forEachPlacePage = (userId: UserId, onPage: (rows: ReadingPlaceRow[]) => Promise<void>) =>
		forEachQueryPage(
			places,
			{
				KeyConditionExpression: "userId = :userId AND begins_with(#url, :prefix)",
				ExpressionAttributeNames: { "#url": "url" },
				ExpressionAttributeValues: { ":userId": userId, ":prefix": READING_PLACE_KEY_PREFIX },
				ConsistentRead: true,
			},
			onPage,
		);

	const saveReadingPlace: SaveReadingPlace = async ({ userId, url, place }) => {
		await places.put({ Item: { userId, url: keyOf(url), ...place } });
	};

	const findReadingPlace: FindReadingPlace = async ({ userId, url }) => {
		const row = await places.get({ userId, url: keyOf(url) }, { consistentRead: true });
		return row && placeOf(row);
	};

	const deleteReadingPlace: DeleteReadingPlace = async ({ userId, url }) => {
		await places.delete({ Key: { userId, url: keyOf(url) } });
	};

	const deleteAllReadingPlaces: DeleteAllReadingPlaces = async (userId) => {
		await forEachPlacePage(userId, async (rows) => {
			for (const row of rows) await places.delete({ Key: { userId: row.userId, url: row.url } });
		});
	};

	const loadReadingPlaces: LoadReadingPlaces = async (userId) => {
		const found = new Map<string, ReadingPlace>();
		await forEachPlacePage(userId, async (rows) => {
			for (const row of rows) found.set(row.url, placeOf(row));
		});
		return (url) => found.get(keyOf(url));
	};

	return { saveReadingPlace, findReadingPlace, deleteReadingPlace, deleteAllReadingPlaces, loadReadingPlaces };
}
