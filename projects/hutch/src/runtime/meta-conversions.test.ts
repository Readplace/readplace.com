import assert from "node:assert/strict";
import type { GetParameterCommand } from "@aws-sdk/client-ssm";
import { initSendMetaConversion, type MetaConversion } from "./meta-conversions";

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
function fixture(params: {
	enabled?: boolean;
	value?: string;
	request?: () => Promise<Response>;
	ssmError?: Error;
} = {}) {
	const calls: Array<{ url: string; init: RequestInit }> = [];
	const reads: Array<{ command: GetParameterCommand; signal: AbortSignal }> = [];
	const errors: string[] = [];
	const send = initSendMetaConversion({
		enabled: params.enabled ?? true,
		appOrigin,
		getParameter: async (command, signal) => {
			reads.push({ command, signal });
			if (params.ssmError) throw params.ssmError;
			return { Parameter: { Type: "SecureString", Value: params.value ?? JSON.stringify(credentials) } };
		},
		fetch: async (url, init) => {
			calls.push({ url, init });
			if (params.request) return params.request();
			return Response.json({ events_received: 1 }, { status: 200 });
		},
		logError: (message) => errors.push(message),
	});
	return { calls, reads, send, errors };
}

describe("Meta Conversions API", () => {
	it("has no sender when disabled", () => {
		const { send, calls, reads } = fixture({ enabled: false });
		expect(send).toBeUndefined();
		expect(calls).toEqual([]);
		expect(reads).toEqual([]);
	});

	it.each<MetaConversion["eventName"]>(["PageView", "EpubReady", "EpubDownloaded", "CompleteRegistration"])("sends only the allowed fields for %s under one deadline", async (eventName) => {
		const { send, calls, reads, errors } = fixture();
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
		expect(errors).toEqual([]);
	});

	it.each([guideUrl, `${appOrigin}/`])("allows the exact PageView source %s", async (eventSourceUrl) => {
		const { send, calls, errors } = fixture();
		assert(send);
		await send({ ...event, eventSourceUrl });
		expect(errors).toEqual([]);
		expect(calls).toHaveLength(1);
		const { body } = calls[0].init;
		assert(typeof body === "string");
		expect(JSON.parse(body).data).toEqual([expect.objectContaining({ event_name: "PageView", event_source_url: eventSourceUrl })]);
	});

	it.each<MetaConversion["eventName"]>(["EpubReady", "EpubDownloaded", "CompleteRegistration"])("refuses the guide and root as %s sources before reading credentials", async (eventName) => {
		const { send, calls, reads } = fixture();
		assert(send);
		await send({ ...event, eventName, eventSourceUrl: guideUrl });
		await send({ ...event, eventName, eventSourceUrl: `${appOrigin}/` });
		expect(reads).toEqual([]);
		expect(calls).toEqual([]);
	});

	it("omits click identifiers, referrers and reader details for a conversion without a Meta click", async () => {
		const { send, calls, errors } = fixture();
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
		expect(errors).toEqual([]);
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

	it.each(["", "{", "{}", JSON.stringify({ ...credentials, datasetId: "../abc" }), JSON.stringify({ ...credentials, testEventCod: "typo" })])("rejects malformed configuration %# before transmitting", async (value) => {
		const { send, calls, errors } = fixture({ value });
		assert(send);
		await send(event);
		expect(calls).toEqual([]);
		expect(errors).toEqual(["Meta conversion delivery failed"]);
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

	it("rejects plaintext parameters", async () => {
		const logError = jest.fn();
		const fetch = jest.fn();
		const send = initSendMetaConversion({
			enabled: true, appOrigin, logError, fetch,
			getParameter: async () => ({ Parameter: { Type: "String", Value: JSON.stringify(credentials) } }),
		});
		assert(send);
		await send(event);
		expect(fetch).not.toHaveBeenCalled();
		expect(logError).toHaveBeenCalledWith("Meta conversion delivery failed");
	});

	it("keeps SSM errors private and returns control to the reader", async () => {
		const { send, errors, calls } = fixture({ ssmError: new Error("private") });
		assert(send);
		await send(event);
		expect(calls).toEqual([]);
		expect(errors).toEqual(["Meta conversion delivery failed"]);
	});

	it.each([
		async () => Response.json({ error: "secret" }, { status: 400 }),
		async () => Response.json({ events_received: 0 }, { status: 200 }),
		async () => new Response("private", { status: 200 }),
		async () => { throw new Error("private timeout detail"); },
	])("keeps provider failures private and returns control to the reader %#", async (request) => {
		const { send, errors } = fixture({ request });
		assert(send);
		await send(event);
		expect(errors).toEqual(["Meta conversion delivery failed"]);
	});
});
