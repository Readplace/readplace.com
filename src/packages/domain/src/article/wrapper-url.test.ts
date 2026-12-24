import {
	hasWrapperShape,
	isArchiveHost,
	isStoredWrapperUrl,
	isSubstackVersionedRedirect,
	isUnlockableTrackerUrl,
	isWrapperUrl,
	pageHostUrl,
	stripRedirectAddedParams,
	unwrapWrapperUrl,
	waybackCaptureOriginalOf,
	wrapperFamilyOf,
} from "./wrapper-url";

const TRACKERS = [
	"https://leadershipintech.com/links/5134/0b1f0d9c-3b6e-4f9d-9a1e-6f0d5c8e2a11/email",
	"https://csharpdigest.net/links/9/0B1F0D9C-3B6E-4F9D-9A1E-6F0D5C8E2A11",
	"https://javascriptweekly.com/link/100000/rss",
	"https://us.list-manage.com/track/click?u=abc&id=def&e=sub",
	"https://us12.list-manage.com/track/click?u=abc&id=def&e=sub",
	"https://us.list-manage.com/z5nMJesu3W3?c2id=5f57c6b558b0fa2f2e9be286033610a1&e=ab645c7bcd",
	"https://newsletter.weeklyfilet.com/r/0f9a8b7c6d",
	"https://open.substack.com/pub/lcamtuf/p/the-sad-state-of-property-graph-query",
	"https://substack.com/app-link/post?publication_id=1&post_id=2&comments=true&action=post-comment",
	"https://substack.com/redirect/0b1f0d9c-3b6e-4f9d-9a1e-6f0d5c8e2a11",
	"https://share.google/AbCdEf_12-3",
	"https://www.google.com/share.google?q=https%3A%2F%2Fpublisher.example%2Farticle",
	"https://semafor.com/s/a1b2c3d4e5?email=reader%40example.com",
	"https://link.mail.beehiiv.com/ss/c/u001.TOKEN/4vf/TOKEN/h101/h001.TOKEN",
	"https://elinkc09.newsletter.manager.dev/ss/c/u001.TOKEN/4vf/TOKEN/h101/h001.TOKEN",
	"https://tenant.na1.hubspotlinks.com/Ctc/R+113/tenant/TOKEN",
	"https://tenant.hubspotlinks.com/Ctc/R+113/tenant/TOKEN",
	"https://tenant.na1.hubspotlinks.com/events/public/v1/encoded/track/tc/R+113/tenant/TOKEN?_ud=TOKEN&_jss=0",
	"https://www.quora.com/qemail/track_click?id=TOKEN&src=1",
];

describe("versioned Substack redirects", () => {
	const wrapperUrl = "https://substack.com/redirect/2/synthetic-token";
	const post = "https://newsletter.pragmaticengineer.com/p/example";

	it("recognizes an opaque versioned redirect for new saves", () => {
		expect(isSubstackVersionedRedirect(wrapperUrl)).toBe(true);
		expect(isSubstackVersionedRedirect("https://substack.com/redirect/old-token")).toBe(false);
		expect(wrapperFamilyOf(wrapperUrl)).toBe("newsletter-tracker");
		expect(isStoredWrapperUrl(wrapperUrl)).toBe(false);
		expect(unwrapWrapperUrl(wrapperUrl)).toEqual({ url: wrapperUrl });
	});

	it.each([
		[`${post}?token=synthetic&r=reader&play_audio=true`, `${post}?token=synthetic&play_audio=true`],
		["https://newsletter.pragmaticengineer.com/archive?r=edition", "https://newsletter.pragmaticengineer.com/archive?r=edition"],
		["https://elsewhere.example/p/article?r=edition", "https://elsewhere.example/p/article?r=edition"],
	])("cleans the validated redirect target %s", (targetUrl, expected) => {
		expect(stripRedirectAddedParams({ wrapperUrl, targetUrl })).toBe(expected);
	});
});

