import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { basename, join } from "node:path";
import express from "express";
import { authenticatedUserIdFrom } from "@packages/domain/user";
import {
	type ChangelogBanner,
	createCspNonceMiddleware,
	generateCspNonce,
	initBase,
	isChangelogVersion,
	GlobalNav,
	HtmxOmitted,
} from "@packages/web-shell";
import type { ResolveLogin } from "@packages/web-session";
import { JSDOM } from "jsdom";
import request from "supertest";
import { useLoopbackServer } from "@packages/web-test-harness";
import { createBlogApp } from "../../../app";
import { drawFigure } from "./blog-figure";
import { blogPostDocumentTitle } from "./blog-post.component";
import { labelTableCells } from "./blog-table-labels";
import { initBlogRoutes } from "./blog.page";
import { type BlogPosts, initBlogPosts } from "./blog.posts";

const serve = useLoopbackServer();

/** Every reader resolves to guest unless a test injects a different resolver —
 * the default that public crawler traffic hits. */
const guestResolver: ResolveLogin = async () => ({ isAuthenticated: false });

/** Resolves the canonical `hutch_sid=valid` cookie to an authenticated reader,
 * everything else to guest — the seam that drives the authenticated-nav test
 * without standing up a real session store (DI, not mocks). */
const authedResolver: ResolveLogin = async (cookieHeader) =>
	cookieHeader === "hutch_sid=valid"
		? { isAuthenticated: true, userId: authenticatedUserIdFrom("user-1"), emailVerified: true, ageLocked: false, sessionExpiresAt: 1_800_000_000 }
		: { isAuthenticated: false };

const STATIC_BASE_URL = "https://static.readplace.test";

const app = createBlogApp(
	{ staticBaseUrl: STATIC_BASE_URL, liveReload: false, renderNav: GlobalNav, htmx: HtmxOmitted },
	{
		resolveLogin: guestResolver,
		setUserLocale: async () => true,
		analyticsLogger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
		salt: "test-salt",
		now: () => new Date("2026-07-01T00:00:00.000Z"),
		generateVisitorId: () => "00000000-0000-4000-8000-000000000000",
		secureCookies: false,
		ownHost: "readplace.test",
		edgeSecret: "",
		appOrigin: "https://readplace.test",
	},
);
const blogPosts = initBlogPosts({ drawFigure, labelTableCells, ownHost: "readplace.com" });
const firstPost = blogPosts.getAllPosts()[0];

const FAKE_VERSION = "a1b2c3d4";
assert(isChangelogVersion(FAKE_VERSION));
const FAKE_BANNER: ChangelogBanner = {
	hook: "I added keyboard shortcuts to the reader",
	href: "/blog/keyboard-shortcuts?utm_source=changelog-banner&utm_medium=internal&utm_content=read-more",
	version: FAKE_VERSION,
};

/** Builds an app whose blog routes are driven by an injected `blogPosts`, so a
 * test can control the changelog banner independently of the on-disk posts. */
function appWithChangelogBanner(banner: ChangelogBanner | undefined) {
	const blogPostsStub: BlogPosts = {
		getAllPosts: () => [],
		findPostBySlug: () => undefined,
		getAllSlugs: () => [],
		getAllPostMetadata: () => [],
		getLatestChangelogBanner: () => banner,
	};
	const expressApp = express();
	expressApp.disable("x-powered-by");
	expressApp.use(createCspNonceMiddleware({ generateCspNonce }));
	const base = initBase({ staticBaseUrl: "", liveReload: false, renderNav: GlobalNav, htmx: HtmxOmitted });
	expressApp.use(
		"/blog",
		initBlogRoutes({ blogPosts: blogPostsStub, base, resolveLogin: guestResolver, staticBaseUrl: "" }),
	);
	return expressApp;
}

/** Builds an app whose blog routes resolve login via the given resolver, so a
 * test can drive the header between guest and authenticated nav by cookie. */
function appWithResolver(resolveLogin: ResolveLogin) {
	const expressApp = express();
	expressApp.disable("x-powered-by");
	expressApp.use(createCspNonceMiddleware({ generateCspNonce }));
	const base = initBase({ staticBaseUrl: "", liveReload: false, renderNav: GlobalNav, htmx: HtmxOmitted });
	expressApp.use("/blog", initBlogRoutes({ blogPosts, base, resolveLogin, staticBaseUrl: "" }));
	return expressApp;
}

