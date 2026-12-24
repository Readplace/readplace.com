import assert from "node:assert/strict";
import { documentLandingPageFailure, rejectDocumentLandingPage } from "./document-landing-page";
import { withResolvedUrl } from "./follow-redirects";
import { createCrawlBudget } from "./crawl-budget";
import { CurlFetchFailure } from "./curl-fetch";
import { type LadderFailureDisposition, type Leg, type LegAttempt, type LegFetch, runTransportLadder } from "./transport-ladder";
import { TransportLadderFailure } from "./transport-ladder-failure";

function tarpit(): LegFetch {
	return (_url, init) =>
		new Promise((_resolve, reject) => {
			init.deadline.signal.addEventListener("abort", () => reject(init.deadline.signal.reason), { once: true });
		});
}

function answers(status: number, body = "ok"): LegFetch {
	return async () => new Response(body, { status });
}

function budgetOf(totalMs: number, now: () => number = () => Date.now()) {
	return createCrawlBudget({ signal: new AbortController().signal, totalMs, now });
}

function ladderOf(legs: readonly Leg[], attempts: LegAttempt[]) {
	return runTransportLadder({ rejectDocumentLandingPage, legs, logAttempt: (attempt) => attempts.push(attempt), logLadderFailure: () => {}, now: () => Date.now() });
}

it("applies the injected document validation before accepting a transport response", async () => {
	const response = new Response("article", { status: 200 });
	const rejection = new Error("document validation rejected this response");
	const validateDocument = jest.fn(async (_url: string, _response: Response) => { throw rejection; });
	const ladder = runTransportLadder({
		legs: [{ name: "primary", maxRunMs: 100, fetch: async () => response }],
		rejectDocumentLandingPage: validateDocument,
		logAttempt: () => {},
		logLadderFailure: () => {},
		now: Date.now,
	});
	const url = "https://publisher.example/article";
	await expect(ladder(url, { headers: {}, budget: budgetOf(1000) })).rejects.toMatchObject({ cause: rejection });
	expect(validateDocument).toHaveBeenCalledWith(url, response);
});

