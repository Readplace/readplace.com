import { Logger } from "@packages/logger";
import {
	type FetchRedirectHop,
	type FetchTrackerHop,
	initResolveWrapperTarget,
	neverResolveChallengedTracker,
	neverResolveWrapperTarget,
	type TrackerHop,
	WRAPPER_RESOLVE_BUDGETS,
} from "./resolve-wrapper-target";

const HEADERS = { "user-agent": "test" };
const TRACKER = "https://javascriptweekly.com/link/100000/rss";
const PUBLISHER = "https://sqlite.org/lang_with.html#rcex3";
const APPLE = "https://apple.news/AjYm3jdR0S4uhs9hRKpJ1Sg";
const ARCHIVE = "https://archive.ph/Ab1cD";

function redirect(location: string | undefined, status = 302): Response {
	return new Response(null, { status, headers: location === undefined ? {} : { location } });
}

function capturingLogger(): { logger: Logger; lines: Array<{ level: string; line: string }> } {
	const lines: Array<{ level: string; line: string }> = [];
	const record = (level: string) => (line: unknown) => {
		lines.push({ level, line: String(line) });
	};
	return { logger: Logger.from({ info: record("info"), warn: record("warn"), error: record("error"), debug: record("debug") }), lines };
}

function scriptedHops(script: Record<string, () => Response | Promise<Response>>) {
	const requests: Array<{ url: string; init: { headers: Record<string, string>; signal: AbortSignal } }> = [];
	const fetchRedirectHop: FetchRedirectHop = async (url, init) => {
		requests.push({ url, init });
		const respond = script[url];
		if (respond === undefined) throw new Error(`unscripted hop: ${url}`);
		return respond();
	};
	return { fetchRedirectHop, requests };
}

function scriptedTrackerHops(script: Record<string, () => Response | TrackerHop>) {
	const requests: Array<{ url: string; init: { headers: Record<string, string>; signal: AbortSignal } }> = [];
	const fetchTrackerHop: FetchTrackerHop = async (url, init) => {
		requests.push({ url, init });
		const respond = script[url];
		if (respond === undefined) throw new Error(`unscripted hop: ${url}`);
		const answer = respond();
		return answer instanceof Response ? { response: answer, pageTarget: undefined } : answer;
	};
	return { fetchTrackerHop, requests };
}

function createResolver(overrides: Partial<Parameters<typeof initResolveWrapperTarget>[0]> = {}) {
	const { logger, lines } = capturingLogger();
	const resolve = initResolveWrapperTarget({
		fetchRedirectHop: async () => {
			throw new Error("fetchRedirectHop invoked unexpectedly");
		},
		fetchTrackerHop: async () => {
			throw new Error("fetchTrackerHop invoked unexpectedly");
		},
		resolveChallengedTracker: async () => {
			throw new Error("resolveChallengedTracker invoked unexpectedly");
		},
		challengeBudgetMs: 3000,
		resolveAppleNewsStoryUrl: async () => {
			throw new Error("resolveAppleNewsStoryUrl invoked unexpectedly");
		},
		headers: HEADERS,
		hopBudgetMs: 1000,
		totalBudgetMs: 2000,
		logger,
		...overrides,
	});
	return { resolve, lines };
}

function parsedLine(lines: Array<{ level: string; line: string }>, index = 0): Record<string, unknown> {
	return JSON.parse(lines[index].line);
}

describe("neverResolveChallengedTracker", () => {
	it("attempts nothing", async () => {
		expect(
			await neverResolveChallengedTracker("https://link.mail.beehiiv.com/ss/c/x", {
				signal: new AbortController().signal,
				budgetMs: 1,
			}),
		).toEqual({ kind: "not-attempted" });
	});
});

describe("neverResolveWrapperTarget", () => {
	it("resolves nothing", async () => {
		expect(await neverResolveWrapperTarget(TRACKER)).toBeUndefined();
	});
});