describe("GET /blog", () => {
	it("should return 200 and HTML content", async () => {
		const response = await request(serve(app)).get("/blog");
		expect(response.status).toBe(200);
		expect(response.headers["content-type"]).toMatch(/text\/html/);
	});

	it("should render blog page title", async () => {
		const response = await request(serve(app)).get("/blog");
		const doc = new JSDOM(response.text).window.document;
		expect(doc.querySelector(".blog__title")?.textContent).toBe("Blog");
	});

	it("should render links to blog posts, each tagged so the click is attributable", async () => {
		const response = await request(serve(app)).get("/blog");
		const doc = new JSDOM(response.text).window.document;
		const card = doc.querySelector(".blog-card__link");
		assert(card, "the listing renders a card link per post");
		expect(card.getAttribute("href")).toBe(
			`/blog/${firstPost.slug}?utm_source=blog-index&utm_medium=internal&utm_content=${firstPost.slug}`,
		);
	});

	it("should render post titles in the listing", async () => {
		const response = await request(serve(app)).get("/blog");
		const doc = new JSDOM(response.text).window.document;
		const texts = Array.from(doc.querySelectorAll(".blog-card__title")).map((el) => el.textContent);
		expect(texts).toContain(firstPost.title);
	});

	it("should have correct SEO title", async () => {
		const response = await request(serve(app)).get("/blog");
		const doc = new JSDOM(response.text).window.document;
		expect(doc.title).toBe("Blog — Readplace");
	});

	it("should have canonical URL", async () => {
		const response = await request(serve(app)).get("/blog");
		const doc = new JSDOM(response.text).window.document;
		expect(doc.querySelector('link[rel="canonical"]')?.getAttribute("href")).toBe(
			"https://readplace.com/blog",
		);
	});

	it("should have the page-blog body class", async () => {
		const response = await request(serve(app)).get("/blog");
		const doc = new JSDOM(response.text).window.document;
		expect(doc.body.classList.contains("page-blog")).toBe(true);
	});

	it("should have Blog and BreadcrumbList structured data", async () => {
		const response = await request(serve(app)).get("/blog");
		const doc = new JSDOM(response.text).window.document;
		const schemas = Array.from(
			doc.querySelectorAll('script[type="application/ld+json"]'),
		).map((s) => JSON.parse(s.textContent ?? "{}"));

		const blog = schemas.find((s: { "@type": string }) => s["@type"] === "Blog");
		expect(blog).toBeDefined();
		expect(blog.url).toBe("https://readplace.com/blog");
		expect(Array.isArray(blog.blogPost)).toBe(true);
		expect(blog.blogPost.length).toBeGreaterThan(0);

		const breadcrumb = schemas.find((s: { "@type": string }) => s["@type"] === "BreadcrumbList");
		expect(breadcrumb).toBeDefined();
		expect(breadcrumb.itemListElement).toEqual([
			{ "@type": "ListItem", position: 1, name: "Home", item: "https://readplace.com/" },
			{ "@type": "ListItem", position: 2, name: "Blog", item: "https://readplace.com/blog" },
		]);
	});

	it("renders the guest header nav when no session cookie resolves to a user", async () => {
		const response = await request(serve(app)).get("/blog");
		const doc = new JSDOM(response.text).window.document;
		const nav = doc.querySelector("[data-test-nav-variant]");
		assert(nav, "nav must be rendered");
		expect(nav.getAttribute("data-test-nav-variant")).toBe("guest");
	});

	it("renders the authenticated header nav when the session cookie resolves to a user", async () => {
		const response = await request(serve(appWithResolver(authedResolver)))
			.get("/blog")
			.set("Cookie", "hutch_sid=valid");
		const doc = new JSDOM(response.text).window.document;
		const nav = doc.querySelector("[data-test-nav-variant]");
		assert(nav, "nav must be rendered");
		expect(nav.getAttribute("data-test-nav-variant")).toBe("authenticated");
		const items = Array.from(doc.querySelectorAll("[data-test-nav-item]")).map((el) =>
			el.getAttribute("data-test-nav-item"),
		);
		expect(items).toEqual(expect.arrayContaining(["queue", "install", "inbox", "account", "logout"]));
	});
});