describe("runTransportLadder", () => {
	it("returns the first leg's answer and never opens a later transport", async () => {
		const h2 = jest.fn<ReturnType<LegFetch>, Parameters<LegFetch>>();
		const curl = jest.fn<ReturnType<LegFetch>, Parameters<LegFetch>>();
		const attempts: LegAttempt[] = [];
		const ladder = ladderOf(
			[
				{ name: "primary", maxRunMs: 50, fetch: answers(200) },
				{ name: "h2", maxRunMs: 20, fetch: h2 },
				{ name: "curl", maxRunMs: 30, fetch: curl },
			],
			attempts,
		);

		const response = await ladder("https://example.com", { headers: {}, budget: budgetOf(500) });

		expect(response.status).toBe(200);
		expect(h2).not.toHaveBeenCalled();
		expect(curl).not.toHaveBeenCalled();
		expect(attempts.map((a) => [a.leg, a.outcome])).toEqual([["primary", "answered"]]);
	});

	it("reaches the last leg when every earlier leg stalls for its whole deadline", async () => {
		const attempts: LegAttempt[] = [];
		const budget = budgetOf(400);
		const ladder = ladderOf(
			[
				{ name: "primary", maxRunMs: 40, fetch: tarpit() },
				{ name: "h2", maxRunMs: 20, fetch: tarpit() },
				{ name: "curl", maxRunMs: 30, fetch: answers(200, "rescued") },
			],
			attempts,
		);

		const startedAt = Date.now();
		const response = await ladder("https://example.com", { headers: {}, budget });

		expect(await response.text()).toBe("rescued");
		expect(attempts.map((a) => [a.leg, a.outcome])).toEqual([
			["primary", "escalated"],
			["h2", "escalated"],
			["curl", "answered"],
		]);
		expect(Date.now() - startedAt).toBeLessThan(400);
	});

	it("gives each leg its declared share of the budget rather than letting the first take it all", async () => {
		const attempts: LegAttempt[] = [];
		const ladder = ladderOf(
			[
				{ name: "primary", maxRunMs: 50, fetch: tarpit() },
				{ name: "h2", maxRunMs: 30, fetch: answers(200) },
				{ name: "curl", maxRunMs: 20, fetch: answers(200) },
			],
			attempts,
		);

		await ladder("https://example.com", { headers: {}, budget: budgetOf(100, () => 1000) });

		expect(attempts[0]?.error).toBe("leg produced no response within 50ms");
	});

	it("still reaches the last leg when the caller's budget is far smaller than the declared legs", async () => {
		const attempts: LegAttempt[] = [];
		const ladder = ladderOf(
			[
				{ name: "primary", maxRunMs: 25_000, fetch: tarpit() },
				{ name: "h2", maxRunMs: 2000, fetch: tarpit() },
				{ name: "curl", maxRunMs: 3000, fetch: answers(200, "rescued") },
			],
			attempts,
		);

		const response = await ladder("https://example.com", { headers: {}, budget: budgetOf(150) });

		expect(await response.text()).toBe("rescued");
		expect(attempts.map((a) => a.leg)).toEqual(["primary", "h2", "curl"]);
	});

	it.each([400, 402, 403, 419])("escalates a block-class %i to the next transport", async (status) => {
		const attempts: LegAttempt[] = [];
		const ladder = ladderOf(
			[
				{ name: "primary", maxRunMs: 50, fetch: answers(status, "challenge") },
				{ name: "h2", maxRunMs: 20, fetch: answers(200, "through") },
			],
			attempts,
		);

		const response = await ladder("https://example.com", { headers: {}, budget: budgetOf(500) });

		expect(await response.text()).toBe("through");
		expect(attempts.map((a) => [a.leg, a.outcome, a.status])).toEqual([
			["primary", "escalated", status],
			["h2", "answered", 200],
		]);
	});

	it.each([
		{ status: 202, action: "challenge" },
		{ status: 200, action: "challenge" },
		{ status: 202, action: "captcha" },
		{ status: 200, action: "captcha" },
	])("escalates an AWS WAF $action served as HTTP $status", async ({ status, action }) => {
		const challenged = new Response("verification required", {
			status,
			headers: { "x-amzn-waf-action": action },
		});
		const drainedBeforeRecovery: boolean[] = [];
		const attempts: LegAttempt[] = [];
		const ladder = ladderOf(
			[
				{ name: "primary", maxRunMs: 50, fetch: async () => challenged },
				{
					name: "h2",
					maxRunMs: 20,
					fetch: async () => {
						drainedBeforeRecovery.push(challenged.bodyUsed);
						return new Response("article", { status: 200 });
					},
				},
			],
			attempts,
		);

		const response = await ladder("https://example.com", { headers: {}, budget: budgetOf(500) });

		expect(await response.text()).toBe("article");
		expect(drainedBeforeRecovery).toEqual([true]);
		expect(attempts.map((attempt) => [attempt.leg, attempt.outcome, attempt.status])).toEqual([
			["primary", "escalated", status],
			["h2", "answered", 200],
		]);
	});

	it("returns an exhausted AWS WAF response with its final URL, headers and body", async () => {
		const challenge = new Response("verification required", {
			status: 202,
			headers: { "x-amzn-waf-action": "challenge" },
		});
		Object.defineProperty(challenge, "url", { value: "https://publisher.example/article" });
		const attempts: LegAttempt[] = [];
		const ladder = ladderOf([{ name: "primary", maxRunMs: 50, fetch: async () => challenge }], attempts);

		const response = await ladder("https://wrapper.example/link", { headers: {}, budget: budgetOf(500) });

		expect(response.status).toBe(202);
		expect(response.url).toBe("https://publisher.example/article");
		expect(response.headers.get("x-amzn-waf-action")).toBe("challenge");
		expect(await response.text()).toBe("verification required");
		expect(attempts.map((attempt) => attempt.outcome)).toEqual(["escalated"]);
	});

	it("returns an ordinary HTTP 202 without opening another transport", async () => {
		const attempts: LegAttempt[] = [];
		const ladder = ladderOf(
			[
				{ name: "primary", maxRunMs: 50, fetch: answers(202, "accepted article") },
				{ name: "h2", maxRunMs: 20, fetch: answers(200, "other article") },
			],
			attempts,
		);

		const response = await ladder("https://example.com", { headers: {}, budget: budgetOf(500) });

		expect(response.status).toBe(202);
		expect(await response.text()).toBe("accepted article");
		expect(attempts.map((attempt) => [attempt.leg, attempt.outcome])).toEqual([["primary", "answered"]]);
	});

	it("rescues a link the h2 leg answers 400 by opening curl", async () => {
		const attempts: LegAttempt[] = [];
		const ladder = ladderOf(
			[
				{ name: "primary", maxRunMs: 50, fetch: answers(403) },
				{ name: "h2", maxRunMs: 20, fetch: answers(400) },
				{ name: "curl", maxRunMs: 30, fetch: answers(200, "rescued") },
			],
			attempts,
		);

		const response = await ladder("https://example.com", { headers: {}, budget: budgetOf(500) });

		expect(await response.text()).toBe("rescued");
		expect(attempts.map((a) => [a.leg, a.outcome, a.status])).toEqual([
			["primary", "escalated", 403],
			["h2", "escalated", 400],
			["curl", "answered", 200],
		]);
	});

	it("returns the origin's own 400 when every transport gets one", async () => {
		const attempts: LegAttempt[] = [];
		const ladder = ladderOf(
			[
				{ name: "primary", maxRunMs: 50, fetch: answers(400) },
				{ name: "h2", maxRunMs: 20, fetch: answers(400) },
				{ name: "curl", maxRunMs: 30, fetch: answers(400) },
			],
			attempts,
		);

		const response = await ladder("https://example.com", { headers: {}, budget: budgetOf(500) });

		expect(response.status).toBe(400);
	});

	it("answers a 401 from the first leg and never opens a later transport", async () => {
		const h2 = jest.fn<ReturnType<LegFetch>, Parameters<LegFetch>>();
		const curl = jest.fn<ReturnType<LegFetch>, Parameters<LegFetch>>();
		const attempts: LegAttempt[] = [];
		const ladder = ladderOf(
			[
				{ name: "primary", maxRunMs: 50, fetch: answers(401, "sign in") },
				{ name: "h2", maxRunMs: 20, fetch: h2 },
				{ name: "curl", maxRunMs: 30, fetch: curl },
			],
			attempts,
		);

		const response = await ladder("https://example.com", { headers: {}, budget: budgetOf(500) });

		expect(response.status).toBe(401);
		expect(h2).not.toHaveBeenCalled();
		expect(curl).not.toHaveBeenCalled();
		expect(attempts.map((a) => [a.leg, a.outcome, a.status])).toEqual([["primary", "answered", 401]]);
	});

	it("abandons the ladder when the caller gives up mid-leg", async () => {
		const controller = new AbortController();
		const curl = jest.fn<ReturnType<LegFetch>, Parameters<LegFetch>>();
		const attempts: LegAttempt[] = [];
		const budget = createCrawlBudget({ signal: controller.signal, totalMs: 500, now: () => Date.now() });
		const ladder = ladderOf(
			[
				{ name: "primary", maxRunMs: 50, fetch: tarpit() },
				{ name: "curl", maxRunMs: 30, fetch: curl },
			],
			attempts,
		);

		setTimeout(() => controller.abort(new Error("caller gave up")), 5);
		await expect(ladder("https://example.com", { headers: {}, budget })).rejects.toThrow("caller gave up");
		expect(curl).not.toHaveBeenCalled();
		expect(attempts.map((a) => [a.leg, a.outcome])).toEqual([["primary", "abandoned"]]);
	});

	it.each(["ENOTFOUND", "ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH"])(
		"abandons the ladder on a %s network error instead of retrying the same failure",
		async (code) => {
			const curl = jest.fn<ReturnType<LegFetch>, Parameters<LegFetch>>();
			const attempts: LegAttempt[] = [];
			const ladder = ladderOf(
				[
					{
						name: "primary",
						maxRunMs: 50,
						fetch: async () => {
							throw Object.assign(new Error(`connect ${code}`), { code });
						},
					},
					{ name: "curl", maxRunMs: 30, fetch: curl },
				],
				attempts,
			);

			await expect(ladder("https://example.com", { headers: {}, budget: budgetOf(500) })).rejects.toThrow(code);
			expect(curl).not.toHaveBeenCalled();
			expect(attempts.map((a) => a.outcome)).toEqual(["abandoned"]);
		},
	);

	it("escalates past a non-Error rejection", async () => {
		const attempts: LegAttempt[] = [];
		const ladder = ladderOf(
			[
				{
					name: "primary",
					maxRunMs: 50,
					fetch: async () => {
						throw "string-error";
					},
				},
				{ name: "curl", maxRunMs: 30, fetch: answers(200, "recovered") },
			],
			attempts,
		);

		const response = await ladder("https://example.com", { headers: {}, budget: budgetOf(500) });

		expect(await response.text()).toBe("recovered");
		expect(attempts[0]?.error).toBe("string-error");
	});

	it("keeps original errors separate from previous transport attempts", async () => {
		const primaryError = new Error("primary died");
		const curlError = new Error("curl died");
		const attempts: LegAttempt[] = [];
		const ladder = ladderOf(
			[
				{
					name: "primary",
					maxRunMs: 50,
					fetch: async () => {
						throw primaryError;
					},
				},
				{
					name: "curl",
					maxRunMs: 30,
					fetch: async () => {
						throw curlError;
					},
				},
			],
			attempts,
		);

		await expect(ladder("https://example.com", { headers: {}, budget: budgetOf(500) })).rejects.toMatchObject({
			cause: curlError, previousErrors: [primaryError], retryDisposition: "unclassified",
		});
		expect(curlError.cause).toBeUndefined();
	});

	it("opens no transport at all when the caller has already given up", async () => {
		const controller = new AbortController();
		controller.abort(new Error("caller gave up first"));
		const primary = jest.fn<ReturnType<LegFetch>, Parameters<LegFetch>>();
		const attempts: LegAttempt[] = [];
		const budget = createCrawlBudget({ signal: controller.signal, totalMs: 500, now: () => Date.now() });
		const ladder = ladderOf([{ name: "primary", maxRunMs: 50, fetch: primary }], attempts);

		await expect(ladder("https://example.com", { headers: {}, budget })).rejects.toThrow("caller gave up first");
		expect(primary).not.toHaveBeenCalled();
		expect(attempts).toEqual([]);
	});

	it("returns the last block-class response when every leg is blocked", async () => {
		const attempts: LegAttempt[] = [];
		const ladder = ladderOf(
			[
				{ name: "primary", maxRunMs: 50, fetch: answers(403, "first") },
				{ name: "curl", maxRunMs: 30, fetch: answers(429, "last") },
			],
			attempts,
		);

		const response = await ladder("https://example.com", { headers: {}, budget: budgetOf(500) });

		expect(response.status).toBe(429);
		expect(attempts.map((a) => a.outcome)).toEqual(["escalated", "escalated"]);
	});

	it("returns the blocked answer with its body, status, headers and url still readable", async () => {
		const captcha = new Response("<title>CAPTCHA</title>", { status: 429, headers: { "content-type": "text/html" } });
		Object.defineProperty(captcha, "url", { value: "https://archive.li/abc" });
		const ladder = ladderOf([{ name: "primary", maxRunMs: 50, fetch: async () => captcha }], []);

		const response = await ladder("https://archive.ph/abc", { headers: {}, budget: budgetOf(500) });

		expect(response.status).toBe(429);
		expect(response.headers.get("content-type")).toBe("text/html");
		expect(response.url).toBe("https://archive.li/abc");
		expect(await response.text()).toBe("<title>CAPTCHA</title>");
	});

	it("returns an earlier leg's block-class response when every later leg only times out", async () => {
		const attempts: LegAttempt[] = [];
		const ladder = ladderOf(
			[
				{ name: "primary", maxRunMs: 50, fetch: answers(403, "challenge") },
				{ name: "h2", maxRunMs: 20, fetch: tarpit() },
				{ name: "curl", maxRunMs: 20, fetch: tarpit() },
			],
			attempts,
		);

		const response = await ladder("https://example.com", { headers: {}, budget: budgetOf(500) });

		expect(response.status).toBe(403);
		expect(attempts.map((a) => [a.leg, a.status])).toEqual([
			["primary", 403],
			["h2", undefined],
			["curl", undefined],
		]);
	});

	it("returns a later leg's block-class response when an earlier leg times out", async () => {
		const attempts: LegAttempt[] = [];
		const ladder = ladderOf(
			[
				{ name: "primary", maxRunMs: 20, fetch: tarpit() },
				{ name: "curl", maxRunMs: 50, fetch: answers(429, "slow down") },
			],
			attempts,
		);

		const response = await ladder("https://example.com", { headers: {}, budget: budgetOf(500) });

		expect(response.status).toBe(429);
		expect(attempts.map((a) => [a.leg, a.status])).toEqual([
			["primary", undefined],
			["curl", 429],
		]);
	});

	it("quotes the unlocker's error codes on the attempt it logged, so a discarded gateway answer stays attributable", async () => {
		const attempts: LegAttempt[] = [];
		const refused: LegFetch = async () =>
			new Response("Navigation failed", {
				status: 502,
				headers: { "x-brd-err-code": "policy_20050", "x-brd-error-code": "net_err_tunnel" },
			});
		const ladder = ladderOf([{ name: "primary", maxRunMs: 50, fetch: refused }], attempts);

		const response = await ladder("https://example.com", { headers: {}, budget: budgetOf(500) });

		expect(response.status).toBe(502);
		expect(attempts.map((a) => [a.outcome, a.status, a.unlockerError])).toEqual([
			["answered", 502, { "x-brd-err-code": "policy_20050", "x-brd-error-code": "net_err_tunnel" }],
		]);
	});
});

