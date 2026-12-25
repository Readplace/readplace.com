import assert from "node:assert/strict";
import type { GetParameterCommand } from "@aws-sdk/client-ssm";
import { initSendMetaConversion, type MetaConversion, type MetaDeliveryFailure } from "./meta-conversions";

const appOrigin = "https://readplace.com";
const guideUrl = `${appOrigin}/blog/turn-a-web-page-into-an-epub`;
const event: MetaConversion = {
	eventName: "PageView",
	eventId: "opaque-event-id",
	eventTime: 1797800000,
	fbc: "fb.1.1797800000123.private-click",
	clientIp: "192.0.2.10",
	userAgent: "private-agent",
	eventSourceUrl: `${appOrigin}/article-to-epub`,
};

const credentials = { datasetId: "12345", accessToken: "secret-token" };
type Parameter = { Type?: string; Value?: string };
function fixture(params: {
	enabled?: boolean;
	value?: string;
	getParameter?: () => Promise<{ Parameter?: Parameter }>;
	request?: (init: RequestInit) => Promise<Response>;
} = {}) {
	const calls: Array<{ url: string; init: RequestInit }> = [];
	const reads: Array<{ command: GetParameterCommand; signal: AbortSignal }> = [];
	const failures: MetaDeliveryFailure[] = [];
	const send = initSendMetaConversion({
		enabled: params.enabled ?? true,
		appOrigin,
		getParameter: async (command, signal) => {
			reads.push({ command, signal });
			if (params.getParameter) return params.getParameter();
			return { Parameter: { Type: "SecureString", Value: params.value ?? JSON.stringify(credentials) } };
		},
		fetch: async (url, init) => {
			calls.push({ url, init });
			if (params.request) return params.request(init);
			return Response.json({ events_received: 1 }, { status: 200 });
		},
		logFailure: (failure) => failures.push(failure),
	});
	return { calls, reads, send, failures };
}

function namedError(params: { name: string; message: string; cause?: unknown }): Error {
	const error = new Error(params.message, { cause: params.cause });
	error.name = params.name;
	return error;
}

const secretValue = JSON.stringify(credentials);
const secrets = ["secret-token", secretValue, "private-click", "192.0.2.10", "private-agent"];
const secretText = secrets.join(" ");

const invalidParameters: Array<{ Parameter?: Parameter }> = [
	{ Parameter: { Type: "String", Value: secretValue } },
	{},
	{ Parameter: { Type: "SecureString", Value: "" } },
];

const malformedConfigurations = [
	"{",
	"{}",
	JSON.stringify({ ...credentials, datasetId: "../abc" }),
	JSON.stringify({ ...credentials, testEventCod: "typo" }),
	`secret-token ${secretValue}`,
];

const unusableIdentifiers: Array<{ thrown: Error; details: { errorName?: string; networkCode?: string } }> = [
	{ thrown: namedError({ name: secretText, message: secretText, cause: { code: "ECONNRESET" } }), details: { networkCode: "ECONNRESET" } },
	{ thrown: namedError({ name: "TypeError", message: secretText, cause: { code: secretText } }), details: { errorName: "TypeError" } },
	{ thrown: namedError({ name: "TypeError", message: secretText, cause: { code: 104 } }), details: { errorName: "TypeError" } },
	{ thrown: namedError({ name: "a".repeat(61), message: secretText, cause: secretText }), details: {} },
];

const unusableRefusals: Array<{ status: number; respond: () => Response }> = [
	{ status: 500, respond: () => new Response(secretText, { status: 500 }) },
	{ status: 400, respond: () => Response.json({ error: "secret" }, { status: 400 }) },
	{ status: 400, respond: () => Response.json({ error: { message: secretText, type: secretText, code: "190", fbtrace_id: secretText } }, { status: 400 }) },
];

const unacceptedResponses: Array<() => Response> = [
	() => Response.json({ events_received: 0 }, { status: 200 }),
	() => new Response(secretText, { status: 200 }),
];

const refusal = () => Response.json({
	error: { message: secretText, type: "OAuthException", code: 190, error_subcode: 463, fbtrace_id: secretText },
}, { status: 400 });

