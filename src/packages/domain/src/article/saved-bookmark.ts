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

const BookmarkRecoverySchema = z.object({
	count: z.number().int().positive(),
	claimedAt: z.iso.datetime(),
});
export type BookmarkRecovery = z.infer<typeof BookmarkRecoverySchema>;

export const SavedBookmarkSchema = z.object({
	submittedUrl: z.string(),
	attemptId: SaveAttemptIdSchema,
	status: z.enum(["pending", "exhausted"]),
	recovery: BookmarkRecoverySchema.optional(),
});
export type SavedBookmark = z.infer<typeof SavedBookmarkSchema>;

const BOOKMARK_RECOVERY_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const MAX_BOOKMARK_RECOVERIES = 2;

export function nextBookmarkRecovery(input: { bookmark: SavedBookmark; savedAt: Date; now: Date }): BookmarkRecovery | undefined {
	const { bookmark, savedAt, now } = input;
	if (bookmark.status !== "exhausted") return undefined;
	const count = bookmark.recovery?.count ?? 0;
	if (count >= MAX_BOOKMARK_RECOVERIES) return undefined;
	const since = bookmark.recovery ? new Date(bookmark.recovery.claimedAt) : savedAt;
	if (now.getTime() - since.getTime() < BOOKMARK_RECOVERY_INTERVAL_MS) return undefined;
	return { count: count + 1, claimedAt: now.toISOString() };
}

export function bookmarkId(userId: UserId, url: string): ReaderArticleHashId {
	return ReaderArticleHashId.fromResourceUniqueId(JSON.stringify(["bookmark", userId, ArticleResourceUniqueId.parse(url).value]));
}

export function bookmarkKeyForId(id: ReaderArticleHashId): string {
	return `readplace:bookmark/${id.value}`;
}

export function bookmarkKey(userId: UserId, url: string): string {
	return bookmarkKeyForId(bookmarkId(userId, url));
}
