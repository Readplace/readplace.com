import { createHash } from "node:crypto";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";

const MAX_IDENTITY_KEY_BYTES = 2048;

export function identityRowKey(url: string): { key: string; hashed: boolean } {
	const normalized = ArticleResourceUniqueId.parse(url).value;
	return Buffer.byteLength(normalized, "utf8") <= MAX_IDENTITY_KEY_BYTES
		? { key: normalized, hashed: false }
		: { key: `#alias-sha256-v1:${createHash("sha256").update(normalized).digest("hex")}`, hashed: true };
}
