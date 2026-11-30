import { deflateSync, strToU8 } from "fflate";
import type { ReadArticleImage } from "@packages/provider-contracts/article-store";
import type { LogError } from "@packages/logger";
import { articleFrontMatterXhtml, COLOPHON_XHTML } from "./article-front-matter";
import type { ArticleEpubBuild } from "./article-epub";
import { type EpubChapter, type EpubImage, packageEpub } from "./epub-package";
import { chapterEpubXhtml, collectArticleImages } from "./epub-xhtml";
import type { BookChapter } from "../../../domain/readlist/book-chapter.types";

export type { BookChapter } from "../../../domain/readlist/book-chapter.types";

export type BuildBookEpub = (params: {
	title: string;
	identifier: string;
	modifiedAt: Date;
	chapters: readonly BookChapter[];
	maxImageBytes: number;
}) => Promise<ArticleEpubBuild>;

function chapterTextOf(input: { chapter: BookChapter; last: boolean }): string {
	return articleFrontMatterXhtml(input.chapter) + input.chapter.contentHtml + (input.last ? COLOPHON_XHTML : "");
}

export function deflatedBookTextBytes(chapters: readonly BookChapter[]): number {
	const text = chapters.map((chapter, index) => chapterTextOf({ chapter, last: index === chapters.length - 1 })).join("");
	return deflateSync(strToU8(text)).length;
}

export function initBuildBookEpub(deps: { readArticleImage: ReadArticleImage; logError: LogError }): BuildBookEpub {
	return async (params) => {
		const chapters: EpubChapter[] = [];
		const images: EpubImage[] = [];
		const skippedOverBudget: ArticleEpubBuild["skippedOverBudget"][number][] = [];
		let usedBytes = 0;

		for (const [index, chapter] of params.chapters.entries()) {
			const number = String(index + 1).padStart(2, "0");
			const imageHrefs = new Map<string, string>();
			for (const candidate of collectArticleImages(chapter)) {
				const body = await deps.readArticleImage({ url: chapter.articleUrl, filename: candidate.filename });
				if (!body) {
					deps.logError(`[BookEpub] image ${candidate.filename} missing from store; skipping`);
					continue;
				}
				if (usedBytes + body.length > params.maxImageBytes) {
					skippedOverBudget.push({ filename: candidate.filename, bytes: body.length });
					continue;
				}
				usedBytes += body.length;
				const href = `images/${number}/${candidate.filename}`;
				imageHrefs.set(candidate.filename, href);
				images.push({ href, body });
			}
			chapters.push({
				id: `chapter-${number}`,
				href: `chapter-${number}.xhtml`,
				title: chapter.title,
				xhtml: chapterEpubXhtml({
					contentHtml: chapterTextOf({ chapter, last: index === params.chapters.length - 1 }),
					title: chapter.title,
					articleUrl: chapter.articleUrl,
					imageHrefs,
				}),
			});
		}

		const bytes = packageEpub({
			title: params.title,
			language: "en",
			identifier: params.identifier,
			modifiedAt: params.modifiedAt.toISOString().replace(/\.\d{3}Z$/, "Z"),
			chapters,
			images,
		});
		return { bytes, embeddedBytes: usedBytes, skippedOverBudget };
	};
}
