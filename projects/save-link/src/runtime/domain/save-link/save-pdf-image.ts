import type { SavePdfImage } from "@packages/crawl-article";
import { mediaFilename, type MediaWriteContext, type PutImageObject } from "@packages/finalize-article";
import { ArticleResourceUniqueId } from "./article-resource-unique-id";

export type SavePdfImageFor = (writeContext: MediaWriteContext) => SavePdfImage;

export function initSavePdfImageFor(deps: {
	putImageObject: PutImageObject;
	imagesCdnBaseUrl: string;
}): SavePdfImageFor {
	return (writeContext) => async (jpeg) => {
		const resource = ArticleResourceUniqueId.parse(writeContext.url);
		const filename = mediaFilename({ sourceUrl: writeContext.url, body: jpeg, extension: ".jpg", writeContext });
		await deps.putImageObject({
			key: resource.toS3ImageKey(filename),
			body: jpeg,
			contentType: "image/jpeg",
			writeContext,
		});
		return resource.toImageCdnUrl({ baseUrl: deps.imagesCdnBaseUrl, filename });
	};
}