describe("GET /blog/:slug", () => {
	it("should return 200 for a valid post slug", async () => {
		const response = await request(serve(app)).get(`/blog/${firstPost.slug}`);
		expect(response.status).toBe(200);
		expect(response.headers["content-type"]).toMatch(/text\/html/);
	});

	it("should render the document title from the post title", async () => {
		const response = await request(serve(app)).get(`/blog/${firstPost.slug}`);
		const doc = new JSDOM(response.text).window.document;
		expect(doc.title).toBe(blogPostDocumentTitle(firstPost.title));
	});

	it("should render the post title as h1", async () => {
		const response = await request(serve(app)).get(`/blog/${firstPost.slug}`);
		const doc = new JSDOM(response.text).window.document;
		expect(doc.querySelector(".blog-post__title")?.textContent).toBe(firstPost.title);
	});

	it("should render the post content as HTML", async () => {
		const response = await request(serve(app)).get(`/blog/${firstPost.slug}`);
		const doc = new JSDOM(response.text).window.document;
		expect(doc.querySelector(".blog-post__content")?.innerHTML.length ?? 0).toBeGreaterThan(0);
	});

	it("renders the shared TL;DR disclosure before the body", async () => {
		const response = await request(serve(app)).get(`/blog/${firstPost.slug}`);
		const doc = new JSDOM(response.text).window.document;
		const tldr = doc.querySelector("[data-test-tldr]");
		assert(tldr, "the post must render the TL;DR disclosure");
		const content = doc.querySelector(".blog-post__content");
		assert(content, "the post must render its body");
		expect(tldr.hasAttribute("open")).toBe(false);
		expect(tldr.hasAttribute("data-summary-toggle-url")).toBe(false);
		expect(tldr.compareDocumentPosition(content) & 4).toBe(4);
		expect(doc.querySelector("[data-test-reader-summary]")).toBeNull();
		expect(tldr.querySelector(".tldr-disclosure__preview")?.textContent).toBe(`${firstPost.excerpt} view more …`);
		assert("html" in firstPost.tldr, "a blog TL;DR is rendered markdown");
		const expectedBody = new JSDOM(`<div>${firstPost.tldr.html}</div>`).window.document.querySelector("div");
		assert(expectedBody, "the expected body must parse");
		expect(tldr.querySelector(".tldr-disclosure__body")?.innerHTML).toBe(expectedBody.innerHTML);
	});

	it("should render post metadata", async () => {
		const response = await request(serve(app)).get(`/blog/${firstPost.slug}`);
		const doc = new JSDOM(response.text).window.document;
		expect(doc.querySelector(".blog-post__author")?.textContent).toContain(firstPost.author);
		expect(doc.querySelector(".blog-post__date")?.getAttribute("datetime")).toBe(firstPost.date);
	});

	it("should have og:type set to article", async () => {
		const response = await request(serve(app)).get(`/blog/${firstPost.slug}`);
		const doc = new JSDOM(response.text).window.document;
		expect(doc.querySelector('meta[property="og:type"]')?.getAttribute("content")).toBe("article");
	});

	it("should have BlogPosting structured data", async () => {
		const response = await request(serve(app)).get(`/blog/${firstPost.slug}`);
		const doc = new JSDOM(response.text).window.document;
		const data = JSON.parse(
			doc.querySelector('script[type="application/ld+json"]')?.textContent ?? "{}",
		);
		expect(data["@type"]).toBe("BlogPosting");
		expect(data.headline).toBe(firstPost.title);
	});

	it("should publish a revision date only for a post that declares one", async () => {
		const posts = blogPosts.getAllPosts();
		const revised = posts.find((post) => post.lastModified !== undefined);
		const untouched = posts.find((post) => post.lastModified === undefined);
		assert(revised, "at least one post must declare a revision date");
		assert(untouched, "at least one post must have no revision date");

		async function publishedAndModified(slug: string) {
			const response = await request(serve(app)).get(`/blog/${slug}`);
			const doc = new JSDOM(response.text).window.document;
			const posting = JSON.parse(
				doc.querySelector('script[type="application/ld+json"]')?.textContent ?? "{}",
			);
			return [posting.datePublished, posting.dateModified];
		}

		expect(await publishedAndModified(revised.slug)).toEqual([revised.date, revised.lastModified]);
		expect(await publishedAndModified(untouched.slug)).toEqual([untouched.date, undefined]);
	});

	it("should have correct canonical URL", async () => {
		const response = await request(serve(app)).get(`/blog/${firstPost.slug}`);
		const doc = new JSDOM(response.text).window.document;
		expect(doc.querySelector('link[rel="canonical"]')?.getAttribute("href")).toBe(
			`https://readplace.com/blog/${firstPost.slug}`,
		);
	});

	it("should have the page-blog-post body class", async () => {
		const response = await request(serve(app)).get(`/blog/${firstPost.slug}`);
		const doc = new JSDOM(response.text).window.document;
		expect(doc.body.classList.contains("page-blog-post")).toBe(true);
	});

	it("should return 404 for an unknown slug", async () => {
		const response = await request(serve(app)).get("/blog/nonexistent-post");
		expect(response.status).toBe(404);
	});

	it("renders the not-found copy for an unknown slug", async () => {
		const response = await request(serve(app)).get("/blog/no-such-post");
		expect(response.status).toBe(404);
		const doc = new JSDOM(response.text).window.document;
		expect(doc.querySelector(".not-found__title")?.textContent).toBe("Page not found");
		expect(doc.querySelector(".not-found__text")?.textContent).toBe(
			"The page you are looking for does not exist or has been moved.",
		);
	});

	it("labels a post table's cells with their column header so they stack on a phone", async () => {
		const response = await request(serve(app)).get("/blog/pocket-migration");
		expect(response.status).toBe(200);
		const doc = new JSDOM(response.text).window.document;
		const labelled = doc.querySelector("td[data-label]");
		assert(labelled, "the post table's cells carry a data-label");
		const labels = Array.from(doc.querySelectorAll("td[data-label]")).map((td) =>
			td.getAttribute("data-label"),
		);
		expect(labels).toContain("Readplace");
	});
});

