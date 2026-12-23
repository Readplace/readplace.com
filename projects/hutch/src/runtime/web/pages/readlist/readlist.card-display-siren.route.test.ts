import assert from "node:assert/strict";
import request from "supertest";
import { MinutesSchema, ReaderArticleHashId, type SaveProvenance } from "@packages/domain/article";
import { EnclosureSchema } from "@packages/media-contracts";
import { ForwardableSenderSchema } from "@packages/domain/gmail";
import { type NewsletterCatalogRecord, NewsletterNameSchema } from "@packages/domain/newsletter-catalog";
import { UserIdSchema } from "@packages/domain/user";
import { TEST_APP_ORIGIN, createDefaultTestAppFixture } from "@packages/test-fixtures";
import { initInMemoryNewsletterCatalog } from "@packages/test-fixtures/providers/newsletter-catalog";
import { z } from "zod";
import { useTestServer } from "../../../test-app";
import { SIREN_MEDIA_TYPE } from "../../api/siren";
import { createAccessToken, saveAccessTokenForUser } from "../../test-helpers/oauth-token";

const useApp = useTestServer();

const USER_ID = UserIdSchema.parse("test-user-123");
const AT = "2026-09-30T00:00:00.000Z";
const NAMED_SENDER = "dan@tldr.tech";
const TLDR: NewsletterCatalogRecord = {
	from: ForwardableSenderSchema.parse(NAMED_SENDER),
	name: NewsletterNameSchema.parse("TLDR"),
	status: "approved",
	evidence: [],
	createdAt: AT,
	updatedAt: AT,
};

const FROM_TLDR = "https://example.com/from-tldr";
const FROM_A_STRANGER = "https://example.com/from-a-stranger";
const FROM_THE_WEB = "https://example.com/from-the-web";
const FROM_GMAIL = "https://example.com/from-gmail";
const FROM_THE_INBOX = "https://example.com/from-the-inbox";
const SAVES: { url: string; provenance: SaveProvenance }[] = [
	{ url: FROM_TLDR, provenance: { kind: "email", senderEmail: NAMED_SENDER } },
	{ url: FROM_A_STRANGER, provenance: { kind: "email", senderEmail: "stranger@example.com" } },
	{ url: FROM_THE_WEB, provenance: { kind: "web" } },
	{
		url: FROM_GMAIL,
		provenance: { kind: "email", senderEmail: NAMED_SENDER, delivery: { channel: "gmail", receivedAtMessageId: "2026-11-05T09:00:00.000Z#<gmail@example.com>" } },
	},
	{
		url: FROM_THE_INBOX,
		provenance: {
			kind: "email",
			senderEmail: "stranger@example.com",
			delivery: { channel: "inbox", receivedAtMessageId: "2026-11-05T10:00:00.000Z#<inbox@example.com>", inboxAddress: "inbox-abc123@read.place" },
		},
	},
];

const Link = z.object({ rel: z.array(z.string()), href: z.string(), title: z.string().optional(), type: z.string().optional() });
const Article = z.looseObject({
	properties: z.looseObject({
		id: z.string(),
		url: z.string(),
		via: z.object({ label: z.string(), sender: z.object({ name: z.string(), address: z.string() }).optional() }).optional(),
	}),
	links: z.array(Link),
});
const Collection = z.looseObject({ entities: z.array(Article) });

async function readerWithEmailedSaves() {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const catalog = initInMemoryNewsletterCatalog({ version: 1, records: [TLDR] });
	let catalogReads = 0;
	const harness = useApp({
		...fixture,
		newsletterCatalog: {
			...fixture.newsletterCatalog,
			readNewsletterCatalog: async () => {
				catalogReads += 1;
				return catalog.readCatalog();
			},
		},
	});
	const ids = new Map<string, string>();
	for (const save of SAVES) {
		const { saved } = await harness.articleStore.saveArticle({
			userId: USER_ID,
			url: save.url,
			metadata: { title: `Saved ${save.url}`, siteName: "example.com", excerpt: "", wordCount: 0 },
			estimatedReadTime: MinutesSchema.parse(0),
			provenance: save.provenance,
			savedAt: new Date(),
			saveTrigger: "manual",
		});
		ids.set(save.url, saved.id.value);
	}
	const token = await createAccessToken(harness);
	const get = (path: string) =>
		request(harness.server).get(path).set("Authorization", `Bearer ${token}`).set("Accept", SIREN_MEDIA_TYPE);
	return {
		get,
		catalogReads: () => catalogReads,
		idOf: (url: string): string => {
			const id = ids.get(url);
			assert(id, `the save of ${url} must have an id`);
			return id;
		},
	};
}