const NEAR_MISSES = [
	"https://leadershipintech.com/issues/412",
	"https://leadershipintech.com/links/5134/not-a-uuid/email",
	"https://javascriptweekly.com/issues/700",
	"https://us.list-manage.com/subscribe?u=abc&id=def",
	"https://us.list-manage.com/z5nMJesu3W3",
	"https://us.list-manage.com/z5nMJesu3W3?e=ab645c7bcd",
	"https://newsletter.weeklyfilet.com/issues/2026-09",
	"https://open.substack.com/pub/lcamtuf",
	"https://lcamtuf.substack.com/p/the-sad-state-of-property-graph-query",
	"https://substack.com/app-link/post/extra",
	"https://substack.com/home",
	"https://share.google/",
	"https://www.google.com/share.google",
	"https://www.google.com/search?q=share.google",
	"https://semafor.com/newsletter/10/30/2026/a-newsletter-issue",
	"https://semafor.com/article/10/30/2026/an-article",
	"https://semafor.com/s/",
	"https://apple.news/",
	"https://apple.news/AjYm3jdR0S4uhs9hRKpJ1Sg/related",
	"https://web.archive.org/web/*/https://publisher.example/*",
	"https://archive.ph/",
	"https://web.archive.org/web/20260707152150im_/https://www.tampabay.com/a.jpg?auth=abc",
	"https://web.archive.org/web/20260707152150cs_/https://publisher.example/style.css",
	"https://web.archive.org/web/timemap/link/https://publisher.example/article",
	"https://web.archive.org/web/",
	"https://web.archive.org/web/2018/ftp://files.example/a",
	"https://web.archive.org/web/20260000000000*/https%3A%2F%E0%A4%A",
	"https://archive.org/details/bstj57-6-1899",
	"https://blog.archive.org/2026/01/01/a-post/",
	"https://archive.ph/newest",
	"https://archive.ph/wip",
	"https://archive.ph/timegate/https://publisher.example/article",
	"https://publisher.example/article",
	"https://link.mail.beehiiv.com/ss/c/",
	"https://link.mail.beehiiv.com/p/a-post",
	"https://mail.beehiiv.com/ss/c/u001.TOKEN",
	"https://elinkc09.newsletter.manager.dev/p/a-post",
	"https://newsletter.manager.dev/ss/c/u001.TOKEN",
	"https://tenant.hubspotlinks.com.example.org/Ctc/R+113/x",
	"https://hubspotlinks.com/Ctc/R+113/x",
	"https://tenant.na1.hubspotlinks.com/Ctc/",
	"https://tenant.na1.hubspotlinks.com/events/public/v1/encoded/track/tc/",
	"https://publisher.example/Ctc/R+113/x",
	"https://www.quora.com/What-is-a-good-question",
	"https://www.quora.com/qemail/track_click_extra?id=x",
	"https://quora.com/qemail/track_click?id=x",
	"https://someone.quora.com/A-space-answer",
];

const WAYBACK = "https://web.archive.org/web/20081203185222/http://www.onscreenasia.com/article-106.html";
const ORIGINAL = "http://www.onscreenasia.com/article-106.html";

describe("wrapperFamilyOf", () => {
	it.each(TRACKERS)("classifies %s as a newsletter tracker", (url) => {
		expect(wrapperFamilyOf(url)).toBe("newsletter-tracker");
	});

	it("classifies a link on an unknown host as a newsletter tracker when its key cannot fit a reader's article row", () => {
		expect(wrapperFamilyOf(`https://click.unknown-sender.example/ls/click?upn=${"a".repeat(1100)}`)).toBe("newsletter-tracker");
	});

	it("leaves a link whose key fits a reader's article row unclassified", () => {
		expect(wrapperFamilyOf(`https://publisher.example/${"a".repeat(1000)}`)).toBeUndefined();
	});

	it.each([
		"https://apple.news/AjYm3jdR0S4uhs9hRKpJ1Sg",
		"https://www.apple.news/AjYm3jdR0S4uhs9hRKpJ1Sg",
		"https://apple.news/AjYm3jdR0S4uhs9hRKpJ1Sg?articleList=x&campaign_id=y",
	])("classifies %s as an Apple News story", (url) => {
		expect(wrapperFamilyOf(url)).toBe("apple-news");
	});

	it.each([
		WAYBACK,
		"https://web.archive.org/web/2018/https://publisher.example/article",
		"https://archive.ph/Ab1cD",
		"https://archive.is/Ab1cD",
		"https://archive.today/Ab1cD",
		"https://archive.ph/20240102123456/https://publisher.example/article",
		"https://archive.ph/2024.01.02-123456/https://publisher.example/article",
		"https://archive.ph/Ab1cD/0123456789abcdef0123456789abcdef01234567/scr.png",
	])("classifies %s as an archive snapshot", (url) => {
		expect(wrapperFamilyOf(url)).toBe("archive-snapshot");
	});

	it.each(NEAR_MISSES)("leaves %s unclassified", (url) => {
		expect(wrapperFamilyOf(url)).toBeUndefined();
	});

	it("matches a fully-qualified hostname written with a trailing dot", () => {
		expect(wrapperFamilyOf("https://javascriptweekly.com./link/100000/rss")).toBe("newsletter-tracker");
	});

	it.each(["not a url", "ftp://javascriptweekly.com/link/100000/rss", "mailto:someone@example.com"])(
		"leaves the non-HTTP input %s unclassified",
		(url) => {
			expect(wrapperFamilyOf(url)).toBeUndefined();
		},
	);
});