it("continues beyond a connection refusal after receiving a 429", async () => {
	const attempts: LegAttempt[] = [];
	const ladder = ladderOf([
		{ name: "primary", maxRunMs: 50, fetch: answers(429, "slow down") },
		{ name: "h2", maxRunMs: 20, fetch: async () => { throw Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" }); } },
		{ name: "curl", maxRunMs: 30, fetch: answers(200, "recovered article") },
	], attempts);
	expect(await (await ladder("https://example.com", { headers: {}, budget: budgetOf(500) })).text()).toBe("recovered article");
	expect(attempts.map(({ leg, outcome }) => [leg, outcome])).toEqual([["primary", "escalated"], ["h2", "escalated"], ["curl", "answered"]]);
});

it("returns the block answer when the origin refuses to negotiate HTTP/2, so the save reaches the render crawl", async () => {
	const alpnRefused = Object.assign(new Error("The pending stream has been canceled (caused by: SSL routines:tls_parse_stoc_alpn:bad extension)"), {
		code: "ERR_HTTP2_STREAM_CANCEL",
		cause: Object.assign(new Error("SSL routines:tls_parse_stoc_alpn:bad extension"), { code: "ERR_SSL_BAD_EXTENSION", library: "SSL routines", reason: "bad extension" }),
	});
	const attempts: LegAttempt[] = [];
	const ladder = ladderOf([
		{ name: "primary", maxRunMs: 50, fetch: answers(403, "forbidden") },
		{ name: "h2", maxRunMs: 20, fetch: async () => { throw alpnRefused; } },
		{ name: "curl", maxRunMs: 30, fetch: answers(403, "forbidden") },
	], attempts);

	const response = await ladder("https://example.com", { headers: {}, budget: budgetOf(500) });

	expect(response.status).toBe(403);
	expect(attempts.map((attempt) => [attempt.leg, attempt.outcome, attempt.failure?.classification])).toEqual([
		["primary", "escalated", undefined],
		["h2", "escalated", "recoverable"],
		["curl", "escalated", undefined],
	]);
});

it.each([
	Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" }),
	Object.assign(new Error("connection timed out"), { code: "UND_ERR_CONNECT_TIMEOUT" }),
	Object.assign(new Error("leg timed out"), { name: "TimeoutError" }),
	new Error("HTTP/2 RST_STREAM INTERNAL_ERROR"),
])("classifies a transport's own operational failure as recoverable: %s", async (error) => {
	const ladder = ladderOf([{ name: "primary", maxRunMs: 50, fetch: async () => { throw error; } }], []);
	await expect(ladder("https://example.com", { headers: {}, budget: budgetOf(500) })).rejects.toMatchObject({
		cause: error, previousErrors: [], retryDisposition: "recoverable",
	});
});

it.each([true, false])("keeps mixed unknown/network failures unclassified (unknown first: %s)", async (unknownFirst) => {
	const unknown = new Error("programming failure");
	const network = new TypeError("fetch failed", { cause: Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" }) });
	const errors = unknownFirst ? [unknown, network] : [network, unknown];
	const ladder = ladderOf(errors.map((error) => ({ name: "primary", maxRunMs: 50, fetch: async () => { throw error; } })), []);
	await expect(ladder("https://example.com", { headers: {}, budget: budgetOf(500) })).rejects.toMatchObject({
		retryDisposition: "unclassified", cause: errors[1], previousErrors: [errors[0]],
	});
	expect(unknown.cause).toBeUndefined();
});

it("does not preserve a 429 when an earlier unknown failure precedes a terminal network failure", async () => {
	const ladder = ladderOf([
		{ name: "primary", maxRunMs: 50, fetch: async () => { throw new Error("programming failure"); } },
		{ name: "h2", maxRunMs: 20, fetch: answers(429) },
		{ name: "curl", maxRunMs: 30, fetch: async () => { throw Object.assign(new Error("refused"), { code: "ECONNREFUSED" }); } },
	], []);
	await expect(ladder("https://example.com", { headers: {}, budget: budgetOf(500) })).rejects.toMatchObject({ retryDisposition: "unclassified" });
});

it("does not hide an unknown failure behind a later block response after receiving a 429", async () => {
	const ladder = ladderOf([
		{ name: "primary", maxRunMs: 50, fetch: answers(429) },
		{ name: "h2", maxRunMs: 20, fetch: answers(403) },
		{ name: "curl", maxRunMs: 30, fetch: async () => { throw new Error("programming failure"); } },
	], []);
	await expect(ladder("https://example.com", { headers: {}, budget: budgetOf(500) })).rejects.toMatchObject({ retryDisposition: "unclassified" });
});

it("keeps the 429 readable on its failure when HTTP/2 refuses to negotiate and curl rejects the certificate chain", async () => {
	const alpnRefused = Object.assign(new Error("The pending stream has been canceled (caused by: SSL routines:tls_parse_stoc_alpn:bad extension)"), {
		code: "ERR_HTTP2_STREAM_CANCEL",
		cause: Object.assign(new Error("SSL routines:tls_parse_stoc_alpn:bad extension"), { code: "ERR_SSL_BAD_EXTENSION", library: "SSL routines", reason: "bad extension" }),
	});
	const untrustedChain = new CurlFetchFailure({
		url: "https://publisher.example/report.pdf",
		error: Object.assign(new Error("curl: (60) SSL certificate problem: self signed certificate in certificate chain"), { code: 60 }),
	});
	const ladder = ladderOf([
		{ name: "primary", maxRunMs: 50, fetch: answers(429, "slow down") },
		{ name: "h2", maxRunMs: 20, fetch: async () => { throw alpnRefused; } },
		{ name: "curl", maxRunMs: 30, fetch: async () => { throw untrustedChain; } },
	], []);

	const failure = await ladder("https://publisher.example/report.pdf", { headers: {}, budget: budgetOf(500) }).catch((error: unknown) => error);

	assert(failure instanceof TransportLadderFailure, "the ladder rejects with its typed failure");
	expect(failure.cause).toBe(untrustedChain);
	expect(failure.escalatedResponse?.status).toBe(429);
	expect(await failure.escalatedResponse?.text()).toBe("slow down");
});

it("marks a non-Error exhausted rejection unclassified", async () => {
	const ladder = ladderOf([{ name: "primary", maxRunMs: 50, fetch: async () => { throw "broken transport"; } }], []);
	await expect(ladder("https://example.com", { headers: {}, budget: budgetOf(500) })).rejects.toMatchObject({
		message: "broken transport", cause: "broken transport", retryDisposition: "unclassified",
	});
});

it("propagates an explicit abort even when it carries a block signature", async () => {
	const aborted = Object.assign(new Error("RST_STREAM cancelled"), { name: "AbortError" });
	const ladder = ladderOf([{ name: "primary", maxRunMs: 50, fetch: async () => { throw aborted; } }], []);
	await expect(ladder("https://example.com", { headers: {}, budget: budgetOf(500) })).rejects.toBe(aborted);
});

it("exposes a typed failure without modifying a reused error's cause", async () => {
	const root = Object.assign(new Error("refused"), { code: "ECONNREFUSED" });
	const reused = new Error("wrapped refusal", { cause: root });
	const ladder = ladderOf([
		{ name: "primary", maxRunMs: 50, fetch: async () => { throw reused; } },
		{ name: "curl", maxRunMs: 20, fetch: async () => { throw reused; } },
	], []);
	for (let i = 0; i < 2; i++) {
		await expect(ladder("https://example.com", { headers: {}, budget: budgetOf(500) })).rejects.toBeInstanceOf(TransportLadderFailure);
	}
	expect(reused.cause).toBe(root);
});

const ciaUrl = "https://www.cia.gov/readingroom/docs/report.pdf";
const ciaHomepage: LegFetch = async () => withResolvedUrl(new Response("<html>homepage</html>", { headers: { "content-type": "text/html" } }), "https://www.cia.gov/readingroom/");
it("recovers a CIA PDF through curl after two misleading HTTP 200 homepages", async () => {
	const attempts: LegAttempt[] = [];
	const fetchIt = ladderOf([
		{ name: "primary", maxRunMs: 100, fetch: ciaHomepage },
		{ name: "h2", maxRunMs: 100, fetch: ciaHomepage },
		{ name: "curl", maxRunMs: 100, fetch: answers(200, "%PDF-1.7") },
	], attempts);
	expect(await (await fetchIt(ciaUrl, { headers: {}, budget: budgetOf(1000) })).text()).toBe("%PDF-1.7");
	expect(attempts.map(a => a.outcome)).toEqual(["escalated", "escalated", "answered"]);
});
it("fails when every CIA transport returns the homepage", async () => {
	const fetchIt = ladderOf([{ name: "primary", maxRunMs: 100, fetch: ciaHomepage }], []);
	await expect(fetchIt(ciaUrl, { headers: {}, budget: budgetOf(1000) })).rejects.toBeInstanceOf(TransportLadderFailure);
});
it("reports a wrong-document failure after trying each CIA transport once when all return the homepage", async () => {
	const attempts: LegAttempt[] = [];
	const primary = jest.fn(ciaHomepage);
	const h2 = jest.fn(ciaHomepage);
	const curl = jest.fn(ciaHomepage);
	const fetchIt = ladderOf([
		{ name: "primary", maxRunMs: 100, fetch: primary },
		{ name: "h2", maxRunMs: 100, fetch: h2 },
		{ name: "curl", maxRunMs: 100, fetch: curl },
	], attempts);
	const failure = await fetchIt(ciaUrl, { headers: {}, budget: budgetOf(1000) }).catch((error: unknown) => error);
	expect(documentLandingPageFailure(failure)).toMatchObject({ requestedUrl: ciaUrl, landingPageUrl: "https://www.cia.gov/readingroom/" });
	expect([primary, h2, curl].map(leg => leg.mock.calls.length)).toEqual([1, 1, 1]);
	expect(attempts.map(a => a.outcome)).toEqual(["escalated", "escalated", "escalated"]);
});
it("accepts a CIA PDF on the first transport", async () => {
	const attempts: LegAttempt[] = [];
	const fetchIt = ladderOf([
		{ name: "primary", maxRunMs: 100, fetch: async () => withResolvedUrl(new Response("%PDF-1.7", { status: 200, headers: { "content-type": "application/pdf" } }), ciaUrl) },
		{ name: "h2", maxRunMs: 100, fetch: ciaHomepage },
	], attempts);
	expect(await (await fetchIt(ciaUrl, { headers: {}, budget: budgetOf(1000) })).text()).toBe("%PDF-1.7");
	expect(attempts.map((a) => [a.leg, a.outcome])).toEqual([["primary", "answered"]]);
});
it("accepts the CIA reading-room homepage when it was the page requested", async () => {
	const attempts: LegAttempt[] = [];
	const fetchIt = ladderOf([
		{ name: "primary", maxRunMs: 100, fetch: ciaHomepage },
		{ name: "h2", maxRunMs: 100, fetch: ciaHomepage },
	], attempts);
	expect(await (await fetchIt("https://www.cia.gov/readingroom/", { headers: {}, budget: budgetOf(1000) })).text()).toBe("<html>homepage</html>");
	expect(attempts.map((a) => [a.leg, a.outcome])).toEqual([["primary", "answered"]]);
});

describe("runTransportLadder failure diagnostics", () => {
	function diagnosedLadderOf(legs: readonly Leg[]) {
		const attempts: LegAttempt[] = [];
		const dispositions: LadderFailureDisposition[] = [];
		const ladder = runTransportLadder({
			rejectDocumentLandingPage,
			legs,
			logAttempt: (attempt) => attempts.push(attempt),
			logLadderFailure: (disposition) => dispositions.push(disposition),
			now: () => Date.now(),
		});
		return { ladder, attempts, dispositions };
	}

	function throws(error: unknown): LegFetch {
		return async () => {
			throw error;
		};
	}

	const http2ProtocolError = () => Object.assign(new Error("Protocol error"), { code: "ERR_HTTP2_ERROR" });
	const curlStreamNotClosed = () =>
		new CurlFetchFailure({
			url: "https://publisher.example/article",
			error: Object.assign(new Error("curl: (92) HTTP/2 stream 1 was not closed cleanly: PROTOCOL_ERROR (err 1)"), { code: 92 }),
		});

	it("shows which leg vetoed the block handoff when an unknown primary failure precedes curl exit 92", async () => {
		const fetchFailed = new TypeError("fetch failed", {
			cause: Object.assign(new Error("other side closed"), { name: "SocketError", code: "UND_ERR_SOCKET" }),
		});
		const { ladder, attempts, dispositions } = diagnosedLadderOf([
			{ name: "primary", maxRunMs: 50, fetch: throws(fetchFailed) },
			{ name: "h2", maxRunMs: 30, fetch: throws(http2ProtocolError()) },
			{ name: "curl", maxRunMs: 30, fetch: throws(curlStreamNotClosed()) },
		]);

		await expect(ladder("https://publisher.example/article", { headers: {}, budget: budgetOf(500) })).rejects.toMatchObject({
			retryDisposition: "unclassified",
		});

		expect(attempts.map(({ leg, outcome, failure }) => ({ leg, outcome, failure }))).toEqual([
			{
				leg: "primary",
				outcome: "escalated",
				failure: { name: "TypeError", causes: [{ name: "SocketError", code: "UND_ERR_SOCKET" }], classification: "unclassified" },
			},
			{
				leg: "h2",
				outcome: "escalated",
				failure: { name: "Error", code: "ERR_HTTP2_ERROR", causes: [], classification: "block-class" },
			},
			{
				leg: "curl",
				outcome: "escalated",
				failure: { name: "Error", causes: [{ name: "Error" }], curlExitCode: 92, classification: "block-class" },
			},
		]);
		expect(dispositions).toEqual([
			{ retryDisposition: "unclassified", blockClass: false, failedLegs: 3, escalatedStatuses: [] },
		]);
	});

	it("reports a block-class aggregate when every leg failed recoverably and one carried a block signal", async () => {
		const { ladder, attempts, dispositions } = diagnosedLadderOf([
			{ name: "primary", maxRunMs: 50, fetch: throws(Object.assign(new Error("leg deadline"), { name: "TimeoutError" })) },
			{ name: "curl", maxRunMs: 30, fetch: throws(curlStreamNotClosed()) },
		]);

		await expect(ladder("https://publisher.example/article", { headers: {}, budget: budgetOf(500) })).rejects.toBeInstanceOf(
			TransportLadderFailure,
		);

		expect(attempts.map((attempt) => attempt.failure?.classification)).toEqual(["recoverable", "block-class"]);
		expect(dispositions).toEqual([
			{ retryDisposition: "recoverable", blockClass: true, failedLegs: 2, escalatedStatuses: [] },
		]);
	});

	it("reports the disposition when a terminal network error abandons the ladder", async () => {
		const { ladder, attempts, dispositions } = diagnosedLadderOf([
			{ name: "primary", maxRunMs: 50, fetch: throws(Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" })) },
		]);

		await expect(ladder("https://publisher.example/article", { headers: {}, budget: budgetOf(500) })).rejects.toThrow("ENOTFOUND");

		expect(attempts.map(({ outcome, failure }) => ({ outcome, failure }))).toEqual([
			{ outcome: "abandoned", failure: { name: "Error", code: "ENOTFOUND", causes: [], classification: "recoverable" } },
		]);
		expect(dispositions).toEqual([
			{ retryDisposition: "recoverable", blockClass: false, failedLegs: 1, escalatedStatuses: [] },
		]);
	});

	it("marks a forbidden destination as a hard stop and reports no aggregate", async () => {
		const forbidden = Object.assign(new Error("blocked address"), { code: "EBLOCKEDADDRESS" });
		const { ladder, attempts, dispositions } = diagnosedLadderOf([
			{ name: "primary", maxRunMs: 50, fetch: throws(forbidden) },
			{ name: "curl", maxRunMs: 30, fetch: answers(200) },
		]);

		await expect(ladder("https://publisher.example/article", { headers: {}, budget: budgetOf(500) })).rejects.toBe(forbidden);

		expect(attempts.map(({ outcome, failure }) => ({ outcome, failure }))).toEqual([
			{ outcome: "abandoned", failure: { name: "Error", code: "EBLOCKEDADDRESS", causes: [], classification: "hard-stop" } },
		]);
		expect(dispositions).toEqual([]);
	});

	it("marks a leg that failed after the caller gave up", async () => {
		const controller = new AbortController();
		const budget = createCrawlBudget({ signal: controller.signal, totalMs: 500, now: () => Date.now() });
		const { ladder, attempts, dispositions } = diagnosedLadderOf([
			{
				name: "primary",
				maxRunMs: 50,
				fetch: async () => {
					controller.abort(new Error("caller gave up"));
					throw new Error("socket torn down");
				},
			},
		]);

		await expect(ladder("https://publisher.example/article", { headers: {}, budget })).rejects.toThrow("caller gave up");

		expect(attempts.map((attempt) => attempt.failure?.classification)).toEqual(["caller-gave-up"]);
		expect(dispositions).toEqual([]);
	});
});
