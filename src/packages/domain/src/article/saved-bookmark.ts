import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { z } from "zod";
import type { UserId } from "../user/user.schema";
import { CaptureTriggerSchema, SaveAttemptIdSchema } from "./article.schema";
import { ReaderArticleHashId } from "./reader-article-hash-id";

export const PendingCaptureSchema = z.object({
	mediaType: z.enum(["text/html", "application/pdf"]),
	title: z.string().optional(),
	captureTrigger: CaptureTriggerSchema,
});
export type PendingCapture = z.infer<typeof PendingCaptureSchema>;

export const SavedBookmarkSchema = z.object({
	submittedUrl: z.string(),
	attemptId: SaveAttemptIdSchema,
	status: z.enum(["pending", "exhausted"]),
});
export type SavedBookmark = z.infer<typeof SavedBookmarkSchema>;

export function bookmarkId(userId: UserId, url: string): ReaderArticleHashId {
	return ReaderArticleHashId.fromResourceUniqueId(JSON.stringify(["bookmark", userId, ArticleResourceUniqueId.parse(url).value]));
}

export function bookmarkKeyForId(id: ReaderArticleHashId): string {
	return `readplace:bookmark/${id.value}`;
}

export function bookmarkKey(userId: UserId, url: string): string {
	return bookmarkKeyForId(bookmarkId(userId, url));
}
