import assert from "node:assert";
import {
	initCrawlFetch,
	PROXIED_CRAWL_HEADERS_MILLISECONDS,
	TWO_UNLOCKER_ATTEMPTS_CRAWL_HEADERS_MILLISECONDS,
} from "./crawl-fetch";
import { classifyFetchError } from "./classify-fetch-failure";
import { CurlFetchFailure } from "./curl-fetch";

const stubFetch: typeof fetch = async () => new Response("ok");

function createCrawlFetch() {
	return initCrawlFetch({
		fetch: stubFetch,
		personas: [{ name: "test", headers: { "user-agent": "test" } }],
		isBlocked: () => false,
			logInfo: () => {},
			egress: { kind: "direct" },
	});
}

describe("initCrawlFetch", () => {
	it("throws when referer is passed in both `referer` field and `headers`", async () => {
		const crawlFetch = createCrawlFetch();
		await assert.rejects(
			() =>
				crawlFetch("https://example.com", {
					budgetMs: 30_000,
					referer: "https://article.com",
					headers: { referer: "https://other.com" },
				}),
			{
				message:
					"Pass referer via the `referer` field or `headers.referer`, not both",
			},
		);
	});

	it("recovers from a rate-limited origin by retrying through the composed stack", async () => {
		let primaryCalls = 0;
		const rateLimitedFetch: typeof fetch = async () => {
			primaryCalls += 1;
			return primaryCalls === 1 ? new Response("slow down", { status: 429 }) : new Response("ok");
		};
		// A 429 fans out to the h2/curl fallbacks (Cloudflare expresses bot-blocks
		// as 429), so inject them too and keep them rate-limited — otherwise the
		// real fetchers run and hit the network. This keeps the test hermetic and
		// pins the recovery on the rate-limit retry, not the fallback.
		const stillRateLimited = async (): Promise<Response> => new Response("slow down", { status: 429 });
		const crawlFetch = initCrawlFetch({
			fetch: rateLimitedFetch,
			personas: [{ name: "test", headers: { "user-agent": "test" } }],
			isBlocked: () => false,
			logInfo: () => {},
			egress: { kind: "direct" },
			fetchH2: stillRateLimited,
			fetchCurl: stillRateLimited,
			rateLimitRetryDelaysMs: [1],
		});

		const response = await crawlFetch("https://example.com", { budgetMs: 30_000 });

		assert.equal(response.status, 200);
		assert.equal(await response.text(), "ok");
		assert.equal(primaryCalls, 2);
	});

	it("runs the whole direct ladder, then re-runs the primary leg proxied, and a proxied answer wins", async () => {
		let directCurlCalls = 0;
		let directH2Calls = 0;
		let primaryCalls = 0;
		const blockedThenProxied: typeof fetch = async () => {
			primaryCalls += 1;
			return primaryCalls === 1 ? new Response("denied", { status: 403 }) : new Response("via proxy");
		};
		const blockedH2 = async (): Promise<Response> => {
			directH2Calls += 1;
			return new Response("denied", { status: 403 });
		};
		const blockedCurl = async (): Promise<Response> => {
			directCurlCalls += 1;
			return new Response("denied", { status: 403 });
		};
		const crawlFetch = initCrawlFetch({
			fetch: blockedThenProxied,
			personas: [{ name: "test", headers: { "user-agent": "test" } }],
			isBlocked: () => false,
			logInfo: () => {},
			fetchH2: blockedH2,
			fetchCurl: blockedCurl,
			egress: { kind: "direct-then-proxy", proxyUrl: "http://proxy.example:8080" },
		});

		const response = await crawlFetch("https://example.com", { budgetMs: 30_000 });

		assert.equal(response.status, 200);
		assert.equal(await response.text(), "via proxy");
		assert.equal(directH2Calls, 1);
		assert.equal(directCurlCalls, 1);
		assert.equal(primaryCalls, 2);
	});

	it("aims the proxied fallback at the destination the tracker redirects to, so the proxied answer keys on the article", async () => {
		const TRACKER = "https://nodeweekly.example/link/188518/8babea547d";
		const DESTINATION = "https://dest.example/article";
		let trackerCalls = 0;
		let destinationCalls = 0;
		const originAndUnlocker: typeof fetch = async (input) => {
			const url = String(input);
			if (url === TRACKER) {
				trackerCalls += 1;
				return trackerCalls === 1
					? new Response(null, { status: 302, headers: { location: DESTINATION } })
					: new Response("<html>article</html>", { status: 200 });
			}
			destinationCalls += 1;
			return destinationCalls === 1
				? new Response("denied", { status: 403 })
				: new Response("<html>article</html>", { status: 200 });
		};
		const blockedFallback = async (): Promise<Response> => new Response("denied", { status: 403 });
		const hops: Array<{ fromUrl: string; toUrl: string }> = [];
		const crawlFetch = initCrawlFetch({
			fetch: originAndUnlocker,
			personas: [{ name: "test", headers: { "user-agent": "test" } }],
			isBlocked: () => false,
			logInfo: () => {},
			fetchH2: blockedFallback,
			fetchCurl: blockedFallback,
			egress: { kind: "direct-then-proxy", proxyUrl: "http://proxy.example:8080" },
		});

		const response = await crawlFetch(TRACKER, { budgetMs: 30_000, onRedirect: (hop) => hops.push(hop) });

		assert.equal(response.status, 200);
		assert.equal(response.url, DESTINATION);
		assert.equal(await response.text(), "<html>article</html>");
		assert.deepEqual(hops, [{ fromUrl: TRACKER, toUrl: DESTINATION }]);
	});

	it("builds the proxied pass but leaves it unused when the direct pass answers", async () => {
		const crawlFetch = initCrawlFetch({
			fetch: stubFetch,
			personas: [{ name: "test", headers: { "user-agent": "test" } }],
			isBlocked: () => false,
			logInfo: () => {},
			egress: { kind: "direct-then-proxy", proxyUrl: "http://proxy.example:8080" },
		});

		const response = await crawlFetch("https://example.com", { budgetMs: 30_000 });

		assert.equal(response.status, 200);
	});

	it("skips the proxied pass for a budget too small to seat both passes", async () => {
		let primaryCalls = 0;
		const blockedFetch: typeof fetch = async () => {
			primaryCalls += 1;
			return new Response("denied", { status: 403 });
		};
		const blocked = async (): Promise<Response> => new Response("denied", { status: 403 });
		const crawlFetch = initCrawlFetch({
			fetch: blockedFetch,
			personas: [{ name: "test", headers: { "user-agent": "test" } }],
			isBlocked: () => false,
			logInfo: () => {},
			fetchH2: blocked,
			fetchCurl: blocked,
			egress: { kind: "direct-then-proxy", proxyUrl: "http://proxy.example:8080" },
		});

		const response = await crawlFetch("https://example.com", { budgetMs: 5000 });

		assert.equal(response.status, 403);
		assert.equal(primaryCalls, 1);
	});

	describe("with the proxied crawl's header budget", () => {
		beforeEach(() => {
			jest.useFakeTimers();
		});

		afterEach(() => {
			jest.useRealTimers();
		});

		it("waits out an unlocker that takes 88.4s to clear a challenge, instead of discarding it for the direct block", async () => {
			const SLOWEST_MEASURED_UNLOCK_MILLISECONDS = 88_400;
			let primaryCalls = 0;
			const challengedThenSlowlyUnlocked: typeof fetch = (_input, init) => {
				primaryCalls += 1;
				if (primaryCalls === 1) return Promise.resolve(new Response("challenge", { status: 403 }));
				return new Promise((resolve, reject) => {
					const signal = init?.signal;
					assert(signal, "every leg receives a deadline");
					const unlocked = setTimeout(
						() => resolve(new Response("<html>article</html>")),
						SLOWEST_MEASURED_UNLOCK_MILLISECONDS,
					);
					signal.addEventListener(
						"abort",
						() => {
							clearTimeout(unlocked);
							reject(signal.reason);
						},
						{ once: true },
					);
				});
			};
			const challenged = async (): Promise<Response> => new Response("challenge", { status: 403 });
			const crawlFetch = initCrawlFetch({
				fetch: challengedThenSlowlyUnlocked,
				personas: [{ name: "test", headers: { "user-agent": "test" } }],
				isBlocked: () => false,
				logInfo: () => {},
				fetchH2: challenged,
				fetchCurl: challenged,
				egress: { kind: "direct-then-proxy", proxyUrl: "http://proxy.example:8080" },
			});

			const pending = crawlFetch("https://example.com", { budgetMs: PROXIED_CRAWL_HEADERS_MILLISECONDS });
			await jest.advanceTimersByTimeAsync(PROXIED_CRAWL_HEADERS_MILLISECONDS);
			const response = await pending;

			assert.equal(response.status, 200);
			assert.equal(await response.text(), "<html>article</html>");
			assert.equal(primaryCalls, 2);
		});
	});

	describe("when the unlocker's first challenge solve never answers", () => {
		const SLOWEST_MEASURED_UNLOCK_MILLISECONDS = 71_700;

		beforeEach(() => {
			jest.useFakeTimers();
		});

		afterEach(() => {
			jest.useRealTimers();
		});

		function challengedThenHangsThenUnlocks() {
			let primaryCalls = 0;
			const fetchThroughOriginAndUnlocker: typeof fetch = (_input, init) => {
				primaryCalls += 1;
				if (primaryCalls === 1) return Promise.resolve(new Response("challenge", { status: 403 }));
				return new Promise((resolve, reject) => {
					const signal = init?.signal;
					assert(signal, "every leg receives a deadline");
					const unlocked =
						primaryCalls === 2
							? undefined
							: setTimeout(() => resolve(new Response("%PDF-1.7")), SLOWEST_MEASURED_UNLOCK_MILLISECONDS);
					signal.addEventListener(
						"abort",
						() => {
							clearTimeout(unlocked);
							reject(signal.reason);
						},
						{ once: true },
					);
				});
			};
			const challenged = async (): Promise<Response> => new Response("challenge", { status: 403 });
			const crawlFetch = initCrawlFetch({
				fetch: fetchThroughOriginAndUnlocker,
				personas: [{ name: "test", headers: { "user-agent": "test" } }],
				isBlocked: () => false,
				logInfo: () => {},
				fetchH2: challenged,
				fetchCurl: challenged,
				egress: { kind: "direct-then-proxy", proxyUrl: "http://proxy.example:8080" },
			});
			return { crawlFetch, primaryCalls: () => primaryCalls };
		}

		it("takes the PDF from a second full unlocker attempt within the two-attempt header budget", async () => {
			const { crawlFetch, primaryCalls } = challengedThenHangsThenUnlocks();

			const pending = crawlFetch("https://example.com/doc.pdf", { budgetMs: TWO_UNLOCKER_ATTEMPTS_CRAWL_HEADERS_MILLISECONDS });
			await jest.advanceTimersByTimeAsync(TWO_UNLOCKER_ATTEMPTS_CRAWL_HEADERS_MILLISECONDS);
			const response = await pending;

			assert.equal(response.status, 200);
			assert.equal(await response.text(), "%PDF-1.7");
			assert.equal(primaryCalls(), 3);
		});

		it("runs out of header time under the one-attempt proxied header budget", async () => {
			const { crawlFetch } = challengedThenHangsThenUnlocks();

			const pending = assert.rejects(
				crawlFetch("https://example.com/doc.pdf", { budgetMs: PROXIED_CRAWL_HEADERS_MILLISECONDS }),
				{ name: "TimeoutError" },
			);
			await jest.advanceTimersByTimeAsync(PROXIED_CRAWL_HEADERS_MILLISECONDS);
			await pending;
		});
	});

	describe("on a 419 while the h2 leg stalls", () => {
		beforeEach(() => {
			jest.useFakeTimers();
		});

		afterEach(() => {
			jest.useRealTimers();
		});

		it("carries a 419 past an h2 leg that runs out its lease to the curl leg", async () => {
			const lines: string[] = [];
			const stalledH2 = (_url: string, init?: { signal?: AbortSignal }): Promise<Response> =>
				new Promise((_resolve, reject) => {
					const signal = init?.signal;
					assert(signal, "every leg receives a deadline");
					signal.addEventListener("abort", () => reject(signal.reason), { once: true });
				});
			const crawlFetch = initCrawlFetch({
				fetch: async () => new Response("Sorry\n", { status: 419 }),
				personas: [{ name: "test", headers: { "user-agent": "test" } }],
				isBlocked: () => false,
				logInfo: (message) => lines.push(message),
				egress: { kind: "direct" },
				fetchH2: stalledH2,
				fetchCurl: async () => new Response("through"),
			});

			const pending = crawlFetch("https://example.com", { budgetMs: 30_000 });
			await jest.advanceTimersByTimeAsync(2_000);
			const response = await pending;

			assert.equal(response.status, 200);
			assert.equal(await response.text(), "through");
			const attempts = lines.map((line) => JSON.parse(line));
			assert.deepEqual(
				attempts.map((a) => [a.leg, a.outcome, a.status]),
				[
					["primary", "escalated", 419],
					["h2", "escalated", undefined],
					["curl", "answered", 200],
				],
			);
		});
	});

	it("runs every direct leg under both personas on a 419, then the proxied pass answers", async () => {
		const lines: string[] = [];
		const userAgents: string[] = [];
		let directH2Calls = 0;
		let directCurlCalls = 0;
		const refusedThenProxied: typeof fetch = async (_input, init) => {
			const userAgent = new Headers(init?.headers).get("user-agent");
			assert(userAgent, "persona fallback always sends a user-agent");
			userAgents.push(userAgent);
			return userAgents.length <= 2 ? new Response("Sorry\n", { status: 419 }) : new Response("via proxy");
		};
		const crawlFetch = initCrawlFetch({
			fetch: refusedThenProxied,
			personas: [
				{ name: "first", headers: { "user-agent": "First/1.0" } },
				{ name: "second", headers: { "user-agent": "Second/1.0" } },
			],
			isBlocked: () => false,
			logInfo: (message) => lines.push(message),
			fetchH2: async () => {
				directH2Calls += 1;
				return new Response("Sorry\n", { status: 419 });
			},
			fetchCurl: async () => {
				directCurlCalls += 1;
				return new Response("Sorry\n", { status: 419 });
			},
			egress: { kind: "direct-then-proxy", proxyUrl: "http://proxy.example:8080" },
		});

		const response = await crawlFetch("https://example.com", { budgetMs: 30_000 });

		assert.equal(response.status, 200);
		assert.equal(await response.text(), "via proxy");
		assert.deepEqual(userAgents, ["First/1.0", "Second/1.0", "First/1.0"]);
		assert.equal(directH2Calls, 2);
		assert.equal(directCurlCalls, 2);
		const proxied = lines.map((line) => JSON.parse(line)).filter((a) => a.via === "proxy");
		assert.deepEqual(proxied.map((a) => [a.leg, a.outcome, a.status]), [["primary", "answered", 200]]);
	});

	it("does not run a proxied pass under direct egress", async () => {
		let curlCalls = 0;
		const blockedFetch: typeof fetch = async () => new Response("denied", { status: 403 });
		const blocked = async (): Promise<Response> => new Response("denied", { status: 403 });
		const countedCurl = async (): Promise<Response> => {
			curlCalls += 1;
			return new Response("denied", { status: 403 });
		};
		const crawlFetch = initCrawlFetch({
			fetch: blockedFetch,
			personas: [{ name: "test", headers: { "user-agent": "test" } }],
			isBlocked: () => false,
			logInfo: () => {},
			egress: { kind: "direct" },
			fetchH2: blocked,
			fetchCurl: countedCurl,
		});

		const response = await crawlFetch("https://example.com", { budgetMs: 30_000 });

		assert.equal(response.status, 403);
		assert.equal(curlCalls, 1);
	});

	it("follows a redirect on the primary leg itself, requesting each hop with redirect:manual and returning the terminal as response.url", async () => {
		const requested: Array<{ url: string; redirect: RequestInit["redirect"] }> = [];
		const redirectingOrigin: typeof fetch = async (input, init) => {
			const url = String(input);
			requested.push({ url, redirect: init?.redirect });
			return url === "https://wrapper.example/link"
				? new Response(null, { status: 301, headers: { location: "https://dest.example/article" } })
				: new Response("<html>article</html>", { status: 200 });
		};
		const crawlFetch = initCrawlFetch({
			fetch: redirectingOrigin,
			personas: [{ name: "test", headers: { "user-agent": "test" } }],
			isBlocked: () => false,
			logInfo: () => {},
			egress: { kind: "direct" },
		});

		const response = await crawlFetch("https://wrapper.example/link", { budgetMs: 30_000 });

		assert.equal(response.url, "https://dest.example/article");
		assert.deepEqual(requested, [
			{ url: "https://wrapper.example/link", redirect: "manual" },
			{ url: "https://dest.example/article", redirect: "manual" },
		]);
	});

	it("reports the primary leg's redirect hops to the caller's onRedirect", async () => {
		const redirectingOrigin: typeof fetch = async (input) =>
			String(input) === "https://wrapper.example/link"
				? new Response(null, { status: 301, headers: { location: "https://dest.example/article" } })
				: new Response("<html>article</html>", { status: 200 });
		const crawlFetch = initCrawlFetch({
			fetch: redirectingOrigin,
			personas: [{ name: "test", headers: { "user-agent": "test" } }],
			isBlocked: () => false,
			logInfo: () => {},
			egress: { kind: "direct" },
		});
		const hops: Array<{ fromUrl: string; toUrl: string }> = [];

		await crawlFetch("https://wrapper.example/link", { budgetMs: 30_000, onRedirect: (hop) => hops.push(hop) });

		assert.deepEqual(hops, [
			{ fromUrl: "https://wrapper.example/link", toUrl: "https://dest.example/article" },
		]);
	});

	it("surfaces the budget's own timeout when every transport outlives it", async () => {
		const outlivesTheBudget = async (): Promise<Response> => {
			await new Promise((resolve) => setTimeout(resolve, 200));
			throw new Error("leg failed long after the budget was spent");
		};
		const crawlFetch = initCrawlFetch({
			fetch: outlivesTheBudget,
			personas: [{ name: "test", headers: { "user-agent": "test" } }],
			isBlocked: () => false,
			logInfo: () => {},
			egress: { kind: "direct" },
			fetchH2: outlivesTheBudget,
			fetchCurl: outlivesTheBudget,
		});

		await assert.rejects(() => crawlFetch("https://example.com", { budgetMs: 20 }), {
			name: "TimeoutError",
			message: "no response headers within 20ms",
		});
	});

	it("cancels an in-flight crawl when the caller aborts its own signal", async () => {
		const stalls: typeof fetch = (_input, init) =>
			new Promise((_resolve, reject) => {
				const signal = init?.signal;
				assert(signal, "every leg receives a deadline");
				signal.addEventListener("abort", () => reject(signal.reason), { once: true });
			});
		const crawlFetch = initCrawlFetch({
			fetch: stalls,
			personas: [{ name: "test", headers: { "user-agent": "test" } }],
			isBlocked: () => false,
			logInfo: () => {},
			egress: { kind: "direct" },
		});
		const controller = new AbortController();

		setTimeout(() => controller.abort(new Error("caller cancelled")), 5);
		await assert.rejects(
			() => crawlFetch("https://example.com", { budgetMs: 60_000, signal: controller.signal }),
			{ message: "caller cancelled" },
		);
	});

	it("refuses immediately when the caller's signal is already aborted", async () => {
		const stalls: typeof fetch = (_input, init) =>
			new Promise((_resolve, reject) => {
				const signal = init?.signal;
				assert(signal, "every leg receives a deadline");
				signal.addEventListener("abort", () => reject(signal.reason), { once: true });
			});
		const crawlFetch = initCrawlFetch({
			fetch: stalls,
			personas: [{ name: "test", headers: { "user-agent": "test" } }],
			isBlocked: () => false,
			logInfo: () => {},
			egress: { kind: "direct" },
		});
		const controller = new AbortController();
		controller.abort(new Error("caller gave up first"));

		await assert.rejects(
			() => crawlFetch("https://example.com", { budgetMs: 60_000, signal: controller.signal }),
			{ message: "caller gave up first" },
		);
	});

	it("records every leg it tried, so a failing transport is attributable in production logs", async () => {
		const lines: string[] = [];
		const crawlFetch = initCrawlFetch({
			fetch: async () => new Response("challenge", { status: 403 }),
			personas: [{ name: "test", headers: { "user-agent": "test" } }],
			isBlocked: () => false,
			logInfo: (message) => lines.push(message),
			egress: { kind: "direct" },
			fetchH2: async () => new Response("challenge", { status: 403 }),
			fetchCurl: async () => new Response("ok", { status: 200 }),
		});

		await crawlFetch("https://example.com", { budgetMs: 30_000 });

		const attempts = lines.map((line) => JSON.parse(line));
		assert.deepEqual(
			attempts.map((a) => [a.stream, a.leg, a.outcome]),
			[
				["crawl-legs", "primary", "escalated"],
				["crawl-legs", "h2", "escalated"],
				["crawl-legs", "curl", "answered"],
			],
		);
	});

	it("carries the unlocker's error codes into the crawl-legs stream for all four burnt proxied attempts", async () => {
		const lines: string[] = [];
		let primaryCalls = 0;
		const blockedThenRefused: typeof fetch = async () => {
			primaryCalls += 1;
			if (primaryCalls === 1) return new Response("denied", { status: 403 });
			return new Response("Navigation failed", {
				status: 502,
				headers: { "x-brd-err-code": "policy_20050", "x-brd-error-code": "net_err_tunnel" },
			});
		};
		const blocked = async (): Promise<Response> => new Response("denied", { status: 403 });
		const crawlFetch = initCrawlFetch({
			fetch: blockedThenRefused,
			personas: [{ name: "test", headers: { "user-agent": "test" } }],
			isBlocked: () => false,
			logInfo: (message) => lines.push(message),
			fetchH2: blocked,
			fetchCurl: blocked,
			egress: { kind: "direct-then-proxy", proxyUrl: "http://proxy.example:8080" },
		});

		const response = await crawlFetch("https://example.com", { budgetMs: 30_000 });

		assert.equal(response.status, 403);
		const attempts = lines.map((line) => JSON.parse(line));
		assert.deepEqual(
			attempts.map((a) => [a.via, a.leg, a.status, a.unlockerError]),
			[
				[undefined, "primary", 403, undefined],
				[undefined, "h2", 403, undefined],
				[undefined, "curl", 403, undefined],
				["proxy", "primary", 502, { "x-brd-err-code": "policy_20050", "x-brd-error-code": "net_err_tunnel" }],
				["proxy", "primary", 502, { "x-brd-err-code": "policy_20050", "x-brd-error-code": "net_err_tunnel" }],
				["proxy", "primary", 502, { "x-brd-err-code": "policy_20050", "x-brd-error-code": "net_err_tunnel" }],
				["proxy", "primary", 502, { "x-brd-err-code": "policy_20050", "x-brd-error-code": "net_err_tunnel" }],
			],
		);
	});

	it("recovers from a persona-keyed 498 without fanning out to the TLS-client fallbacks", async () => {
		const userAgents: string[] = [];
		const personaAware: typeof fetch = async (_input, init) => {
			const userAgent = new Headers(init?.headers).get("user-agent");
			assert(userAgent, "persona fallback always sends a user-agent");
			userAgents.push(userAgent);
			return userAgent === "Blocked/1.0"
				? new Response("nope", { status: 498 })
				: new Response("ok");
		};
		const neverCalled = async (): Promise<Response> => {
			throw new Error("498 must not fan out to the TLS-client fallbacks");
		};
		const crawlFetch = initCrawlFetch({
			fetch: personaAware,
			personas: [
				{ name: "blocked", headers: { "user-agent": "Blocked/1.0" } },
				{ name: "allowed", headers: { "user-agent": "Allowed/1.0" } },
			],
			isBlocked: () => false,
			logInfo: () => {},
			egress: { kind: "direct" },
			fetchH2: neverCalled,
			fetchCurl: neverCalled,
		});

		const response = await crawlFetch("https://example.com", { budgetMs: 30_000 });

		assert.equal(response.status, 200);
		assert.equal(await response.text(), "ok");
		assert.deepEqual(userAgents, ["Blocked/1.0", "Allowed/1.0"]);
	});
});