describe("initResolveWrapperTarget", () => {
	it("returns undefined without a request for a URL outside every wrapper family", async () => {
		const { resolve, lines } = createResolver();

		expect(await resolve(PUBLISHER)).toBeUndefined();
		expect(lines).toEqual([]);
	});

	describe("newsletter trackers", () => {
		it("requires a redirect response for the versioned Substack tracker", async () => {
			const versioned = "https://substack.com/redirect/2/synthetic-token";
			const first = scriptedTrackerHops({ [versioned]: () => redirect(PUBLISHER) });
			const refused = scriptedTrackerHops({ [versioned]: () => new Response("Unavailable", { status: 404 }) });
			expect(await createResolver({ fetchTrackerHop: first.fetchTrackerHop }).resolve(versioned)).toEqual({ url: PUBLISHER });
			expect(await createResolver({ fetchTrackerHop: refused.fetchTrackerHop }).resolve(versioned)).toEqual({ unresolved: "missing-original-evidence" });
			expect(first.requests.map(({ url }) => url)).toEqual([versioned]);
			expect(refused.requests.map(({ url }) => url)).toEqual([versioned]);
		});

		it("returns the first hop that leaves the tracker family without fetching it", async () => {
			const { fetchTrackerHop, requests } = scriptedTrackerHops({ [TRACKER]: () => redirect(PUBLISHER, 301) });
			const { resolve, lines } = createResolver({ fetchTrackerHop });

			expect(await resolve(TRACKER)).toEqual({ url: PUBLISHER });
			expect(requests.map((request) => request.url)).toEqual([TRACKER]);
			expect(requests[0].init.headers).toBe(HEADERS);
			expect(requests[0].init.signal).toBeInstanceOf(AbortSignal);
			expect(parsedLine(lines)).toEqual({
				stream: "wrapper-resolve",
				family: "newsletter-tracker",
				wrapperHost: "javascriptweekly.com",
				targetHost: "sqlite.org",
				hops: 1,
				outcome: "resolved",
			});
		});

		it("never writes the wrapper or target URL into the log line", async () => {
			const subscriberTracker = "https://leadershipintech.com/links/5134/0b1f0d9c-3b6e-4f9d-9a1e-6f0d5c8e2a11/email";
			const { fetchTrackerHop } = scriptedTrackerHops({ [subscriberTracker]: () => redirect(PUBLISHER) });
			const { resolve, lines } = createResolver({ fetchTrackerHop });

			await resolve(subscriberTracker);

			expect(lines[0].line).not.toContain("0b1f0d9c");
			expect(lines[0].line).not.toContain("lang_with");
		});

		it("follows a share.google link through Google's second hop to the publisher", async () => {
			const share = "https://share.google/AbCdEf123";
			const googleHop = "https://www.google.com/share.google?q=https%3A%2F%2Fpublisher.example%2Farticle";
			const { fetchTrackerHop, requests } = scriptedTrackerHops({
				[share]: () => redirect(googleHop),
				[googleHop]: () => redirect("https://publisher.example/article"),
			});
			const { resolve, lines } = createResolver({ fetchTrackerHop });

			expect(await resolve(share)).toEqual({ url: "https://publisher.example/article" });
			expect(requests.map((request) => request.url)).toEqual([share, googleHop]);
			expect(parsedLine(lines).hops).toBe(2);
		});

		it("follows a scheme upgrade of the same tracker before the real redirect", async () => {
			const insecure = "http://javascriptweekly.com/link/100000/rss";
			const { fetchTrackerHop } = scriptedTrackerHops({
				[insecure]: () => redirect(TRACKER, 301),
				[TRACKER]: () => redirect(PUBLISHER),
			});
			const { resolve } = createResolver({ fetchTrackerHop });

			expect(await resolve(insecure)).toEqual({ url: PUBLISHER });
		});

		it("resolves a relative Location against the hop that sent it", async () => {
			const { fetchTrackerHop } = scriptedTrackerHops({ [TRACKER]: () => redirect("/issues/700") });
			const { resolve } = createResolver({ fetchTrackerHop });

			expect(await resolve(TRACKER)).toEqual({ url: "https://javascriptweekly.com/issues/700" });
		});

		it("hands back a Mailchimp 'tweet this' intent verbatim — unwrapping it is the caller's job", async () => {
			const mailchimp = "https://us12.list-manage.com/track/click?u=abc&id=def&e=sub";
			const intent = "https://twitter.com/intent/tweet?url=https%3A%2F%2Fpublisher.example%2Farticle";
			const { fetchTrackerHop } = scriptedTrackerHops({ [mailchimp]: () => redirect(intent) });
			const { resolve } = createResolver({ fetchTrackerHop });

			expect(await resolve(mailchimp)).toEqual({ url: intent });
		});

		it.each([
			{ label: "a 200 instead of a redirect", respond: () => new Response("<html>", { status: 200 }), outcome: "not-a-redirect" },
			{ label: "a 404", respond: () => new Response(null, { status: 404 }), outcome: "not-a-redirect" },
			{ label: "a redirect without a Location", respond: () => redirect(undefined), outcome: "no-location" },
			{ label: "a non-HTTP Location", respond: () => redirect("mailto:editor@example.com"), outcome: "non-http-location" },
			{ label: "an unparsable Location", respond: () => redirect("http://["), outcome: "non-http-location" },
		])("gives up on $label", async ({ respond, outcome }) => {
			const { fetchTrackerHop } = scriptedTrackerHops({ [TRACKER]: respond });
			const { resolve, lines } = createResolver({ fetchTrackerHop });

			expect(await resolve(TRACKER)).toEqual({ unresolved: outcome === "non-http-location" ? "invalid-identity" : "missing-original-evidence" });
			expect(parsedLine(lines)).toMatchObject({ outcome, hops: 1 });
			expect(parsedLine(lines)).not.toHaveProperty("targetHost");
		});

		it("gives up after five hops that never leave the tracker family", async () => {
			const chain = Array.from({ length: 6 }, (_, index) => `https://javascriptweekly.com/link/${index}/rss`);
			const script = Object.fromEntries(chain.map((url, index) => [url, () => redirect(chain[index + 1] ?? PUBLISHER)]));
			const { fetchTrackerHop, requests } = scriptedTrackerHops(script);
			const { resolve, lines } = createResolver({ fetchTrackerHop });

			expect(await resolve(chain[0])).toEqual({ unresolved: "missing-original-evidence" });
			expect(requests).toHaveLength(5);
			expect(parsedLine(lines)).toMatchObject({ outcome: "hop-budget-exhausted", hops: 5 });
		});

		it("gives up when a hop throws, logging the failure without the URL", async () => {
			const { resolve, lines } = createResolver({
				fetchTrackerHop: async () => {
					throw new Error("fetch failed");
				},
			});

			expect(await resolve(TRACKER)).toEqual({ unresolved: "resolver-unavailable" });
			expect(lines[0].level).toBe("warn");
			expect(parsedLine(lines)).toEqual({
				stream: "wrapper-resolve",
				family: "newsletter-tracker",
				wrapperHost: "javascriptweekly.com",
				outcome: "failed",
				error: "fetch failed",
			});
		});

		it("stringifies a non-Error rejection in the failure line", async () => {
			const { resolve, lines } = createResolver({
				fetchTrackerHop: async () => {
					throw "socket hang up";
				},
			});

			expect(await resolve(TRACKER)).toEqual({ unresolved: "resolver-unavailable" });
			expect(parsedLine(lines).error).toBe("socket hang up");
		});

		it("aborts a hop that outlives the per-hop budget", async () => {
			const { resolve, lines } = createResolver({
				hopBudgetMs: 10,
				fetchTrackerHop: (_url, init) =>
					new Promise((_resolve, reject) => {
						init.signal.addEventListener("abort", () => reject(init.signal.reason));
					}),
			});

			expect(await resolve(TRACKER)).toEqual({ unresolved: "resolver-unavailable" });
			expect(parsedLine(lines)).toMatchObject({ outcome: "failed" });
		});
		describe("a tracker page that links onward instead of redirecting", () => {
			const HUBSPOT = "https://tenant.na1.hubspotlinks.com/Ctc/R+113/tenant/TOKEN";
			const HUBSPOT_TRACK =
				"https://tenant.na1.hubspotlinks.com/events/public/v1/encoded/track/tc/R+113/tenant/TOKEN?_ud=TOKEN&_jss=0";

			it("follows the page's fallback link to the tracker's own redirect", async () => {
				const { fetchTrackerHop, requests } = scriptedTrackerHops({
					[HUBSPOT]: () => ({ response: new Response(null, { status: 200 }), pageTarget: HUBSPOT_TRACK }),
					[HUBSPOT_TRACK]: () => redirect("https://www.youtube.com/watch?v=VIDEO", 307),
				});
				const { resolve, lines } = createResolver({ fetchTrackerHop });

				expect(await resolve(HUBSPOT)).toEqual({ url: "https://www.youtube.com/watch?v=VIDEO" });
				expect(requests.map((request) => request.url)).toEqual([HUBSPOT, HUBSPOT_TRACK]);
				expect(parsedLine(lines)).toEqual({
					stream: "wrapper-resolve",
					family: "newsletter-tracker",
					wrapperHost: "tenant.na1.hubspotlinks.com",
					targetHost: "www.youtube.com",
					hops: 2,
					outcome: "resolved",
				});
			});

			it("stays unresolved when the page's link leaves the tracker family", async () => {
				const { fetchTrackerHop, requests } = scriptedTrackerHops({
					[HUBSPOT]: () => ({ response: new Response(null, { status: 200 }), pageTarget: "https://tenant.na1.hubspotlinks.com/" }),
				});
				const { resolve, lines } = createResolver({ fetchTrackerHop });

				expect(await resolve(HUBSPOT)).toEqual({ unresolved: "missing-original-evidence" });
				expect(requests).toHaveLength(1);
				expect(parsedLine(lines)).toMatchObject({ outcome: "page-link-not-a-tracker", hops: 1, status: 200 });
			});
		});

		describe("a tracker behind a Cloudflare challenge", () => {
			const BEEHIIV = "https://link.mail.beehiiv.com/ss/c/u001.TOKEN/4vf/TOKEN/h101/h001.TOKEN";

			function challenge(): Response {
				return new Response(null, { status: 403, headers: { "cf-mitigated": "challenge" } });
			}

			it("asks the unlocker for the destination under the challenge budget", async () => {
				const { fetchTrackerHop } = scriptedTrackerHops({ [BEEHIIV]: challenge });
				const asked: Array<{ url: string; budgetMs: number; signal: AbortSignal }> = [];
				const { resolve, lines } = createResolver({
					fetchTrackerHop,
					challengeBudgetMs: WRAPPER_RESOLVE_BUDGETS.challengeBudgetMs,
					resolveChallengedTracker: async (url, init) => {
						asked.push({ url, ...init });
						return { kind: "navigated", url: "https://publisher.example/article?utm_source=letter", status: 200 };
					},
				});

				expect(await resolve(BEEHIIV)).toEqual({ url: "https://publisher.example/article?utm_source=letter" });
				expect(asked.map(({ url, budgetMs }) => ({ url, budgetMs }))).toEqual([{ url: BEEHIIV, budgetMs: 60_000 }]);
				expect(parsedLine(lines)).toEqual({
					stream: "wrapper-resolve",
					family: "newsletter-tracker",
					wrapperHost: "link.mail.beehiiv.com",
					targetHost: "publisher.example",
					hops: 1,
					outcome: "resolved",
					status: 200,
					transport: "proxy",
				});
			});

			it("keeps the unlocker running after the direct hops' total deadline has passed", async () => {
				const { fetchTrackerHop } = scriptedTrackerHops({ [BEEHIIV]: challenge });
				const { resolve } = createResolver({
					fetchTrackerHop,
					totalBudgetMs: 10,
					challengeBudgetMs: 5000,
					resolveChallengedTracker: async (_url, init) => {
						await new Promise((done) => setTimeout(done, 30));
						expect(init.signal.aborted).toBe(false);
						return { kind: "navigated", url: "https://publisher.example/article", status: 200 };
					},
				});

				expect(await resolve(BEEHIIV)).toEqual({ url: "https://publisher.example/article" });
			});

			it("aborts the unlocker once the challenge budget runs out", async () => {
				const { fetchTrackerHop } = scriptedTrackerHops({ [BEEHIIV]: challenge });
				const { resolve, lines } = createResolver({
					fetchTrackerHop,
					challengeBudgetMs: 10,
					resolveChallengedTracker: (_url, init) =>
						new Promise((_resolve, reject) => {
							init.signal.addEventListener("abort", () => reject(init.signal.reason));
						}),
				});

				expect(await resolve(BEEHIIV)).toEqual({ unresolved: "resolver-unavailable" });
				expect(parsedLine(lines)).toMatchObject({ outcome: "challenge-failed", transport: "proxy", hops: 1 });
			});

			it("stays unresolved when the unlocker reaches no destination", async () => {
				const { fetchTrackerHop } = scriptedTrackerHops({ [BEEHIIV]: challenge });
				const { resolve, lines } = createResolver({
					fetchTrackerHop,
					resolveChallengedTracker: async () => ({ kind: "not-navigated", status: 400 }),
				});

				expect(await resolve(BEEHIIV)).toEqual({ unresolved: "resolver-unavailable" });
				expect(parsedLine(lines)).toEqual({
					stream: "wrapper-resolve",
					family: "newsletter-tracker",
					wrapperHost: "link.mail.beehiiv.com",
					hops: 1,
					outcome: "challenge-unresolved",
					status: 400,
					transport: "proxy",
				});
			});

			it("stays unresolved, logging the error, when the unlocker throws", async () => {
				const { fetchTrackerHop } = scriptedTrackerHops({ [BEEHIIV]: challenge });
				const { resolve, lines } = createResolver({
					fetchTrackerHop,
					resolveChallengedTracker: async () => {
						throw new Error("proxy gateway 502");
					},
				});

				expect(await resolve(BEEHIIV)).toEqual({ unresolved: "resolver-unavailable" });
				expect(parsedLine(lines)).toMatchObject({ outcome: "challenge-failed", error: "proxy gateway 502", transport: "proxy" });
			});

			it("leaves a challenge the caller cannot unlock for a later attempt", async () => {
				const { fetchTrackerHop } = scriptedTrackerHops({ [BEEHIIV]: challenge });
				const { resolve, lines } = createResolver({ fetchTrackerHop, resolveChallengedTracker: neverResolveChallengedTracker });

				expect(await resolve(BEEHIIV)).toEqual({ unresolved: "resolver-unavailable" });
				expect(parsedLine(lines)).toMatchObject({ outcome: "challenge-deferred", hops: 1, status: 403 });
			});

			it("never sends a challenged tracker outside the unlockable set to the unlocker", async () => {
				const { fetchTrackerHop } = scriptedTrackerHops({ [TRACKER]: challenge });
				const { resolve, lines } = createResolver({ fetchTrackerHop });

				expect(await resolve(TRACKER)).toEqual({ unresolved: "missing-original-evidence" });
				expect(parsedLine(lines)).toMatchObject({ outcome: "not-a-redirect", hops: 1, status: 403 });
			});

			it.each([
				{ label: "a 403 without the challenge marker", respond: () => new Response(null, { status: 403 }) },
				{ label: "a 400", respond: () => new Response(null, { status: 400, headers: { "cf-mitigated": "challenge" } }) },
			])("never sends $label to the unlocker", async ({ respond }) => {
				const { fetchTrackerHop } = scriptedTrackerHops({ [BEEHIIV]: respond });
				const { resolve, lines } = createResolver({ fetchTrackerHop });

				expect(await resolve(BEEHIIV)).toEqual({ unresolved: "missing-original-evidence" });
				expect(parsedLine(lines)).toMatchObject({ outcome: "not-a-redirect", hops: 1 });
			});
		});
	});

	describe("Apple News", () => {
		it("returns the story URL the shell resolves to, under the total deadline", async () => {
			let received: { url: string; signal: AbortSignal } | undefined;
			const { resolve, lines } = createResolver({
				resolveAppleNewsStoryUrl: async (url, init) => {
					received = { url, signal: init.signal };
					return { kind: "story", url: "https://www.abc.net.au/news/story" };
				},
			});

			expect(await resolve(`${APPLE}?articleList=x`)).toEqual({ url: "https://www.abc.net.au/news/story" });
			expect(received?.url).toBe(`${APPLE}?articleList=x`);
			expect(received?.signal).toBeInstanceOf(AbortSignal);
			expect(parsedLine(lines)).toEqual({
				stream: "wrapper-resolve",
				family: "apple-news",
				wrapperHost: "apple.news",
				targetHost: "www.abc.net.au",
				hops: 1,
				outcome: "resolved",
			});
		});

		it("answers that an Apple News link whose shell names no story is its own original", async () => {
			const { resolve, lines } = createResolver({ resolveAppleNewsStoryUrl: async () => ({ kind: "no-story-url" }) });

			expect(await resolve(APPLE)).toEqual({ ownOriginal: true });
			expect(parsedLine(lines)).toEqual({ stream: "wrapper-resolve", family: "apple-news", wrapperHost: "apple.news", hops: 1, outcome: "no-story-url" });
		});

		it("stays unresolved while the Apple News shell is unavailable", async () => {
			const { resolve, lines } = createResolver({ resolveAppleNewsStoryUrl: async () => ({ kind: "unavailable" }) });

			expect(await resolve(APPLE)).toEqual({ unresolved: "resolver-unavailable" });
			expect(parsedLine(lines)).toMatchObject({ outcome: "shell-unavailable" });
		});
	});

	describe("archive snapshots", () => {
		it("reads the original from the Memento Link header", async () => {
			const { fetchRedirectHop } = scriptedHops({
				[ARCHIVE]: () =>
					new Response(null, {
						status: 200,
						headers: {
							link: '<https://publisher.example/article>; rel="original", <https://archive.ph/timemap/https://publisher.example/article>; rel="timemap"; type="application/link-format"',
						},
					}),
			});
			const { resolve, lines } = createResolver({ fetchRedirectHop });

			expect(await resolve(ARCHIVE)).toEqual({ url: "https://publisher.example/article", contentSourceUrl: ARCHIVE });
			expect(parsedLine(lines)).toMatchObject({ family: "archive-snapshot", targetHost: "publisher.example", outcome: "resolved" });
		});

		it("accepts a multi-valued rel that includes original", async () => {
			const { fetchRedirectHop } = scriptedHops({
				[ARCHIVE]: () =>
					new Response(null, { status: 200, headers: { link: '<https://publisher.example/a>; rel="timegate original"' } }),
			});
			const { resolve } = createResolver({ fetchRedirectHop });

			expect(await resolve(ARCHIVE)).toEqual({ url: "https://publisher.example/a", contentSourceUrl: ARCHIVE });
		});

		it.each([
			{ label: "a 200 without a Link header", link: undefined, outcome: "no-memento-original" },
			{
				label: "a Link header without an original relation",
				link: '<https://archive.ph/timemap/x>; rel="timemap"',
				outcome: "no-memento-original",
			},
			{ label: "a non-HTTP original", link: '<ftp://files.example/a>; rel="original"', outcome: "non-http-location" },
		])("gives up on $label", async ({ link, outcome }) => {
			const headers: Record<string, string> = link === undefined ? {} : { link };
			const { fetchRedirectHop } = scriptedHops({ [ARCHIVE]: () => new Response(null, { status: 200, headers }) });
			const { resolve, lines } = createResolver({ fetchRedirectHop });

			expect(await resolve(ARCHIVE)).toEqual({ unresolved: outcome === "non-http-location" ? "invalid-identity" : "missing-original-evidence" });
			expect(parsedLine(lines)).toMatchObject({ outcome });
		});

		it("keys an archive.today short link on itself when the archive answers 429", async () => {
			const { fetchRedirectHop } = scriptedHops({ [ARCHIVE]: () => new Response(null, { status: 429 }) });
			const { resolve, lines } = createResolver({ fetchRedirectHop });

			expect(await resolve(ARCHIVE)).toEqual({ ownOriginal: true });
			expect(parsedLine(lines)).toEqual({ stream: "wrapper-resolve", family: "archive-snapshot", wrapperHost: "archive.ph", hops: 1, outcome: "archive-unreachable", status: 429 });
		});

		it("keys it on itself when the hop throws", async () => {
			const { fetchRedirectHop } = scriptedHops({
				[ARCHIVE]: () => {
					throw new Error("socket hang up");
				},
			});
			const { resolve, lines } = createResolver({ fetchRedirectHop });

			expect(await resolve(ARCHIVE)).toEqual({ ownOriginal: true });
			expect(parsedLine(lines)).toEqual({ stream: "wrapper-resolve", family: "archive-snapshot", wrapperHost: "archive.ph", hops: 1, outcome: "archive-unreachable", error: "socket hang up" });
		});

		it("keys it on itself when the total budget aborts the hop", async () => {
			const { resolve, lines } = createResolver({
				totalBudgetMs: 1,
				fetchRedirectHop: (_url, init) =>
					new Promise((_resolve, reject) => {
						init.signal.addEventListener("abort", () => reject(init.signal.reason));
					}),
			});

			expect(await resolve(ARCHIVE)).toEqual({ ownOriginal: true });
			expect(parsedLine(lines)).toMatchObject({ outcome: "archive-unreachable", hops: 1 });
		});

		it("follows a redirect to an archive.today mirror before reading the Link header", async () => {
			const MIRROR = "https://archive.li/Ab1cD";
			const { fetchRedirectHop, requests } = scriptedHops({
				[ARCHIVE]: () => redirect(MIRROR),
				[MIRROR]: () =>
					new Response(null, { status: 200, headers: { link: '<https://publisher.example/article>; rel="original"' } }),
			});
			const { resolve, lines } = createResolver({ fetchRedirectHop });

			expect(await resolve(ARCHIVE)).toEqual({ url: "https://publisher.example/article", contentSourceUrl: MIRROR });
			expect(requests.map((request) => request.url)).toEqual([ARCHIVE, MIRROR]);
			expect(parsedLine(lines)).toMatchObject({ outcome: "resolved", hops: 2 });
		});

		it.each([
			{ label: "a redirect off the archive hosts", response: () => redirect("https://publisher.example/article") },
			{ label: "a redirect without a Location", response: () => redirect(undefined) },
			{ label: "a redirect to a non-HTTP Location", response: () => redirect("ftp://archive.li/Ab1cD") },
		])("stops at $label without a Link header", async ({ response }) => {
			const { fetchRedirectHop, requests } = scriptedHops({ [ARCHIVE]: response });
			const { resolve, lines } = createResolver({ fetchRedirectHop });

			expect(await resolve(ARCHIVE)).toEqual({ unresolved: "missing-original-evidence" });
			expect(requests).toHaveLength(1);
			expect(parsedLine(lines)).toMatchObject({ outcome: "no-memento-original", hops: 1 });
		});

		it("gives up after five redirects between archive mirrors", async () => {
			const mirrors = ["https://archive.ph/Ab1cD", "https://archive.li/Ab1cD", "https://archive.md/Ab1cD"];
			const { fetchRedirectHop, requests } = scriptedHops({
				[mirrors[0]]: () => redirect(mirrors[1]),
				[mirrors[1]]: () => redirect(mirrors[2]),
				[mirrors[2]]: () => redirect(mirrors[0]),
			});
			const { resolve, lines } = createResolver({ fetchRedirectHop });

			expect(await resolve(ARCHIVE)).toEqual({ unresolved: "missing-original-evidence" });
			expect(requests).toHaveLength(5);
			expect(parsedLine(lines)).toMatchObject({ outcome: "hop-budget-exhausted", hops: 5 });
		});
	});
});


it.each(["https://archive.ph/o/abc/javascript:alert(1)", "https://x.com/intent/post"])("does not turn an unresolved syntactic wrapper into an archive lookup: %s", async (url) => {
	const { resolve, lines } = createResolver();
	expect(await resolve(url)).toBeUndefined();
	expect(lines).toEqual([]);
});
