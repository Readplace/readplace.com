import { canonicalIdentityOf, toCanonicalArticleUrl } from "@packages/article-resource-unique-id";
import { isArchiveHost, isStoredWrapperUrl, validateSaveableUrl } from "@packages/domain/article";
import type { SaveIdentityResult } from "@packages/provider-contracts/article-freshness";
import type { FindIdentityRow, RepairWrapperIdentity } from "@packages/provider-contracts/article-store";
import type { ResolveWrapperTarget } from "./resolve-wrapper-target";
import { initResolveWrapperOriginal } from "./resolve-wrapper-original";

const MAX_RECONSIDERATIONS = 1;

export type PrepareArticleIdentity = (articleUrl: string) => Promise<SaveIdentityResult>;

export function initPrepareArticleIdentity(deps: {
	findIdentityRow: FindIdentityRow;
	resolveWrapperTarget: ResolveWrapperTarget;
	repairWrapperIdentity: RepairWrapperIdentity;
}): PrepareArticleIdentity {
	const resolveOriginal = initResolveWrapperOriginal({ ...deps, validateUrl: validateSaveableUrl });
	const prepare = async (articleUrl: string, reconsiderations: number): Promise<SaveIdentityResult> => {
		const row = await deps.findIdentityRow(articleUrl);
		if (row.kind !== "article") return { status: "unresolved", cause: "article-missing" };
		const effective = row.originalUrl ?? articleUrl;
		if (validateSaveableUrl(effective).status === "ERROR") return { status: "unresolved", cause: "invalid-identity" };
		if (!isStoredWrapperUrl(effective)) {
			const identity = { status: "resolved", url: articleUrl, originalUrl: toCanonicalArticleUrl(effective) } as const;
			return row.sourceBinding === undefined ? identity : { ...identity, ...row.sourceBinding };
		}
		const recovered = await resolveOriginal({ url: effective, useStoredBinding: false });
		if (recovered.status === "unresolved") return recovered;
		if (recovered.status === "own-original") {
			return canonicalIdentityOf(recovered.originalUrl) === canonicalIdentityOf(effective)
				? { status: "resolved", url: articleUrl, originalUrl: effective }
				: { status: "unresolved", cause: "missing-original-evidence" };
		}
		const repaired = await deps.repairWrapperIdentity({ articleUrl, expectedOriginalUrl: effective, originalUrl: recovered.originalUrl, contentSourceUrl: recovered.contentSourceUrl !== undefined && isArchiveHost(recovered.contentSourceUrl) ? recovered.contentSourceUrl : undefined });
		if (!repaired) {
			return reconsiderations < MAX_RECONSIDERATIONS
				? prepare(articleUrl, reconsiderations + 1)
				: { status: "unresolved", cause: "identity-conflict" };
		}
		const identity = { status: "resolved", url: articleUrl, originalUrl: recovered.originalUrl } as const;
		return recovered.contentSourceUrl === undefined ? identity : { ...identity, contentSourceUrl: recovered.contentSourceUrl, sourceOriginalUrl: recovered.originalUrl };
	};
	return (articleUrl) => prepare(articleUrl, 0);
}