describe("isArchiveHost", () => {
	it.each(["https://web.archive.org/web/2018/https://x.example/", "https://archive.ph/Ab1cD", "https://archive.is/", "https://archive.today/"])(
		"recognises %s",
		(url) => {
			expect(isArchiveHost(url)).toBe(true);
		},
	);

	it.each(["https://publisher.example/article", "https://archive.org/details/item", "not a url"])(
		"does not recognise %s",
		(url) => {
			expect(isArchiveHost(url)).toBe(false);
		},
	);
});

describe("isWrapperUrl", () => {
	it.each(["https://archive.is/", "https://javascriptweekly.com/link/100000/rss", "https://web.archive.org/web/2018/https://x.example/"])(
		"recognises %s",
		(url) => {
			expect(isWrapperUrl(url)).toBe(true);
		},
	);

	it("does not recognise a publisher article", () => {
		expect(isWrapperUrl("https://publisher.example/article")).toBe(false);
	});
});

describe("hasWrapperShape", () => {
	it.each([
		"https://archive.is/",
		WAYBACK,
		"https://javascriptweekly.com/link/100000/rss",
		"https://apple.news/AjYm3jdR0S4uhs9hRKpJ1Sg",
		"https://x.com/intent/tweet?url=https://publisher.example/a",
		"https://archive.ph/o/Ab1cD/https://publisher.example/a",
	])("recognises %s", (url) => {
		expect(hasWrapperShape(url)).toBe(true);
	});

	it("does not recognise a publisher page whose URL outgrows a reader's article row", () => {
		expect(hasWrapperShape(`https://www.sec.gov/Archives/edgar/data/1/${"a".repeat(1100)}.htm`)).toBe(false);
	});

	it.each(["https://publisher.example/article", "not a url"])("does not recognise %s", (url) => {
		expect(hasWrapperShape(url)).toBe(false);
	});
});

describe("pageHostUrl", () => {
	it("names a page by the document it was read from", () => {
		expect(pageHostUrl({ savedUrl: "https://t.co/abc", documentUrl: "https://publisher.example/a" }).href).toBe(
			"https://publisher.example/a",
		);
	});

	it("names a page read through a wrapper by the saved link", () => {
		expect(pageHostUrl({ savedUrl: "https://publisher.example/a", documentUrl: WAYBACK }).href).toBe(
			"https://publisher.example/a",
		);
	});

	it("rejects a document URL that does not parse", () => {
		expect(() => pageHostUrl({ savedUrl: "https://publisher.example/a", documentUrl: "not a url" })).toThrow();
	});
});

