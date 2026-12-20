import type { SavedBookmark } from "@packages/domain/article";
import { MAX_POLLS } from "@packages/web-shell";
import type { PollUrlBuilder, ReaderState } from "../../shared/article-reader/article-reader.types";
import { NO_CAPTURE_WATCH } from "../../shared/article-reader/capture-watch";

export function bookmarkReaderState(bookmark: SavedBookmark, poll: PollUrlBuilder, pollCount: number): ReaderState {
	const pending = bookmark.status === "pending";
	return {
		content: undefined,
		crawl: undefined,
		summary: undefined,
		readerPollUrl: pending && pollCount < MAX_POLLS ? `${poll.reader(pollCount + 1, NO_CAPTURE_WATCH)}&bookmark=1` : undefined,
		summaryPollUrl: undefined,
		capturePollUrls: undefined,
		crawlVersions: [],
		readerView: pending ? { kind: "loading" } : { kind: "failed", contentUnavailable: false },
	};
}