describe("initCrawlFetch proxy-only egress", () => {
	const proxyUrl = "http://proxy.example:8080";
	const persona = { name: "test", headers: { "user-agent": "test" } };

	function proxyOnlyCrawlFetch(input: { fetch: typeof fetch; logInfo?: (line: string) => void }) {
		const refuseDirectLeg = async (): Promise<Response> => {
			throw new Error("a direct leg ran under proxy-only egress");
		};
		return initCrawlFetch({
			fetch: input.fetch,
			personas: [persona],
			isBlocked: () => false,
			logInfo: input.logInfo ?? (() => {}),
			fetchH2: refuseDirectLeg,
			fetchCurl: refuseDirectLeg,
			egress: { kind: "proxy-only", proxyUrl },
		});
	}

	it("runs no direct leg and logs every attempt through the proxy", async () => {
		const lines: string[] = [];
		const crawlFetch = proxyOnlyCrawlFetch({
			fetch: async () => new Response("via proxy"),
			logInfo: (line) => lines.push(line),
		});

		const response = await crawlFetch("https://example.com", { budgetMs: 100_000 });

		assert.equal(await response.text(), "via proxy");
		assert.deepEqual(
			lines.map((line) => JSON.parse(line)).map(({ via, leg, outcome }) => ({ via, leg, outcome })),
			[{ via: "proxy", leg: "primary", outcome: "answered" }],
		);
	});

	it("retries once past a gateway status from the unlocker", async () => {
		const statuses = [502, 200];
		let calls = 0;
		const crawlFetch = proxyOnlyCrawlFetch({
			fetch: async () => {
				const status = statuses[calls];
				calls += 1;
				return new Response("answer", { status });
			},
		});

		const response = await crawlFetch("https://example.com", { budgetMs: 100_000 });

		assert.equal(response.status, 200);
		assert.equal(calls, 2);
	});

	it("returns the last proxied answer when the gateway never recovers", async () => {
		let calls = 0;
		const crawlFetch = proxyOnlyCrawlFetch({
			fetch: async () => {
				calls += 1;
				return new Response("bad gateway", { status: 503 });
			},
		});

		const response = await crawlFetch("https://example.com", { budgetMs: 100_000 });

		assert.equal(response.status, 503);
		assert.equal(calls, 2);
	});

	it("returns a proxied 404 as the answer", async () => {
		const crawlFetch = proxyOnlyCrawlFetch({ fetch: async () => new Response("gone", { status: 404 }) });

		const response = await crawlFetch("https://example.com", { budgetMs: 100_000 });

		assert.equal(response.status, 404);
	});

	it("throws the last proxied error when every attempt timed out", async () => {
		let calls = 0;
		const crawlFetch = proxyOnlyCrawlFetch({
			fetch: async () => {
				calls += 1;
				throw Object.assign(new Error(`attempt ${calls} timed out`), { name: "TimeoutError" });
			},
		});

		await assert.rejects(() => crawlFetch("https://example.com", { budgetMs: 100_000 }), { message: /attempt 2 timed out/ });
		assert.equal(calls, 2);
	});

	it("throws without a metered request when the budget cannot seat an attempt", async () => {
		let calls = 0;
		const crawlFetch = proxyOnlyCrawlFetch({
			fetch: async () => {
				calls += 1;
				return new Response("metered");
			},
		});

		await assert.rejects(() => crawlFetch("https://example.com/thumbnail.png", { budgetMs: 5_000 }), { name: "TimeoutError" });
		assert.equal(calls, 0);
	});
});

