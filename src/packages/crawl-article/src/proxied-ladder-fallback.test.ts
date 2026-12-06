import { DocumentLandingPageError } from "./document-landing-page";
import { createCrawlBudget } from "./crawl-budget";
import type { OnRedirect } from "./follow-redirects";
import { isProxyWorthyError, isProxyWorthyResponse, withProxiedLadderFallback, withProxyOnlyLadder } from "./proxied-ladder-fallback";
import type { LadderFetch } from "./transport-ladder";
import { TransportLadderFailure } from "./transport-ladder-failure";

const RESERVE_MILLISECONDS = 45_000;
const ENTRY_URL = "https://example.com/article";
const DEST_URL = "https://dest.example/article";

/** Advanced by the fakes so budget exhaustion is exact rather than slept for. */
type Clock = { nowMs: number };

type Attempt = (
	controller: AbortController,
	clock: Clock,
	onRedirect: OnRedirect | undefined,
	url: string,
) => Promise<Response>;

type Harness = {
	fetchIt: (init?: {
		headers?: Record<string, string>;
		totalMs?: number;
		onRedirect?: OnRedirect;
	}) => Promise<Response>;
	directBudgets: number[];
	proxyBudgets: number[];
	proxyHeaders: Array<Record<string, string> | undefined>;
	directUrls: string[];
	proxyUrls: string[];
};

function makeHarness(opts: {
	direct: Attempt;
	proxy?: ReadonlyArray<Attempt>;
}): Harness {
	const directBudgets: number[] = [];
	const proxyBudgets: number[] = [];
	const proxyHeaders: Harness["proxyHeaders"] = [];
	const directUrls: string[] = [];
	const proxyUrls: string[] = [];
	const controller = new AbortController();
	const clock: Clock = { nowMs: 1_000_000 };
	const now = () => clock.nowMs;
	const directFetch: LadderFetch = (url, init) => {
		directBudgets.push(init.budget.remainingMs());
		directUrls.push(url);
		return opts.direct(controller, clock, init.onRedirect, url);
	};
	const proxyFetch: LadderFetch = (url, init) => {
		const attempt = opts.proxy?.[proxyBudgets.length];
		proxyBudgets.push(init.budget.remainingMs());
		proxyHeaders.push(init.headers);
		proxyUrls.push(url);
		if (attempt === undefined) throw new Error("test wired no proxy answer for this attempt");
		return attempt(controller, clock, init.onRedirect, url);
	};
	const fetchWithProxy = withProxiedLadderFallback({
		directFetch,
		proxyFetch,
		proxyReserveMilliseconds: RESERVE_MILLISECONDS,
		now,
	});
	return {
		fetchIt: (init) =>
			fetchWithProxy(ENTRY_URL, {
				headers: init?.headers ?? {},
				onRedirect: init?.onRedirect,
				budget: createCrawlBudget({ signal: controller.signal, totalMs: init?.totalMs ?? 90_000, now }),
			}),
		directBudgets,
		proxyBudgets,
		proxyHeaders,
		directUrls,
		proxyUrls,
	};
}

function timeout(): Error {
	const error = new Error("leg produced no response within 200ms");
	error.name = "TimeoutError";
	return error;
}

/** A gateway answer must carry a body, so draining it is observable. */
function gateway(status: number): Response {
	return new Response("gateway failure", { status });
}

function stamped(status: number, url: string): Response {
	const response = new Response("stamped-body", { status });
	Object.defineProperty(response, "url", { value: url, configurable: true });
	return response;
}

it("does not proxy a timeout whose actual cause is a blocked address", async () => {
	const error = Object.assign(new Error("leg timed out", { cause: Object.assign(new Error("blocked address"), { code: "EBLOCKEDADDRESS" }) }), { name: "TimeoutError" });
	const harness = makeHarness({ direct: async () => { throw error; } });
	await expect(harness.fetchIt()).rejects.toBe(error);
	expect(harness.proxyBudgets).toEqual([]);
});

it.each(["blocked", "unclassified"])("propagates a %s proxy failure instead of returning the retained response", async (kind) => {
	const error = kind === "blocked"
		? Object.assign(new Error("blocked address"), { code: "EBLOCKEDADDRESS" })
		: new TransportLadderFailure({ legs: [], escalatedStatuses: [], error: new Error("programming failure"), previousErrors: [], retryDisposition: "unclassified" });
	const harness = makeHarness({ direct: async () => new Response("slow down", { status: 429 }), proxy: [async () => { throw error; }] });
	await expect(harness.fetchIt()).rejects.toBe(error);
	expect(harness.proxyBudgets).toHaveLength(1);
});

