import type { BuildBookEpub } from "./shared/epub/book-epub";
import { initBuildQueueDigestBook } from "./queue-digest-book";
import { articleDestinationUrl } from "@packages/domain/article";
import { articleBody } from "@packages/test-fixtures";

describe("initBuildQueueDigestBook", () => {
	it("names the book after the email and its send date, identifies it by the send, and attaches it as an EPUB file", async () => {
		const builds: Parameters<BuildBookEpub>[0][] = [];
		const chapters = [
			{
				articleUrl: "https://example.com/a",
				title: "A",
				siteName: "example.com",
				sourceUrl: articleDestinationUrl({ url: "https://example.com/a", displayUrl: undefined }),
				excerpt: "",
				summary: undefined,
				contentHtml: articleBody("<p>A</p>"),
			},
		];
		const buildQueueDigestBook = initBuildQueueDigestBook({
			buildBookEpub: async (params) => {
				builds.push(params);
				return { bytes: new Uint8Array([7, 7, 7]), embeddedBytes: 0, skippedOverBudget: [] };
			},
			maxImageBytes: 1_000,
		});
		const sentAt = new Date("2026-10-12T23:30:00.000Z");

		const attachment = await buildQueueDigestBook({
			subject: "Waiting in your readlist",
			sendId: "msg-1",
			sentAt,
			chapters,
			locale: "en-US",
		});

		expect(attachment).toEqual({
			filename: "readplace-readlist-2026-10-12.epub",
			contentType: "application/epub+zip",
			content: new Uint8Array([7, 7, 7]),
		});
		expect(builds).toEqual([
			{
				title: "Waiting in your readlist — Oct 12, 2026",
				identifier: "urn:readplace:queue-digest:msg-1",
				modifiedAt: sentAt,
				chapters,
				maxImageBytes: 1_000,
			},
		]);
	});

	it("dates the book's title in the recipient's locale", async () => {
		const titles: string[] = [];
		const buildQueueDigestBook = initBuildQueueDigestBook({
			buildBookEpub: async (params) => {
				titles.push(params.title);
				return { bytes: new Uint8Array([7]), embeddedBytes: 0, skippedOverBudget: [] };
			},
			maxImageBytes: 1_000,
		});

		await buildQueueDigestBook({
			subject: "Waiting in your readlist",
			sendId: "msg-1",
			sentAt: new Date("2026-10-12T23:30:00.000Z"),
			chapters: [],
			locale: "en-AU",
		});

		expect(titles).toEqual(["Waiting in your readlist — 12 Oct 2026"]);
	});
});
