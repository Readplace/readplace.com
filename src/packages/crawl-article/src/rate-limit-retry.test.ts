import { DocumentLandingPageError } from "./document-landing-page";
import { createCrawlBudget } from "./crawl-budget";
import { CurlFetchFailure } from "./curl-fetch";
import { withRateLimitRetry } from "./rate-limit-retry";
import { TransportLadderFailure } from "./transport-ladder-failure";

function budgetFrom(signal: AbortSignal) {
	return createCrawlBudget({ signal, totalMs: 30_000, now: () => Date.now() });
}

function request(signal: AbortSignal = new AbortController().signal) {
	return { headers: {}, budget: budgetFrom(signal) };
}

describe("withRateLimitRetry", () => {
	it("returns a non-429 response without retrying", async () => {
		const innerFetch = jest.fn().mockResolvedValue(new Response("ok", { status: 200 }));
		const fetchWithRetry = withRateLimitRetry(innerFetch, { delaysMs: [1] });

		const response = await fetchWithRetry("https://example.com", request());

		expect(response.status).toBe(200);
		expect(innerFetch).toHaveBeenCalledTimes(1);
	});

	it("retries a rate-limited fetch and returns the recovered response", async () => {
		const innerFetch = jest
			.fn()
			.mockResolvedValueOnce(new Response("slow down", { status: 429 }))
			.mockResolvedValueOnce(new Response("ok", { status: 200 }));
		const fetchWithRetry = withRateLimitRetry(innerFetch, { delaysMs: [1] });

		const response = await fetchWithRetry("https://example.com", request());

		expect(response.status).toBe(200);
		expect(await response.text()).toBe("ok");
		expect(innerFetch).toHaveBeenCalledTimes(2);
	});

	it("returns the last 429 with a readable body when every attempt is rate-limited", async () => {
		const innerFetch = jest
			.fn()
			.mockResolvedValueOnce(new Response("first", { status: 429 }))
			.mockResolvedValueOnce(new Response("second", { status: 429 }))
			.mockResolvedValueOnce(new Response("third", { status: 429 }));
		const fetchWithRetry = withRateLimitRetry(innerFetch, { delaysMs: [1, 1] });

		const response = await fetchWithRetry("https://example.com", request());

		expect(response.status).toBe(429);
		expect(await response.text()).toBe("third");
		expect(innerFetch).toHaveBeenCalledTimes(3);
	});

	it("does not retry when the caller has already given up", async () => {
		const controller = new AbortController();
		const innerFetch = jest.fn().mockImplementation(async () => {
			controller.abort(new Error("caller gave up"));
			return new Response("slow down", { status: 429 });
		});
		const fetchWithRetry = withRateLimitRetry(innerFetch, { delaysMs: [1] });

		await expect(fetchWithRetry("https://example.com", request(controller.signal))).rejects.toThrow("caller gave up");
		expect(innerFetch).toHaveBeenCalledTimes(1);
	});

	it("wakes from the retry delay as soon as the caller gives up", async () => {
		const controller = new AbortController();
		const innerFetch = jest.fn().mockResolvedValue(new Response("slow down", { status: 429 }));
		const fetchWithRetry = withRateLimitRetry(innerFetch, { delaysMs: [60_000] });

		setTimeout(() => controller.abort(new Error("caller gave up")), 5);
		await expect(fetchWithRetry("https://example.com", request(controller.signal))).rejects.toThrow("caller gave up");
		expect(innerFetch).toHaveBeenCalledTimes(1);
	});
});

it.each(["recoverable", "unclassified"] as const)("handles a %s retry failure after the latest 429", async (retryDisposition) => {
	const error = new TransportLadderFailure({ legs: [], escalatedStatuses: [], error: new Error("connection failed"), previousErrors: [], retryDisposition });
	const innerFetch = jest.fn()
		.mockResolvedValueOnce(new Response("old 429", { status: 429 }))
		.mockResolvedValueOnce(new Response("latest 429", { status: 429, headers: { "retry-after": "60" } }))
		.mockRejectedValueOnce(error);
	const retry = withRateLimitRetry(innerFetch, { delaysMs: [0, 0] });
	const promise = retry("https://example.com", request());
	if (retryDisposition === "recoverable") {
		const response = await promise;
		expect(response.status).toBe(429);
		expect(response.headers.get("retry-after")).toBe("60");
		expect(await response.text()).toBe("latest 429");
	} else {
		await expect(promise).rejects.toBe(error);
	}
});

it("propagates an unclassified raw rejection after a 429", async () => {
	const error = new Error("programming failure");
	const innerFetch = jest.fn().mockResolvedValueOnce(new Response("slow down", { status: 429 })).mockRejectedValueOnce(error);
	await expect(withRateLimitRetry(innerFetch, { delaysMs: [0] })("https://example.com", request())).rejects.toBe(error);
});


it("preserves document recovery evidence when a retry after 429 rejects a landing page", async () => {
	const url = "https://publisher.example/archive/report.pdf";
	const error = new TransportLadderFailure({ legs: [], escalatedStatuses: [],
		previousErrors: [new DocumentLandingPageError({ requestedUrl: url, landingPageUrl: "https://publisher.example/archive/" })],
		error: Object.assign(new Error("later timeout"), { name: "TimeoutError" }),
		retryDisposition: "recoverable",
	});
	const innerFetch = jest.fn().mockResolvedValueOnce(new Response("rate limited", { status: 429 })).mockRejectedValueOnce(error);
	const retry = withRateLimitRetry(innerFetch, { delaysMs: [0] });

	await expect(retry(url, request())).rejects.toBe(error);
	expect(innerFetch).toHaveBeenCalledTimes(2);
});