it("retries a proxied transport timeout with its explicit recoverable disposition", async () => {
	const error = new TransportLadderFailure({ legs: [], escalatedStatuses: [], error: timeout(), previousErrors: [], retryDisposition: "recoverable" });
	const harness = makeHarness({ direct: async () => new Response("slow down", { status: 429 }), proxy: [async () => { throw error; }, async () => new Response("article")] });
	expect(await (await harness.fetchIt()).text()).toBe("article");
	expect(harness.proxyBudgets).toHaveLength(2);
});

it("does not treat an unclassified ladder with an earlier timeout as a proxied timeout", async () => {
	const error = new TransportLadderFailure({ legs: [], escalatedStatuses: [], error: timeout(), previousErrors: [new Error("programming failure")], retryDisposition: "unclassified" });
	const harness = makeHarness({ direct: async () => { throw error; } });
	await expect(harness.fetchIt()).rejects.toBe(error);
	expect(harness.proxyBudgets).toEqual([]);
});

const HTML = { "content-type": "text/html; charset=utf-8" };

const CLIENT_CHALLENGE_HTML = [
	"<!DOCTYPE html>",
	'<html lang="en">',
	"  <head>",
	'    <link href="/_fs-ch-1T1wmsGaOgGaSxcX/assets/styles.css" rel="stylesheet" />',
	"    <title>Client Challenge</title>",
	"  </head>",
	"  <body>",
	'    <div id="loading-error" role="alert" aria-live="polite">',
	"      A required part of this site couldn’t load.",
	"    </div>",
	"  </body>",
	"</html>",
].join("\n");

function clientChallengeServedAt(url: string): Response {
	const response = new Response(CLIENT_CHALLENGE_HTML, { status: 200, headers: HTML });
	Object.defineProperty(response, "url", { value: url, configurable: true });
	return response;
}