describe("share image", () => {
	for (const post of blogPosts.getAllPosts()) {
		it(`gives ${post.slug} a share image`, async () => {
			const expected = `${STATIC_BASE_URL}/og-image-1200x630.png`;
			const response = await request(serve(app)).get(`/blog/${post.slug}`);
			const doc = new JSDOM(response.text).window.document;
			expect(doc.querySelector('meta[property="og:image"]')?.getAttribute("content")).toBe(expected);
			const blogPosting = Array.from(doc.querySelectorAll('script[type="application/ld+json"]'))
				.map((script) => JSON.parse(script.textContent ?? ""))
				.find((block) => block["@type"] === "BlogPosting");
			expect(blogPosting?.image).toBe(expected);
		});
	}
});

describe("old hutch-vs-* slug redirects", () => {
	it("should 301 redirect hutch-vs-readwise-reader to readplace-vs-readwise-reader", async () => {
		const response = await request(serve(app)).get("/blog/hutch-vs-readwise-reader");
		expect(response.status).toBe(301);
		expect(response.headers.location).toBe("/blog/readplace-vs-readwise-reader");
	});

	it("should 301 redirect hutch-vs-instapaper to readplace-vs-instapaper", async () => {
		const response = await request(serve(app)).get("/blog/hutch-vs-instapaper");
		expect(response.status).toBe(301);
		expect(response.headers.location).toBe("/blog/readplace-vs-instapaper");
	});

	it("should 301 redirect hutch-vs-karakeep to readplace-vs-karakeep", async () => {
		const response = await request(serve(app)).get("/blog/hutch-vs-karakeep-hosted-vs-self-hosted-read-it-later");
		expect(response.status).toBe(301);
		expect(response.headers.location).toBe("/blog/readplace-vs-karakeep-hosted-vs-self-hosted-read-it-later");
	});

	it("should 301 redirect what-deepseek-vision-sees-of-a-scanned-page to what-an-ai-vision-model-sees-of-a-scanned-page", async () => {
		const response = await request(serve(app)).get("/blog/what-deepseek-vision-sees-of-a-scanned-page");
		expect(response.status).toBe(301);
		expect(response.headers.location).toBe("/blog/what-an-ai-vision-model-sees-of-a-scanned-page");
	});

	it("should 301 redirect why-i-built-readplace to why-readplace-exists", async () => {
		const response = await request(serve(app)).get("/blog/why-i-built-readplace");
		expect(response.status).toBe(301);
		expect(response.headers.location).toBe("/blog/why-readplace-exists");
	});

	it("should 301 redirect the deleted pdf-ocr-pipeline post to the post that replaced it", async () => {
		const response = await request(serve(app)).get("/blog/pdf-ocr-pipeline-tesseract-llm-hybrid");
		expect(response.status).toBe(301);
		expect(response.headers.location).toBe("/blog/readplace-now-reads-scans-in-15-languages");
	});

	it("answers an internally tagged old slug with one 301 straight to the current slug", async () => {
		const response = await request(serve(app)).get(
			"/blog/hutch-vs-instapaper?utm_medium=internal&utm_source=x&utm_content=y",
		);
		expect(response.status).toBe(301);
		expect(response.headers.location).toBe("/blog/readplace-vs-instapaper");
	});

	it("should 301 redirect the truncated karakeep slug to the full one", async () => {
		const response = await request(serve(app)).get("/blog/readplace-vs-karakeep-hosted-vs-self-hosted-read-it");
		expect(response.status).toBe(301);
		expect(response.headers.location).toBe("/blog/readplace-vs-karakeep-hosted-vs-self-hosted-read-it-later");
	});
});

