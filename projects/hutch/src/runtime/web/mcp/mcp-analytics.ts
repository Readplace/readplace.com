import {
	type AnalyticsEvent,
	buildMcpSaveIntentEvent,
	buildMcpSessionInitializedEvent,
	buildMcpToolCalledEvent,
	buildMcpToolsListedEvent,
	MCP_TOOL_OUTCOMES,
	type RecordUngatedEvent,
	SAVE_OUTCOMES,
} from "@packages/web-analytics";
import type { McpToolCallRecord, RecordMcpHandshake, RecordMcpToolCall } from "./mcp-ports.types";
import { MCP_RESOURCE_PATH } from "./protocol";
import { SAVE_LINK_TOOL } from "./tool-definitions";

function linkSavesOf(record: McpToolCallRecord): NonNullable<McpToolCallRecord["linkSaves"]> {
	if (record.tool === SAVE_LINK_TOOL.name && record.submittedUrl !== undefined) {
		return [{ url: record.submittedUrl, saved: record.outcome === MCP_TOOL_OUTCOMES.ok }];
	}
	return record.linkSaves ?? [];
}

export function initRecordMcpToolCall(deps: {
	recordUngatedAnalyticsEvent: RecordUngatedEvent<AnalyticsEvent>;
	now: () => Date;
}): RecordMcpToolCall {
	return (record) => {
		deps.recordUngatedAnalyticsEvent(
			buildMcpToolCalledEvent(
				{ now: deps.now },
				{
					tool: record.tool,
					outcome: record.outcome,
					oauthClientId: record.oauthClientId,
					userId: record.userId,
					...(record.sortOrder === undefined
						? {}
						: { sortOrder: record.sortOrder }),
					...(record.submittedUrl === undefined
						? {}
						: { submittedUrl: record.submittedUrl }),
				},
			),
		);

		for (const { url, saved } of linkSavesOf(record)) {
			deps.recordUngatedAnalyticsEvent(
				buildMcpSaveIntentEvent(
					{ now: deps.now },
					{
						url,
						path: MCP_RESOURCE_PATH,
						userId: record.userId,
						outcome: saved ? SAVE_OUTCOMES.saved : SAVE_OUTCOMES.error,
					},
				),
			);
		}
	};
}

export function initRecordMcpHandshake(deps: {
	recordUngatedAnalyticsEvent: RecordUngatedEvent<AnalyticsEvent>;
	now: () => Date;
}): RecordMcpHandshake {
	return (record) => {
		if (record.method === "initialize") {
			deps.recordUngatedAnalyticsEvent(
				buildMcpSessionInitializedEvent(
					{ now: deps.now },
					{
						oauthClientId: record.oauthClientId,
						userId: record.userId,
						clientProtocolVersion: record.clientProtocolVersion,
						clientName: record.clientName,
						clientVersion: record.clientVersion,
					},
				),
			);
			return;
		}
		deps.recordUngatedAnalyticsEvent(
			buildMcpToolsListedEvent(
				{ now: deps.now },
				{ oauthClientId: record.oauthClientId, userId: record.userId, toolCount: record.toolCount, uaClient: record.uaClient },
			),
		);
	};
}
