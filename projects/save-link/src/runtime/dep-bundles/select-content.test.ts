import { ALL_COVERAGE_RULES_OFF, SaveAttemptIdSchema } from "@packages/domain/article";
import { S3Client } from "@aws-sdk/client-s3";
import { noopLogger } from "@packages/logger";
import { createDynamoDocumentClient } from "@packages/storage-client";
import { initSelectContentDepBundle } from "./select-content";

describe("initSelectContentDepBundle", () => {
	it("returns a bundle with readTierSource, listAvailableTierSources, selectMostCompleteContent, writeCanonicalContent, and recordCrawlVersion fields", () => {
		const bundle = initSelectContentDepBundle({
			coverageRuleModes: ALL_COVERAGE_RULES_OFF,
			s3Client: new S3Client({ region: "us-east-1" }),
			dynamoClient: createDynamoDocumentClient({ region: "us-east-1" }),
			contentBucketName: "content-bucket",
			articlesTable: "articles-table",
			createChatCompletion: async () => ({
				choices: [{ message: { content: '{"tier":"tier-0"}' } }],
			}),
			publishEvent: async () => {},
			logger: noopLogger,
			deepseekCallFailedLog: noopLogger,
			now: () => new Date("2026-01-01T00:00:00Z"),
		});

		expect(typeof bundle.readTierSource).toBe("function");
		expect(typeof bundle.listAvailableTierSources).toBe("function");
		expect(typeof bundle.selectMostCompleteContent).toBe("function");
		expect(typeof bundle.runMeteredLeg).toBe("function");
		expect(typeof bundle.writeCanonicalContent).toBe("function");
		expect(typeof bundle.recordCrawlVersion).toBe("function");
		expect(bundle.deepseekCallFailedLog).toBe(noopLogger);
		expect(typeof bundle.fetchYouTubeVideoCard).toBe("function");
		expect(typeof bundle.fetchRedditPostCard).toBe("function");
		expect(typeof bundle.putTierSource).toBe("function");
	});

	it("publishes the render command it is given on the event bus", async () => {
		const published: { detailType: string; detail: unknown }[] = [];
		const bundle = initSelectContentDepBundle({
			coverageRuleModes: ALL_COVERAGE_RULES_OFF,
			s3Client: new S3Client({ region: "us-east-1" }),
			dynamoClient: createDynamoDocumentClient({ region: "us-east-1" }),
			contentBucketName: "content-bucket",
			articlesTable: "articles-table",
			createChatCompletion: async () => ({ choices: [] }),
			publishEvent: async (event, detail) => { published.push({ detailType: event.detailType, detail }); },
			logger: noopLogger,
			deepseekCallFailedLog: noopLogger,
			now: () => new Date("2026-01-01T00:00:00Z"),
		});
		const command = { url: "https://pages.example.com/story", saveAttemptId: SaveAttemptIdSchema.parse("attempt"), trigger: "save", unsupportedReason: "judged-unreadable" } as const;

		await bundle.publishRenderCrawlCommand(command);

		expect(published).toEqual([{ detailType: "RenderCrawlCommand", detail: command }]);
	});
});