describe("unwrapWrapperUrl", () => {
	it("recovers the original from a Wayback capture and keeps the snapshot as the content source", () => {
		expect(unwrapWrapperUrl(WAYBACK)).toEqual({ url: ORIGINAL, contentSourceUrl: WAYBACK });
	});

	it.each([
		{
			label: "an id_ (raw) capture",
			snapshot: "https://web.archive.org/web/20260707152150id_/https://publisher.example/article",
			original: "https://publisher.example/article",
		},
		{
			label: "a capture whose embedded scheme was collapsed to a single slash",
			snapshot: "https://web.archive.org/web/20260707152150/https:/publisher.example/article",
			original: "https://publisher.example/article",
		},
		{
			label: "a capture carrying the original's query and fragment",
			snapshot: "https://web.archive.org/web/2018/https://publisher.example/article?id=7#section",
			original: "https://publisher.example/article?id=7#section",
		},
		{
			label: "an archive.today capture with a compact timestamp",
			snapshot: "https://archive.ph/20240102123456/https://publisher.example/article",
			original: "https://publisher.example/article",
		},
		{
			label: "an archive.today capture with a dotted timestamp",
			snapshot: "https://archive.is/2024.01.02-123456/https://publisher.example/article?x=1",
			original: "https://publisher.example/article?x=1",
		},
	])("recovers the original from $label", ({ snapshot, original }) => {
		expect(unwrapWrapperUrl(snapshot)).toEqual({ url: original, contentSourceUrl: snapshot });
	});

	it("collapses an archive.today screenshot URL onto its snapshot id, which is still not an original", () => {
		expect(
			unwrapWrapperUrl("https://archive.ph/Ab1cD/0123456789abcdef0123456789abcdef01234567/scr.png"),
		).toEqual({ url: "https://archive.ph/Ab1cD" });
	});

	it.each([
		"https://twitter.com/intent/tweet?url=https%3A%2F%2Fpublisher.example%2Farticle&text=Read",
		"https://x.com/intent/post?url=https%3A%2F%2Fpublisher.example%2Farticle",
	])("recovers the shared URL from the tweet intent %s", (intent) => {
		expect(wrapperFamilyOf(intent)).toBe("share-intent");
		expect(unwrapWrapperUrl(intent)).toEqual({ url: "https://publisher.example/article" });
	});

	it.each([
		"https://www.linkedin.com/shareArticle?mini=true&url=https%3A%2F%2Fpublisher.example%2Farticle&title=Read",
		"https://linkedin.com/shareArticle?url=https://publisher.example/article",
	])("recovers the shared URL from the LinkedIn share dialog %s", (dialog) => {
		expect(wrapperFamilyOf(dialog)).toBe("share-intent");
		expect(unwrapWrapperUrl(dialog)).toEqual({ url: "https://publisher.example/article" });
	});

	it.each([
		{ label: "a LinkedIn share dialog without a url", url: "https://www.linkedin.com/shareArticle?mini=true&title=Read" },
		{ label: "a LinkedIn share dialog sharing a non-HTTP URL", url: "https://www.linkedin.com/shareArticle?url=javascript%3Aalert(1)" },
		{ label: "a LinkedIn share dialog sharing a relative URL", url: "https://www.linkedin.com/shareArticle?url=%2Fpulse%2Farticle" },
		{ label: "a LinkedIn page on another path", url: "https://www.linkedin.com/pulse/article?url=https%3A%2F%2Fpublisher.example%2Farticle" },
		{ label: "a shareArticle path on another host", url: "https://publisher.example/shareArticle?url=https%3A%2F%2Fpublisher.example%2Farticle" },
	])("does not treat $label as a wrapper", ({ url }) => {
		expect(wrapperFamilyOf(url)).toBeUndefined();
		expect(unwrapWrapperUrl(url)).toEqual({ url });
	});

	it.each([
		{
			viewer: "https://www.reddit.com/media?url=https%3A%2F%2Fi.redd.it%2Fexample1234.png%3F_bhlid%3Dabc",
			image: "https://i.redd.it/example1234.png?_bhlid=abc",
		},
		{ viewer: "https://reddit.com/media?url=https://i.redd.it/example5678.jpeg", image: "https://i.redd.it/example5678.jpeg" },
	])("recovers the image from the Reddit media viewer $viewer", ({ viewer, image }) => {
		expect(wrapperFamilyOf(viewer)).toBe("share-intent");
		expect(unwrapWrapperUrl(viewer)).toEqual({ url: image });
	});

	it.each([
		{ label: "a Reddit media viewer without a url", url: "https://www.reddit.com/media" },
		{ label: "a Reddit media viewer showing a non-HTTP URL", url: "https://www.reddit.com/media?url=javascript%3Aalert(1)" },
		{ label: "a Reddit media viewer showing an image on another host", url: "https://www.reddit.com/media?url=https%3A%2F%2Fimages.example%2Fphoto.png" },
		{ label: "a Reddit post", url: "https://www.reddit.com/r/example/comments/abc123/a_post/?url=https%3A%2F%2Fi.redd.it%2Fexample1234.png" },
		{ label: "a media path on another host", url: "https://publisher.example/media?url=https%3A%2F%2Fi.redd.it%2Fexample1234.png" },
	])("does not treat $label as a wrapper", ({ url }) => {
		expect(wrapperFamilyOf(url)).toBeUndefined();
		expect(unwrapWrapperUrl(url)).toEqual({ url });
	});

	it.each([
		{
			viewer: "https://link.springer.com/epdf/10.1007/s00000-026-00001-x?sharing_token=invented-token",
			article: "https://link.springer.com/article/10.1007/s00000-026-00001-x",
		},
		{
			viewer: "https://link.springer.com/epdf/10.1007/s00000-026-00002-y",
			article: "https://link.springer.com/article/10.1007/s00000-026-00002-y",
		},
		{
			viewer: "https://link.springer.com/epdf/10.1007/s00000-026-00003-z?sharing_token=invented-token&utm_source=email#page=2",
			article: "https://link.springer.com/article/10.1007/s00000-026-00003-z",
		},
	])("recovers the article page from the Springer PDF viewer $viewer", ({ viewer, article }) => {
		expect(wrapperFamilyOf(viewer)).toBe("share-intent");
		expect(unwrapWrapperUrl(viewer)).toEqual({ url: article });
	});

	it.each([
		{ label: "a Springer article page", url: "https://link.springer.com/article/10.1007/s00000-026-00001-x" },
		{ label: "a Springer PDF download", url: "https://link.springer.com/content/pdf/10.1007/s00000-026-00001-x.pdf" },
		{ label: "a Springer PDF viewer without a DOI", url: "https://link.springer.com/epdf/not-a-doi?sharing_token=invented-token" },
		{ label: "a Springer PDF viewer with an empty DOI suffix", url: "https://link.springer.com/epdf/10.1007/" },
		{ label: "a PDF viewer path on a share host", url: "https://rdcu.be/epdf/10.1007/s00000-026-00001-x" },
		{ label: "a PDF viewer path on another publisher", url: "https://www.nature.com/epdf/10.1007/s00000-026-00001-x" },
		{ label: "a PDF viewer path on a look-alike host", url: "https://link.springer.com.evil.example/epdf/10.1007/s00000-026-00001-x" },
	])("does not treat $label as a wrapper", ({ url }) => {
		expect(wrapperFamilyOf(url)).toBeUndefined();
		expect(unwrapWrapperUrl(url)).toEqual({ url });
	});

	it.each([
		{ label: "a tweet intent without a url", url: "https://twitter.com/intent/tweet?text=Read" },
		{ label: "a tweet intent sharing a non-HTTP URL", url: "https://x.com/intent/post?url=javascript%3Aalert(1)" },
		{ label: "a Wayback capture of a non-HTTP original", url: "https://web.archive.org/web/2018/ftp://files.example/a" },
		{ label: "an archive.today short id", url: "https://archive.ph/Ab1cD" },
		{ label: "a Wayback calendar wildcard", url: "https://web.archive.org/web/*/https://publisher.example/*" },
		{ label: "an im_ (image) capture", url: "https://web.archive.org/web/20260707152150im_/https://www.tampabay.com/a.jpg?auth=abc" },
		{ label: "a newsletter tracker (needs the network)", url: "https://javascriptweekly.com/link/100000/rss" },
		{ label: "a plain article", url: "https://publisher.example/article" },
		{ label: "a non-HTTP URL", url: "mailto:someone@example.com" },
		{ label: "an unparsable string", url: "not a url" },
	])("leaves $label untouched", ({ url }) => {
		expect(unwrapWrapperUrl(url)).toEqual({ url });
	});
});

