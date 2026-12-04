import { mayReadItem } from "@packages/domain/article";
import { UserIdSchema, type UserId } from "@packages/domain/user";
import type {
	FindHeldLinkIdentities,
	HeldLinkIdentity,
} from "@packages/provider-contracts/article-store";
import { type DynamoDBDocumentClient, batchGetFromTable, dynamoField } from "@packages/storage-client";
import { z } from "zod";
import { identityRowKey } from "./canonical-alias";

const IdentityItem = z.object({
	url: z.string(),
	rowKind: dynamoField(z.literal("alias")),
	originalUrl: dynamoField(z.string()),
	aliasTargetUrl: dynamoField(z.string()),
	aliasOriginalUrl: dynamoField(z.string()),
	ownerUserId: dynamoField(UserIdSchema),
});

type IdentityRow = z.infer<typeof IdentityItem>;

const IDENTITY_ATTRIBUTES = ["url", "rowKind", "originalUrl", "aliasTargetUrl", "aliasOriginalUrl", "ownerUserId"] as const;

const MAX_ALIAS_HOPS = 8;

type Chain = { storedKey: string; targetUrl: string; visited: Set<string> };

function identityOfStoredRow(row: IdentityRow | undefined): HeldLinkIdentity | { kind: "follow"; targetUrl: string } {
	if (row === undefined) return { kind: "unresolved", gap: "missing" };
	if (row.rowKind !== "alias") {
		return row.originalUrl === undefined
			? { kind: "unresolved", gap: "no-original-url" }
			: { kind: "recorded", originalUrl: row.originalUrl };
	}
	if (row.aliasOriginalUrl !== undefined) return { kind: "recorded", originalUrl: row.aliasOriginalUrl };
	if (row.aliasTargetUrl === undefined) return { kind: "unresolved", gap: "missing-target" };
	return { kind: "follow", targetUrl: row.aliasTargetUrl };
}

function identityOfTarget(params: {
	row: IdentityRow;
	targetKey: string;
	userId: UserId;
}): HeldLinkIdentity {
	const { row, targetKey, userId } = params;
	if (row.originalUrl === undefined || identityRowKey(row.originalUrl) !== targetKey) {
		return { kind: "unresolved", gap: "unverified-target" };
	}
	if (!mayReadItem({ url: row.originalUrl, viewer: { kind: "reader", userId }, ownerUserId: row.ownerUserId })) {
		return { kind: "unresolved", gap: "not-owned" };
	}
	return { kind: "canonical-alias", canonicalUrl: row.originalUrl };
}

export function initDynamoDbHeldLinkIdentities(deps: {
	client: DynamoDBDocumentClient;
	articlesTableName: string;
}): { findHeldLinkIdentities: FindHeldLinkIdentities } {
	const readRows = async (keys: readonly string[]): Promise<Map<string, IdentityRow>> => {
		const rows = await batchGetFromTable({
			client: deps.client,
			tableName: deps.articlesTableName,
			schema: IdentityItem,
			keys: [...new Set(keys)].map((url) => ({ url })),
			projection: IDENTITY_ATTRIBUTES,
		});
		return new Map(rows.map((row) => [row.url, row]));
	};

	const findHeldLinkIdentities: FindHeldLinkIdentities = async ({ userId, storedKeys }) => {
		const identities = new Map<string, HeldLinkIdentity>();
		const stored = await readRows(storedKeys);
		let chains: Chain[] = [];
		for (const storedKey of new Set(storedKeys)) {
			const identity = identityOfStoredRow(stored.get(storedKey));
			if (identity.kind === "follow") {
				chains.push({ storedKey, targetUrl: identity.targetUrl, visited: new Set([storedKey]) });
				continue;
			}
			identities.set(storedKey, identity);
		}

		for (let hop = 1; chains.length > 0; hop++) {
			if (hop > MAX_ALIAS_HOPS) {
				for (const chain of chains) identities.set(chain.storedKey, { kind: "unresolved", gap: "too-deep" });
				break;
			}
			const steps = chains.map((chain) => ({ chain, targetKey: identityRowKey(chain.targetUrl) }));
			const following = steps.filter((step) => {
				if (!step.chain.visited.has(step.targetKey)) return true;
				identities.set(step.chain.storedKey, { kind: "unresolved", gap: "cycle" });
				return false;
			});
			const targets = await readRows(following.map((step) => step.targetKey));
			const next: Chain[] = [];
			for (const { chain, targetKey } of following) {
				const row = targets.get(targetKey);
				if (row === undefined) {
					identities.set(chain.storedKey, { kind: "unresolved", gap: "missing-target" });
					continue;
				}
				if (row.rowKind !== "alias") {
					identities.set(chain.storedKey, identityOfTarget({ row, targetKey, userId }));
					continue;
				}
				if (row.aliasTargetUrl === undefined) {
					identities.set(chain.storedKey, { kind: "unresolved", gap: "missing-target" });
					continue;
				}
				chain.visited.add(targetKey);
				next.push({ ...chain, targetUrl: row.aliasTargetUrl });
			}
			chains = next;
		}
		return identities;
	};

	return { findHeldLinkIdentities };
}
