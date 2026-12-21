import type { SavedBookmark } from "./saved-bookmark";
import type { Enclosure } from "@packages/media-contracts";
import type { z } from "zod";
import type { UserId } from "../user/user.schema";
import type { ArticleDestinationUrl, SiteLabel } from "./article-site";
import type { MinutesSchema } from "./article.schema";
import type { ItemMedia } from "./item-media";
import type { ReaderArticleHashId } from "./reader-article-hash-id";
import type { SaveProvenance, SuggestionAttribution } from "./save-provenance";

export type Minutes = z.infer<typeof MinutesSchema>;

export type ArticleStatus = "unread" | "read";

export interface ArticleMetadata {
	title: string;
	siteName: string;
	excerpt: string;
	wordCount: number;
	imageUrl?: string;
	publishedOn?: string;
}

export type ServedBody = { kind: "legacy" } | { kind: "withheld" } | { kind: "committed"; location: string };

type DisplayMetadata = Omit<ArticleMetadata, "siteName"> & { siteName: SiteLabel };

export interface SavedArticle {
	bookmark?: SavedBookmark;
	statusRevision?: number;
	lastSummaryOpenedAt?: Date;
	lastSummaryClosedAt?: Date;
	restoredAt?: Date;
	personalPickedAt?: Date;
	personalDecision?: string;
	personalReviewPending?: true;
	bulkSave?: true;
	id: ReaderArticleHashId;
	userId: UserId;
	/** Identity: the URL every lookup keys on (crawl status, content, freshness).
	 * Never swap this for the destination — `resolveReaderState` reads it. */
	url: string;
	destinationUrl: ArticleDestinationUrl;
	metadata: DisplayMetadata;
	content?: string;
	servedBody: ServedBody;
	estimatedReadTime: Minutes;
	status: ArticleStatus;
	savedAt: Date;
	readAt?: Date;
	viewedAt?: Date;
	contentFetchedAt?: Date;
	/** Where this save came from. Absent on rows saved before provenance was
	 * captured; a re-save stamps one. */
	provenance?: SaveProvenance;
	emailSenders?: readonly string[];
	suggestionAttribution?: SuggestionAttribution;
	relatedDismissedAt?: Date;
	relatedDismissedSuggestionId?: ReaderArticleHashId;
	media?: ItemMedia;
	processingNotice?: string;
	ownerUserId?: UserId;
	enclosure?: Enclosure;
	ocrPagesHold?: { pages: number; pagesLeft: number; retryAt: Date };
}