describe("stripRedirectAddedParams", () => {
	const target =
		"https://blog.example/p/post?r=abc12&publication_id=1&post_id=2&isFreemail=true&triedRedirect=true&utm_source=substack&page=2";

	it.each(["https://open.substack.com/pub/lcamtuf/p/post", "https://substack.com/redirect/0b1f0d9c"])(
		"removes the per-subscriber Substack params a %s redirect appends, keeping every other param",
		(wrapperUrl) => {
			expect(stripRedirectAddedParams({ wrapperUrl, targetUrl: target })).toBe(
				"https://blog.example/p/post?utm_source=substack&page=2",
			);
		},
	);

	it("serves the post a Substack comment button points at, not its comments view", () => {
		expect(
			stripRedirectAddedParams({
				wrapperUrl: "https://substack.com/app-link/post?publication_id=1&post_id=2&comments=true&action=post-comment",
				targetUrl: "https://open.substack.com/pub/foo/p/bar?comments=true&action=post-comment&utm_source=substack",
			}),
		).toBe("https://open.substack.com/pub/foo/p/bar?utm_source=substack");
	});

	it("keeps a comments segment that is not the comments view of a post", () => {
		expect(
			stripRedirectAddedParams({
				wrapperUrl: "https://substack.com/app-link/post?publication_id=1&post_id=2",
				targetUrl: "https://blog.example/p/comments",
			}),
		).toBe("https://blog.example/p/comments");
	});

	it("keeps the comments path of a page a Substack redirect points at", () => {
		expect(
			stripRedirectAddedParams({
				wrapperUrl: "https://substack.com/redirect/0b1f0d9c-3b6e-4f9d-9a1e-6f0d5c8e2a11",
				targetUrl: "https://site.example/p/foo/comments",
			}),
		).toBe("https://site.example/p/foo/comments");
	});

	it("keeps the action parameter of a page a Substack redirect points at", () => {
		expect(
			stripRedirectAddedParams({
				wrapperUrl: "https://substack.com/redirect/0b1f0d9c-3b6e-4f9d-9a1e-6f0d5c8e2a11",
				targetUrl: "https://forum.example/index.php?action=thread&id=9",
			}),
		).toBe("https://forum.example/index.php?action=thread&id=9");
	});

	it("drops the query entirely when only Substack params were present", () => {
		expect(
			stripRedirectAddedParams({
				wrapperUrl: "https://open.substack.com/pub/lcamtuf/p/post",
				targetUrl: "https://blog.example/p/post?r=abc12",
			}),
		).toBe("https://blog.example/p/post");
	});

	it("leaves a non-Substack wrapper's target untouched, even when it carries the same param names", () => {
		expect(
			stripRedirectAddedParams({ wrapperUrl: "https://javascriptweekly.com/link/100000/rss", targetUrl: target }),
		).toBe(target);
	});

	it("leaves the target untouched when the wrapper is not an HTTP URL", () => {
		expect(stripRedirectAddedParams({ wrapperUrl: "not a url", targetUrl: target })).toBe(target);
	});

	it("leaves an unparsable target untouched", () => {
		expect(
			stripRedirectAddedParams({ wrapperUrl: "https://open.substack.com/pub/lcamtuf/p/post", targetUrl: "not a url" }),
		).toBe("not a url");
	});
});

