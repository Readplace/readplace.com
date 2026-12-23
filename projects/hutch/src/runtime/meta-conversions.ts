import assert from "node:assert/strict";
import { GetParameterCommand } from "@aws-sdk/client-ssm";
import { z } from "zod";
import { META_EPUB_GUIDE_PATH } from "@packages/web-analytics";

export const META_CONVERSIONS_PARAMETER_NAME = "/readplace/meta-epub-conversions";

export type MetaConversion = {
	eventName: "PageView" | "EpubReady" | "EpubDownloaded" | "CompleteRegistration";
	eventId: string;
	eventTime: number;
	fbc?: string;
	clientIp: string;
	userAgent: string;
	eventSourceUrl: string;
};

const configSchema = z.strictObject({
	datasetId: z.string().regex(/^[0-9]+$/),
	accessToken: z.string().regex(/^\S+$/),
	testEventCode: z.string().regex(/^\S+$/).optional(),
});

const accepted = z.object({ events_received: z.literal(1) });

export function initSendMetaConversion(deps: {
	enabled: boolean;
	appOrigin: string;
	getParameter: (command: GetParameterCommand, signal: AbortSignal) => Promise<{ Parameter?: { Type?: string; Value?: string } }>;
	fetch: (url: string, init: RequestInit) => Promise<Response>;
	logError: (message: string) => void;
}): ((input: MetaConversion) => Promise<void>) | undefined {
	if (!deps.enabled) return undefined;
	return async (input) => {
		try {
			const path = input.eventName === "CompleteRegistration" ? "/signup" : "/article-to-epub";
			assert(
				input.eventSourceUrl === new URL(path, deps.appOrigin).href ||
				(input.eventName === "PageView" && (
					input.eventSourceUrl === new URL(META_EPUB_GUIDE_PATH, deps.appOrigin).href ||
					input.eventSourceUrl === new URL("/", deps.appOrigin).href
				)),
			);
			const signal = AbortSignal.timeout(1500);
			const { Parameter } = await deps.getParameter(
				new GetParameterCommand({ Name: META_CONVERSIONS_PARAMETER_NAME, WithDecryption: true }),
				signal,
			);
			assert(Parameter);
			assert.equal(Parameter.Type, "SecureString");
			assert(Parameter.Value);
			const config = configSchema.parse(JSON.parse(Parameter.Value));
			const response = await deps.fetch(`https://graph.facebook.com/v26.0/${config.datasetId}/events`, {
				method: "POST",
				redirect: "error",
				signal,
				headers: { Authorization: `Bearer ${config.accessToken}`, "Content-Type": "application/json" },
				body: JSON.stringify({
					data: [{
						event_name: input.eventName,
						event_time: input.eventTime,
						event_id: input.eventId,
						event_source_url: input.eventSourceUrl,
						action_source: "website",
						user_data: { fbc: input.fbc, client_ip_address: input.clientIp, client_user_agent: input.userAgent },
					}],
					test_event_code: config.testEventCode,
				}),
			});
			assert(response.ok);
			accepted.parse(await response.json());
		} catch {
			deps.logError("Meta conversion delivery failed");
		}
	};
}
