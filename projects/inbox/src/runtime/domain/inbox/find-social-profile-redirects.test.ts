import type { FetchRedirectHop } from "@packages/crawl-article";
import { Logger, noopLogger } from "@packages/logger";
import { initFindSocialProfileRedirects } from "./find-social-profile-redirects";

type Hop = { status: number; location?: string };

const TRACKER = "https://brand.cmail19.com/t/j-l-abc-def-j/";
const HEADERS = { "user-agent": "test" };

function redirectTo(location: string): Hop {
	return { status: 302, location };
}

function setup(hops: Record<string, Hop>, overrides: { fetchRedirectHop?: FetchRedirectHop; concurrency?: number; totalTimeoutMs?: number; linkTimeoutMs?: number } = {}) {
	const fetched: string[] = [];
	const find = initFindSocialProfileRedirects({
		fetchRedirectHop: overrides.fetchRedirectHop ?? (async (url) => {
			fetched.push(url);
			const hop = hops[url];
			if (hop === undefined) throw new Error("connection refused");
			return new Response(null, { status: hop.status, headers: hop.location === undefined ? {} : { location: hop.location } });
		}),
		headers: HEADERS,
		concurrency: overrides.concurrency ?? 2,
		linkTimeoutMs: overrides.linkTimeoutMs ?? 1_000,
		totalTimeoutMs: overrides.totalTimeoutMs ?? 1_000,
		logger: Logger.from(noopLogger),
	});
	return { fetched, find: (urls: string[], listUnsubscribeUrls: string[] = []) => find({ urls, listUnsubscribeUrls }) };
}

const hangUntilAborted: FetchRedirectHop = (_url, { signal }) =>
	new Promise((_resolve, reject) => {
		if (signal.aborted) reject(signal.reason);
		signal.addEventListener("abort", () => reject(signal.reason));
	});

describe("initFindSocialProfileRedirects", () => {
	it("finds a link that redirects to a profile without requesting the profile", async () => {
		const { find, fetched } = setup({ [TRACKER]: redirectTo("https://www.tiktok.com/@brand?_r=1") });

		expect(await find([TRACKER])).toEqual(new Set([TRACKER]));
		expect(fetched).toEqual([TRACKER]);
	});

	it("follows a relative redirect and a second tracker to the profile", async () => {
		const { find } = setup({
			[TRACKER]: redirectTo("/next"),
			"https://brand.cmail19.com/next": redirectTo("https://short.example.com/abc"),
			"https://short.example.com/abc": redirectTo("https://www.instagram.com/accounts/login/?next=https%3A%2F%2Fwww.instagram.com%2Fbrand%2F"),
		});

		expect(await find([TRACKER])).toEqual(new Set([TRACKER]));
	});

	it.each<{ outcome: string; hops: Record<string, Hop> }>([
		{ outcome: "an ordinary page", hops: { [TRACKER]: redirectTo("https://example.com/post"), "https://example.com/post": { status: 200 } } },
		{ outcome: "a page that is not a redirect", hops: { [TRACKER]: { status: 200, location: "https://www.facebook.com/brand" } } },
		{ outcome: "an error that carries a location", hops: { [TRACKER]: { status: 403, location: "https://www.facebook.com/brand" } } },
		{ outcome: "a redirect without a location", hops: { [TRACKER]: { status: 302 } } },
		{ outcome: "a location that is not a URL", hops: { [TRACKER]: redirectTo("https://") } },
		{ outcome: "a refused connection", hops: {} },
	])("leaves out a link that ends in $outcome", async ({ hops }) => {
		expect(await setup(hops).find([TRACKER])).toEqual(new Set());
	});

	it("stops before requesting an unsubscribe endpoint a tracker leads to", async () => {
		const unsubscribe = "https://brand.example.com/unsubscribe?id=1";
		const { find, fetched } = setup({ [TRACKER]: redirectTo(unsubscribe) });

		expect(await find([TRACKER], [unsubscribe])).toEqual(new Set());
		expect(fetched).toEqual([TRACKER]);
	});

	it("gives up on a redirect loop after five requests", async () => {
		const { find, fetched } = setup({ [TRACKER]: redirectTo(TRACKER) });

		expect(await find([TRACKER])).toEqual(new Set());
		expect(fetched).toHaveLength(5);
	});

	it.each([
		{ budget: "link", linkTimeoutMs: 5, totalTimeoutMs: 10_000 },
		{ budget: "total", linkTimeoutMs: 10_000, totalTimeoutMs: 5 },
	])("leaves out links that outlast the $budget timeout", async ({ linkTimeoutMs, totalTimeoutMs }) => {
		const { find } = setup({}, { fetchRedirectHop: hangUntilAborted, linkTimeoutMs, totalTimeoutMs, concurrency: 1 });

		expect(await find([TRACKER, `${TRACKER}2`])).toEqual(new Set());
	});

	it("never has more requests open than its concurrency, and still checks every link", async () => {
		let open = 0;
		let mostOpen = 0;
		const urls = Array.from({ length: 7 }, (_, index) => `${TRACKER}${index}`);
		const { find } = setup({}, {
			concurrency: 3,
			fetchRedirectHop: async () => {
				open += 1;
				mostOpen = Math.max(mostOpen, open);
				await new Promise((resolve) => setImmediate(resolve));
				open -= 1;
				return new Response(null, { status: 302, headers: { location: "https://www.facebook.com/brand" } });
			},
		});

		expect(await find(urls)).toEqual(new Set(urls));
		expect(mostOpen).toBe(3);
	});
});
