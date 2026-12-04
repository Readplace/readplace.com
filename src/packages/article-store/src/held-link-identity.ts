import type { FindHeldLinkIdentities, HeldLinkIdentity } from "@packages/provider-contracts/article-store";
import { type DynamoDBDocumentClient, batchGetFromTable, dynamoField } from "@packages/storage-client";
import { z } from "zod";
import { identityRowKey } from "./identity-row-key";

const MAX_ALIAS_HOPS = 4;

const IdentityItem = z.object({
	url: z.string(),
	rowKind: dynamoField(z.literal("alias")),
	originalUrl: dynamoField(z.string()),
	aliasTargetUrl: dynamoField(z.string()),
	aliasOriginalUrl: dynamoField(z.string()),
});

type IdentityRow = z.infer<typeof IdentityItem>;

type Chain = { heldKey: string; key: string; visited: ReadonlySet<string> };

type Step = { kind: "settled"; identity: HeldLinkIdentity } | { kind: "follow"; nextKey: string };

function settled(identity: HeldLinkIdentity): Step {
	return { kind: "settled", identity };
}

function stepFrom(params: { chain: Chain; row: IdentityRow | undefined; isHeldRow: boolean }): Step {
	const { chain, row, isHeldRow } = params;
	if (row === undefined) return settled({ kind: "unresolved", reason: isHeldRow ? "missing-row" : "missing-target" });
	if (row.rowKind !== "alias") {
		if (row.originalUrl === undefined) return settled({ kind: "unresolved", reason: "missing-original" });
		if (isHeldRow) return settled({ kind: "recorded", originalUrl: row.originalUrl });
		if (identityRowKey(row.originalUrl).key !== chain.key) return settled({ kind: "unresolved", reason: "unverified-target" });
		return settled({ kind: "canonical-alias", originalUrl: row.originalUrl });
	}
	if (isHeldRow && row.aliasOriginalUrl !== undefined) return settled({ kind: "recorded", originalUrl: row.aliasOriginalUrl });
	if (row.aliasTargetUrl === undefined) return settled({ kind: "unresolved", reason: "missing-target" });
	const nextKey = identityRowKey(row.aliasTargetUrl).key;
	if (chain.visited.has(nextKey)) return settled({ kind: "unresolved", reason: "alias-cycle" });
	return { kind: "follow", nextKey };
}

export function initFindHeldLinkIdentities(deps: {
	client: DynamoDBDocumentClient;
	articlesTableName: string;
}): FindHeldLinkIdentities {
	const readRows = async (keys: readonly string[]): Promise<Map<string, IdentityRow>> => {
		const rows = await batchGetFromTable({
			client: deps.client,
			tableName: deps.articlesTableName,
			schema: IdentityItem,
			keys: [...new Set(keys)].map((url) => ({ url })),
			projection: ["url", "rowKind", "originalUrl", "aliasTargetUrl", "aliasOriginalUrl"],
		});
		return new Map(rows.map((row) => [row.url, row]));
	};

	return async ({ storedKeys }) => {
		const identities = new Map<string, HeldLinkIdentity>();
		let chains: Chain[] = [...new Set(storedKeys)].map((heldKey) => ({ heldKey, key: heldKey, visited: new Set([heldKey]) }));
		for (let hop = 0; chains.length > 0; hop++) {
			if (hop > MAX_ALIAS_HOPS) {
				for (const chain of chains) identities.set(chain.heldKey, { kind: "unresolved", reason: "alias-chain-too-long" });
				break;
			}
			const rows = await readRows(chains.map((chain) => chain.key));
			const following: Chain[] = [];
			for (const chain of chains) {
				const step = stepFrom({ chain, row: rows.get(chain.key), isHeldRow: hop === 0 });
				if (step.kind === "settled") identities.set(chain.heldKey, step.identity);
				else following.push({ heldKey: chain.heldKey, key: step.nextKey, visited: new Set([...chain.visited, step.nextKey]) });
			}
			chains = following;
		}
		return identities;
	};
}