describe("internally tagged blog URLs", () => {
	it("301s the blog index to its URL without utm_ parameters, keeping the others", async () => {
		const response = await request(serve(app)).get("/blog?utm_source=x&utm_medium=internal&utm_content=y&ref=z");
		expect(response.status).toBe(301);
		expect(response.headers.location).toBe("/blog?ref=z");
		expect(response.headers["cache-control"]).toBe("no-store");
	});

	it("301s a post to its clean URL whatever the case of the utm_ parameter names", async () => {
		const response = await request(serve(app)).get(
			`/blog/${firstPost.slug}?utm_medium=internal&UTM_Source=x&utm_content=y`,
		);
		expect(response.status).toBe(301);
		expect(response.headers.location).toBe(`/blog/${firstPost.slug}`);
	});

	it("serves a post tagged by an outside campaign as it is", async () => {
		const response = await request(serve(app)).get(`/blog/${firstPost.slug}?utm_source=hn`);
		expect(response.status).toBe(200);
	});

	it("answers an internally tagged unknown slug with 404", async () => {
		const response = await request(serve(app)).get(
			"/blog/no-such-post?utm_source=x&utm_medium=internal&utm_content=y",
		);
		expect(response.status).toBe(404);
	});
});

const SOURCE_POSTS_DIR = join(__dirname, "..", "..", "..", "..", "..", "src", "runtime", "web", "pages", "blog", "posts");

const SLUGS_REMOVED_WITHOUT_A_SUCCESSOR = new Set(["read-a-short-article-without-signing-in"]);

function gitLinesInPostsDir(args: string[]): string[] {
	return execFileSync("git", args, { cwd: SOURCE_POSTS_DIR, encoding: "utf-8" }).split("\n").filter(Boolean);
}

const isShallowClone = gitLinesInPostsDir(["rev-parse", "--is-shallow-repository"])[0] === "true";

function postSlugsRemovedFromGitHistory(): string[] {
	const onDisk = new Set(readdirSync(SOURCE_POSTS_DIR).filter((file) => file.endsWith(".md")));
	const everTracked = new Set(
		gitLinesInPostsDir(["log", "--no-renames", "--name-only", "--format=", "--", "."])
			.filter((path) => path.endsWith(".md"))
			.map((path) => basename(path)),
	);
	return [...everTracked].filter((file) => !onDisk.has(file)).map((file) => file.replace(/\.md$/, ""));
}

describe("slugs removed from the posts directory", () => {
	(isShallowClone ? it.skip : it)(
		"301 to a live post, unless the slug was removed without a successor",
		async () => {
			const removed = postSlugsRemovedFromGitHistory();
			expect(removed).toContain("why-i-built-readplace");
			const server = serve(app);

			for (const slug of removed) {
				const response = await request(server).get(`/blog/${slug}`);
				if (SLUGS_REMOVED_WITHOUT_A_SUCCESSOR.has(slug)) {
					expect({ slug, status: response.status }).toEqual({ slug, status: 404 });
					continue;
				}
				expect({ slug, status: response.status }).toEqual({ slug, status: 301 });
				const target = await request(server).get(response.headers.location);
				expect({ slug, target: response.headers.location, status: target.status }).toEqual({
					slug,
					target: response.headers.location,
					status: 200,
				});
			}
		},
	);
});

