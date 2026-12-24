import { DEFAULT_READLIST_SLUG, type ReadlistSlug } from "./readlist-name.schema";

export const DEFAULT_READLIST_LABEL = "All";

export interface ReadlistRef {
	starterCampaignId?: string;
	slug: ReadlistSlug;
	label: string;
	smart?: true;
}

export type ReaderReadlist = ReadlistRef & { closing: boolean };

export const DEFAULT_READLIST: ReaderReadlist = {
	slug: DEFAULT_READLIST_SLUG,
	label: DEFAULT_READLIST_LABEL,
	closing: false,
};

export function readerReadlists(
	definitions: readonly (ReadlistRef & { filing?: { mode: "manual" | "smart" }; deletingAt?: Date })[],
): readonly ReaderReadlist[] {
	return [
		DEFAULT_READLIST,
		...definitions.map(({ slug, label, starterCampaignId, filing, deletingAt }) => ({
			slug,
			label,
			closing: deletingAt !== undefined,
			...(starterCampaignId === undefined ? {} : { starterCampaignId }),
			...(filing?.mode === "smart" ? { smart: true as const } : {}),
		})),
	];
}

export function readlistsHoldingArticle(input: {
	saves: readonly { readlist?: ReadlistSlug }[];
	readlists: readonly ReadlistRef[];
}): readonly ReadlistRef[] {
	const held = new Set(
		input.saves.map((save) => save.readlist ?? DEFAULT_READLIST_SLUG),
	);
	return input.readlists.filter((readlist) => held.has(readlist.slug));
}