describe("archive URL shapes", () => {
	const ARTICLE = "https://mamund.substack.com/p/the-hypermedia-commons-we-missed";
	const LATEST_WAYBACK_CAPTURE = `https://web.archive.org/web/${ARTICLE}`;

	it.each([
		{ label: "the calendar the Wayback UI leaves in the address bar", url: `https://web.archive.org/web/20260000000000*/${ARTICLE}` },
		{ label: "a bare calendar", url: `https://web.archive.org/web/*/${ARTICLE}` },
		{ label: "a year calendar", url: `https://web.archive.org/web/2026*/${ARTICLE}` },
		{ label: "a percent-encoded calendar star", url: `https://web.archive.org/web/20260000000000%2A/${ARTICLE}` },
		{ label: "a lowercase percent-encoded bare star", url: `https://web.archive.org/web/%2a/${ARTICLE}` },
		{ label: "a calendar behind an http outer URL", url: `http://web.archive.org/web/*/${ARTICLE}` },
		{ label: "the timestamp-less timegate", url: `https://web.archive.org/web/${ARTICLE}` },
		{ label: "a Save Page Now URL", url: `https://web.archive.org/save/${ARTICLE}` },
	])("keys $label on the article and reads the latest capture", ({ url }) => {
		expect(wrapperFamilyOf(url)).toBe("archive-snapshot");
		expect(unwrapWrapperUrl(url)).toEqual({ url: ARTICLE, contentSourceUrl: LATEST_WAYBACK_CAPTURE });
	});

	it.each([
		{ label: "a scheme-less inner URL", inner: "mamund.substack.com/p/the-hypermedia-commons-we-missed" },
		{ label: "a percent-encoded inner URL", inner: "https%3A%2F%2Fmamund.substack.com%2Fp%2Fthe-hypermedia-commons-we-missed" },
	])("recovers the article from a Wayback capture with $label", ({ inner }) => {
		const snapshot = `https://web.archive.org/web/20250925144454/${inner}`;
		expect(unwrapWrapperUrl(snapshot)).toEqual({ url: ARTICLE, contentSourceUrl: snapshot });
	});

	it.each(["https://wayback.archive.org", "https://www.web.archive.org", "http://web.archive.org"])(
		"reads a capture on %s from web.archive.org over https",
		(origin) => {
			expect(unwrapWrapperUrl(`${origin}/web/20250925144454/${ARTICLE}`)).toEqual({
				url: ARTICLE,
				contentSourceUrl: `https://web.archive.org/web/20250925144454/${ARTICLE}`,
			});
		},
	);

	it.each(["archive.ph", "archive.is", "archive.today", "archive.md", "archive.li", "archive.fo", "archive.vn"])(
		"treats every archive.today mirror (%s) as an archive host with captures and short ids",
		(host) => {
			const capture = `https://${host}/20261002094222/${ARTICLE}`;
			expect(isArchiveHost(`https://${host}/Ab1cD`)).toBe(true);
			expect(wrapperFamilyOf(`https://${host}/Ab1cD`)).toBe("archive-snapshot");
			expect(unwrapWrapperUrl(capture)).toEqual({ url: ARTICLE, contentSourceUrl: capture });
		},
	);

	it.each(["https://wayback.archive.org/web/2018/https://x.example/", "https://www.web.archive.org/"])(
		"recognises the alternate Wayback host %s as an archive host",
		(url) => {
			expect(isArchiveHost(url)).toBe(true);
		},
	);

	it.each([
		{ label: "newest capture", url: `https://archive.ph/newest/${ARTICLE}`, contentSourceUrl: `https://archive.ph/newest/${ARTICLE}` },
		{ label: "oldest capture", url: `https://archive.ph/oldest/${ARTICLE}`, contentSourceUrl: `https://archive.ph/oldest/${ARTICLE}` },
		{ label: "partial-timestamp capture", url: `https://archive.ph/2026/${ARTICLE}`, contentSourceUrl: `https://archive.ph/newest/${ARTICLE}` },
		{ label: "listing of every capture", url: `https://archive.li/${ARTICLE}`, contentSourceUrl: `https://archive.li/newest/${ARTICLE}` },
	])("keys an archive.today $label on the article", ({ url, contentSourceUrl }) => {
		expect(wrapperFamilyOf(url)).toBe("archive-snapshot");
		expect(unwrapWrapperUrl(url)).toEqual({ url: ARTICLE, contentSourceUrl });
	});

	it("collapses an archive.today work-in-progress URL onto its short id", () => {
		expect(unwrapWrapperUrl("https://archive.ph/wip/Ab1cD")).toEqual({ url: "https://archive.ph/Ab1cD" });
	});
});


