import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { isStoredWrapperUrl, validateSaveableUrl } from "@packages/domain/article";
import type { IdentityRow } from "@packages/provider-contracts/article-store";
import { cleanWrapperTarget, initReplaySaveIdentity, initResolveSaveIdentity } from "./resolve-save-identity";
import type { ResolveWrapperTarget, ResolvedWrapperTarget } from "./resolve-wrapper-target";

const ORIGINAL = "https://publisher.example/article";
const TRACKER = "https://javascriptweekly.com/link/100000/rss";
const ARCHIVE = "https://archive.ph/Ab1cD";
const PRIVATE_ITEM = "https://uploads.readplace.invalid/0123456789abcdef0123456789abcdef";
const WAYBACK = `https://web.archive.org/web/20260000000000*/${ORIGINAL}`;
const POST = "https://newsletter.pragmaticengineer.com/p/an-article";
const HEADLINE = `${POST}?token=synthetic-subscriber`;
const AUDIO = `${HEADLINE}&play_audio=true`;
const VERSIONED = "https://substack.com/redirect/2/synthetic-redirect-token";

function harness(options: {
	rows?: Record<string, IdentityRow | undefined>;
	targets?: Record<string, Awaited<ReturnType<ResolveWrapperTarget>>>;
	occupied?: IdentityRow;
} = {}) {
	const rows = { ...options.rows };
	const requests: string[] = [];
	const claims: unknown[] = [];
	const resolve = initResolveSaveIdentity({
		validateUrl: validateSaveableUrl,
		findIdentityRow: async (url) => rows[url] ?? { kind: "absent" },
		claimAlias: async (params) => {
			claims.push(params);
			if (options.occupied !== undefined) {
				rows[params.aliasUrl] = options.occupied;
				return;
			}
			rows[params.aliasUrl] = { kind: "alias", targetUrl: params.targetOriginalUrl, sourceBinding: params.sourceBinding };
		},
		resolveWrapperTarget: async (url) => { requests.push(url); return options.targets?.[url]; },
		now: () => new Date("2026-10-01T10:00:00Z"),
	});
	return { resolve, requests, claims };
}

function resolved({ url, source }: { url: string; source?: string }) {
	return { status: "resolved", url, originalUrl: url, contentSourceUrl: source, sourceOriginalUrl: source === undefined ? undefined : url };
}