describe("withProxiedLadderFallback", () => {
	it("returns a direct answer untouched and never runs the proxied pass", async () => {
		const harness = makeHarness({ direct: async () => new Response("direct", { status: 200 }) });
		const response = await harness.fetchIt();
		expect(response.status).toBe(200);
		expect(await response.text()).toBe("direct");
		expect(harness.proxyBudgets).toHaveLength(0);
	});

	it("overturns a direct block with the proxied pass, forwarding the caller headers", async () => {
		const harness = makeHarness({
			direct: async () => new Response("denied", { status: 403 }),
			proxy: [async () => new Response("via proxy", { status: 200 })],
		});
		const response = await harness.fetchIt({ headers: { referer: "https://caller.example" } });
		expect(response.status).toBe(200);
		expect(await response.text()).toBe("via proxy");
		expect(harness.proxyHeaders).toEqual([{ referer: "https://caller.example" }]);
		expect(harness.proxyBudgets).toHaveLength(1);
	});

	it("treats a direct 429 as a datacenter verdict worth overturning", async () => {
		const harness = makeHarness({
			direct: async () => new Response("tarpit", { status: 429 }),
			proxy: [async () => new Response("via proxy", { status: 200 })],
		});
		const response = await harness.fetchIt();
		expect(response.status).toBe(200);
		expect(harness.proxyBudgets).toHaveLength(1);
	});

	it("treats a direct 419 as a refusal of this client worth overturning", async () => {
		const harness = makeHarness({
			direct: async () => new Response("Sorry\n", { status: 419 }),
			proxy: [async () => new Response("via proxy", { status: 200 })],
		});
		const response = await harness.fetchIt();
		expect(response.status).toBe(200);
		expect(await response.text()).toBe("via proxy");
		expect(harness.proxyBudgets).toHaveLength(1);
	});

	it.each([
		{ status: 202, action: "challenge" },
		{ status: 200, action: "challenge" },
		{ status: 202, action: "captcha" },
		{ status: 200, action: "captcha" },
	])("recovers an AWS WAF $action served as HTTP $status through the proxy", async ({ status, action }) => {
		const harness = makeHarness({
			direct: async () => {
				const response = stamped(status, DEST_URL);
				response.headers.set("x-amzn-waf-action", action);
				return response;
			},
			proxy: [async () => new Response("article via proxy", { status: 200 })],
		});

		const response = await harness.fetchIt();

		expect(await response.text()).toBe("article via proxy");
		expect(harness.proxyUrls).toEqual([DEST_URL]);
		expect(harness.directBudgets).toEqual([45_000]);
		expect(harness.proxyBudgets).toEqual([90_000]);
	});

	it("preserves the exhausted AWS WAF challenge and its terminal URL when the proxy fails", async () => {
		const harness = makeHarness({
			direct: async () => {
				const response = stamped(202, DEST_URL);
				response.headers.set("x-amzn-waf-action", "challenge");
				return response;
			},
			proxy: [async () => gateway(502), async () => gateway(502), async () => gateway(502), async () => gateway(502)],
		});

		const response = await harness.fetchIt();

		expect(response.status).toBe(202);
		expect(response.url).toBe(DEST_URL);
		expect(response.headers.get("x-amzn-waf-action")).toBe("challenge");
		expect(await response.text()).toBe("stamped-body");
		expect(harness.proxyBudgets).toHaveLength(4);
	});

	it("returns an ordinary HTTP 202 without a proxied pass", async () => {
		const accepted = new Response("accepted article", { status: 202 });
		const harness = makeHarness({ direct: async () => accepted });

		const response = await harness.fetchIt();

		expect(response).toBe(accepted);
		expect(await response.text()).toBe("accepted article");
		expect(harness.proxyBudgets).toEqual([]);
	});

	it("returns the proxied answer whatever its status, so a residential 404 wins", async () => {
		const harness = makeHarness({
			direct: async () => new Response("denied", { status: 403 }),
			proxy: [async () => new Response("gone", { status: 404 })],
		});
		const response = await harness.fetchIt();
		expect(response.status).toBe(404);
	});

	it("returns a proxied 500 as the answer, because the origin may have sent it", async () => {
		const harness = makeHarness({
			direct: async () => new Response("denied", { status: 403 }),
			proxy: [async () => new Response("origin broke", { status: 500 })],
		});
		const response = await harness.fetchIt();
		expect(response.status).toBe(500);
		expect(harness.proxyBudgets).toHaveLength(1);
	});

	it("reaches the proxied pass after a direct-pass deadline (TimeoutError)", async () => {
		const harness = makeHarness({
			direct: async () => {
				throw timeout();
			},
			proxy: [async () => new Response("via proxy", { status: 200 })],
		});
		const response = await harness.fetchIt();
		expect(response.status).toBe(200);
	});

	it("reaches the proxied pass after a block-class transport error", async () => {
		const harness = makeHarness({
			direct: async () => {
				throw new Error("Stream closed with error code NGHTTP2_INTERNAL_ERROR (RST_STREAM)");
			},
			proxy: [async () => new Response("via proxy", { status: 200 })],
		});
		const response = await harness.fetchIt();
		expect(response.status).toBe(200);
	});

	it("rethrows a terminal network error without running the proxied pass", async () => {
		const dead = new Error("getaddrinfo ENOTFOUND gone.example");
		const harness = makeHarness({
			direct: async () => {
				throw dead;
			},
		});
		await expect(harness.fetchIt()).rejects.toBe(dead);
		expect(harness.proxyBudgets).toHaveLength(0);
	});

	it("rethrows a non-Error throw without running the proxied pass", async () => {
		const harness = makeHarness({
			direct: async () => {
				throw "boom";
			},
		});
		await expect(harness.fetchIt()).rejects.toBe("boom");
		expect(harness.proxyBudgets).toHaveLength(0);
	});

	it("surfaces the direct block when the proxied pass itself fails at transport level", async () => {
		const harness = makeHarness({
			direct: async () => new Response("denied", { status: 403 }),
			proxy: [
				async () => {
					throw new Error("proxy connect refused");
				},
			],
		});
		const response = await harness.fetchIt();
		expect(response.status).toBe(403);
	});

	it("surfaces the direct deadline when the proxied pass also fails", async () => {
		const harness = makeHarness({
			direct: async () => {
				throw timeout();
			},
			proxy: [
				async () => {
					throw new Error("proxy connect refused");
				},
			],
		});
		await expect(harness.fetchIt()).rejects.toThrow("leg produced no response within 200ms");
	});

	it("retries once past a stalled proxied pass and returns the answer that follows", async () => {
		const harness = makeHarness({
			direct: async () => new Response("denied", { status: 403 }),
			proxy: [
				async (_controller, clock) => {
					clock.nowMs += 10_000;
					throw timeout();
				},
				async () => new Response("via proxy", { status: 200 }),
			],
		});
		const response = await harness.fetchIt();
		expect(response.status).toBe(200);
		expect(await response.text()).toBe("via proxy");
		expect(harness.proxyBudgets).toHaveLength(2);
	});

	it("surfaces the direct block when all four proxied attempts stall", async () => {
		const harness = makeHarness({
			direct: async () => new Response("denied", { status: 403 }),
			proxy: [
				async (_controller, clock) => {
					clock.nowMs += 10_000;
					throw timeout();
				},
				async (_controller, clock) => {
					clock.nowMs += 10_000;
					throw timeout();
				},
				async (_controller, clock) => {
					clock.nowMs += 10_000;
					throw timeout();
				},
				async (_controller, clock) => {
					clock.nowMs += 10_000;
					throw timeout();
				},
			],
		});
		const response = await harness.fetchIt();
		expect(response.status).toBe(403);
		expect(await response.text()).toBe("denied");
		expect(harness.proxyBudgets).toHaveLength(4);
	});

	it("propagates the outer deadline instead of returning a retained block response", async () => {
		const harness = makeHarness({
			direct: async () => new Response("denied", { status: 403 }),
			proxy: [
				async (controller) => {
					controller.abort(timeout());
					throw timeout();
				},
			],
		});
		await expect(harness.fetchIt()).rejects.toThrow("leg produced no response within 200ms");
		expect(harness.proxyBudgets).toHaveLength(1);
	});

	it("runs direct-only at full budget for a budget too small to seat both passes", async () => {
		const harness = makeHarness({
			direct: async () => new Response("denied", { status: 403 }),
			proxy: [async () => new Response("via proxy", { status: 200 })],
		});
		const response = await harness.fetchIt({ totalMs: 8000 });
		expect(response.status).toBe(403);
		expect(harness.proxyBudgets).toHaveLength(0);
		// The direct pass keeps its whole 8s budget — no reserve carved.
		expect(harness.directBudgets[0]).toBeGreaterThan(7000);
	});

	it("reserves the proxy slice only above the gate, leaving the direct pass a full pass", async () => {
		const harness = makeHarness({
			direct: async () => new Response("denied", { status: 403 }),
			proxy: [async () => new Response("via proxy", { status: 200 })],
		});
		await harness.fetchIt({ totalMs: 90_000 });
		// 90s − 45s reserve = 45s for the direct pass; the proxy pass gets the rest.
		expect(harness.directBudgets[0]).toBeGreaterThan(44_000);
		expect(harness.directBudgets[0]).toBeLessThanOrEqual(45_000);
		expect(harness.proxyBudgets[0]).toBeGreaterThan(0);
	});

	it("skips the proxied pass when the outer deadline fired during the direct pass", async () => {
		const harness = makeHarness({
			direct: async (controller) => {
				controller.abort(timeout());
				throw timeout();
			},
			proxy: [async () => new Response("via proxy", { status: 200 })],
		});
		await expect(harness.fetchIt()).rejects.toThrow("leg produced no response within 200ms");
		expect(harness.proxyBudgets).toHaveLength(0);
	});

	for (const status of [502, 503, 504]) {
		it(`retries once past a proxied ${status} and returns the answer that follows`, async () => {
			const discarded = gateway(status);
			const harness = makeHarness({
				direct: async () => new Response("denied", { status: 403 }),
				proxy: [
					async (_controller, clock) => {
						clock.nowMs += 10_000;
						return discarded;
					},
					async () => new Response("via proxy", { status: 200 }),
				],
			});
			const response = await harness.fetchIt();
			expect(response.status).toBe(200);
			expect(await response.text()).toBe("via proxy");
			expect(harness.proxyBudgets).toHaveLength(2);
			expect(discarded.bodyUsed).toBe(true);
		});
	}

	it("returns the retry's answer whatever its status, so a residential 404 still wins", async () => {
		const harness = makeHarness({
			direct: async () => new Response("denied", { status: 403 }),
			proxy: [async () => gateway(502), async () => new Response("gone", { status: 404 })],
		});
		const response = await harness.fetchIt();
		expect(response.status).toBe(404);
	});

	it("surfaces the direct block when all four proxied attempts answer a gateway status", async () => {
		const first = gateway(502);
		const second = gateway(502);
		const harness = makeHarness({
			direct: async () => new Response("denied", { status: 403 }),
			proxy: [async () => first, async () => gateway(503), async () => gateway(504), async () => second],
		});
		const response = await harness.fetchIt();
		expect(response.status).toBe(403);
		expect(await response.text()).toBe("denied");
		expect(harness.proxyBudgets).toHaveLength(4);
		expect(first.bodyUsed).toBe(true);
		expect(second.bodyUsed).toBe(true);
	});

	it("surfaces the direct block when the retry fails at transport level", async () => {
		const harness = makeHarness({
			direct: async () => new Response("denied", { status: 403 }),
			proxy: [
				async () => gateway(502),
				async () => {
					throw new Error("proxy connect refused");
				},
			],
		});
		const response = await harness.fetchIt();
		expect(response.status).toBe(403);
		expect(harness.proxyBudgets).toHaveLength(2);
	});

	it("rethrows the direct deadline when all four proxied attempts answer a gateway status", async () => {
		const harness = makeHarness({
			direct: async () => {
				throw timeout();
			},
			proxy: [async () => gateway(502), async () => gateway(502), async () => gateway(502), async () => gateway(502)],
		});
		await expect(harness.fetchIt()).rejects.toThrow("leg produced no response within 200ms");
		expect(harness.proxyBudgets).toHaveLength(4);
	});

	it("surfaces the direct block rather than retrying when the first attempt spent the budget", async () => {
		const discarded = gateway(502);
		const harness = makeHarness({
			direct: async () => new Response("denied", { status: 403 }),
			proxy: [
				async (_controller, clock) => {
					clock.nowMs += 85_000;
					return discarded;
				},
			],
		});
		const response = await harness.fetchIt({ totalMs: 90_000 });
		expect(response.status).toBe(403);
		expect(harness.proxyBudgets).toHaveLength(1);
		expect(discarded.bodyUsed).toBe(true);
	});

	it("propagates caller cancellation when a proxied gateway response arrives", async () => {
		const harness = makeHarness({
			direct: async () => new Response("denied", { status: 403 }),
			proxy: [
				async (controller) => {
					controller.abort(timeout());
					return gateway(502);
				},
			],
		});
		await expect(harness.fetchIt()).rejects.toThrow("leg produced no response within 200ms");
		expect(harness.proxyBudgets).toHaveLength(1);
	});

	it("returns a direct gateway answer as-is, leaving the direct pass unchanged", async () => {
		const harness = makeHarness({ direct: async () => new Response("origin gateway", { status: 502 }) });
		const response = await harness.fetchIt();
		expect(response.status).toBe(502);
		expect(await response.text()).toBe("origin gateway");
		expect(harness.proxyBudgets).toHaveLength(0);
	});

	it("aims the proxied pass at the terminal the direct pass was redirected to, not the entry URL", async () => {
		const harness = makeHarness({
			direct: async (_controller, _clock, onRedirect) => {
				onRedirect?.({ fromUrl: ENTRY_URL, toUrl: DEST_URL });
				return stamped(403, DEST_URL);
			},
			proxy: [async () => new Response("via proxy", { status: 200 })],
		});
		const response = await harness.fetchIt();
		expect(response.status).toBe(200);
		expect(harness.proxyUrls).toEqual([DEST_URL]);
	});

	it("aims the proxied pass at the last direct hop when the direct pass stalled after redirecting", async () => {
		const harness = makeHarness({
			direct: async (_controller, _clock, onRedirect) => {
				onRedirect?.({ fromUrl: ENTRY_URL, toUrl: DEST_URL });
				throw timeout();
			},
			proxy: [async () => new Response("via proxy", { status: 200 })],
		});
		const response = await harness.fetchIt();
		expect(response.status).toBe(200);
		expect(harness.proxyUrls).toEqual([DEST_URL]);
	});

	it("aims the proxied pass at the stamped terminal when the direct pass reported no hop", async () => {
		const harness = makeHarness({
			direct: async () => stamped(403, DEST_URL),
			proxy: [async () => new Response("via proxy", { status: 200 })],
		});
		const response = await harness.fetchIt();
		expect(response.status).toBe(200);
		expect(harness.proxyUrls).toEqual([DEST_URL]);
	});

	it("keeps the proxied pass on the entry URL when the direct block was unstamped and hop-silent", async () => {
		const harness = makeHarness({
			direct: async () => new Response("denied", { status: 403 }),
			proxy: [async () => new Response("via proxy", { status: 200 })],
		});
		const response = await harness.fetchIt();
		expect(response.status).toBe(200);
		expect(harness.proxyUrls).toEqual([ENTRY_URL]);
	});

	it("keeps the proxied pass on the entry URL when the direct response is stamped with the entry URL itself", async () => {
		const harness = makeHarness({
			direct: async () => stamped(403, ENTRY_URL),
			proxy: [async () => new Response("via proxy", { status: 200 })],
		});
		const response = await harness.fetchIt();
		expect(response.status).toBe(200);
		expect(harness.proxyUrls).toEqual([ENTRY_URL]);
	});

	it("keeps both proxied attempts on the frozen terminal across a gateway retry, draining the discarded body", async () => {
		const discarded = gateway(502);
		const harness = makeHarness({
			direct: async (_controller, _clock, onRedirect) => {
				onRedirect?.({ fromUrl: ENTRY_URL, toUrl: DEST_URL });
				return stamped(403, DEST_URL);
			},
			proxy: [
				async (_controller, clock) => {
					clock.nowMs += 10_000;
					return discarded;
				},
				async () => new Response("via proxy", { status: 200 }),
			],
		});
		const response = await harness.fetchIt();
		expect(response.status).toBe(200);
		expect(harness.proxyUrls).toEqual([DEST_URL, DEST_URL]);
		expect(discarded.bodyUsed).toBe(true);
	});

	it("still delivers the direct pass's redirect hops to the caller's onRedirect", async () => {
		const hops: Array<{ fromUrl: string; toUrl: string }> = [];
		const harness = makeHarness({
			direct: async (_controller, _clock, onRedirect) => {
				onRedirect?.({ fromUrl: ENTRY_URL, toUrl: DEST_URL });
				return new Response("denied", { status: 403 });
			},
			proxy: [async () => new Response("via proxy", { status: 200 })],
		});
		await harness.fetchIt({ onRedirect: (hop) => hops.push(hop) });
		expect(hops).toEqual([{ fromUrl: ENTRY_URL, toUrl: DEST_URL }]);
		expect(harness.proxyUrls).toEqual([DEST_URL]);
	});

	it("overturns a direct client-challenge 200 with the proxied pass", async () => {
		const harness = makeHarness({
			direct: async () => clientChallengeServedAt(ENTRY_URL),
			proxy: [async () => new Response("via proxy", { status: 200 })],
		});
		const response = await harness.fetchIt();
		expect(await response.text()).toBe("via proxy");
		expect(harness.proxyUrls).toEqual([ENTRY_URL]);
	});

	it("reads the challenge to its end before the proxied pass runs, freeing its connection", async () => {
		const challenge = clientChallengeServedAt(ENTRY_URL);
		const challengeReadWhenProxied: boolean[] = [];
		const harness = makeHarness({
			direct: async () => challenge,
			proxy: [
				async () => {
					challengeReadWhenProxied.push(challenge.bodyUsed);
					return new Response("via proxy", { status: 200 });
				},
			],
		});
		await harness.fetchIt();
		expect(challengeReadWhenProxied).toEqual([true]);
	});

	it("aims the proxied pass at the redirect terminal that served the challenge", async () => {
		const harness = makeHarness({
			direct: async (_controller, _clock, onRedirect) => {
				onRedirect?.({ fromUrl: ENTRY_URL, toUrl: DEST_URL });
				return clientChallengeServedAt(DEST_URL);
			},
			proxy: [async () => new Response("via proxy", { status: 200 })],
		});
		await harness.fetchIt();
		expect(harness.proxyUrls).toEqual([DEST_URL]);
	});

	it("surfaces the challenge readable, at the url that served it, when all four proxied attempts answer a gateway status", async () => {
		const harness = makeHarness({
			direct: async (_controller, _clock, onRedirect) => {
				onRedirect?.({ fromUrl: ENTRY_URL, toUrl: DEST_URL });
				return clientChallengeServedAt(DEST_URL);
			},
			proxy: [async () => gateway(502), async () => gateway(502), async () => gateway(502), async () => gateway(502)],
		});
		const response = await harness.fetchIt();
		expect(response.status).toBe(200);
		expect(response.url).toBe(DEST_URL);
		expect(await response.text()).toBe(CLIENT_CHALLENGE_HTML);
		expect(harness.proxyBudgets).toHaveLength(4);
	});

	it("returns a direct HTML article as the same answer, body intact, without a proxied pass", async () => {
		const articleHtml = `<!DOCTYPE html><html><head><title>Whale falls | Nature</title></head><body>${"<p>The whale falls lie along the abyssal plain.</p>".repeat(2000)}</body></html>`;
		const article = new Response(articleHtml, { status: 200, headers: HTML });
		const harness = makeHarness({ direct: async () => article });
		const response = await harness.fetchIt();
		expect(response).toBe(article);
		expect(await response.text()).toBe(articleHtml);
		expect(harness.proxyBudgets).toHaveLength(0);
	});

	it("rethrows a direct HTML body that fails while it is inspected, without a proxied pass", async () => {
		const harness = makeHarness({
			direct: async () =>
				new Response(
					new ReadableStream<Uint8Array>({
						pull(controller) {
							controller.error(new TypeError("terminated"));
						},
					}),
					{ status: 200, headers: HTML },
				),
		});
		await expect(harness.fetchIt()).rejects.toThrow("terminated");
		expect(harness.proxyBudgets).toHaveLength(0);
	});
	function networkFailure(): TransportLadderFailure {
		return new TransportLadderFailure({ legs: [], escalatedStatuses: [], error: new TypeError("fetch failed"), previousErrors: [], retryDisposition: "unclassified" });
	}

	it("keeps retrying past two gateway answers from the unlocker until it answers", async () => {
		const harness = makeHarness({
			direct: async () => new Response("denied", { status: 403 }),
			proxy: [
				async (_controller, clock) => {
					clock.nowMs += 11_300;
					return gateway(502);
				},
				async (_controller, clock) => {
					clock.nowMs += 20_200;
					return gateway(502);
				},
				async () => new Response("%PDF-1.5", { status: 200 }),
			],
		});
		const response = await harness.fetchIt({ totalMs: 145_000 });
		expect(response.status).toBe(200);
		expect(await response.text()).toBe("%PDF-1.5");
		expect(harness.proxyBudgets).toHaveLength(3);
	});

	it("retries a proxied attempt that fails with undici's network failure", async () => {
		const harness = makeHarness({
			direct: async () => new Response("denied", { status: 403 }),
			proxy: [
				async (_controller, clock) => {
					clock.nowMs += 57_100;
					throw networkFailure();
				},
				async () => new Response("%PDF-1.5", { status: 200 }),
			],
		});
		const response = await harness.fetchIt({ totalMs: 145_000 });
		expect(response.status).toBe(200);
		expect(harness.proxyBudgets).toHaveLength(2);
	});

	it("rethrows the network failure when every proxied attempt fails with it", async () => {
		const last = networkFailure();
		const harness = makeHarness({
			direct: async () => new Response("denied", { status: 403 }),
			proxy: [
				async () => { throw networkFailure(); },
				async () => { throw networkFailure(); },
				async () => { throw networkFailure(); },
				async () => { throw last; },
			],
		});
		await expect(harness.fetchIt({ totalMs: 145_000 })).rejects.toBe(last);
		expect(harness.proxyBudgets).toHaveLength(4);
	});

	it("rethrows the network failure without a retry when it spent the budget", async () => {
		const failure = networkFailure();
		const harness = makeHarness({
			direct: async () => new Response("denied", { status: 403 }),
			proxy: [
				async (_controller, clock) => {
					clock.nowMs += 135_000;
					throw failure;
				},
			],
		});
		await expect(harness.fetchIt({ totalMs: 145_000 })).rejects.toBe(failure);
		expect(harness.proxyBudgets).toHaveLength(1);
	});

	it("surfaces the direct block when gateway answers follow a network failure up to the attempt cap", async () => {
		const harness = makeHarness({
			direct: async () => new Response("denied", { status: 403 }),
			proxy: [
				async () => { throw networkFailure(); },
				async () => gateway(502),
				async () => gateway(503),
				async () => gateway(504),
			],
		});
		const response = await harness.fetchIt({ totalMs: 145_000 });
		expect(response.status).toBe(403);
		expect(harness.proxyBudgets).toHaveLength(4);
	});

	it("surfaces the direct block when a timeout follows a network failure on the last attempt", async () => {
		const harness = makeHarness({
			direct: async () => new Response("denied", { status: 403 }),
			proxy: [
				async () => { throw networkFailure(); },
				async () => { throw networkFailure(); },
				async () => { throw networkFailure(); },
				async () => { throw timeout(); },
			],
		});
		const response = await harness.fetchIt({ totalMs: 145_000 });
		expect(response.status).toBe(403);
		expect(harness.proxyBudgets).toHaveLength(4);
	});

	it("propagates an unclassified TypeError that is not undici's network failure", async () => {
		const error = new TransportLadderFailure({ legs: [], escalatedStatuses: [], error: new TypeError("Cannot read properties of undefined"), previousErrors: [], retryDisposition: "unclassified" });
		const harness = makeHarness({
			direct: async () => new Response("denied", { status: 403 }),
			proxy: [async () => { throw error; }],
		});
		await expect(harness.fetchIt()).rejects.toBe(error);
		expect(harness.proxyBudgets).toHaveLength(1);
	});

});