describe("GET /blog/sitemap.xml", () => {
	it("lists /blog and every post URL as absolute readplace.com URLs", async () => {
		const response = await request(serve(app)).get("/blog/sitemap.xml");
		expect(response.status).toBe(200);
		expect(response.headers["content-type"]).toMatch(/application\/xml/);
		expect(response.text).toContain("<loc>https://readplace.com/blog</loc>");
		expect(response.text).toContain(
			`<loc>https://readplace.com/blog/${firstPost.slug}</loc>`,
		);
	});

	it("carries no Content-Signal header (machine metadata, not a page)", async () => {
		const response = await request(serve(app)).get("/blog/sitemap.xml");
		expect(response.headers["content-signal"]).toBeUndefined();
	});

	async function sitemapLastmodFor(path: string): Promise<string | undefined> {
		const response = await request(serve(app)).get("/blog/sitemap.xml");
		const doc = new JSDOM(response.text, { contentType: "text/xml" }).window.document;
		const url = Array.from(doc.querySelectorAll("url")).find(
			(entry) => entry.querySelector("loc")?.textContent === `https://readplace.com${path}`,
		);
		return url?.querySelector("lastmod")?.textContent ?? undefined;
	}

	it("stamps a revised post with its revision date", async () => {
		const revised = blogPosts.getAllPosts().find((post) => post.lastModified !== undefined);
		assert(revised?.lastModified, "at least one post declares lastModified");
		expect(await sitemapLastmodFor(`/blog/${revised.slug}`)).toBe(revised.lastModified);
	});

	it("stamps an unrevised post with its publish date", async () => {
		const unrevised = blogPosts.getAllPosts().find((post) => post.lastModified === undefined);
		assert(unrevised, "at least one post has no lastModified");
		expect(await sitemapLastmodFor(`/blog/${unrevised.slug}`)).toBe(unrevised.date);
	});

	it("stamps /blog with the newest post's publish date", async () => {
		const newest = blogPosts
			.getAllPosts()
			.map((post) => post.date)
			.sort()
			.at(-1);
		expect(await sitemapLastmodFor("/blog")).toBe(newest);
	});
});

describe("GET /blog with Accept: text/markdown", () => {
	it("returns 200 with text/markdown content-type and an x-markdown-tokens header", async () => {
		const response = await request(serve(app)).get("/blog").set("Accept", "text/markdown");
		expect(response.status).toBe(200);
		expect(response.headers["content-type"]).toBe("text/markdown; charset=utf-8");
		expect(Number(response.headers["x-markdown-tokens"])).toBeGreaterThan(0);
	});

	it("emits the Content-Signal policy and Vary: Accept", async () => {
		const response = await request(serve(app)).get("/blog").set("Accept", "text/markdown");
		expect(response.headers["content-signal"]).toBe("search=yes, ai-input=yes, ai-train=yes");
		expect(response.headers.vary).toMatch(/\bAccept\b/);
	});

	it("renders the page heading as the markdown h1 and lists the first post title", async () => {
		const response = await request(serve(app)).get("/blog").set("Accept", "text/markdown");
		expect(response.text.startsWith("# Blog")).toBe(true);
		expect(response.text).toContain(firstPost.title);
	});

	it("does not include the rendered HTML chrome", async () => {
		const response = await request(serve(app)).get("/blog").set("Accept", "text/markdown");
		expect(response.text).not.toContain("<script");
		expect(response.text).not.toContain("data-test-");
	});
});

