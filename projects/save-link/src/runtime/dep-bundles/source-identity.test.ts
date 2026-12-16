import { noopLogger } from "@packages/logger";
import { initSelectionSourceIdentity, initSourceIdentityDepBundle } from "./source-identity";
import { ArticleIdentityObsoleteError } from "../domain/save-link/article-identity-policy";

describe("worker source identity", () => {
	it("resolves the stored original and refuses an unresolved queued article before fetching", async () => {
		const bundle = initSourceIdentityDepBundle({
			findIdentityRow: async (url) => url === "https://example.com/post" ? { kind: "article", url, originalUrl: url } : { kind: "absent" },
			repairWrapperIdentity: async () => { throw new Error("direct original must not repair identity"); },
			crawlFetch: async () => { throw new Error("direct original must not fetch a wrapper"); },
			resolveChallengedTracker: async () => { throw new Error("direct original must not unlock a tracker"); },
			logger: noopLogger,
		});
		expect(await bundle.resolveOriginalUrl("https://example.com/post")).toBe("https://example.com/post");
		await expect(bundle.resolveOriginalUrl("https://archive.ph/unknown")).rejects.toBeInstanceOf(ArticleIdentityObsoleteError);
	});

	const APPLE = "https://apple.news/AbxPgQQdpQSy-ERx2g-kQZA?articleList=Aa2vGyZWlSfaFMqEGY0e4xQ,AbxPgQQdpQSy-ERx2g-kQZA&campaign_id=E101";
	const appleBundle = (shell: () => Response) => initSourceIdentityDepBundle({
		findIdentityRow: async (url) => url === APPLE ? { kind: "article", url, originalUrl: url } : { kind: "absent" },
		repairWrapperIdentity: async () => { throw new Error("own original must not repair identity"); },
		crawlFetch: async () => shell(),
		resolveChallengedTracker: async () => { throw new Error("Apple News must not unlock a tracker"); },
		logger: noopLogger,
	});

	it("keeps an Apple News story whose shell names no publisher URL on its own link", async () => {
		const bundle = appleBundle(() => new Response("<html><body><script>redirectToUrl(url)</script></body></html>", { status: 200 }));
		expect(await bundle.resolveOriginalUrl(APPLE)).toBe(APPLE);
		expect(await bundle.prepareArticleIdentity(APPLE)).toEqual({ status: "resolved", url: APPLE, originalUrl: APPLE });
	});

	it("keeps a tracker link saved before its platform was recognised on its own article", async () => {
		const beehiiv = "https://link.mail.beehiiv.com/ss/c/u001.TOKEN/4kq/AbCd/h1/TOKEN";
		const bundle = initSourceIdentityDepBundle({
			findIdentityRow: async (url) => url === beehiiv ? { kind: "article", url, originalUrl: url } : { kind: "absent" },
			repairWrapperIdentity: async () => { throw new Error("a pinned tracker row must not repair identity"); },
			crawlFetch: async () => { throw new Error("a pinned tracker row must not fetch"); },
			resolveChallengedTracker: async () => { throw new Error("a pinned tracker row must not unlock"); },
			logger: noopLogger,
		});
		expect(await bundle.prepareArticleIdentity(beehiiv)).toEqual({ status: "resolved", url: beehiiv, originalUrl: beehiiv });
		expect(await bundle.resolveOriginalUrl(beehiiv)).toBe(beehiiv);
	});

	it("verifies a tracker source through the resolver it is bound to instead of its own", async () => {
		const article = "https://publisher.example/article";
		const tracker = "https://link.mail.beehiiv.com/ss/c/u001.TOKEN/4vf/TOKEN/h101/h001.TOKEN";
		const bundle = initSourceIdentityDepBundle({
			findIdentityRow: async (url) => url === article ? { kind: "article", originalUrl: article } : { kind: "absent" },
			repairWrapperIdentity: async () => { throw new Error("verification must not repair identity"); },
			crawlFetch: async () => { throw new Error("the bound resolver answers without fetching"); },
			resolveChallengedTracker: async () => { throw new Error("the bound resolver answers without unlocking"); },
			logger: noopLogger,
		});
		const asked: string[] = [];
		const { verifyWrapperSource } = bundle.resolvingWith(async (url) => {
			asked.push(url);
			return { url: article };
		});

		expect(await verifyWrapperSource({ articleUrl: article, sourceUrl: tracker })).toEqual({ originalUrl: article, sourceUrl: tracker });
		expect(asked).toEqual([tracker]);
	});

	it("keeps an Apple News story unresolved while its shell is unavailable", async () => {
		await expect(appleBundle(() => new Response(null, { status: 503 })).resolveOriginalUrl(APPLE)).rejects.toMatchObject({ name: "ArticleIdentityRetryableError", identityCause: "resolver-unavailable" });
	});
});

describe("selection source identity", () => {
	const article = "https://example.com/post";
	const { verifyWrapperSource } = initSelectionSourceIdentity({
		findIdentityRow: async (url) => url === article ? { kind: "article", url, originalUrl: url } : { kind: "absent" },
	});

	it("trusts a stored short-link capture on the original its worker recorded", async () => {
		expect(await verifyWrapperSource({ articleUrl: article, sourceUrl: "https://archive.ph/Ab1Cd", claimedOriginalUrl: article }))
			.toEqual({ originalUrl: article, sourceUrl: "https://archive.ph/Ab1Cd" });
	});

	it("refuses a stored short-link capture that records no original", async () => {
		expect(await verifyWrapperSource({ articleUrl: article, sourceUrl: "https://archive.ph/Ab1Cd" })).toBeUndefined();
	});

	it("re-derives an embedded original instead of trusting a recorded claim", async () => {
		expect(await verifyWrapperSource({ articleUrl: article, sourceUrl: "https://web.archive.org/web/20081203/https://attacker.example/post", claimedOriginalUrl: article })).toBeUndefined();
	});

	it("resolves an archive-keyed row's own link for selection", async () => {
		const archive = "https://archive.ph/Ab1cD";
		const { resolveOriginalUrl } = initSelectionSourceIdentity({
			findIdentityRow: async (url) => url === archive ? { kind: "article", url, originalUrl: url } : { kind: "absent" },
		});
		expect(await resolveOriginalUrl(archive)).toBe(archive);
	});
});
