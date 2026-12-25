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

const metaErrorTypeSchema = z.string().regex(/^[A-Za-z]{1,40}$/).brand<"MetaErrorType">();
const errorNameSchema = z.string().regex(/^[A-Za-z]{1,60}$/).brand<"ErrorName">();
const networkCodeSchema = z.string().regex(/^[A-Z][A-Z0-9_]{0,39}$/).brand<"NetworkCode">();

const refusalSchema = z.object({
	error: z.object({
		code: z.number().int().optional().catch(undefined),
		error_subcode: z.number().int().optional().catch(undefined),
		type: metaErrorTypeSchema.optional().catch(undefined),
	}),
});

const networkCauseSchema = z.object({ code: networkCodeSchema });

export type MetaDeliveryFailure = {
	stage: "event-source" | "parameter-read" | "parameter-invalid" | "config-parse" | "request" | "http-status" | "response-body";
	eventName: MetaConversion["eventName"];
	timedOut: boolean;
	status?: number;
	metaErrorCode?: number;
	metaErrorSubcode?: number;
	metaErrorType?: z.infer<typeof metaErrorTypeSchema>;
	errorName?: z.infer<typeof errorNameSchema>;
	networkCode?: z.infer<typeof networkCodeSchema>;
};

function refusalDetails(body: unknown): Pick<MetaDeliveryFailure, "metaErrorCode" | "metaErrorSubcode" | "metaErrorType"> {
	const refusal = refusalSchema.safeParse(body);
	if (!refusal.success) return {};
	const { code, error_subcode, type } = refusal.data.error;
	return { metaErrorCode: code, metaErrorSubcode: error_subcode, metaErrorType: type };
}

function thrownDetails(
	stage: MetaDeliveryFailure["stage"],
	thrown: unknown,
): Pick<MetaDeliveryFailure, "errorName" | "networkCode"> {
	if (stage !== "parameter-read" && stage !== "request") return {};
	if (!(thrown instanceof Error)) return {};
	return {
		errorName: errorNameSchema.safeParse(thrown.name).data,
		networkCode: networkCauseSchema.safeParse(thrown.cause).data?.code,
	};
}

export function initSendMetaConversion(deps: {
	enabled: boolean;
	appOrigin: string;
	getParameter: (command: GetParameterCommand, signal: AbortSignal) => Promise<{ Parameter?: { Type?: string; Value?: string } }>;
	fetch: (url: string, init: RequestInit) => Promise<Response>;
	logFailure: (failure: MetaDeliveryFailure) => void;
}): ((input: MetaConversion) => Promise<void>) | undefined {
	if (!deps.enabled) return undefined;
	return async (input) => {
		const signal = AbortSignal.timeout(1500);
		let reached: Omit<MetaDeliveryFailure, "eventName" | "timedOut"> = { stage: "event-source" };
		try {
			const path = input.eventName === "CompleteRegistration" ? "/signup" : "/article-to-epub";
			assert(
				input.eventSourceUrl === new URL(path, deps.appOrigin).href ||
				(input.eventName === "PageView" && (
					input.eventSourceUrl === new URL(META_EPUB_GUIDE_PATH, deps.appOrigin).href ||
					input.eventSourceUrl === new URL("/", deps.appOrigin).href
				)),
			);
			reached = { stage: "parameter-read" };
			const { Parameter } = await deps.getParameter(
				new GetParameterCommand({ Name: META_CONVERSIONS_PARAMETER_NAME, WithDecryption: true }),
				signal,
			);
			reached = { stage: "parameter-invalid" };
			assert(Parameter);
			assert.equal(Parameter.Type, "SecureString");
			assert(Parameter.Value);
			reached = { stage: "config-parse" };
			const config = configSchema.parse(JSON.parse(Parameter.Value));
			reached = { stage: "request" };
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
			reached = { stage: response.ok ? "response-body" : "http-status", status: response.status };
			const body: unknown = await response.json();
			reached = { ...reached, ...refusalDetails(body) };
			assert(response.ok);
			accepted.parse(body);
		} catch (thrown) {
			deps.logFailure({
				...reached,
				eventName: input.eventName,
				timedOut: signal.aborted,
				...thrownDetails(reached.stage, thrown),
			});
		}
	};
}