describe("GET /blog/:slug with Accept: text/markdown", () => {
	it("returns 200 with text/markdown and the canonical URL in frontmatter", async () => {
		const response = await request(serve(app))
			.get(`/blog/${firstPost.slug}`)
			.set("Accept", "text/markdown");
		expect(response.status).toBe(200);
		expect(response.headers["content-type"]).toBe("text/markdown; charset=utf-8");
		expect(response.text.startsWith(`# ${firstPost.title}`)).toBe(true);
		expect(response.text).toContain(`Canonical: https://readplace.com/blog/${firstPost.slug}`);
		expect(response.text).toContain(`Author: ${firstPost.author}`);
	});

	it("opens the post body with the TL;DR as a summary callout", async () => {
		const response = await request(serve(app))
			.get(`/blog/${firstPost.slug}`)
			.set("Accept", "text/markdown");
		expect(response.text).toContain("\n\n> [!summary] Summary (TL;DR)\n> ");
	});

	it("serves the raw markdown source verbatim, without HTML conversion", async () => {
		const response = await request(serve(app))
			.get(`/blog/${firstPost.slug}`)
			.set("Accept", "text/markdown");
		expect(response.text).toContain(firstPost.markdownContent.trim().split("\n")[0]);
	});
});

describe("GET /blog/changelog-banner", () => {
	async function fetchBanner(query = "", cookie?: string) {
		const pending = request(serve(appWithChangelogBanner(FAKE_BANNER))).get(`/blog/changelog-banner${query}`);
		const response = await (cookie === undefined ? pending : pending.set("Cookie", cookie));
		return { response, doc: new JSDOM(response.text).window.document };
	}

	it("returns the visible banner, ready to swap into the page, when a changelog banner exists", async () => {
		const { response, doc } = await fetchBanner();
		expect(response.status).toBe(200);
		expect(response.headers["content-type"]).toMatch(/text\/html/);
		const banner = doc.querySelector("[data-test-changelog-banner]");
		expect(banner?.classList.contains("changelog-banner--visible")).toBe(true);
		expect(banner?.querySelector(".changelog-banner__hook")?.textContent).toBe(FAKE_BANNER.hook);
		expect(banner?.querySelector(".changelog-banner__link")?.getAttribute("href")).toBe(FAKE_BANNER.href);
		expect(banner?.querySelector('form.changelog-banner__dismiss input[name="version"]')?.getAttribute("value")).toBe(
			FAKE_BANNER.version,
		);
	});

	it("carries the page's return path and click surface so the fetched banner dismisses and tracks like one rendered in place", async () => {
		const { doc } = await fetchBanner("?returnTo=%2Fview%3Furl%3Dx&surface=reader-public");
		expect(doc.querySelector('input[name="returnTo"]')?.getAttribute("value")).toBe("/view?url=x");
		const readMore = new URL(String(doc.querySelector(".changelog-banner__link")?.getAttribute("href")), "https://readplace.com");
		expect(readMore.searchParams.get("utm_term")).toBe("reader-public");
	});

	it("ignores a surface it does not know and a repeated return path rather than failing the banner", async () => {
		const { response, doc } = await fetchBanner("?returnTo=%2Fa&returnTo=%2Fb&surface=header");
		expect(response.status).toBe(200);
		expect(doc.querySelector('input[name="returnTo"]')?.getAttribute("value")).toBe("");
		const readMore = new URL(String(doc.querySelector(".changelog-banner__link")?.getAttribute("href")), "https://readplace.com");
		expect(readMore.searchParams.get("utm_term")).toBeNull();
	});

	it("returns 204 when the reader has dismissed this version", async () => {
		const { response } = await fetchBanner("", `rp_changelog_dismissed=${FAKE_BANNER.version}`);
		expect(response.status).toBe(204);
		expect(response.text).toBe("");
	});

	it("returns 204 with no body when there is nothing to announce", async () => {
		const response = await request(serve(appWithChangelogBanner(undefined))).get(
			"/blog/changelog-banner",
		);
		expect(response.status).toBe(204);
		expect(response.text).toBe("");
	});

	it("is matched as the banner endpoint, not as a post slug", async () => {
		const { response } = await fetchBanner();
		// A 404 would mean it fell through to the /:slug handler (NotFoundPage).
		expect(response.status).toBe(200);
	});
});

