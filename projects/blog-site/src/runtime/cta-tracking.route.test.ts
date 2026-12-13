import request from "supertest";
import { GlobalNav, HtmxOmitted } from "@packages/web-shell";
import type { ResolveLogin } from "@packages/web-session";
import type { Logger } from "@packages/logger";
import type { AnalyticsEvent } from "@packages/web-analytics";
import { describeUntrackedCtas, findUntrackedCtas, useLoopbackServer } from "@packages/web-test-harness";
import { createBlogApp } from "./app";
import { drawFigure } from "./web/pages/blog/blog-figure";
import { labelTableCells } from "./web/pages/blog/blog-table-labels";
import { initBlogPosts } from "./web/pages/blog/blog.posts";

const serve = useLoopbackServer();

const discard: Logger.Typed<AnalyticsEvent> = {
	info: () => {},
	error: () => {},
	warn: () => {},
	debug: () => {},
};

const guestResolver: ResolveLogin = async () => ({ isAuthenticated: false });

const BROWSER_HEADERS: Record<string, string> = {
	"User-Agent":
		"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36",
	"Accept-Language": "en-US,en;q=0.9",
	"Sec-Fetch-Mode": "navigate",
	"Sec-Fetch-Dest": "document",
};

const OWN_HOST = "readplace.com";

function makeApp() {
	return createBlogApp(
		{ staticBaseUrl: "", liveReload: false, renderNav: GlobalNav, htmx: HtmxOmitted },
		{
			resolveLogin: guestResolver,
			setUserLocale: async () => true,
			analyticsLogger: discard,
			salt: "test-salt",
			now: () => new Date("2026-07-01T00:00:00.000Z"),
			generateVisitorId: () => "00000000-0000-4000-8000-000000000000",
			secureCookies: false,
			ownHost: OWN_HOST,
			edgeSecret: "",
			appOrigin: "https://readplace.test",
		},
	);
}

describe("every same-origin CTA carries its own utm_source", () => {
	const app = makeApp();
	const slugs = initBlogPosts({ drawFigure, labelTableCells, ownHost: OWN_HOST }).getAllSlugs();
	const paths = ["/blog", "/blog/no-such-post", ...slugs.map((slug) => `/blog/${slug}`)];

	it("checks at least one published post", () => {
		expect(slugs.length).toBeGreaterThan(0);
	});

	for (const path of paths) {
		it(`holds across ${path}`, async () => {
			const response = await request(serve(app)).get(path).set(BROWSER_HEADERS);
			const found = findUntrackedCtas(response.text, { skipSelectors: [], ownOrigin: `https://${OWN_HOST}` });
			const untracked: string[] = [];
			for (const line of describeUntrackedCtas(found)) untracked.push(`${path}  ${line}`);

			expect(untracked).toEqual([]);
		});
	}
});
