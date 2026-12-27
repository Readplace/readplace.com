import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { viewerFor } from "@packages/domain/article";
import type { UserId } from "@packages/domain/user";
import type { ReadArticleContent } from "@packages/provider-contracts/article-store";
import type { ReadCanonicalSnapshot } from "@packages/provider-contracts/canonical-snapshot";
import { prepareReaderContent, WHOLE_DOCUMENT_SECTION } from "../reader-slot/reader-content";
import { readerPresentationFor } from "../reader-slot/reader-presentation";
import { servedContentHash } from "../reader-slot/served-content-hash";
import type { CreateReaderHighlight, CreateReaderHighlightOutcome } from "./create-reader-highlight";
import { locateQuoteInText } from "./locate-quote-in-text";

export type CreateHighlightByQuoteOutcome =
	| { status: "not-an-article" }
	| { status: "pending" }
	| { status: "quote-not-found" }
	| { status: "quote-ambiguous"; matches: number }
	| CreateReaderHighlightOutcome;

export type CreateHighlightByQuote = (params: {
	userId: UserId;
	articleUrl: string;
	quote: string;
	note?: string;
	textBefore?: string;
}) => Promise<CreateHighlightByQuoteOutcome>;

export function initCreateHighlightByQuote(deps: {
	readArticleContent: ReadArticleContent;
	readCanonicalSnapshot: ReadCanonicalSnapshot;
	createHighlight: CreateReaderHighlight;
	appOrigin: string;
}): CreateHighlightByQuote {
	return async ({ userId, articleUrl, quote, note, textBefore }) => {
		const stored = await deps.readArticleContent({ url: articleUrl, viewer: viewerFor(userId) });
		if (stored.kind === "not-an-article") return { status: "not-an-article" };
		if (stored.kind === "missing") return { status: "pending" };
		const { text } = prepareReaderContent({
			content: stored.body,
			appOrigin: deps.appOrigin,
			url: articleUrl,
			presentation: readerPresentationFor(articleUrl),
			section: WHOLE_DOCUMENT_SECTION,
		});
		const located = locateQuoteInText({ text, quote, textBefore });
		if (located.status === "not-found") return { status: "quote-not-found" };
		if (located.status === "ambiguous") return { status: "quote-ambiguous", matches: located.matches };
		const snapshot = await deps.readCanonicalSnapshot(articleUrl);
		return deps.createHighlight({
			text,
			contentHash: snapshot?.canonicalContentHash ?? servedContentHash(text),
			candidateId: snapshot?.canonicalCandidateId,
			userId,
			url: ArticleResourceUniqueId.parse(articleUrl).value,
			exact: text.slice(located.start, located.end),
			start: located.start,
			end: located.end,
			note,
			attempt: { kind: "untracked" },
		});
	};
}