describe("initCrawlFetch direct egress", () => {
	it("surfaces a block without any proxied attempt", async () => {
		const lines: string[] = [];
		const denied = async (): Promise<Response> => new Response("denied", { status: 403 });
		const crawlFetch = initCrawlFetch({
			fetch: denied,
			personas: [{ name: "test", headers: { "user-agent": "test" } }],
			isBlocked: () => false,
			logInfo: (line) => lines.push(line),
			fetchH2: denied,
			fetchCurl: denied,
			egress: { kind: "direct" },
		});

		const response = await crawlFetch("https://example.com", { budgetMs: 100_000 });

		assert.equal(response.status, 403);
		assert.deepEqual(
			lines.map((line) => JSON.parse(line)).filter((attempt) => attempt.via === "proxy"),
			[],
		);
	});
});

describe("initCrawlFetch failure diagnostics", () => {
	it("logs each leg's error identity and the ladder's disposition for the primary, HTTP/2 and curl exit 92 failure", async () => {
		const lines: string[] = [];
		const crawlFetch = initCrawlFetch({
			fetch: async () => {
				throw new TypeError("fetch failed", {
					cause: Object.assign(new Error("other side closed"), { name: "SocketError", code: "UND_ERR_SOCKET" }),
				});
			},
			personas: [{ name: "test", headers: { "user-agent": "test" } }],
			isBlocked: () => false,
			logInfo: (line) => lines.push(line),
			fetchH2: async () => {
				throw Object.assign(new Error("Protocol error"), { code: "ERR_HTTP2_ERROR" });
			},
			fetchCurl: async (url) => {
				throw new CurlFetchFailure({
					url,
					error: Object.assign(new Error("curl: (92) HTTP/2 stream 1 was not closed cleanly: PROTOCOL_ERROR (err 1)"), { code: 92 }),
				});
			},
			egress: { kind: "direct" },
		});

		await assert.rejects(() => crawlFetch("https://publisher.example/article", { budgetMs: 30_000 }), {
			retryDisposition: "unclassified",
		});

		assert.deepEqual(
			lines.map((line) => JSON.parse(line)).map(({ stream, leg, outcome, failure, retryDisposition, blockClass, failedLegs }) =>
				({ stream, leg, outcome, failure, retryDisposition, blockClass, failedLegs })),
			[
				{
					stream: "crawl-legs", leg: "primary", outcome: "escalated",
					failure: { name: "TypeError", causes: [{ name: "SocketError", code: "UND_ERR_SOCKET" }], classification: "unclassified" },
					retryDisposition: undefined, blockClass: undefined, failedLegs: undefined,
				},
				{
					stream: "crawl-legs", leg: "h2", outcome: "escalated",
					failure: { name: "Error", code: "ERR_HTTP2_ERROR", causes: [], classification: "block-class" },
					retryDisposition: undefined, blockClass: undefined, failedLegs: undefined,
				},
				{
					stream: "crawl-legs", leg: "curl", outcome: "escalated",
					failure: { name: "Error", causes: [{ name: "Error" }], curlExitCode: 92, classification: "block-class" },
					retryDisposition: undefined, blockClass: undefined, failedLegs: undefined,
				},
				{
					stream: "crawl-ladder", leg: undefined, outcome: "failed", failure: undefined,
					retryDisposition: "unclassified", blockClass: false, failedLegs: 3,
				},
			],
		);
	});

	it("logs the proxied ladder's disposition under the proxy", async () => {
		const lines: string[] = [];
		const crawlFetch = initCrawlFetch({
			fetch: async () => {
				throw Object.assign(new Error("unlocker timed out"), { name: "TimeoutError" });
			},
			personas: [{ name: "test", headers: { "user-agent": "test" } }],
			isBlocked: () => false,
			logInfo: (line) => lines.push(line),
			egress: { kind: "proxy-only", proxyUrl: "http://proxy.example:8080" },
		});

		await assert.rejects(() => crawlFetch("https://publisher.example/article", { budgetMs: 100_000 }), { message: "unlocker timed out" });

		assert.deepEqual(
			lines.map((line) => JSON.parse(line)).filter((line) => line.stream === "crawl-ladder"),
			[
				{ stream: "crawl-ladder", via: "proxy", outcome: "failed", retryDisposition: "recoverable", blockClass: false, failedLegs: 1, escalatedStatuses: [] },
				{ stream: "crawl-ladder", via: "proxy", outcome: "failed", retryDisposition: "recoverable", blockClass: false, failedLegs: 1, escalatedStatuses: [] },
			],
		);
	});
});