describe("save identity", () => {
	it.each([[HEADLINE, VERSIONED, AUDIO], [VERSIONED, AUDIO, HEADLINE]])(
		"resolves the Substack headline and tracker to the same key in either arrival order",
		async (...urls) => {
			const h = harness({ targets: { [VERSIONED]: { url: `${HEADLINE}&r=reader&utm_medium=email` } } });
			const keys = new Set<string>();
			for (const url of [...urls, VERSIONED]) {
				const identity = await h.resolve(url);
				expect(identity.status).toBe("resolved");
				if (identity.status === "resolved") keys.add(ArticleResourceUniqueId.parse(identity.url).value);
			}
			expect(keys).toEqual(new Set([HEADLINE, AUDIO].map((url) => ArticleResourceUniqueId.parse(url).value)));
			expect(h.requests).toEqual([VERSIONED]);
		},
	);

	it.each([
		[`${POST}?token=other-subscriber&r=reader`, `${POST}?token=other-subscriber`],
		[`${AUDIO}&r=reader`, AUDIO],
		[`${POST}-two?r=reader&token=synthetic-subscriber`, `${POST}-two?token=synthetic-subscriber`],
		["https://publisher.example/p/other?r=edition", "https://publisher.example/p/other?r=edition"],
		["https://newsletter.pragmaticengineer.com/archive?r=edition", "https://newsletter.pragmaticengineer.com/archive?r=edition"],
	])("keeps the destination's meaningful parameters in %s", async (redirected, expected) => {
		const h = harness({ targets: { [VERSIONED]: { url: redirected } } });
		expect(await h.resolve(VERSIONED)).toEqual(resolved({ url: expected, source: VERSIONED }));
	});

	it("uses the recorded destination of an occupied tracker article without claiming a content source", async () => {
		const occupied = { kind: "article", originalUrl: `${HEADLINE}&r=reader` } as const;
		const h = harness({ rows: { [VERSIONED]: occupied }, occupied });
		expect(await h.resolve(VERSIONED)).toEqual(resolved({ url: HEADLINE }));
		expect(await h.resolve(VERSIONED)).toEqual(resolved({ url: HEADLINE }));
		expect(h.requests).toEqual([]);
		expect(isStoredWrapperUrl(VERSIONED)).toBe(false);
	});

	it("uses the supplied URL policy when replaying a stored identity", async () => {
		const replay = initReplaySaveIdentity({
			findIdentityRow: async () => ({ kind: "absent" }),
			validateUrl: () => validateSaveableUrl("http://localhost/admin"),
		});
		expect(await replay(ORIGINAL)).toEqual({ status: "unresolved", cause: "invalid-identity" });
	});

	it("validates the destination of a recorded source binding before using it", async () => {
		const replay = initReplaySaveIdentity({ findIdentityRow: async (url) => url === VERSIONED
			? { kind: "article", sourceBinding: { contentSourceUrl: VERSIONED, sourceOriginalUrl: `${HEADLINE}&r=reader` } }
			: { kind: "absent" },
		});
		expect(await replay(VERSIONED)).toEqual(resolved({ url: HEADLINE }));
		expect(await replay("https://substack.com/redirect/2/unresolved")).toEqual({ status: "unresolved", cause: "missing-original-evidence" });
	});

	it.each([undefined, VERSIONED, "http://localhost/admin", PRIVATE_ITEM])(
		"rejects an unverified versioned redirect even if its token names a destination (%s)",
		async (originalUrl) => {
			const encoded = Buffer.from(JSON.stringify({ url: HEADLINE })).toString("base64url");
			const tracker = `https://substack.com/redirect/2/${encoded}`;
			const h = harness({ rows: { [tracker]: { kind: "article", originalUrl } } });
			expect(await h.resolve(tracker)).toEqual({ status: "unresolved", cause: originalUrl === PRIVATE_ITEM ? "invalid-identity" : "missing-original-evidence" });
			expect(h.claims).toEqual([]);
		},
	);

	it("refuses to save a private item identity without claiming an alias", async () => {
		const h = harness({ rows: { [PRIVATE_ITEM]: { kind: "article" } } });
		expect(await h.resolve(PRIVATE_ITEM)).toEqual({ status: "unresolved", cause: "invalid-identity" });
		expect(h.claims).toEqual([]);
	});

	it("refuses to save a public link whose original is a private item identity", async () => {
		const h = harness({ targets: { [TRACKER]: { url: PRIVATE_ITEM, contentSourceUrl: TRACKER } } });
		expect(await h.resolve(TRACKER)).toEqual({ status: "unresolved", cause: "invalid-identity" });
		expect(h.claims).toEqual([]);
	});

	const APPLE = "https://apple.news/AbxPgQQdpQSy-ERx2g-kQZA";
	it.each<Record<string, IdentityRow>>([
		{},
		{ [APPLE]: { kind: "article" } },
		{ [APPLE]: { kind: "alias", targetUrl: ORIGINAL }, [ORIGINAL]: { kind: "article" } },
	])("still refuses to save an Apple News link whose shell names no story: %j", async (rows) => {
		const h = harness({ rows, targets: { [APPLE]: { ownOriginal: true } } });
		expect(await h.resolve(APPLE)).toEqual({ status: "unresolved", cause: "missing-original-evidence" });
		expect(h.claims).toEqual([]);
	});

	it("saves an unreachable archive short link as its own original without claiming an alias", async () => {
		const h = harness({ targets: { [ARCHIVE]: { ownOriginal: true } } });
		expect(await h.resolve(ARCHIVE)).toEqual(resolved({ url: ARCHIVE }));
		expect(h.claims).toEqual([]);
	});

	it("lands an unreachable short link on the target a legacy alias already recorded", async () => {
		const h = harness({ rows: { [ARCHIVE]: { kind: "alias", targetUrl: ORIGINAL } }, targets: { [ARCHIVE]: { ownOriginal: true } } });
		expect(await h.resolve(ARCHIVE)).toEqual(resolved({ url: ORIGINAL }));
	});

	it("refuses an unreachable short link whose legacy alias points at an unrepaired wrapper row", async () => {
		const h = harness({ rows: { [ARCHIVE]: { kind: "alias", targetUrl: TRACKER }, [TRACKER]: { kind: "article" } }, targets: { [ARCHIVE]: { ownOriginal: true } } });
		expect(await h.resolve(ARCHIVE)).toEqual({ status: "unresolved", cause: "identity-conflict" });
		expect(h.claims).toEqual([]);
	});

	it.each<{ submitted: string; targets: Record<string, Awaited<ReturnType<ResolveWrapperTarget>>> }>([
		{ submitted: TRACKER, targets: { [TRACKER]: { url: ARCHIVE, contentSourceUrl: TRACKER }, [ARCHIVE]: { ownOriginal: true } } },
		{ submitted: "https://archive.ph/wip/Ab1cD", targets: { [ARCHIVE]: { ownOriginal: true } } },
		{ submitted: "https://archive.ph/Ab1cD/123abc/scr.png", targets: { [ARCHIVE]: { ownOriginal: true } } },
	])("refuses $submitted when it only leads to an unreachable short link", async ({ submitted, targets }) => {
		const h = harness({ targets });
		expect(await h.resolve(submitted)).toEqual({ status: "unresolved", cause: "missing-original-evidence" });
		expect(h.claims).toEqual([]);
	});

	it("keeps a plain original", async () => {
		const h = harness();
		expect(await h.resolve(ORIGINAL)).toEqual(resolved({ url: ORIGINAL }));
		expect(h.requests).toEqual([]);
		expect(h.claims).toEqual([]);
	});

	it("uses a calendar original despite a legacy wrapper article row", async () => {
		const h = harness({ rows: { [WAYBACK]: { kind: "article" } }, occupied: { kind: "article" } });
		expect(await h.resolve(WAYBACK)).toEqual(resolved({ url: ORIGINAL, source: `https://web.archive.org/web/${ORIGINAL}` }));
		expect(h.requests).toEqual([]);
	});

	it("normalizes the embedded original host", async () => {
		const capture = "https://web.archive.org/web/2026/https://twitter.com/person/status/1";
		expect(await harness().resolve(capture)).toEqual(resolved({ url: "https://x.com/person/status/1", source: capture }));
	});

	it.each(["http://localhost/admin", "ftp://files.example/article"])("rejects a wrapper target that cannot be saved: %s", async (target) => {
		const h = harness({ targets: { [TRACKER]: { url: target, contentSourceUrl: TRACKER } } });
		expect(await h.resolve(TRACKER)).toEqual({ status: "unresolved", cause: "invalid-identity" });
		expect(h.claims).toEqual([]);
	});

	it.each([ARCHIVE, TRACKER, "https://apple.news/story", "https://web.archive.org/about", "https://archive.ph/o/abc/not-an-original"])("leaves an unavailable original unresolved even when a legacy wrapper row exists: %s", async (url) => {
		const h = harness({ rows: { [url]: { kind: "article" } } });
		expect(await h.resolve(url)).toEqual({ status: "unresolved", cause: "missing-original-evidence" });
	});

	it("resolves a tracker through an archive to the original", async () => {
		const h = harness({ targets: { [TRACKER]: { url: ARCHIVE, contentSourceUrl: TRACKER }, [ARCHIVE]: { url: ORIGINAL, contentSourceUrl: ARCHIVE } } });
		expect(await h.resolve(TRACKER)).toEqual(resolved({ url: ORIGINAL, source: TRACKER }));
		expect(h.requests).toEqual([TRACKER, ARCHIVE]);
	});

	it("unwraps an archive outbound URL without using its referring article", async () => {
		expect(await harness().resolve(`https://archive.ph/o/Ab1cD/${ORIGINAL}`)).toEqual(resolved({ url: ORIGINAL }));
	});

	it("unwraps an intent after a tracker without manufacturing an archive source", async () => {
		const h = harness({ targets: { [TRACKER]: { url: `https://x.com/intent/post?url=${encodeURIComponent(ORIGINAL)}` } } });
		expect(await h.resolve(TRACKER)).toEqual(resolved({ url: ORIGINAL }));
	});

	it("follows a newsletter short link to the shared original behind its share intent", async () => {
		const shortLink = "https://semafor.com/s/a1b2c3d4e5?email=reader%40example.com";
		const h = harness({ targets: { [shortLink]: { url: `https://twitter.com/intent/tweet?url=${encodeURIComponent(ORIGINAL)}&text=Read` } } });
		expect(await h.resolve(shortLink)).toEqual(resolved({ url: ORIGINAL }));
	});

	it("follows a newsletter tracker past the Reddit media viewer to the image it shows", async () => {
		const tracker = "https://link.mail.beehiiv.com/ss/c/u001.TOKEN/4vf/TOKEN/h101/h001.TOKEN";
		const image = "https://i.redd.it/example1234.png?width=640";
		const h = harness({ targets: { [tracker]: { url: `https://www.reddit.com/media?url=${encodeURIComponent(image)}`, contentSourceUrl: tracker } } });
		expect(await h.resolve(tracker)).toEqual(resolved({ url: image }));
		expect(h.claims).toEqual([expect.objectContaining({ aliasUrl: tracker, targetOriginalUrl: image })]);
	});

	it("follows a newsletter tracker past the Springer PDF viewer to the article page", async () => {
		const tracker = "https://link.mail.beehiiv.com/ss/c/u001.TOKEN/4vf/TOKEN/h101/h001.TOKEN";
		const article = "https://link.springer.com/article/10.1007/s00000-026-00001-x";
		const viewer = "https://link.springer.com/epdf/10.1007/s00000-026-00001-x?sharing_token=invented-token";
		const h = harness({ targets: { [tracker]: { url: viewer, contentSourceUrl: tracker } } });
		expect(await h.resolve(tracker)).toEqual(resolved({ url: article }));
		expect(h.claims).toEqual([expect.objectContaining({ aliasUrl: tracker, targetOriginalUrl: article })]);
	});

	it("strips subscriber parameters before fixing the original identity", async () => {
		const wrapper = "https://open.substack.com/pub/person/p/article";
		const h = harness({ targets: { [wrapper]: { url: `${ORIGINAL}?r=reader&utm_source=email`, contentSourceUrl: wrapper } } });
		expect(await h.resolve(wrapper)).toEqual(resolved({ url: `${ORIGINAL}?utm_source=email`, source: wrapper }));
	});

	it("resolves a Substack comment-button link to the post rather than its comments view", async () => {
		const appLink = "https://substack.com/app-link/post?publication_id=1&post_id=2&comments=true&action=post-comment&token=abc";
		const share = "https://open.substack.com/pub/person/p/article";
		const h = harness({
			targets: {
				[appLink]: { url: `${share}?comments=true&action=post-comment&r=reader&utm_source=substack` },
				[`${share}?comments=true&action=post-comment&utm_source=substack`]: {
					url: "https://person.example/p/article/comments?comments=true&action=post-comment&utm_source=substack",
				},
				[`${share}?utm_source=substack`]: { url: "https://person.example/p/article?utm_source=substack" },
			},
		});
		expect(await h.resolve(appLink)).toEqual(
			resolved({ url: "https://person.example/p/article?utm_source=substack", source: appLink }),
		);
	});

	it("reuses a verified alias binding for a repeated short-link save without network", async () => {
		const h = harness({ targets: { [ARCHIVE]: { url: ORIGINAL, contentSourceUrl: ARCHIVE } } });
		expect(await h.resolve(ARCHIVE)).toEqual(resolved({ url: ORIGINAL, source: ARCHIVE }));
		h.requests.length = 0;
		expect(await h.resolve(ARCHIVE)).toEqual(resolved({ url: ORIGINAL, source: ARCHIVE }));
		expect(h.requests).toEqual([]);
	});

	it("revalidates a legacy short alias rather than deriving source proof from it", async () => {
		const h = harness({ rows: { [ARCHIVE]: { kind: "alias", targetUrl: ORIGINAL } }, targets: { [ARCHIVE]: { url: ORIGINAL, contentSourceUrl: ARCHIVE } } });
		expect(await h.resolve(ARCHIVE)).toEqual(resolved({ url: ORIGINAL, source: ARCHIVE }));
		expect(h.requests).toEqual([ARCHIVE]);
	});

	it("retains a legacy row key whose adopted original matches the capture", async () => {
		const h = harness({ rows: { [ORIGINAL]: { kind: "alias", targetUrl: TRACKER }, [TRACKER]: { kind: "article", originalUrl: ORIGINAL } } });
		expect(await h.resolve(WAYBACK)).toEqual({ ...resolved({ url: ORIGINAL, source: `https://web.archive.org/web/${ORIGINAL}` }), url: TRACKER });
	});

	it("uses an adopted destination as authoritative for a plain original save", async () => {
		const destination = "https://publisher.example/replacement";
		const h = harness({ rows: { [ORIGINAL]: { kind: "article", originalUrl: destination } } });
		expect(await h.resolve(ORIGINAL)).toEqual({ ...resolved({ url: destination }), url: ORIGINAL });
	});

	it.each([
		{ label: "an unadopted wrapper owner", cause: "identity-conflict", rows: { [ORIGINAL]: { kind: "alias" as const, targetUrl: TRACKER }, [TRACKER]: { kind: "article" as const } } },
		{ label: "an alias pointing to an alias", cause: "identity-conflict", rows: { [ORIGINAL]: { kind: "alias" as const, targetUrl: TRACKER }, [TRACKER]: { kind: "alias" as const, targetUrl: ORIGINAL } } },
		{ label: "an invalid stored original", cause: "invalid-identity", rows: { [ORIGINAL]: { kind: "article" as const, originalUrl: "http://localhost/a" } } },
	])("rejects source identity conflicts with $label", async ({ rows, cause }) => {
		expect(await harness({ rows }).resolve(WAYBACK)).toEqual({ status: "unresolved", cause });
	});

	it.each<{ label: string; submitted: string; targets: Record<string, ResolvedWrapperTarget> }>([
		{ label: "an archive capture", submitted: WAYBACK, targets: {} },
		{ label: "a tracker", submitted: TRACKER, targets: { [TRACKER]: { url: ORIGINAL, contentSourceUrl: TRACKER } } },
	])("lands $label of a former redirecting URL on the adopted article without attaching its source", async ({ submitted, targets }) => {
		const h = harness({ rows: { [ORIGINAL]: { kind: "article", originalUrl: "https://other.example/article" } }, targets });
		expect(await h.resolve(submitted)).toEqual({ ...resolved({ url: "https://other.example/article" }), url: ORIGINAL });
	});

	it("saves a revalidated opaque original despite an incompatible legacy wrapper alias", async () => {
		const h = harness({ targets: { [ARCHIVE]: { url: ORIGINAL, contentSourceUrl: ARCHIVE } }, occupied: { kind: "alias", targetUrl: "https://other.example/article" } });
		expect(await h.resolve(ARCHIVE)).toEqual(resolved({ url: ORIGINAL, source: ARCHIVE }));
	});

	it("stops a wrapper cycle", async () => {
		const h = harness({ targets: { [ARCHIVE]: { url: TRACKER }, [TRACKER]: { url: ARCHIVE } } });
		expect(await h.resolve(ARCHIVE)).toEqual({ status: "unresolved", cause: "missing-original-evidence" });
	});

	it("bounds a chain of distinct wrappers", async () => {
		const targets = Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`https://archive.ph/a${index}`, { url: `https://archive.ph/a${index + 1}` }]));
		const h = harness({ targets });
		expect(await h.resolve("https://archive.ph/a0")).toEqual({ status: "unresolved", cause: "missing-original-evidence" });
		expect(h.requests).toHaveLength(8);
	});
});

