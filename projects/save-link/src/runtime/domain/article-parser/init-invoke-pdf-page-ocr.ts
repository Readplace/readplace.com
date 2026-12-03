/* c8 ignore start -- thin AWS SDK wrapper, tested via integration */
import { InvokeCommand, type LambdaClient } from "@aws-sdk/client-lambda";
import { OcrImageTooLarge, PdfPageOcrOutputSchema } from "../pdf-page-ocr/pdf-page-ocr-output";
import type { Logger } from "@packages/logger";
import { normalizeUnknownError } from "./normalize-error";
import type { InvokePdfPageOcr, InvokePdfPageOcrResult } from "./pdf-page-ocr-invoker.types";

/**
 * Sync-invokes the per-page OCR Lambda. Returns a tagged union so the
 * orchestrator can drive retries without losing the underlying error to the
 * worker's catch block. The page Lambda runs Tesseract locally, so retries at
 * this layer cover Lambda-runtime errors (cold-start failures, OOM, etc.),
 * not OCR-engine errors.
 */
export function initInvokePdfPageOcr(deps: {
	client: LambdaClient;
	functionName: string;
	logger: Logger;
}): { invokePageOcr: InvokePdfPageOcr } {
	const { client, functionName, logger } = deps;

	const invokePageOcr: InvokePdfPageOcr = async (input): Promise<InvokePdfPageOcrResult> => {
		try {
			const payload = Buffer.from(JSON.stringify(input));
			const response = await client.send(
				new InvokeCommand({
					FunctionName: functionName,
					InvocationType: "RequestResponse",
					Payload: payload,
				}),
			);
			if (response.FunctionError) {
				const errorBody = response.Payload ? Buffer.from(response.Payload).toString("utf-8") : "<no payload>";
				return { ok: false, error: new Error(`pdf-page-ocr Lambda ${response.FunctionError}: ${errorBody}`) };
			}
			if (!response.Payload) {
				return { ok: false, error: new Error("pdf-page-ocr Lambda returned no payload") };
			}
			const responseText = Buffer.from(response.Payload).toString("utf-8");
			logger.info(`[invoke-page-ocr] pages=[${input.pageIndices.join(",")}] bytes=${responseText.length}`);
			const output = PdfPageOcrOutputSchema.parse(JSON.parse(responseText));
			if ("imageTooLarge" in output) {
				return { ok: false, error: new OcrImageTooLarge(output.imageTooLarge) };
			}
			return { ok: true, html: output.html };
		} catch (error) {
			return { ok: false, error: normalizeUnknownError(error) };
		}
	};

	return { invokePageOcr };
}
/* c8 ignore stop */
