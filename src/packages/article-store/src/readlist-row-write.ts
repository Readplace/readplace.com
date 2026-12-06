import type { FileIntoLiveReadlist } from "@packages/provider-contracts/article-store";

export function readlistRowWrite(
	params: Pick<Parameters<FileIntoLiveReadlist>[0], "savedAt" | "provenance" | "suggestionAttribution" | "landsAs">,
) {
	const attribution =
		params.suggestionAttribution === undefined
			? { set: "", values: {} }
			: {
				set: ", suggestionAttribution = if_not_exists(suggestionAttribution, :attribution)",
				values: { ":attribution": params.suggestionAttribution },
			};
	const shared = { ":savedAt": params.savedAt.toISOString(), ":provenance": params.provenance, ...attribution.values };
	if (params.landsAs.status === "read") {
		return {
			UpdateExpression: `SET savedAt = :savedAt, provenance = :provenance, #status = :read, readAt = :readAt${attribution.set}`,
			ConditionExpression: "attribute_not_exists(savedAt)",
			ExpressionAttributeValues: { ...shared, ":read": "read", ":readAt": params.landsAs.readAt.toISOString() },
		};
	}
	return {
		UpdateExpression: `SET savedAt = :savedAt, provenance = :provenance, #status = if_not_exists(#status, :unread)${attribution.set}`,
		ConditionExpression: "attribute_not_exists(savedAt) OR savedAt < :savedAt",
		ExpressionAttributeValues: { ...shared, ":unread": "unread" },
	};
}