it("cleans a syntactic target for admin recrawl", () => {
	expect(cleanWrapperTarget({ wrapperUrl: ARCHIVE, targetUrl: WAYBACK })).toEqual({ status: "SUCCESS", url: ORIGINAL });
});

it("cleans a HubSpot wrapper target of its personal link params", () => {
	expect(
		cleanWrapperTarget({
			wrapperUrl: "https://t.hubspotlinks.example/e3/placeholder",
			targetUrl: `${ORIGINAL}?_hsenc=p2ANqtz-placeholder&_hsmi=12345`,
		}),
	).toEqual({ status: "SUCCESS", url: ORIGINAL });
});

it("retains an outer capture through nested syntactic wrapper resolution", async () => {
	const inner = `https://web.archive.org/web/2025/${ORIGINAL}`;
	const outer = `https://archive.ph/newest/${inner}`;
	expect(await harness().resolve(outer)).toEqual(resolved({ url: ORIGINAL, source: outer }));
});
it("resolves a share intent to its original with no content source", async () => {
	const url = `https://x.com/intent/post?url=${encodeURIComponent(ORIGINAL)}`;
	expect(await harness().resolve(url)).toEqual(resolved({ url: ORIGINAL }));
});
it("resolves a screenshot alias through its capture rather than using the image as article HTML", async () => {
	const screenshot = `https://archive.ph/Ab1cD/123abc/scr.png`;
	const h = harness({ targets: { [ARCHIVE]: { url: ORIGINAL, contentSourceUrl: ARCHIVE } } });
	expect(await h.resolve(screenshot)).toEqual(resolved({ url: ORIGINAL, source: ARCHIVE }));
});
it("does not replace an outer verified capture with a cached inner binding", async () => {
	const outer = `https://web.archive.org/web/2026/${ARCHIVE}`;
	const h = harness({ rows: { [ARCHIVE]: { kind: "alias", targetUrl: ORIGINAL, sourceBinding: { contentSourceUrl: ARCHIVE, sourceOriginalUrl: ORIGINAL } } } });
	expect(await h.resolve(outer)).toEqual(resolved({ url: ORIGINAL, source: outer }));
});

it("drops a capture of a share intent rather than binding it to the shared original", async () => {
	const capture = `https://web.archive.org/web/2020/https://x.com/intent/post?url=${encodeURIComponent(ORIGINAL)}`;
	expect(await harness().resolve(capture)).toEqual(resolved({ url: ORIGINAL }));
});
it("offers the tracker rather than its capture as the source of the tracker's current target", async () => {
	const h = harness({ targets: { [TRACKER]: { url: ORIGINAL } } });
	expect(await h.resolve(`https://web.archive.org/web/2020/${TRACKER}`)).toEqual(resolved({ url: ORIGINAL, source: TRACKER }));
});

it("ignores an old incorrect outbound alias without repointing it", async () => {
	const outbound = `https://archive.ph/o/abc/${ORIGINAL}`;
	const h = harness({ occupied: { kind: "alias", targetUrl: "https://referring.example/article" } });
	expect(await h.resolve(outbound)).toEqual(resolved({ url: ORIGINAL }));
	expect(h.claims).toEqual([expect.objectContaining({ aliasUrl: outbound, targetOriginalUrl: ORIGINAL, sourceBinding: undefined })]);
});