describe("wrapper identity boundaries", () => {
	const original = "https://publisher.example/article";
	it("unwraps an outbound link without offering the referring snapshot as content", () => {
		const link = `https://archive.ph/o/Ab1cD/${original}`;
		expect(wrapperFamilyOf(link)).toBe("archive-outbound");
		expect(unwrapWrapperUrl(link)).toEqual({ url: original });
	});
	it("recognises an invalid outbound target as an unresolved wrapper", () => {
		const link = "https://archive.ph/o/Ab1cD/javascript:alert(1)";
		expect(wrapperFamilyOf(link)).toBe("archive-outbound");
		expect(unwrapWrapperUrl(link)).toEqual({ url: link });
	});
	it.each(["if_", "fr_"])("keeps a %s document capture", (modifier) => {
		const capture = `https://web.archive.org/web/20081203185222${modifier}/${original}`;
		expect(unwrapWrapperUrl(capture)).toEqual({ url: original, contentSourceUrl: capture });
	});
	it.each(["2020.04", "2020.04.21", "2020.04.21-13"])("recognises a dotted date %s without changing the requested snapshot", (date) => {
		const capture = `https://archive.ph/${date}/publisher.example/article`;
		expect(unwrapWrapperUrl(capture)).toEqual({ url: original, contentSourceUrl: capture });
	});
});

