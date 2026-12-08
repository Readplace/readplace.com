import type { FindIdentityRow } from "@packages/provider-contracts/article-store";
import { initReplaySaveIdentity } from "@packages/save-article";

export type FindSavedTrackerDestination = (url: string) => Promise<string | undefined>;

export function initFindSavedTrackerDestination(deps: { findIdentityRow: FindIdentityRow }): FindSavedTrackerDestination {
	const replaySaveIdentity = initReplaySaveIdentity(deps);

	return async (url) => {
		const replayed = await replaySaveIdentity(url);
		if (replayed.status !== "resolved" || replayed.originalUrl === url) return undefined;
		return replayed.originalUrl;
	};
}