const viaByUrl = (entities: z.infer<typeof Article>[]) =>
	Object.fromEntries(entities.map((entity) => [entity.properties.url, entity.properties.via]));

const EXPECTED_VIA = {
	[FROM_TLDR]: { label: "via TLDR", sender: { name: "TLDR", address: NAMED_SENDER } },
	[FROM_A_STRANGER]: { label: "via stranger@example.com" },
	[FROM_THE_WEB]: undefined,
	[FROM_GMAIL]: { label: "From TLDR via Gmail Integration", sender: { name: "TLDR", address: NAMED_SENDER } },
	[FROM_THE_INBOX]: { label: "From stranger@example.com via Inbox Email inbox-abc123@read.place" },
};

const sourceEmailsByUrl = (entities: z.infer<typeof Article>[]) =>
	Object.fromEntries(entities.map((entity) => [entity.properties.url, entity.links.filter((link) => link.rel.includes("source-email"))]));

const TRACKING = "utm_source=app-card&utm_medium=internal&utm_content=open-source-email";
const EXPECTED_SOURCE_EMAILS = {
	[FROM_TLDR]: [],
	[FROM_A_STRANGER]: [],
	[FROM_THE_WEB]: [],
	[FROM_GMAIL]: [
		{ rel: ["source-email"], href: `/inbox/2026-11-05T09%3A00%3A00.000Z%23%3Cgmail%40example.com%3E?${TRACKING}`, type: "text/html" },
	],
	[FROM_THE_INBOX]: [
		{ rel: ["source-email"], href: `/inbox/2026-11-05T10%3A00%3A00.000Z%23%3Cinbox%40example.com%3E?${TRACKING}`, type: "text/html" },
	],
};

describe("article card display over Siren", () => {
	it("names each emailed save's sender on the collection as the web card does, resolving the page's senders in one batch", async () => {
		const { get, catalogReads } = await readerWithEmailedSaves();

		const response = await get("/queue");

		expect(response.status).toBe(200);
		expect(viaByUrl(Collection.parse(response.body).entities)).toEqual(EXPECTED_VIA);
		expect(catalogReads()).toBe(1);
	});

	it("keeps the same sender facts on an individually refreshed card, so a poll never drops what the row showed", async () => {
		const { get, idOf } = await readerWithEmailedSaves();

		const cards = await Promise.all(SAVES.map((save) => get(`/queue/${idOf(save.url)}/card`)));

		expect(cards.map((card) => card.status)).toEqual(SAVES.map(() => 200));
		expect(viaByUrl(cards.map((card) => Article.parse(card.body)))).toEqual(EXPECTED_VIA);
	});

	it("links each public save to its original page beside the reader link it keeps", async () => {
		const { get } = await readerWithEmailedSaves();

		const response = await get("/queue");

		const links = Collection.parse(response.body).entities.map((entity) =>
			entity.links.filter((link) => link.rel.includes("original") || link.rel.includes("read")).map((link) => link.rel[0]),
		);
		expect(links).toEqual(SAVES.map(() => ["read", "original"]));
	});

	it("links each delivered save to its email on the collection and on the refreshed card alike", async () => {
		const { get, idOf } = await readerWithEmailedSaves();

		const collection = await get("/queue");
		const cards = await Promise.all(SAVES.map((save) => get(`/queue/${idOf(save.url)}/card`)));

		expect(sourceEmailsByUrl(Collection.parse(collection.body).entities)).toEqual(EXPECTED_SOURCE_EMAILS);
		expect(sourceEmailsByUrl(cards.map((card) => Article.parse(card.body)))).toEqual(EXPECTED_SOURCE_EMAILS);
	});
});

