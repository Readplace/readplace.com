import type { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import type { DynamoDBDocumentClient } from "@packages/storage-client";
import { initReadServedBody } from "./read-served-body";

const URL = "https://example.com/post";

function setup(row: Record<string, unknown> | undefined) {
	const fetched: GetObjectCommand["input"][] = [];
	const dynamoClient = { send: async () => ({ Item: row }) } as unknown as Pick<DynamoDBDocumentClient, "send">;
	const s3Client = { send: async (command: GetObjectCommand) => {
		fetched.push(command.input);
		return { Body: { transformToString: async () => "<p>Served article</p>" } };
	} } as unknown as Pick<S3Client, "send">;
	return { readServedBody: initReadServedBody({ dynamoClient, s3Client, tableName: "articles", bucketName: "content" }), fetched };
}

describe("readServedBody", () => {
	it("reads a committed candidate's body from the location the row records", async () => {
		const { readServedBody, fetched } = setup({ originalUrl: URL, canonicalCandidateId: "committed", canonicalOriginalUrl: URL, contentLocation: "s3://content/articles/post/committed.html" });

		expect(await readServedBody(URL)).toBe("<p>Served article</p>");
		expect(fetched).toEqual([{ Bucket: "content", Key: "articles/post/committed.html" }]);
	});

	it("reads a legacy canonical from the article's own content key when the row records no location", async () => {
		const { readServedBody, fetched } = setup({ originalUrl: URL });

		expect(await readServedBody(URL)).toBe("<p>Served article</p>");
		expect(fetched).toEqual([{ Bucket: "content", Key: ArticleResourceUniqueId.parse(URL).toS3ContentKey() }]);
	});

	it.each([
		["a purged row", { originalUrl: URL, contentLocation: "s3://content/purged.html", purgedAt: "2026-10-05T00:00:00.000Z" }],
		["a revoked canonical candidate", { originalUrl: URL, canonicalCandidateId: "revoked", canonicalOriginalUrl: URL, contentLocation: "s3://content/revoked.html", revokedCandidateIds: new Set(["revoked"]) }],
		["unverified wrapper content", { originalUrl: URL, contentLocation: "s3://content/archive.html", contentSourceTier: "tier-2" }],
		["a missing row", undefined],
	])("withholds %s without reading storage", async (_name, row) => {
		const { readServedBody, fetched } = setup(row);

		expect(await readServedBody(URL)).toBeUndefined();
		expect(fetched).toEqual([]);
	});
});
