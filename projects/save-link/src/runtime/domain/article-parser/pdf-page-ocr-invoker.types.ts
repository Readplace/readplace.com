import type { OcrScriptPack } from "@packages/crawl-article";
import type { RecognizedPage } from "../pdf-page-ocr/pdf-page-ocr-output";

export interface InvokePdfPageOcrInput {
	readonly pdfS3Key: string;
	readonly pageIndices: readonly number[];
	readonly dpi: number;
	readonly layout?: boolean;
	readonly script?: OcrScriptPack;
}

/**
 * Sync-invoke response: success carries the semantic HTML fragment covering
 * every page in `pageIndices`, ordered by chunk dispatch. Failure carries the
 * thrown error so the orchestrator can retry against a fresh Lambda container
 * without losing the original cause.
 */
export type InvokePdfPageOcrResult =
	| ({ readonly ok: true } & RecognizedPage)
	| { readonly ok: false; readonly error: Error };

export type InvokePdfPageOcr = (input: InvokePdfPageOcrInput) => Promise<InvokePdfPageOcrResult>;

/**
 * Best-effort cleanup the orchestrator runs after the fan-out completes (or
 * throws). The S3 lifecycle policy on the staging prefix is the backstop if
 * cleanup itself fails.
 */
export type PdfStagingCleanup = () => Promise<void>;

export interface StagedPdf {
	readonly key: string;
	readonly cleanup: PdfStagingCleanup;
}

export type StagePdfToS3 = (buffer: Buffer) => Promise<StagedPdf>;