const PRIVATE_URL = "https://uploads.readplace.invalid/0123456789abcdef0123456789abcdef";
const LINK_URL = "https://example.com/an-ordinary-link";
const NOTICE = "This book is protected by DRM, so Readplace can't open it.";
const ENCLOSURE = EnclosureSchema.parse({
	object: `objects/sha256/${"0123456789abcdef".repeat(4)}/1`,
	mediaType: "audio/mpeg",
	durationSeconds: 2820,
});

const MediaArticle = z.looseObject({
	properties: z.looseObject({
		id: z.string(),
		url: z.string(),
		kindLabel: z.string().optional(),
		durationSeconds: z.number().nullable().optional(),
		readTime: z.object({ label: z.string() }).nullable(),
		contentState: z.string(),
		processing: z.unknown().optional(),
		messages: z.unknown().optional(),
	}),
	links: z.array(Link),
});
const MediaCollection = z.looseObject({ entities: z.array(MediaArticle) });

type PrivateItemState = "audio-ready" | "failed" | "unfinished";

async function readerWithPrivateItem(state: PrivateItemState) {
	const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
	const harness = useApp(fixture);
	const owner = await harness.auth.createUser({ email: "owner@example.com", password: "password123" });
	assert(owner.ok, "owner should be created");
	const savedAt = new Date("2026-11-05T00:00:00.000Z");
	await fixture.articleStore.saveArticle({
		userId: owner.userId,
		url: LINK_URL,
		metadata: { title: "A link", siteName: "example.com", excerpt: "", wordCount: 600 },
		estimatedReadTime: MinutesSchema.parse(3),
		provenance: { kind: "web" },
		savedAt,
		saveTrigger: "manual",
	});
	await fixture.articleStore.writeContent({ url: LINK_URL, content: "<p>Body.</p>" });
	await fixture.articleCrawl.markCrawlReady({ url: LINK_URL });
	await fixture.articleStore.savePrivateItem({
		url: PRIVATE_URL,
		ownerUserId: owner.userId,
		media: state === "audio-ready" ? { kind: "audio", fileName: "talk.mp3" } : { kind: "book", fileName: "dune.epub" },
		savedAt: new Date("2026-11-06T00:00:00.000Z"),
	});
	if (state === "audio-ready") {
		assert.equal(await fixture.articleStore.setArticleEnclosure({ url: PRIVATE_URL, enclosure: ENCLOSURE }), "recorded");
		await fixture.articleStore.writeContent({ url: PRIVATE_URL, content: "<p>Body.</p>" });
		await fixture.articleCrawl.markCrawlReady({ url: PRIVATE_URL });
	}
	if (state === "failed") {
		await fixture.articleStore.recordPrivateItemFailure({ url: PRIVATE_URL, notice: NOTICE });
	}
	const getAs = async (userId: typeof owner.userId, path: string) => {
		const token = await saveAccessTokenForUser(harness, userId);
		return request(harness.server).get(path).set("Authorization", `Bearer ${token}`).set("Accept", SIREN_MEDIA_TYPE);
	};
	const rowsOf = async (userId: typeof owner.userId) => {
		const response = await getAs(userId, "/queue");
		expect(response.status).toBe(200);
		return MediaCollection.parse(response.body).entities;
	};
	const cardOf = async (userId: typeof owner.userId, row: z.infer<typeof MediaArticle>) => {
		const self = row.links.find((link) => link.rel.includes("self"));
		assert(self, "every row links to its own card");
		const response = await getAs(userId, self.href);
		expect(response.status).toBe(200);
		return MediaArticle.parse(response.body);
	};
	const rowAt = (rows: z.infer<typeof MediaArticle>[], url: string) => {
		const row = rows.find((entity) => entity.properties.url === url);
		assert(row, `the list must hold ${url}`);
		return row;
	};
	return { owner: owner.userId, rowsOf, cardOf, rowAt };
}

const listenFacts = (entity: z.infer<typeof MediaArticle>) => ({
	kindLabel: entity.properties.kindLabel,
	durationSeconds: entity.properties.durationSeconds,
	readTime: entity.properties.readTime?.label,
});

