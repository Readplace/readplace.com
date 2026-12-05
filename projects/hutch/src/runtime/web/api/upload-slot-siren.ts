import type { SaveAttemptId } from "@packages/domain/article";
import type { SirenEntity } from "./siren";

export function toUploadSlotEntity(params: {
	saveAttemptId: SaveAttemptId;
	pickGesture?: string;
	uploadUrl: string;
	expiresAt: Date;
	url: string;
	mediaType: string;
	title?: string;
	completionHref: string;
}): SirenEntity {
	const fields: { name: string; type: string; value: string }[] = [
		{ name: "url", type: "url", value: params.url },
		{ name: "mediaType", type: "text", value: params.mediaType },
		{ name: "saveAttemptId", type: "hidden", value: params.saveAttemptId },
	];
	if (params.pickGesture !== undefined) fields.push({ name: "pickGesture", type: "hidden", value: params.pickGesture });
	if (params.title !== undefined) fields.push({ name: "title", type: "text", value: params.title });
	fields.push({ name: "uploaded", type: "hidden", value: "true" });

	return {
		class: ["upload-slot"],
		properties: { expiresAt: params.expiresAt.toISOString() },
		actions: [
			{ name: "upload-content", href: params.uploadUrl, method: "PUT", type: params.mediaType },
			{
				name: "save-uploaded-content",
				href: params.completionHref,
				method: "POST",
				type: "multipart/form-data",
				fields,
			},
		],
	};
}