describe("initCrawlFetch on a Wayback Machine URL", () => {
	const neverCalled = async (): Promise<Response> => {
		throw new Error("a Node leg must not run for a Wayback URL");
	};

	it.each([
		"https://web.archive.org/web/20111026063134/http://www.onscreenasia.com/article-106.html",
		"https://web.archive.org/web/http://www.onscreenasia.com/article-106.html",
		"https://web.archive.org/web/20111026063134im_/http://www.onscreenasia.com/image.jpg",
	])("fetches %s through the curl leg alone", async (url) => {
		const lines: string[] = [];
		const curlUrls: string[] = [];
		const crawlFetch = initCrawlFetch({
			fetch: neverCalled,
			personas: [{ name: "test", headers: { "user-agent": "test" } }],
			isBlocked: () => false,
			logInfo: (line) => lines.push(line),
			egress: { kind: "direct" },
			fetchH2: neverCalled,
			fetchCurl: async (curlUrl) => {
				curlUrls.push(curlUrl);
				return new Response("capture");
			},
		});

		const response = await crawlFetch(url, { budgetMs: 30_000 });

		assert.equal(response.status, 200);
		assert.deepEqual(curlUrls, [url]);
		assert.deepEqual(
			lines.map((line) => JSON.parse(line)).map(({ stream, leg, outcome, status }) => ({ stream, leg, outcome, status })),
			[{ stream: "crawl-legs", leg: "curl", outcome: "answered", status: 200 }],
		);
	});

	describe("when a capture takes longer than the three-leg ladder's curl lease", () => {
		beforeEach(() => {
			jest.useFakeTimers();
		});

		afterEach(() => {
			jest.useRealTimers();
		});

		it("keeps the lone curl leg running until the capture answers", async () => {
			let curlSignal: AbortSignal | undefined;
			const crawlFetch = initCrawlFetch({
				fetch: neverCalled,
				personas: [{ name: "test", headers: { "user-agent": "test" } }],
				isBlocked: () => false,
				logInfo: () => {},
				egress: { kind: "direct" },
				fetchH2: neverCalled,
				fetchCurl: (_url, init) => {
					curlSignal = init.signal;
					return new Promise((resolve) => {
						setTimeout(() => resolve(new Response("cold capture")), 4_000);
					});
				},
			});

			const pending = crawlFetch("https://web.archive.org/web/20111026063134/http://www.onscreenasia.com/article-106.html", {
				budgetMs: 5_000,
			});
			await jest.advanceTimersByTimeAsync(3_001);
			assert(curlSignal, "the curl leg receives a deadline");
			assert.equal(curlSignal.aborted, false);
			await jest.advanceTimersByTimeAsync(1_000);
			const response = await pending;

			assert.equal(await response.text(), "cold capture");
		});
	});

	it("rejects a refused connection as origin-unreachable without a Node leg or a proxied attempt", async () => {
		const url = "https://web.archive.org/web/http://www.onscreenasia.com/article-106.html";
		let curlCalls = 0;
		const crawlFetch = initCrawlFetch({
			fetch: neverCalled,
			personas: [{ name: "test", headers: { "user-agent": "test" } }],
			isBlocked: () => false,
			logInfo: () => {},
			egress: { kind: "direct-then-proxy", proxyUrl: "http://proxy.example:8080" },
			fetchH2: neverCalled,
			fetchCurl: async (curlUrl) => {
				curlCalls += 1;
				throw new CurlFetchFailure({ url: curlUrl, error: Object.assign(new Error("could not connect"), { code: 7 }) });
			},
		});

		const error = await crawlFetch(url, { budgetMs: 100_000 }).then(
			() => assert.fail("a refused connection must reject"),
			(rejection: unknown) => rejection,
		);

		assert.deepEqual(classifyFetchError(error), { kind: "origin-unreachable", code: "ECONNREFUSED" });
		assert.equal(curlCalls, 1);
	});
});
