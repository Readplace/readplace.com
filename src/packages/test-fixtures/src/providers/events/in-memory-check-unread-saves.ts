import type { Logger } from "@packages/logger";
import type { PublishCheckUnreadSaves } from "@packages/provider-contracts/events";

export type CheckUnreadSavesRecord = Parameters<PublishCheckUnreadSaves>[0];

export function initInMemoryCheckUnreadSaves(deps: {
	logger: Logger;
}): {
	publishCheckUnreadSaves: PublishCheckUnreadSaves;
	publishedCheckUnreadSaves: CheckUnreadSavesRecord[];
} {
	const { logger } = deps;
	const publishedCheckUnreadSaves: CheckUnreadSavesRecord[] = [];

	const publishCheckUnreadSaves: PublishCheckUnreadSaves = async (params) => {
		publishedCheckUnreadSaves.push(params);
		logger.info("[CheckUnreadSaves] command published (in-memory no-op)", {
			userId: params.userId,
			runId: params.runId,
			generation: params.generation,
		});
	};

	return { publishCheckUnreadSaves, publishedCheckUnreadSaves };
}
