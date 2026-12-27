import type {
	DisplayableReadTime,
	HeldLink,
	ReadingPlace,
	SavedArticle,
} from "@packages/domain/article";
import type { EngagementState, StarterPack } from "@packages/provider-contracts/engagement-starter";
import type { HeldLinkIdentity, ReadlistDefinitionData } from "@packages/provider-contracts/article-store";
import { displayableReadTime } from "../../shared/displayable-read-time";
import type { ExportHighlight } from "./build-export-highlight";

export interface ExportArticle {
	provenance?: SavedArticle["provenance"];
	suggestionAttribution?: SavedArticle["suggestionAttribution"];
	url: string;
	title: string;
	siteName: string;
	excerpt: string;
	wordCount: number;
	readTime: DisplayableReadTime | null;
	status: SavedArticle["status"];
	savedAt: string;
	readAt: string | null;
	highlights?: ExportHighlight[];
	readingPlace?: Pick<ReadingPlace, "words">;
}

export function toExportArticle(article: SavedArticle): ExportArticle {
	return {
		url: article.url,
		title: article.metadata.title,
		siteName: article.metadata.siteName,
		excerpt: article.metadata.excerpt,
		wordCount: article.metadata.wordCount,
		readTime: displayableReadTime(article) ?? null,
		status: article.status,
		savedAt: article.savedAt.toISOString(),
		readAt: article.readAt?.toISOString() ?? null,
		...(article.provenance === undefined ? {} : { provenance: article.provenance }),
		...(article.suggestionAttribution === undefined
			? {}
			: { suggestionAttribution: article.suggestionAttribution }),
	};
}

type HeldExportFields = { url: string; senderEmail: string; removedAt: string; expiresAt: string };

export type ExportRemovedArticle =
	| HeldExportFields
	| (HeldExportFields & { storedKey: string; urlSource: "canonical-alias" });

type ExportedHeldLinkIdentity = Exclude<HeldLinkIdentity, { kind: "unresolved" }>;

export function toExportRemovedArticle(params: {
	link: HeldLink;
	identity: ExportedHeldLinkIdentity;
}): ExportRemovedArticle {
	const { link, identity } = params;
	const held = {
		senderEmail: link.senderEmail,
		removedAt: link.removedAt.toISOString(),
		expiresAt: link.expiresAt.toISOString(),
	};
	if (identity.kind === "recorded") return { url: identity.originalUrl, ...held };
	return { url: identity.canonicalUrl, ...held, storedKey: link.storedKey, urlSource: "canonical-alias" };
}

export interface ExportEnvelope {
	account: { kindleAddress: string | null; weeklyBook: { on: boolean; lastSentAt: string | null } };
	bulkArticles?: Record<string, unknown>[];
	engagement: EngagementState;
	starterPack?: StarterPack;
	readlists: ReadlistDefinitionData[];
	exportedAt: string;
	articleCount: number;
	articles: ExportArticle[];
	removedArticles: ExportRemovedArticle[];
}
