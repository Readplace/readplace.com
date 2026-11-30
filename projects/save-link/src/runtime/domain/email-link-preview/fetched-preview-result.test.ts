import assert from "node:assert/strict";
import type { PreviewAttemptResult } from "@packages/domain/inbox";
import { fetchedPreviewResult } from "./fetched-preview-result";

type FetchedPreviewPage = Parameters<typeof fetchedPreviewResult>[0]["fetched"];

const TRACKER = "https://link.mail.beehiiv.com/ss/c/abc123/def";
const STORY = "https://publisher.example/story";
const METADATA = { title: "A story", excerpt: "What happened", siteName: "Publisher", imageUrl: "https://publisher.example/cover.png" };

describe("fetchedPreviewResult", () => {
	const cases: Array<{ name: string; linkUrl: string; fetchUrl: string; fetched: FetchedPreviewPage; expected: PreviewAttemptResult }> = [
		{
			name: "takes the crawl's final URL as the destination",
			linkUrl: TRACKER,
			fetchUrl: TRACKER,
			fetched: { article: { metadata: METADATA }, finalUrl: STORY, httpStatus: 200 },
			expected: { kind: "resolved", destination: STORY, metadata: METADATA },
		},
		{
			name: "falls back to the resolved fetch URL when the crawl did not redirect",
			linkUrl: TRACKER,
			fetchUrl: STORY,
			fetched: { article: { metadata: METADATA } },
			expected: { kind: "resolved", destination: STORY, metadata: METADATA },
		},
		{
			name: "records no destination for a direct publisher link",
			linkUrl: STORY,
			fetchUrl: STORY,
			fetched: { article: { metadata: { ...METADATA, imageUrl: undefined } }, httpStatus: 204 },
			expected: { kind: "resolved", destination: undefined, metadata: { ...METADATA, imageUrl: undefined } },
		},
		{
			name: "keeps the destination but no metadata when the title is empty",
			linkUrl: TRACKER,
			fetchUrl: STORY,
			fetched: { article: { metadata: { ...METADATA, title: "  " } } },
			expected: { kind: "resolved", destination: STORY, metadata: undefined },
		},
		{
			name: "treats an error page the parser read as a failed crawl",
			linkUrl: STORY,
			fetchUrl: STORY,
			fetched: { article: { metadata: METADATA }, httpStatus: 500 },
			expected: { kind: "unavailable", outcome: "crawl-failed" },
		},
		{
			name: "treats an informational status as a failed crawl",
			linkUrl: STORY,
			fetchUrl: STORY,
			fetched: { article: { metadata: METADATA }, httpStatus: 199 },
			expected: { kind: "unavailable", outcome: "crawl-failed" },
		},
	];

	for (const { name, linkUrl, fetchUrl, fetched, expected } of cases) {
		it(name, () => {
			assert.deepEqual(fetchedPreviewResult({ linkUrl, fetchUrl, fetched }), expected);
		});
	}
});
