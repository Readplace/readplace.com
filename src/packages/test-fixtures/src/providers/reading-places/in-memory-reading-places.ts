import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import type { ReadingPlace } from "@packages/domain/article";
import type { UserId } from "@packages/domain/user";
import type {
	DeleteAllReadingPlaces,
	DeleteReadingPlace,
	FindReadingPlace,
	LoadReadingPlaces,
	SaveReadingPlace,
} from "@packages/provider-contracts/reading-places";

export interface InMemoryReadingPlaces {
	saveReadingPlace: SaveReadingPlace;
	findReadingPlace: FindReadingPlace;
	deleteReadingPlace: DeleteReadingPlace;
	deleteAllReadingPlaces: DeleteAllReadingPlaces;
	loadReadingPlaces: LoadReadingPlaces;
}

export function initInMemoryReadingPlaces(): InMemoryReadingPlaces {
	const rows = new Map<string, { userId: UserId; place: ReadingPlace }>();

	const keyOf = (params: { userId: UserId; url: string }) =>
		`${params.userId}\u0000${ArticleResourceUniqueId.parse(params.url).value}`;

	const saveReadingPlace: SaveReadingPlace = async ({ userId, url, place }) => {
		rows.set(keyOf({ userId, url }), { userId, place: { ...place } });
	};

	const findReadingPlace: FindReadingPlace = async (params) => rows.get(keyOf(params))?.place;

	const deleteReadingPlace: DeleteReadingPlace = async (params) => {
		rows.delete(keyOf(params));
	};

	const deleteAllReadingPlaces: DeleteAllReadingPlaces = async (userId) => {
		for (const [key, row] of [...rows.entries()]) {
			if (row.userId === userId) rows.delete(key);
		}
	};

	const loadReadingPlaces: LoadReadingPlaces = async (userId) => {
		const loaded = new Map(rows);
		return (url) => loaded.get(keyOf({ userId, url }))?.place;
	};

	return { saveReadingPlace, findReadingPlace, deleteReadingPlace, deleteAllReadingPlaces, loadReadingPlaces };
}
