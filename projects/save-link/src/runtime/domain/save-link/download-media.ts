import {
	describeRejection,
	extensionFromContentType,
	isProvenTrackingImageUrl,
	isValidHttpUrl,
	MAX_IMAGE_BYTES,
	measureImageDimensions,
} from "@packages/crawl-article";
import { parseHTML } from "linkedom";
import parseSrcset from "parse-srcset";
import type { CrawlFetch } from "@packages/crawl-article";
import { mediaFilename } from "@packages/finalize-article";
import type { DownloadedMedia, DownloadMedia, PutImageObject } from "@packages/finalize-article";
import type { LogError } from "@packages/logger";

const MAX_IMAGES = 20;
const MAX_RENDITIONS_PER_IMAGE = 24;
const DOWNLOAD_TIMEOUT_MS = 5_000;
const CONCURRENCY = 5;

export type ImageLeftAtOriginEvent = {
	message: "[DownloadMedia] image left at its origin";
	url: string;
	name: string;
	reason: string;
};

export function initDownloadMedia(deps: {
	putImageObject: PutImageObject;
	logError: LogError;
	logImageLeftAtOrigin: (event: ImageLeftAtOriginEvent) => void;
	crawlFetch: CrawlFetch;
	imagesCdnBaseUrl: string;
}): DownloadMedia {
	const { putImageObject, logError, logImageLeftAtOrigin, crawlFetch, imagesCdnBaseUrl } = deps;

	return async ({ html, referer, articleResourceUniqueId, writeContext }) => {
		const results: DownloadedMedia[] = [];

		const hostedPrefix = articleResourceUniqueId.toImageCdnUrl({ baseUrl: imagesCdnBaseUrl, filename: "attempts/" });
		const uniqueUrls = selectImageUrls({ html, hostedPrefix });

		for (let i = 0; i < uniqueUrls.length; i += CONCURRENCY) {
			const batch = uniqueUrls.slice(i, i + CONCURRENCY);
			await Promise.all(batch.map(async (originalUrl) => {
				let downloaded: Awaited<ReturnType<typeof downloadImage>>;
				try {
					downloaded = await downloadImage({ crawlFetch, url: originalUrl, referer });
				} catch (error) {
					logImageLeftAtOrigin({ message: "[DownloadMedia] image left at its origin", url: originalUrl, ...describeRejection(error) });
					return;
				}
				if (!downloaded) return;
				try {
					const ext = extensionFromContentType({ contentType: downloaded.contentType, url: originalUrl });
					const filename = mediaFilename({ sourceUrl: originalUrl, body: downloaded.body, extension: ext, writeContext });
					const key = articleResourceUniqueId.toS3ImageKey(filename);
					const cdnUrl = articleResourceUniqueId.toImageCdnUrl({ baseUrl: imagesCdnBaseUrl, filename });

					await putImageObject({ key, body: downloaded.body, contentType: downloaded.contentType, writeContext });
					const dimensions = measureImageDimensions(downloaded.body);
					results.push(dimensions ? { originalUrl, cdnUrl, dimensions } : { originalUrl, cdnUrl });
				} catch (error) {
					logError(
						`[DownloadMedia] failed to process image ${originalUrl}`,
						error instanceof Error ? error : undefined,
					);
				}
			}));
		}

		return results;
	};
}

type DomDocument = ReturnType<typeof parseHTML>["document"];
type DomElement = NonNullable<ReturnType<DomDocument["querySelector"]>>;

function selectImageUrls({ html, hostedPrefix }: { html: string; hostedPrefix: string }): string[] {
	const seen = new Set<string>();
	const urls: string[] = [];
	const groups = groupsToMirror({ groups: extractImageGroups(html), hostedPrefix });
	for (const group of groups.slice(0, MAX_IMAGES)) {
		for (const url of group.slice(0, MAX_RENDITIONS_PER_IMAGE)) {
			if (seen.has(url)) continue;
			seen.add(url);
			urls.push(url);
		}
	}
	return urls;
}

function groupsToMirror({ groups, hostedPrefix }: { groups: string[][]; hostedPrefix: string }): string[][] {
	return groups.flatMap((group) => {
		const allowed = group.filter((url) => !url.startsWith(hostedPrefix) && !isProvenTrackingImageUrl(url));
		return allowed.length === 0 && group.length > 0 ? [] : [allowed];
	});
}

/* Group rendition URLs by their owning image — every <source srcset> entry and
 * <img> inside a <picture> is one image; a standalone <img> is another. Capping
 * by group rather than by URL keeps a figure's renditions together, so an
 * in-budget figure is mirrored in full and no srcset slot has to fall back to a
 * neighbour's image or hot-link the origin. */
function extractImageGroups(html: string): string[][] {
	const { document } = parseHTML(`<div id="root">${html}</div>`);
	const groups: string[][] = [];

	for (const el of document.querySelectorAll("picture, img")) {
		if (el.localName === "picture") {
			groups.push(collectPictureRenditions(el));
		} else if (!el.closest("picture")) {
			groups.push(collectImageRenditions(el));
		}
	}

	return groups;
}

function collectPictureRenditions(picture: DomElement): string[] {
	const urls: string[] = [];
	for (const source of picture.querySelectorAll("source[srcset]")) {
		pushSrcsetUrls(urls, source.getAttribute("srcset"));
	}
	for (const img of picture.querySelectorAll("img")) {
		pushImageUrls(urls, img);
	}
	return urls;
}

function collectImageRenditions(img: DomElement): string[] {
	const urls: string[] = [];
	pushImageUrls(urls, img);
	return urls;
}

function pushImageUrls(urls: string[], img: DomElement): void {
	pushFetchableUrl(urls, img.getAttribute("src"));
	pushSrcsetUrls(urls, img.getAttribute("srcset"));
}

function pushSrcsetUrls(urls: string[], srcset: string | null): void {
	if (!srcset) return;
	/* c8 ignore next 3 -- V8 block coverage phantom: for-of iterator creates zero-count sub-range inside loop body (bcoe/c8#319, v8.dev/blog/javascript-code-coverage) */
	for (const entry of parseSrcset(srcset)) {
		pushFetchableUrl(urls, entry.url);
	}
}

function pushFetchableUrl(urls: string[], url: string | null): void {
	if (url && isValidHttpUrl(url)) urls.push(url);
}

async function downloadImage(args: {
	crawlFetch: CrawlFetch;
	url: string;
	referer: string;
}): Promise<{ body: Buffer; contentType: string } | undefined> {
	const { crawlFetch, url, referer } = args;
	const response = await crawlFetch(url, {
		budgetMs: DOWNLOAD_TIMEOUT_MS,
		headers: { accept: "image/*,*/*;q=0.8" },
		referer,
	});

	if (!response.ok) return undefined;

	const contentType = response.headers.get("content-type") ?? "application/octet-stream";
	if (!contentType.startsWith("image/") && contentType !== "application/octet-stream") {
		return undefined;
	}

	const contentLength = response.headers.get("content-length");
	if (contentLength && Number.parseInt(contentLength, 10) > MAX_IMAGE_BYTES.bytes) {
		return undefined;
	}
	const arrayBuffer = await response.arrayBuffer();
	const body = Buffer.from(arrayBuffer);

	if (body.length > MAX_IMAGE_BYTES.bytes) return undefined;

	return { body, contentType };
}
