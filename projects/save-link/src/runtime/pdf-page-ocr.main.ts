import { S3Client } from "@aws-sdk/client-s3";
import { spawn } from "node:child_process";
import { consoleLogger } from "@packages/logger";
import { renderPdfPageToPng } from "@packages/crawl-article";
import { readEnv, requireEnv } from "@packages/require-env";
import { initPdfPageOcrHandler } from "./domain/pdf-page-ocr/pdf-page-ocr-handler";
import { initDownloadStagedPdf } from "./providers/pdf-page-ocr/init-download-staged-pdf";
import { initLastPdfCache } from "./providers/pdf-page-ocr/init-last-pdf-cache";
import { popplerPages } from "./providers/pdf-page-ocr/poppler-pages";
import { initTesseractOcr, initMeasuredTesseractOcr, type SpawnTesseractProcess } from "./providers/pdf-page-ocr/init-tesseract-ocr";
import { PDF_PAGE_OCR_ENV } from "./pdf-page-ocr.env";

const env = readEnv(PDF_PAGE_OCR_ENV);

const contentBucketName = env.CONTENT_BUCKET_NAME;

const s3Client = new S3Client({});

const baseDownload = initDownloadStagedPdf({ client: s3Client, bucketName: contentBucketName });
const { downloadStagedPdf } = initLastPdfCache({ downloadStagedPdf: baseDownload.downloadStagedPdf });
const spawnTesseractProcess: SpawnTesseractProcess = (args) => spawn("tesseract", args);
const tesseract = {
	tessdataDir: requireEnv("TESSDATA_PREFIX"),
	spawnTesseractProcess,
};

export const handler = initPdfPageOcrHandler({
	downloadStagedPdf,
	renderPdfPageToPng,
	runPageOcr: initTesseractOcr(tesseract),
	recognizePage: initMeasuredTesseractOcr(tesseract),
	readPositionedPage: popplerPages.readPositionedPage,
	logger: consoleLogger,
});