describe("Meta Conversions API", () => {
	it("has no sender when disabled", () => {
		const { send, calls, reads } = fixture({ enabled: false });
		expect(send).toBeUndefined();
		expect(calls).toEqual([]);
		expect(reads).toEqual([]);
	});

	it.each<MetaConversion["eventName"]>(["PageView", "EpubReady", "EpubDownloaded", "CompleteRegistration"])("sends only the allowed fields for %s under one deadline", async (eventName) => {
		const { send, calls, reads, failures } = fixture();
		assert(send);
		const eventSourceUrl = eventName === "CompleteRegistration" ? `${appOrigin}/signup` : event.eventSourceUrl;
		await send({ ...event, eventName, eventSourceUrl });
		expect(reads[0].command.input).toEqual({ Name: "/readplace/meta-epub-conversions", WithDecryption: true });
		expect(calls).toHaveLength(1);
		const [{ url, init }] = calls;
		expect(url).toBe("https://graph.facebook.com/v26.0/12345/events");
		expect(init.method).toBe("POST");
		expect(init.headers).toEqual({ Authorization: "Bearer secret-token", "Content-Type": "application/json" });
		expect(init.redirect).toBe("error");
		expect(init.signal).toBe(reads[0].signal);
		assert(typeof init.body === "string");
		expect(JSON.parse(init.body)).toEqual({
			data: [{
				action_source: "website",
				event_id: event.eventId,
				event_name: eventName,
				event_time: event.eventTime,
				event_source_url: eventSourceUrl,
				user_data: { fbc: event.fbc, client_ip_address: event.clientIp, client_user_agent: event.userAgent },
			}],
		});
		expect(failures).toEqual([]);
	});

	it.each([guideUrl, `${appOrigin}/`])("allows the exact PageView source %s", async (eventSourceUrl) => {
		const { send, calls, failures } = fixture();
		assert(send);
		await send({ ...event, eventSourceUrl });
		expect(failures).toEqual([]);
		expect(calls).toHaveLength(1);
		const { body } = calls[0].init;
		assert(typeof body === "string");
		expect(JSON.parse(body).data).toEqual([expect.objectContaining({ event_name: "PageView", event_source_url: eventSourceUrl })]);
	});

	it.each<MetaConversion["eventName"]>(["EpubReady", "EpubDownloaded", "CompleteRegistration"])("names the event source when %s carries the guide or root URL", async (eventName) => {
		const { send, calls, reads, failures } = fixture();
		assert(send);
		await send({ ...event, eventName, eventSourceUrl: guideUrl });
		await send({ ...event, eventName, eventSourceUrl: `${appOrigin}/` });
		expect(reads).toEqual([]);
		expect(calls).toEqual([]);
		expect(failures).toEqual([
			{ stage: "event-source", eventName, timedOut: false },
			{ stage: "event-source", eventName, timedOut: false },
		]);
	});

	it("omits click identifiers, referrers and reader details for a conversion without a Meta click", async () => {
		const { send, calls, failures } = fixture();
		assert(send);
		const input = {
			eventName: event.eventName,
			eventId: event.eventId,
			eventTime: event.eventTime,
			eventSourceUrl: event.eventSourceUrl,
			clientIp: "2001:db8::1",
			userAgent: event.userAgent,
			referrer: "https://www.google.com/search?q=private",
			articleUrl: "https://example.org/private",
			email: "reader@example.org",
			visitorId: "private-visitor-id",
		};
		await send(input);
		expect(failures).toEqual([]);
		const { body } = calls[0].init;
		assert(typeof body === "string");
		expect(JSON.parse(body)).toStrictEqual({
			data: [{
				action_source: "website",
				event_id: input.eventId,
				event_name: input.eventName,
				event_time: input.eventTime,
				event_source_url: input.eventSourceUrl,
				user_data: { client_ip_address: input.clientIp, client_user_agent: input.userAgent },
			}],
		});
	});

	it("puts test_event_code at the top level when configured", async () => {
		const { send, calls } = fixture({ value: JSON.stringify({ ...credentials, testEventCode: "TEST123" }) });
		assert(send);
		await send(event);
		const { body } = calls[0].init;
		assert(typeof body === "string");
		expect(JSON.parse(body).test_event_code).toBe("TEST123");
	});

	it.each(malformedConfigurations)("names the config parse without echoing the value %#", async (value) => {
		const { send, calls, failures } = fixture({ value });
		assert(send);
		await send(event);
		expect(calls).toEqual([]);
		expect(failures).toEqual([{ stage: "config-parse", eventName: "PageView", timedOut: false }]);
	});

	it.each([
		"https://other.example/article-to-epub",
		"https://other.example/",
		appOrigin,
		`${appOrigin}/?url=private`,
		`${appOrigin}/#private`,
		`${appOrigin}/queue/private`,
		`${appOrigin}/article-to-epub?url=private`,
		`${appOrigin}/signup`,
		"https://other.example/blog/turn-a-web-page-into-an-epub",
		`${guideUrl}?utm_source=private`,
		`${guideUrl}#private`,
		`${guideUrl}/`,
		`${appOrigin}/blog/other`,
	])("does not transmit unexpected event sources %#", async (eventSourceUrl) => {
		const { send, calls, reads } = fixture();
		assert(send);
		await send({ ...event, eventSourceUrl });
		expect(calls).toEqual([]);
		expect(reads).toEqual([]);
	});

	it("names the parameter read and the error's name when SSM fails", async () => {
		const { send, failures, calls } = fixture({
			getParameter: async () => { throw namedError({ name: "AccessDeniedException", message: secretText }); },
		});
		assert(send);
		await send(event);
		expect(calls).toEqual([]);
		expect(failures).toEqual([
			{ stage: "parameter-read", eventName: "PageView", timedOut: false, errorName: "AccessDeniedException" },
		]);
	});

	it.each(invalidParameters)("names an invalid parameter %#", async (result) => {
		const { send, failures, calls } = fixture({ getParameter: async () => result });
		assert(send);
		await send(event);
		expect(calls).toEqual([]);
		expect(failures).toEqual([{ stage: "parameter-invalid", eventName: "PageView", timedOut: false }]);
	});

	it("names the request and the network code when the connection fails", async () => {
		const { send, failures } = fixture({
			request: async () => { throw namedError({ name: "TypeError", message: "fetch failed", cause: { code: "ECONNRESET" } }); },
		});
		assert(send);
		await send(event);
		expect(failures).toEqual([
			{ stage: "request", eventName: "PageView", timedOut: false, errorName: "TypeError", networkCode: "ECONNRESET" },
		]);
	});

	it.each(unusableIdentifiers)("omits an error name or network code that is not a plain identifier %#", async ({ thrown, details }) => {
		const { send, failures } = fixture({ request: async () => { throw thrown; } });
		assert(send);
		await send(event);
		expect(failures).toEqual([{ stage: "request", eventName: "PageView", timedOut: false, ...details }]);
	});

	it("adds no error detail when something other than an Error is thrown", async () => {
		const { send, failures } = fixture({ request: () => Promise.reject({ name: "TypeError", cause: { code: "ECONNRESET" } }) });
		assert(send);
		await send(event);
		expect(failures).toEqual([{ stage: "request", eventName: "PageView", timedOut: false }]);
	});

	it("reports the deadline when Meta has not answered in 1500 ms", async () => {
		const { send, failures } = fixture({
			request: ({ signal }) => new Promise((_resolve, reject) => {
				assert(signal);
				signal.addEventListener("abort", () => reject(namedError({ name: signal.reason.name, message: signal.reason.message })));
			}),
		});
		assert(send);
		await send(event);
		expect(failures).toEqual([{ stage: "request", eventName: "PageView", timedOut: true, errorName: "TimeoutError" }]);
	});

	it("names the HTTP status and Meta's error code, subcode and type when Meta refuses", async () => {
		const { send, failures } = fixture({ request: async () => refusal() });
		assert(send);
		await send(event);
		expect(failures).toEqual([{
			stage: "http-status",
			eventName: "PageView",
			timedOut: false,
			status: 400,
			metaErrorCode: 190,
			metaErrorSubcode: 463,
			metaErrorType: "OAuthException",
		}]);
	});

	it.each(unusableRefusals)("keeps only the status when a refusal has no usable error %#", async ({ status, respond }) => {
		const { send, failures } = fixture({ request: async () => respond() });
		assert(send);
		await send(event);
		expect(failures).toEqual([{ stage: "http-status", eventName: "PageView", timedOut: false, status }]);
	});

	it.each(unacceptedResponses)("names the response body when a 200 does not accept one event %#", async (respond) => {
		const { send, failures } = fixture({ request: async () => respond() });
		assert(send);
		await send(event);
		expect(failures).toEqual([{ stage: "response-body", eventName: "PageView", timedOut: false, status: 200 }]);
	});

	const failing: Array<{ params: Parameters<typeof fixture>[0]; input?: Partial<MetaConversion> }> = [
		{ params: {}, input: { eventSourceUrl: `${appOrigin}/?url=${encodeURIComponent(secretText)}` } },
		{ params: { getParameter: async () => { throw namedError({ name: "AccessDeniedException", message: secretText }); } } },
		{ params: { getParameter: async () => { throw namedError({ name: secretText, message: secretText, cause: { code: secretText } }); } } },
		...invalidParameters.map((result) => ({ params: { getParameter: async () => result } })),
		...malformedConfigurations.map((value) => ({ params: { value } })),
		...unusableIdentifiers.map(({ thrown }) => ({ params: { request: async () => { throw thrown; } } })),
		{ params: { request: () => Promise.reject(secretText) } },
		{ params: { request: async () => refusal() } },
		...unusableRefusals.map(({ respond }) => ({ params: { request: async () => respond() } })),
		...unacceptedResponses.map((respond) => ({ params: { request: async () => respond() } })),
	];

	it.each(failing)("never logs the token, the parameter value, the click id, the address or the user agent on any failure %#", async ({ params, input }) => {
		const { send, failures } = fixture(params);
		assert(send);
		await send({ ...event, ...input });
		expect(failures).toHaveLength(1);
		const logged = JSON.stringify(failures);
		for (const secret of secrets) {
			expect(logged).not.toContain(secret);
			expect(logged).not.toContain(JSON.stringify(secret).slice(1, -1));
		}
		expect([
			"stage", "eventName", "timedOut", "status", "metaErrorCode", "metaErrorSubcode", "metaErrorType", "errorName", "networkCode",
		]).toEqual(expect.arrayContaining(Object.keys(failures[0])));
	});
});