describe("a ladder that failed after only a 429", () => {
	function curlExit(code: number | string) {
		return new CurlFetchFailure({ url: "https://example.com/a.pdf", error: Object.assign(new Error(`curl failed: ${code}`), { code }) });
	}

	function failureAfter(escalatedStatuses: readonly number[], curlError: Error = curlExit(60)) {
		return new TransportLadderFailure({
			legs: [{ leg: "h2", elapsedMs: 5, code: "ERR_SSL_BAD_EXTENSION" }, { leg: "curl", elapsedMs: 5 }],
			escalatedStatuses,
			...(escalatedStatuses.length > 0 && { escalatedResponse: new Response("rate limited", { status: escalatedStatuses.at(-1) }) }),
			error: curlError,
			previousErrors: [Object.assign(new Error("bad extension"), { code: "ERR_SSL_BAD_EXTENSION" })],
			retryDisposition: "unclassified",
		});
	}

	it("waits and retries when every escalated status was 429", async () => {
		const innerFetch = jest.fn()
			.mockRejectedValueOnce(failureAfter([429]))
			.mockResolvedValueOnce(new Response("%PDF", { status: 200 }));
		const response = await withRateLimitRetry(innerFetch, { delaysMs: [0] })("https://example.com/a.pdf", request());

		expect(response.status).toBe(200);
		expect(innerFetch).toHaveBeenCalledTimes(2);
	});

	it("returns a later 429 when the retry is rate-limited again", async () => {
		const innerFetch = jest.fn()
			.mockRejectedValueOnce(failureAfter([429]))
			.mockResolvedValueOnce(new Response("again", { status: 429 }));
		const response = await withRateLimitRetry(innerFetch, { delaysMs: [0] })("https://example.com/a.pdf", request());

		expect(response.status).toBe(429);
	});

	it("returns the 429 when the retry fails the same way, so a proxied pass can still run", async () => {
		const innerFetch = jest.fn().mockRejectedValueOnce(failureAfter([429])).mockRejectedValueOnce(failureAfter([429]));
		const response = await withRateLimitRetry(innerFetch, { delaysMs: [0] })("https://example.com/a.pdf", request());

		expect(response.status).toBe(429);
		expect(await response.text()).toBe("rate limited");
		expect(innerFetch).toHaveBeenCalledTimes(2);
	});

	it("propagates a retry failure that saw no 429", async () => {
		const later = failureAfter([]);
		const innerFetch = jest.fn().mockRejectedValueOnce(failureAfter([429])).mockRejectedValueOnce(later);

		await expect(withRateLimitRetry(innerFetch, { delaysMs: [0] })("https://example.com/a.pdf", request())).rejects.toBe(later);
	});

	it("returns the 429 when no retry is configured", async () => {
		const innerFetch = jest.fn().mockRejectedValueOnce(failureAfter([429]));
		const response = await withRateLimitRetry(innerFetch, { delaysMs: [] })("https://example.com/a.pdf", request());

		expect(response.status).toBe(429);
		expect(innerFetch).toHaveBeenCalledTimes(1);
	});

	it.each([[[403]], [[429, 403]], [[]]])("does not retry a failure after statuses %j", async (statuses) => {
		const original = failureAfter(statuses);
		const innerFetch = jest.fn().mockRejectedValueOnce(original);

		await expect(withRateLimitRetry(innerFetch, { delaysMs: [0] })("https://example.com/a.pdf", request())).rejects.toBe(original);
		expect(innerFetch).toHaveBeenCalledTimes(1);
	});

	it.each([
		{ label: "a missing curl binary", curlError: curlExit("ENOENT") },
		{ label: "an unknown failure", curlError: new Error("programming failure") },
	])("does not retry when a leg failed with $label", async ({ curlError }) => {
		const original = failureAfter([429], curlError);
		const innerFetch = jest.fn().mockRejectedValueOnce(original);

		await expect(withRateLimitRetry(innerFetch, { delaysMs: [0] })("https://example.com/a.pdf", request())).rejects.toBe(original);
		expect(innerFetch).toHaveBeenCalledTimes(1);
	});

	it("does not retry a 429 failure that carries document landing-page evidence", async () => {
		const url = "https://publisher.example/archive/report.pdf";
		const original = new TransportLadderFailure({
			legs: [],
			escalatedStatuses: [429],
			escalatedResponse: new Response("rate limited", { status: 429 }),
			previousErrors: [new DocumentLandingPageError({ requestedUrl: url, landingPageUrl: "https://publisher.example/archive/" })],
			error: new Error("landing page"),
			retryDisposition: "recoverable",
		});
		const innerFetch = jest.fn().mockRejectedValueOnce(original);

		await expect(withRateLimitRetry(innerFetch, { delaysMs: [0] })(url, request())).rejects.toBe(original);
		expect(innerFetch).toHaveBeenCalledTimes(1);
	});
});
