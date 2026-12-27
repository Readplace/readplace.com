import { UnreadCheckRunIdSchema } from "@packages/domain/readlist";
import { UserIdSchema } from "@packages/domain/user";
import { noopLogger } from "@packages/logger";
import { initInMemoryCheckUnreadSaves } from "./in-memory-check-unread-saves";

describe("initInMemoryCheckUnreadSaves", () => {
	it("records each published command", async () => {
		const { publishCheckUnreadSaves, publishedCheckUnreadSaves } = initInMemoryCheckUnreadSaves({ logger: noopLogger });
		const command = {
			userId: UserIdSchema.parse("user-1"),
			runId: UnreadCheckRunIdSchema.parse("11111111-1111-4111-8111-111111111111"),
			generation: 0,
		};

		await publishCheckUnreadSaves(command);

		expect(publishedCheckUnreadSaves).toEqual([command]);
	});
});