describe("isStoredWrapperUrl", () => {
	it.each([
		"https://link.mail.beehiiv.com/ss/c/u001.TOKEN/4vf/TOKEN/h101/h001.TOKEN",
		"https://tenant.na1.hubspotlinks.com/Ctc/R+113/tenant/TOKEN",
		"https://www.quora.com/qemail/track_click?id=TOKEN&src=1",
	])("treats a row stored under %s before its tracker was recognised as the article itself", (url) => {
		expect(isStoredWrapperUrl(url)).toBe(false);
	});

	it("treats a row stored under a tracker whose key cannot fit a reader's article row as a wrapper", () => {
		expect(isStoredWrapperUrl(`https://link.mail.beehiiv.com/ss/c/u001.${"a".repeat(1100)}`)).toBe(true);
	});

	it.each([
		"https://share.google/AbCdEf_12-3",
		"https://archive.ph/Ab1cD",
		"https://archive.is/",
		"https://www.reddit.com/media?url=https%3A%2F%2Fi.redd.it%2Fexample1234.png%3F_bhlid%3Dabc",
		"https://link.springer.com/epdf/10.1007/s00000-026-00001-x?sharing_token=invented-token",
	])(
		"treats a row stored under %s as a wrapper",
		(url) => {
			expect(isStoredWrapperUrl(url)).toBe(true);
		},
	);

	it("treats a row stored under a publisher article as the article itself", () => {
		expect(isStoredWrapperUrl("https://publisher.example/article")).toBe(false);
	});
});

describe("isUnlockableTrackerUrl", () => {
	it.each([
		"https://link.mail.beehiiv.com/ss/c/u001.TOKEN/4vf/TOKEN/h101/h001.TOKEN",
		"https://elinkc09.newsletter.manager.dev/ss/c/u001.TOKEN/4vf/TOKEN/h101/h001.TOKEN",
	])("allows the unlocker for the beehiiv tracking link %s", (url) => {
		expect(isUnlockableTrackerUrl(url)).toBe(true);
	});

	it.each([
		"https://tenant.na1.hubspotlinks.com/Ctc/R+113/tenant/TOKEN",
		"https://share.google/AbCdEf_12-3",
		"https://publisher.example/article",
		"not a url",
	])("keeps %s off the unlocker", (url) => {
		expect(isUnlockableTrackerUrl(url)).toBe(false);
	});
});

describe("waybackCaptureOriginalOf", () => {
	const ORIGINAL = "https://news.example/story";
	const QUERIED = "https://news.example/w/index.php?title=Story_(novel)&note=a%20b&at=10%3A30";

	it.each([
		{ label: "a full timestamp", url: `https://web.archive.org/web/20250925144454/${ORIGINAL}`, original: ORIGINAL },
		{ label: "a partial timestamp", url: `https://web.archive.org/web/2025/${ORIGINAL}`, original: ORIGINAL },
		{ label: "an if_ capture", url: `https://web.archive.org/web/20250925144454if_/${ORIGINAL}`, original: ORIGINAL },
		{ label: "an fr_ capture", url: `https://web.archive.org/web/20250925144454fr_/${ORIGINAL}`, original: ORIGINAL },
		{ label: "an id_ capture whose address has a query", url: `https://web.archive.org/web/20250925144454id_/${QUERIED}`, original: QUERIED },
		{ label: "an alternate Wayback host", url: `https://wayback.archive.org/web/20250925144454/${ORIGINAL}`, original: ORIGINAL },
		{ label: "a collapsed scheme", url: "https://web.archive.org/web/20250925144454/https:/news.example/story", original: ORIGINAL },
	])("names the archived address of $label", ({ url, original }) => {
		expect(waybackCaptureOriginalOf(url)).toBe(original);
	});

	it.each([
		{ label: "a Save Page Now URL", url: `https://web.archive.org/save/${ORIGINAL}` },
		{ label: "a capture without a timestamp", url: `https://web.archive.org/web/${ORIGINAL}` },
		{ label: "a calendar", url: `https://web.archive.org/web/*/${ORIGINAL}` },
		{ label: "a year calendar", url: `https://web.archive.org/web/2025*/${ORIGINAL}` },
		{ label: "an asset capture", url: `https://web.archive.org/web/20250925144454im_/${ORIGINAL}` },
		{ label: "a capture of something that is not an address", url: "https://web.archive.org/web/20250925144454/story" },
		{ label: "an archive.today capture", url: `https://archive.ph/20250925144454/${ORIGINAL}` },
		{ label: "a lookalike host", url: `https://web.archive.org.evil.example/web/20250925144454/${ORIGINAL}` },
		{ label: "an ordinary page", url: ORIGINAL },
		{ label: "text that is not a URL", url: "not a url" },
	])("names nothing for $label", ({ url }) => {
		expect(waybackCaptureOriginalOf(url)).toBeUndefined();
	});
});