const recoveryFacts = (entity: z.infer<typeof MediaArticle>) => ({
	messages: entity.properties.messages,
	processing: entity.properties.processing,
	contentState: entity.properties.contentState,
	recoveryLinks: entity.links.filter((link) => link.rel.includes("upload-again") || link.rel.includes("original")),
});

describe("a private item's card over Siren", () => {
	it("keeps the owner's listen time on a refreshed audio card, as the list row shows it", async () => {
		const { owner, rowsOf, cardOf, rowAt } = await readerWithPrivateItem("audio-ready");

		const row = rowAt(await rowsOf(owner), PRIVATE_URL);
		const card = await cardOf(owner, row);

		const expected = { kindLabel: "Audio · 47 min listen", durationSeconds: 2820, readTime: "47 min listen" };
		expect(listenFacts(row)).toEqual(expected);
		expect(listenFacts(card)).toEqual(expected);
	});

	it("gives a reader who saved the same file but does not own it no duration on the card", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		const harness = useApp(fixture);
		const sharedUrl = "https://example.com/a-shared-talk";
		const readers = await Promise.all(
			["owner@example.com", "someone-else@example.com"].map(async (email) => {
				const created = await harness.auth.createUser({ email, password: "password123" });
				assert(created.ok, `${email} should be created`);
				return created.userId;
			}),
		);
		for (const userId of readers) {
			await fixture.articleStore.saveArticle({
				userId,
				url: sharedUrl,
				metadata: { title: "A talk", siteName: "example.com", excerpt: "", wordCount: 600 },
				estimatedReadTime: MinutesSchema.parse(3),
				provenance: { kind: "web" },
				savedAt: new Date("2026-11-05T00:00:00.000Z"),
				saveTrigger: "manual",
			});
		}
		await fixture.articleStore.writeContent({ url: sharedUrl, content: "<p>Body.</p>" });
		await fixture.articleCrawl.markCrawlReady({ url: sharedUrl });
		await fixture.articleStore.recordItemOwner({ url: sharedUrl, ownerUserId: readers[0] });
		assert.equal(await fixture.articleStore.setArticleEnclosure({ url: sharedUrl, enclosure: ENCLOSURE }), "recorded");
		const cardDuration = async (userId: (typeof readers)[number]) => {
			const token = await saveAccessTokenForUser(harness, userId);
			const response = await request(harness.server)
				.get(`/queue/${ReaderArticleHashId.from(sharedUrl).value}/card`)
				.set("Authorization", `Bearer ${token}`)
				.set("Accept", SIREN_MEDIA_TYPE);
			expect(response.status).toBe(200);
			return MediaArticle.parse(response.body).properties.durationSeconds;
		};

		expect(await cardDuration(readers[1])).toBeNull();
	});

	it("carries a failed upload's notice and its upload-again link on the list and on its card, with no original", async () => {
		const { owner, rowsOf, cardOf, rowAt } = await readerWithPrivateItem("failed");

		const row = rowAt(await rowsOf(owner), PRIVATE_URL);
		const card = await cardOf(owner, row);

		const expected = {
			messages: [{ type: "warning", content: { type: "text/html", body: NOTICE.replace("'", "&#x27;") } }],
			processing: undefined,
			contentState: "unavailable",
			recoveryLinks: [
				{
					rel: ["upload-again"],
					href: "/upload?utm_source=app-card&utm_medium=internal&utm_content=failed-card",
					type: "text/html",
				},
			],
		};
		expect(recoveryFacts(row)).toEqual(expected);
		expect(recoveryFacts(card)).toEqual(expected);
	});

	it("offers no upload-again link on an ordinary item in the same list", async () => {
		const { owner, rowsOf, rowAt } = await readerWithPrivateItem("failed");

		const row = rowAt(await rowsOf(owner), LINK_URL);

		expect(row.links.filter((link) => link.rel.includes("upload-again"))).toEqual([]);
	});

	it("sends an unfinished upload's kind beside its processing state", async () => {
		const { owner, rowsOf, rowAt } = await readerWithPrivateItem("unfinished");

		const row = rowAt(await rowsOf(owner), PRIVATE_URL);

		expect(row.properties.kindLabel).toBe("Book");
		expect(row.properties.processing).toEqual(expect.objectContaining({ label: expect.any(String) }));
	});
});
