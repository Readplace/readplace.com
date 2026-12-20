import type { OcrScriptPack } from "@packages/crawl-article";
import type { NativePageLayout } from "./pdf-page-ocr-output";

export type DownloadStagedPdf = (params: { key: string }) => Promise<Buffer>;

export type RunPageOcr = (params: {
	images: ReadonlyArray<{ pngBuffer: Buffer }>;
}) => Promise<string>;

export type RecognizePage = (params: {
	pngBuffer: Buffer;
	script?: OcrScriptPack;
}) => Promise<{ html: string; script: OcrScriptPack; confidence: number; letters: number; uncertainLayout: boolean }>;

export type ReadPositionedPage = (params: {
	buffer: Buffer;
	pageIndex: number;
}) => Promise<{ html: string; needsImage: boolean; layout: NativePageLayout } | undefined>;