describe("withProxyOnlyLadder", () => {
	it("returns a gateway answer when the time left cannot seat a retry", async () => {
		const clock = { nowMs: 1_000_000 };
		const controller = new AbortController();
		let attempts = 0;
		const ladder = withProxyOnlyLadder({
			proxyFetch: async () => {
				attempts += 1;
				clock.nowMs += 20_000;
				return new Response("bad gateway", { status: 502 });
			},
			now: () => clock.nowMs,
		});

		const response = await ladder(ENTRY_URL, {
			headers: {},
			budget: createCrawlBudget({ signal: controller.signal, totalMs: 25_000, now: () => clock.nowMs }),
		});

		expect(response.status).toBe(502);
		expect(attempts).toBe(1);
	});

	function timeoutError(): Error {
		const error = new Error("timed out");
		error.name = "TimeoutError";
		return error;
	}

	function budgetOf(params: { totalMs: number; clock: { nowMs: number } }) {
		const { totalMs, clock } = params;
		return createCrawlBudget({ signal: new AbortController().signal, totalMs, now: () => clock.nowMs });
	}

	it("returns the second gateway answer rather than a third attempt", async () => {
		const clock = { nowMs: 1_000_000 };
		let attempts = 0;
		const ladder = withProxyOnlyLadder({
			proxyFetch: async () => {
				attempts += 1;
				return new Response("bad gateway", { status: 502 });
			},
			now: () => clock.nowMs,
		});

		const response = await ladder(ENTRY_URL, { headers: {}, budget: budgetOf({ totalMs: 100_000, clock }) });

		expect(response.status).toBe(502);
		expect(attempts).toBe(2);
	});

	it("surfaces the timeout once both attempts have timed out", async () => {
		const clock = { nowMs: 1_000_000 };
		const timeout = timeoutError();
		let attempts = 0;
		const ladder = withProxyOnlyLadder({
			proxyFetch: async () => {
				attempts += 1;
				throw timeout;
			},
			now: () => clock.nowMs,
		});

		await expect(ladder(ENTRY_URL, { headers: {}, budget: budgetOf({ totalMs: 100_000, clock }) })).rejects.toBe(timeout);
		expect(attempts).toBe(2);
	});

	it("surfaces a timeout when the time left cannot seat a retry", async () => {
		const clock = { nowMs: 1_000_000 };
		const timeout = timeoutError();
		let attempts = 0;
		const ladder = withProxyOnlyLadder({
			proxyFetch: async () => {
				attempts += 1;
				clock.nowMs += 20_000;
				throw timeout;
			},
			now: () => clock.nowMs,
		});

		await expect(ladder(ENTRY_URL, { headers: {}, budget: budgetOf({ totalMs: 25_000, clock }) })).rejects.toBe(timeout);
		expect(attempts).toBe(1);
	});

	it("does not retry an error that is not a timeout", async () => {
		const clock = { nowMs: 1_000_000 };
		const refused = new Error("refused");
		let attempts = 0;
		const ladder = withProxyOnlyLadder({
			proxyFetch: async () => {
				attempts += 1;
				throw refused;
			},
			now: () => clock.nowMs,
		});

		await expect(ladder(ENTRY_URL, { headers: {}, budget: budgetOf({ totalMs: 100_000, clock }) })).rejects.toBe(refused);
		expect(attempts).toBe(1);
	});

	it("makes no proxied request when the budget is under the attempt floor", async () => {
		const clock = { nowMs: 1_000_000 };
		let attempts = 0;
		const ladder = withProxyOnlyLadder({
			proxyFetch: async () => {
				attempts += 1;
				return new Response("ok");
			},
			now: () => clock.nowMs,
		});

		await expect(ladder(ENTRY_URL, { headers: {}, budget: budgetOf({ totalMs: 1_000, clock }) })).rejects.toThrow("floor");
		expect(attempts).toBe(0);
	});
});

