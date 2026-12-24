import assert from "node:assert/strict";
import request from "supertest";
import { ReaderArticleHashId } from "@packages/domain/article";
import { DEFAULT_READLIST_SLUG, type ReadlistSlug, ReadlistSlugSchema } from "@packages/domain/readlist";
import type { UserId } from "@packages/domain/user";
import { UploadIdSchema, mintPrivateItemUrl } from "@packages/media-contracts";
import { TEST_APP_ORIGIN, createDefaultTestAppFixture } from "@packages/test-fixtures";
import { TEST_TRANSCRIPT_ALLOWANCE_SECONDS, type TestAppHarness, useTestServer } from "../../../test-app";
import { saveAccessTokenForUser } from "../../test-helpers/oauth-token";

const useApp = useTestServer();
const SIREN = "application/vnd.siren+json";
const ONE_DAY_MS = 86_400_000;

interface SirenActionBody {
	name: string;
	href: string;
	method: string;
	title?: string;
	type?: string;
	fields?: { name: string; type: string; value?: string }[];
}

interface SirenLinkBody {
	rel: string[];
	href: string;
	title?: string;
}

function actionNamed(body: { actions?: SirenActionBody[] }, name: string): SirenActionBody {
	const action = body.actions?.find((a) => a.name === name);
	assert(action, `the entity must carry a ${name} action`);
	return action;
}

function linkNamed(body: { links?: SirenLinkBody[] }, rel: string): SirenLinkBody {
	const link = body.links?.find((l) => l.rel.includes(rel));
	assert(link, `the entity must carry a ${rel} link`);
	return link;
}

function epubPrefix(): Uint8Array {
	const bytes = Buffer.alloc(64);
	Buffer.from([0x50, 0x4b, 0x03, 0x04]).copy(bytes, 0);
	Buffer.from("mimetypeapplication/epub+zip").copy(bytes, 30);
	return bytes;
}

async function bearerFor(harness: TestAppHarness, email: string) {
	await harness.auth.createUser({ email, password: "password123" });
	const userId = (await harness.auth.findUserByEmail(email))?.userId;
	assert(userId, `${email} must exist`);
	return { token: await saveAccessTokenForUser(harness, userId), userId };
}

function sirenAs(harness: TestAppHarness, token: string) {
	return {
		get: (path: string) => request(harness.server).get(path).set("Accept", SIREN).set("Authorization", `Bearer ${token}`),
		post: (path: string) => request(harness.server).post(path).set("Accept", SIREN).set("Authorization", `Bearer ${token}`),
	};
}

function uploadIdOf(confirmHref: string) {
	return UploadIdSchema.parse(confirmHref.split("/")[2]);
}

async function readerWithReadlists() {
	const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
	const { token, userId } = await bearerFor(harness, "reader@example.com");
	const [work, rust] = [ReadlistSlugSchema.parse("work"), ReadlistSlugSchema.parse("rust")];
	await harness.articleStore.createReadlistDefinition({ userId, slug: work, label: "Work", createdAt: new Date("2026-12-01T00:00:00.000Z") });
	await harness.articleStore.createReadlistDefinition({ userId, slug: rust, label: "Rust", createdAt: new Date("2026-12-02T00:00:00.000Z") });
	const client = sirenAs(harness, token);
	const collection = await client.get("/queue");
	const hrefOf = (label: string): string => {
		const readlist = collection.body.properties.readlists.find((entry: { label: string }) => entry.label === label);
		assert(readlist, `the collection must list ${label}`);
		return readlist.href;
	};
	const upload = async (readlists: string | undefined, beforeConfirm: () => Promise<unknown> = async () => {}) => {
		const staged = await client
			.post("/upload")
			.type("form")
			.send({ fileName: "dune.epub", byteLength: "64", ...(readlists === undefined ? {} : { readlists }) });
		const confirm = actionNamed(staged.body, "confirm-received").href;
		const uploadId = uploadIdOf(confirm);
		harness.mediaUpload.receivePendingOriginal({ uploadId, bytes: epubPrefix() });
		await beforeConfirm();
		const received = await client.post(confirm);
		return { url: mintPrivateItemUrl(uploadId), received };
	};
	return { harness, userId, work, rust, hrefOf, upload };
}

async function readlistsHolding(params: { harness: TestAppHarness; userId: UserId; url: string }): Promise<ReadlistSlug[]> {
	const saves = await params.harness.articleStore.listUserSavesForUrls({
		userId: params.userId,
		urls: [params.url],
		readlists: [DEFAULT_READLIST_SLUG, ReadlistSlugSchema.parse("work"), ReadlistSlugSchema.parse("rust")],
	});
	return [...saves.values()].flat().map((save) => save.readlist ?? DEFAULT_READLIST_SLUG);
}