describe("changelog banner on /blog pages", () => {
	it("renders the visible banner on the index when one exists and is not dismissed", async () => {
		const response = await request(serve(appWithChangelogBanner(FAKE_BANNER))).get("/blog");
		const banner = new JSDOM(response.text).window.document.querySelector(
			"[data-test-changelog-banner]",
		);
		expect(banner?.classList.contains("changelog-banner--visible")).toBe(true);
		expect(banner?.querySelector(".changelog-banner__hook")?.textContent).toBe(FAKE_BANNER.hook);
	});

	it("renders the hidden shell on the index when there is nothing to announce", async () => {
		const response = await request(serve(appWithChangelogBanner(undefined))).get("/blog");
		const banner = new JSDOM(response.text).window.document.querySelector(
			"[data-test-changelog-banner]",
		);
		expect(banner?.classList.contains("changelog-banner--hidden")).toBe(true);
	});

	it("hides the banner when the dismissal cookie matches the banner version", async () => {
		const response = await request(serve(appWithChangelogBanner(FAKE_BANNER)))
			.get("/blog")
			.set("Cookie", `rp_changelog_dismissed=${FAKE_BANNER.version}`);
		const banner = new JSDOM(response.text).window.document.querySelector(
			"[data-test-changelog-banner]",
		);
		expect(banner?.classList.contains("changelog-banner--hidden")).toBe(true);
	});

	it("keeps showing the banner when the dismissal cookie is for a different version", async () => {
		const response = await request(serve(appWithChangelogBanner(FAKE_BANNER)))
			.get("/blog")
			.set("Cookie", "rp_changelog_dismissed=00000000");
		const banner = new JSDOM(response.text).window.document.querySelector(
			"[data-test-changelog-banner]",
		);
		expect(banner?.classList.contains("changelog-banner--visible")).toBe(true);
	});

	it("shows the banner with 200 (not 500) when the dismissal cookie is a malformed percent-escape", async () => {
		const response = await request(serve(appWithChangelogBanner(FAKE_BANNER)))
			.get("/blog")
			.set("Cookie", "rp_changelog_dismissed=%");
		expect(response.status).toBe(200);
		const banner = new JSDOM(response.text).window.document.querySelector(
			"[data-test-changelog-banner]",
		);
		expect(banner?.classList.contains("changelog-banner--visible")).toBe(true);
	});

	it("renders the banner on a post page too and posts that post's path so dismissing stays on the post", async () => {
		const slug = firstPost.slug;
		const blogPostsStub: BlogPosts = {
			getAllPosts: () => [firstPost],
			findPostBySlug: (s) => (s === slug ? firstPost : undefined),
			getAllSlugs: () => [slug],
			getAllPostMetadata: () => [{ slug, date: firstPost.date }],
			getLatestChangelogBanner: () => FAKE_BANNER,
		};
		const expressApp = express();
		expressApp.disable("x-powered-by");
		expressApp.use(createCspNonceMiddleware({ generateCspNonce }));
		const base = initBase({ staticBaseUrl: "", liveReload: false, renderNav: GlobalNav, htmx: HtmxOmitted });
		expressApp.use(
			"/blog",
			initBlogRoutes({ blogPosts: blogPostsStub, base, resolveLogin: guestResolver, staticBaseUrl: "" }),
		);

		const response = await request(serve(expressApp)).get(`/blog/${slug}`);
		const doc = new JSDOM(response.text).window.document;
		const banner = doc.querySelector("[data-test-changelog-banner]");
		expect(banner?.classList.contains("changelog-banner--visible")).toBe(true);
		const returnTo = doc.querySelector('.changelog-banner__dismiss input[name="returnTo"]');
		expect(returnTo?.getAttribute("value")).toBe(`/blog/${slug}`);
	});
});

describe("robots directives", () => {
	it("pins the blog index to index, follow so the blog is always indexable", async () => {
		const response = await request(serve(app)).get("/blog");
		const doc = new JSDOM(response.text).window.document;
		expect(doc.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe(
			"index, follow",
		);
	});

	it("pins every post to index, follow so the blog is always indexable", async () => {
		const response = await request(serve(app)).get(`/blog/${firstPost.slug}`);
		const doc = new JSDOM(response.text).window.document;
		expect(doc.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe(
			"index, follow",
		);
	});
});

describe("HTML responses carry the Content-Signal header", () => {
	it("sets Content-Signal and Vary: Accept on a plain HTML GET", async () => {
		const response = await request(serve(app)).get(`/blog/${firstPost.slug}`);
		expect(response.headers["content-signal"]).toBe("search=yes, ai-input=yes, ai-train=yes");
		expect(response.headers.vary).toMatch(/\bAccept\b/);
	});
});