describe("the exported proxy triggers", () => {
	it.each([403, 419, 429])("name a direct %i as worth the proxy", (status) => {
		expect(isProxyWorthyResponse(new Response(null, { status }))).toBe(true);
	});

	it.each([200, 404, 500])("leave a direct %i alone", (status) => {
		expect(isProxyWorthyResponse(new Response(null, { status }))).toBe(false);
	});

	it("name a timeout as worth the proxy", () => {
		expect(isProxyWorthyError(Object.assign(new Error("no headers"), { name: "TimeoutError" }))).toBe(true);
	});

	it("leave an unclassified error alone", () => {
		expect(isProxyWorthyError(new Error("getaddrinfo ENOTFOUND"))).toBe(false);
	});
});

it.each(["https://www.cia.gov/readingroom/", DEST_URL, undefined])("pins recovery away from rejected CIA homepage when last hop is %s", async (lastHop) => {
	const pdf = "https://www.cia.gov/readingroom/docs/report.pdf";
	const harness = makeHarness({ direct: async (_controller, _clock, onRedirect) => {
		if (lastHop !== undefined) onRedirect?.({ fromUrl: pdf, toUrl: lastHop });
		throw new TransportLadderFailure({ legs: [], escalatedStatuses: [], previousErrors: [], error: new DocumentLandingPageError({ requestedUrl: pdf, landingPageUrl: "https://www.cia.gov/readingroom/" }), retryDisposition: "recoverable" });
	}, proxy: [async () => new Response("%PDF-1.7")] });
	await harness.fetchIt();
	expect(harness.proxyUrls).toEqual([lastHop === "https://www.cia.gov/readingroom/" ? pdf : lastHop ?? ENTRY_URL]);
});

it("retries the document after different transports reject different landing pages", async () => {
	const pdf = "https://publisher.example/archive/docs/report.pdf";
	const landingPages = ["https://publisher.example/archive/", "https://publisher.example/archive/docs/"];
	const harness = makeHarness({ direct: async (_controller, _clock, onRedirect) => {
		for (const landingPageUrl of landingPages) onRedirect?.({ fromUrl: pdf, toUrl: landingPageUrl });
		throw new TransportLadderFailure({ legs: [], escalatedStatuses: [],
			previousErrors: landingPages.map(landingPageUrl => new DocumentLandingPageError({ requestedUrl: pdf, landingPageUrl })),
			error: Object.assign(new Error("timeout"), { name: "TimeoutError" }),
			retryDisposition: "recoverable",
		});
	}, proxy: [async () => new Response("%PDF-1.7")] });
	await harness.fetchIt();
	expect(harness.proxyUrls).toEqual([pdf]);
});