describe("Upload routes for a bearer client", () => {
	it("stages a Siren upload owned by the bearer's account", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { token, userId } = await bearerFor(harness, "reader@example.com");

		const staged = await sirenAs(harness, token).post("/upload").type("form").send({ fileName: "dune.epub", byteLength: "1024" });

		expect(staged.status).toBe(200);
		const uploadId = uploadIdOf(actionNamed(staged.body, "confirm-received").href);
		const session = await harness.mediaUpload.findMediaUploadByCapability({ uploadId, userId });
		expect(session?.userId).toBe(userId);
	});

	it("refuses an invalid bearer with 401 instead of staging a guest upload", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		const response = await sirenAs(harness, "not-a-real-token").post("/upload").type("form").send({});

		expect(response.status).toBe(401);
		expect(response.headers["www-authenticate"]).toContain('error="invalid_token"');
		expect(response.body.properties.code).toBe("invalid-token");
	});

	it("describes the upload entry in Siren: a bearer viewer is offered video up to 2 GiB", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { token } = await bearerFor(harness, "reader@example.com");

		const response = await sirenAs(harness, token).get("/upload");

		expect(response.status).toBe(200);
		expect(response.headers["content-type"]).toContain(SIREN);
		expect(response.body.class).toEqual(["upload"]);
		expect(linkNamed(response.body, "self").href).toBe("/upload");
		expect(response.body.properties.kinds.map((kind: { name: string }) => kind.name)).toEqual(["book", "audio", "video"]);
		expect(response.body.properties.kinds[2]).toEqual({
			name: "video",
			description: "Video: MP4 or M4V, up to 2 GB.",
			accepts: { "video/mp4": [".mp4", ".m4v"] },
			uploadCeilingBytes: 2 * 1024 ** 3,
			ceilingLabel: "2 GB",
		});
		expect(response.body.properties.heading).toBe("Upload a book, an audio file, or a video");
		expect(response.body.properties.transcriptAllowance).toBe(
			"Audio and video files get a timestamped transcript, up to 20 minutes a day.",
		);
		expect(response.body.properties.transcriptAllowanceSeconds).toBe(TEST_TRANSCRIPT_ALLOWANCE_SECONDS);
		expect(actionNamed(response.body, "stage-upload")).toEqual({
			name: "stage-upload",
			href: "/upload",
			method: "POST",
			type: "application/x-www-form-urlencoded",
			fields: [
				{ name: "fileName", type: "text" },
				{ name: "byteLength", type: "number" },
				{ name: "readlists", type: "hidden", value: "" },
			],
		});
	});

	it("describes the guest kinds to a Siren viewer with no bearer", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		const response = await request(harness.server).get("/upload").set("Accept", SIREN);

		expect(response.status).toBe(200);
		expect(response.body.properties.kinds.map((kind: { name: string }) => kind.name)).toEqual(["book", "audio"]);
	});

	it("links a staged upload to its own status so a client resumes by following it", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { token } = await bearerFor(harness, "reader@example.com");
		const client = sirenAs(harness, token);

		const staged = await client.post("/upload").type("form").send({});
		const uploadId = uploadIdOf(actionNamed(staged.body, "confirm-received").href);
		expect(linkNamed(staged.body, "self").href).toBe(`/upload/${uploadId}`);

		const status = await client.get(linkNamed(staged.body, "self").href);
		expect(status.status).toBe(200);
		expect(status.body.class).toEqual(["upload-staged"]);
		expect(linkNamed(status.body, "self").href).toBe(`/upload/${uploadId}`);
	});

	it("commits a confirmed bearer upload straight to the owner's reading list", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { token, userId } = await bearerFor(harness, "reader@example.com");
		const client = sirenAs(harness, token);

		const staged = await client.post("/upload").type("form").send({ fileName: "dune.epub" });
		const confirm = actionNamed(staged.body, "confirm-received").href;
		harness.mediaUpload.receivePendingOriginal({ uploadId: uploadIdOf(confirm), bytes: epubPrefix() });

		const received = await client.post(confirm);
		expect(received.status).toBe(303);
		expect(received.headers.location).toBe("/queue");
		expect(harness.mediaUpload.publishedMediaUploadCommitted.map((event) => event.userId)).toEqual([userId]);
	});

	it("links a staged upload to its item without a title", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { token } = await bearerFor(harness, "reader@example.com");
		const client = sirenAs(harness, token);

		const staged = await client.post("/upload").type("form").send({});
		const uploadId = uploadIdOf(actionNamed(staged.body, "confirm-received").href);
		const status = await client.get(`/upload/${uploadId}`);

		const itemLink = { rel: ["uploaded-item"], href: `/upload/${uploadId}/item` };
		expect(linkNamed(staged.body, "uploaded-item")).toEqual(itemLink);
		expect(linkNamed(status.body, "uploaded-item")).toEqual(itemLink);
	});

	it("gives a guest's staged upload no item link", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		const staged = await request(harness.server).post("/upload").set("Accept", SIREN).type("form").send({});

		expect(staged.status).toBe(200);
		expect(staged.body.links.map((link: SirenLinkBody) => link.rel)).toEqual([["self"]]);
	});

	it("answers the reader link of a committed upload", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { token, userId } = await bearerFor(harness, "reader@example.com");
		const client = sirenAs(harness, token);
		const staged = await client.post("/upload").type("form").send({ fileName: "dune.epub" });
		const confirm = actionNamed(staged.body, "confirm-received").href;
		const uploadId = uploadIdOf(confirm);
		harness.mediaUpload.receivePendingOriginal({ uploadId, bytes: epubPrefix() });
		await client.post(confirm);

		const item = await client.get(linkNamed(staged.body, "uploaded-item").href);

		const articleId = ReaderArticleHashId.from(mintPrivateItemUrl(uploadId)).value;
		expect(item.status).toBe(200);
		expect(item.headers["content-type"]).toContain(SIREN);
		expect(item.body).toEqual({
			class: ["uploaded-item"],
			links: [
				{ rel: ["self"], href: `/upload/${uploadId}/item` },
				{ rel: ["related"], title: "Open it", href: `/queue/${articleId}/view` },
			],
		});
		const owner = request.agent(harness.server);
		await owner.post("/login").type("form").send({ email: "reader@example.com", password: "password123" });
		const reader = await owner.get(linkNamed(item.body, "related").href);
		expect(reader.status).toBe(200);
		const saved = await harness.articleStore.findArticleById(ReaderArticleHashId.from(mintPrivateItemUrl(uploadId)), userId);
		expect(saved?.metadata.title).toBe("dune.epub");
		expect(reader.text).toContain("dune.epub");
	});

	it("answers a staged upload as its own state does", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { token } = await bearerFor(harness, "reader@example.com");
		const client = sirenAs(harness, token);
		const staged = await client.post("/upload").type("form").send({});

		const status = await client.get(linkNamed(staged.body, "self").href);
		const item = await client.get(linkNamed(staged.body, "uploaded-item").href);

		expect(item.status).toBe(200);
		expect(item.body.class).toEqual(["upload-staged"]);
		expect(item.body).toEqual(status.body);
	});

	it("answers a failed upload with 422", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { token } = await bearerFor(harness, "reader@example.com");
		const client = sirenAs(harness, token);
		const staged = await client.post("/upload").type("form").send({ fileName: "dune.epub" });
		const confirm = actionNamed(staged.body, "confirm-received").href;
		const uploadId = uploadIdOf(confirm);
		harness.mediaUpload.receivePendingOriginal({ uploadId, bytes: epubPrefix() });
		await client.post(confirm);
		await harness.mediaUpload.failMediaUpload({ uploadId });

		const item = await client.get(linkNamed(staged.body, "uploaded-item").href);

		expect(item.status).toBe(422);
		expect(item.body.properties.code).toBe("upload_failed");
	});

	it("answers another reader's upload as not found", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const owner = await bearerFor(harness, "owner@example.com");
		const other = await bearerFor(harness, "other@example.com");
		const staged = await sirenAs(harness, owner.token).post("/upload").type("form").send({});

		const item = await sirenAs(harness, other.token).get(linkNamed(staged.body, "uploaded-item").href);

		expect(item.status).toBe(404);
		expect(item.body.properties.code).toBe("upload_session_not_found");
	});

	it("answers a guest as not found, and a reader who asks for a guest's upload", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { token } = await bearerFor(harness, "reader@example.com");
		const staged = await request(harness.server).post("/upload").set("Accept", SIREN).type("form").send({});
		const itemPath = `/upload/${uploadIdOf(actionNamed(staged.body, "confirm-received").href)}/item`;

		const guest = await request(harness.server).get(itemPath).set("Accept", SIREN);
		const reader = await sirenAs(harness, token).get(itemPath);

		expect([guest.status, guest.body.properties.code]).toEqual([404, "upload_session_not_found"]);
		expect([reader.status, reader.body.properties.code]).toEqual([404, "upload_session_not_found"]);
	});

	it("answers a browser that opens the item address with the site's not-found page", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

		const page = await request(harness.server).get("/upload/0123456789abcdef0123456789abcdef/item").set("Accept", "text/html");

		expect(page.status).toBe(404);
		expect(page.headers["content-type"]).toContain("text/html");
	});

	it("files a confirmed upload into the readlists named at the start", async () => {
		const { harness, userId, work, rust, hrefOf, upload } = await readerWithReadlists();

		const { url, received } = await upload(`${hrefOf("Rust")} ${hrefOf("Work")}`);

		expect(received.status).toBe(303);
		expect((await readlistsHolding({ harness, userId, url })).sort()).toEqual([DEFAULT_READLIST_SLUG, rust, work].sort());
	});

	it("treats an empty readlists value as none", async () => {
		const { harness, userId, upload } = await readerWithReadlists();

		const { url, received } = await upload("");

		expect(received.status).toBe(303);
		expect(await readlistsHolding({ harness, userId, url })).toEqual([DEFAULT_READLIST_SLUG]);
	});

	it("ignores an address that is not one of the reader's readlists", async () => {
		const { harness, userId, hrefOf, upload } = await readerWithReadlists();

		const { url, received } = await upload(`/queue?readlist=someone-elses ${hrefOf("All")} https://example.com/`);

		expect(received.status).toBe(303);
		expect(await readlistsHolding({ harness, userId, url })).toEqual([DEFAULT_READLIST_SLUG]);
	});

	it("skips a readlist deleted before the confirm and still saves the file", async () => {
		const { harness, userId, work, rust, hrefOf, upload } = await readerWithReadlists();

		const { url, received } = await upload(`${hrefOf("Work")} ${hrefOf("Rust")}`, () =>
			harness.articleStore.deleteReadlistDefinition({ userId, slug: work }),
		);

		expect(received.status).toBe(303);
		expect((await readlistsHolding({ harness, userId, url })).sort()).toEqual([DEFAULT_READLIST_SLUG, rust].sort());
	});

	it("keeps the 303 to the queue on confirm", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { token } = await bearerFor(harness, "reader@example.com");
		const client = sirenAs(harness, token);
		const staged = await client.post("/upload").type("form").send({ fileName: "dune.epub" });
		const confirm = actionNamed(staged.body, "confirm-received").href;
		harness.mediaUpload.receivePendingOriginal({ uploadId: uploadIdOf(confirm), bytes: epubPrefix() });

		const first = await client.post(confirm);
		const again = await client.post(confirm);

		expect([first.status, first.headers.location]).toEqual([303, "/queue"]);
		expect([again.status, again.headers.location]).toEqual([303, "/queue"]);
	});

	it("hides one account's upload from another account's bearer", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const owner = await bearerFor(harness, "owner@example.com");
		const other = await bearerFor(harness, "other@example.com");

		const staged = await sirenAs(harness, owner.token).post("/upload").type("form").send({});
		const confirm = actionNamed(staged.body, "confirm-received").href;
		harness.mediaUpload.receivePendingOriginal({ uploadId: uploadIdOf(confirm), bytes: epubPrefix() });

		const status = await sirenAs(harness, other.token).get(`/upload/${uploadIdOf(confirm)}`);
		expect(status.status).toBe(404);
		expect(status.body.properties.code).toBe("upload_session_not_found");

		const received = await sirenAs(harness, other.token).post(confirm);
		expect(received.status).toBe(404);
		expect(received.body.properties.code).toBe("upload_session_not_found");
	});

	it("refuses a locked account's bearer at stage and at confirm", async () => {
		const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
		fixture.shared.now = () => new Date(Date.now() + 8 * ONE_DAY_MS);
		const harness = useApp(fixture);
		const { token } = await bearerFor(harness, "reader@example.com");
		const client = sirenAs(harness, token);

		const stage = await client.post("/upload").type("form").send({});
		expect(stage.status).toBe(403);

		const confirm = await client.post("/upload/0123456789abcdef0123456789abcdef/received");
		expect(confirm.status).toBe(403);
	});

	it("advertises the upload entry on the collection as an untitled link", async () => {
		const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
		const { token } = await bearerFor(harness, "reader@example.com");

		const collection = await sirenAs(harness, token).get("/queue");

		expect(collection.status).toBe(200);
		expect(linkNamed(collection.body, "upload")).toEqual({ rel: ["upload"], href: "/upload" });
	});
});
