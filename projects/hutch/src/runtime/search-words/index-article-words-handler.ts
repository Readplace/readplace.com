import type { ReadSearchWordsState, WriteSearchWords } from "@packages/article-store";
import { articleWords, viewerFor } from "@packages/domain/article";
import { collectTextChunks, normaliseText } from "@packages/domain/article/highlight";
import { CanonicalContentChangedEvent } from "@packages/infra-components";
import { initSqsRecordHandler } from "@packages/infra-components/runtime";
import type { Logger } from "@packages/logger";
import type { ReadArticleContent } from "@packages/provider-contracts/article-store";
import type { Handler, SQSBatchResponse, SQSEvent } from "aws-lambda";
import { parseFragmentRoot } from "../web/shared/article-body/parse-fragment-root";

export function initIndexArticleWordsHandler(deps: {
	readSearchWordsState: ReadSearchWordsState;
	readArticleContent: ReadArticleContent;
	writeSearchWords: WriteSearchWords;
	logger: Logger;
}): Handler<SQSEvent, SQSBatchResponse> {
	const { logger } = deps;

	const indexWords = async (url: string) => {
		const read = await deps.readSearchWordsState(url);
		if (read === undefined) return "no body";
		if (read.searchWords !== undefined && read.searchWordsHash === read.canonicalContentHash) return "unchanged";
		const stored = await deps.readArticleContent({ url, viewer: viewerFor(read.ownerUserId) });
		if (stored.kind !== "article") return "no body";
		const { text } = normaliseText(collectTextChunks<Node>(parseFragmentRoot(stored.body)));
		return deps.writeSearchWords({ url, words: articleWords(text), read });
	};

	return initSqsRecordHandler({
		definition: CanonicalContentChangedEvent,
		logger,
		failure: { message: "[index-article-words] record failed" },
		malformed: { policy: "retry" },
		handle: async ({ url }) => {
			logger.info("[index-article-words] record handled", { url, outcome: await indexWords(url) });
		},
	});
}
