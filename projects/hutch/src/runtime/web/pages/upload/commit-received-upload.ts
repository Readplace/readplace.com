import assert from "node:assert";
import type {
	AnyMediaUploadSession,
	MarkMediaUploadCommitted,
	MediaUploadSession,
	PublishMediaUploadCommitted,
} from "@packages/domain";
import { ReaderArticleHashId } from "@packages/domain/article";
import type { ReadlistSlug } from "@packages/domain/readlist";
import type { UserId } from "@packages/domain/user";
import { type MediaKindManifest, type MediaKindName, type PrivateItemUrl, mintPrivateItemUrl } from "@packages/media-contracts";
import type { FindArticleById, ListReadlistDefinitions, SavePrivateItem } from "@packages/provider-contracts/article-store";
import type { FileArticleIntoReadlist } from "@packages/save-article";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchStored } from "@packages/translations/hutch-stored";
import type { UploadOutcome } from "./upload.outcome";
import type { UploadRefusalReason } from "./upload.refusal";

const { t } = translator(hutchStored, DEFAULT_LOCALE);

export const COMMIT_ATTEMPT = 1;

export type TranscriptCharge = { seconds: number; day: string };

export type SettleReceivedUpload = (params: {
	session: MediaUploadSession;
	kind: MediaKindManifest;
	etag: string;
	charge?: TranscriptCharge;
}) => Promise<UploadOutcome<"committed" | UploadRefusalReason>>;

export type SettleAnyReceivedUpload = (params: {
	session: AnyMediaUploadSession;
	kind: MediaKindManifest;
	etag: string;
	size: number;
}) => Promise<UploadOutcome<"committed" | "staged-for-review" | UploadRefusalReason>>;

const DEFAULT_FILE_NAMES = {
	audio: t("upload.defaultFileName.audio"),
	book: t("upload.defaultFileName.book"),
	video: t("upload.defaultFileName.video"),
} satisfies Record<MediaKindName, string>;

export function defaultFileNameOf(kind: MediaKindManifest): string {
	return DEFAULT_FILE_NAMES[kind.name];
}

export function initCommitReceivedUpload(deps: {
	savePrivateItem: SavePrivateItem;
	findArticleById: FindArticleById;
	listReadlistDefinitions: ListReadlistDefinitions;
	fileArticleIntoReadlist: FileArticleIntoReadlist;
	publishMediaUploadCommitted: PublishMediaUploadCommitted;
	markMediaUploadCommitted: MarkMediaUploadCommitted;
	now: () => Date;
}): SettleReceivedUpload {
	const fileIntoChosenReadlists = async (params: { url: PrivateItemUrl; userId: UserId; chosen: readonly ReadlistSlug[] }) => {
		const { url, userId, chosen } = params;
		const kept = new Set((await deps.listReadlistDefinitions(userId)).map((definition) => definition.slug));
		const article = await deps.findArticleById(ReaderArticleHashId.from(url), userId);
		assert(article, `${url} must be in the reader's list before it is filed`);
		for (const readlist of chosen.filter((slug) => kept.has(slug))) {
			await deps.fileArticleIntoReadlist({ userId, readlist, article, provenance: { kind: "upload" } });
		}
	};

	return async ({ session, kind, etag, charge }) => {
		const { uploadId, userId, saveAttemptId } = session;
		const url = mintPrivateItemUrl(uploadId);
		const media = {
			kind: kind.name,
			fileName: session.fileName ?? defaultFileNameOf(kind),
		};
		await deps.savePrivateItem({
			url,
			ownerUserId: userId,
			media,
			savedAt: deps.now(),
		});
		if (session.readlists?.length) await fileIntoChosenReadlists({ url, userId, chosen: session.readlists });
		const committed = { uploadId, kind: kind.name, url, userId, saveAttemptId, etag, attempt: COMMIT_ATTEMPT };
		await deps.publishMediaUploadCommitted(
			charge === undefined ? committed : { ...committed, chargedSeconds: charge.seconds, chargedDay: charge.day },
		);
		await deps.markMediaUploadCommitted({ uploadId, userId });
		return { outcome: "committed", uploadId };
	};
}
