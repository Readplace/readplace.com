import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import request from "supertest";
import { ImportSessionIdSchema } from "@packages/domain/import-session";
import { MinutesSchema } from "@packages/domain/article";
import { useTestServer, loginAgent } from "../../../test-app";
import { BROWSER_USER_AGENT } from "@packages/web-test-harness";
import { iconSvg } from "@packages/ui-icons";
import type { ImportUploadedEvent, ImportCommittedEvent } from "@packages/web-analytics";
import {
	TEST_APP_ORIGIN,
	createDefaultTestAppFixture,
} from "@packages/test-fixtures";
import { initInMemoryRateLimit } from "@packages/test-fixtures/providers/rate-limit";
import { DailySaveLimitExceeded } from "@packages/provider-contracts/rate-limit";
import type { RecordEngagementActivity } from "@packages/provider-contracts/engagement-starter";

function sessionIdFromLocation(location: string): ReturnType<typeof ImportSessionIdSchema.parse> {
	return ImportSessionIdSchema.parse(location.replace("/import/", ""));
}

function drawingOf(svg: string): string {
	const drawn = new JSDOM(svg).window.document.querySelector("svg");
	assert(drawn, "icon must render an <svg>");
	return drawn.innerHTML;
}

function summaryText(doc: Document): string {
	return doc.querySelector("[data-test-import-summary]")?.textContent?.replace(/\s+/g, " ").trim() ?? "";
}

function findCookie(headers: { [key: string]: string | string[] | undefined }, prefix: string): string | undefined {
	const raw = headers["set-cookie"];
	const cookies = Array.isArray(raw) ? raw : raw ? [raw] : [];
	return cookies.find((c) => c.startsWith(prefix));
}

function epubFile(): Buffer {
	return Buffer.concat([
		Buffer.from([0x50, 0x4b, 0x03, 0x04]),
		Buffer.alloc(26),
		Buffer.from("mimetypeapplication/epub+zip https://example.com/inside-the-book"),
	]);
}

const SIREN = "application/vnd.siren+json";

function multipartBody(filename: string, content: Buffer): { body: Buffer; contentType: string } {
	const boundary = "----TestBoundary123456";
	const head = Buffer.from(
		`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
	);
	const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
	return {
		body: Buffer.concat([head, content, tail]),
		contentType: `multipart/form-data; boundary=${boundary}`,
	};
}

const useApp = useTestServer();
const useMeteredApp = useTestServer({ isDailyLimited: () => true });
const ONE_DAY_MS = 86_400_000;
const GOOGLEBOT = "Googlebot/2.1 (+http://www.google.com/bot.html)";

describe("Import routes", () => {
	describe("GET /import (unauthenticated)", () => {
		it("renders the acquire page with both tabs for a logged-out visitor", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const response = await request(harness.server).get("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file");
			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			const tabKeys = Array.from(doc.querySelectorAll("[data-test-import-tab]")).map(
				(el) => el.getAttribute("data-test-import-tab"),
			);
			expect(tabKeys).toEqual(["from-url", "upload"]);
			const openTabKeys = Array.from(doc.querySelectorAll('[data-test-import-tab][aria-current="page"]')).map(
				(el) => el.getAttribute("data-test-import-tab"),
			);
			expect(openTabKeys).toEqual(["from-url"]);
			const strip = doc.querySelector("[data-test-import-tabs]");
			assert(strip, "import tab strip must render");
			const tabCount = strip.querySelectorAll(".underline-tabs__tab").length;
			expect(tabCount).toBe(2);
			expect(strip.querySelectorAll(".underline-tabs__label[data-widest]").length).toBe(tabCount);
		});

		it("renders the from-url form by default at /import", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const response = await request(harness.server).get("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file");
			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			const formIds = Array.from(doc.querySelectorAll("[data-test-form]")).map(
				(el) => el.getAttribute("data-test-form"),
			);
			expect(formIds).toEqual(["import-from-url"]);
			const fromUrlTab = doc.querySelector('[data-test-import-tab="from-url"]');
			assert(fromUrlTab, "from-url tab must render");
			expect(fromUrlTab.getAttribute("aria-current")).toBe("page");
		});

		it("renders the guest nav with an Import Links entry", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const response = await request(harness.server).get("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file");
			const doc = new JSDOM(response.text).window.document;
			const nav = doc.querySelector("[data-test-nav-variant]");
			assert(nav, "nav must render");
			expect(nav.getAttribute("data-test-nav-variant")).toBe("guest");
			const navKeys = Array.from(doc.querySelectorAll("[data-test-nav-item]")).map(
				(el) => el.getAttribute("data-test-nav-item"),
			);
			expect(navKeys).toContain("import");
		});

		it("tells a guest no account is needed until they save", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const response = await request(harness.server).get("/import");
			const doc = new JSDOM(response.text).window.document;
			const intro = doc.querySelector("[data-test-import-intro]");
			assert(intro, "the import intro must render");
			expect(intro.textContent).toBe(
				"Paste a page link or upload a bookmarks file. Readplace finds the links and lets you review them before saving. No account needed until you save.",
			);
		});

		it("sends a guest who drops a book to sign up for the upload", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const response = await request(harness.server).get("/import?mode=upload");
			const doc = new JSDOM(response.text).window.document;
			const form = doc.querySelector('[data-test-form="upload-file"]');
			assert(form, "upload form must be rendered");
			expect(form.getAttribute("data-sign-in-href")).toBe("/signup?return=%2Fupload");
		});
	});

	describe("GET /import (authenticated)", () => {
		it("gives a signed-in reader the designed intro alone", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent.get("/import");

			const doc = new JSDOM(response.text).window.document;
			const intro = doc.querySelector("[data-test-import-intro]");
			assert(intro, "the import intro must render");
			expect(intro.textContent).toBe(
				"Paste a page link or upload a bookmarks file. Readplace finds the links and lets you review them before saving.",
			);
		});

		it("renders the upload form with both import tabs", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent.get("/import?mode=upload");

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			const form = doc.querySelector('[data-test-form="upload-file"]');
			assert(form, "upload form must be rendered");
			expect(form.getAttribute("action")).toBe("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file");
			expect(form.hasAttribute("data-sign-in-href")).toBe(false);
			const button = form.querySelector('[data-test-action="upload-file"]');
			assert(button, "Upload button must remain in the DOM as the no-JS fallback");
			expect(button.textContent).toBe("Upload");
			const tabKeys = Array.from(doc.querySelectorAll("[data-test-import-tab]")).map(
				(el) => el.getAttribute("data-test-import-tab"),
			);
			expect(tabKeys).toEqual(["from-url", "upload"]);
			const openTabKeys = Array.from(doc.querySelectorAll('[data-test-import-tab][aria-current="page"]')).map(
				(el) => el.getAttribute("data-test-import-tab"),
			);
			expect(openTabKeys).toEqual(["upload"]);
			const formIds = Array.from(doc.querySelectorAll("[data-test-form]")).map(
				(el) => el.getAttribute("data-test-form"),
			);
			expect(formIds).toEqual(["upload-file"]);
		});

		it("renders the upload form in idle state with both idle and uploading regions", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent.get("/import?mode=upload");

			const doc = new JSDOM(response.text).window.document;
			const form = doc.querySelector<HTMLFormElement>('[data-test-form="upload-file"]');
			assert(form, "upload form must be rendered");
			expect(form.getAttribute("data-upload-state")).toBe("idle");
			expect(form.getAttribute("hx-post")).toBe(form.getAttribute("action"));
			expect(form.getAttribute("enctype")).toBe("multipart/form-data");
			const idle = form.querySelector(".upload-dropzone__idle");
			const uploading = form.querySelector("[data-upload-dropzone-uploading]");
			assert(idle, "idle region must always be rendered");
			assert(uploading, "uploading region must always be rendered");
			const fill = uploading.querySelector("[data-upload-dropzone-progress-fill]");
			const label = uploading.querySelector("[data-upload-dropzone-progress-label]");
			assert(fill, "progress fill must be rendered inside the uploading region");
			assert(label, "progress label must be rendered inside the uploading region");
		});

		it("renders the caps from the domain constants", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent.get("/import?mode=upload");

			const doc = new JSDOM(response.text).window.document;
			const meta = doc.querySelector("[data-upload-dropzone-meta]");
			assert(meta, "the dropzone must name the formats and caps");
			expect(meta.textContent).toBe(
				"HTML, JSON, or plain text · Max 4.5 MB · Up to 2,000 links · or a DRM-free EPUB up to 200 MB · or an MP3, M4A or M4B file up to 256 MB",
			);
			const size = meta.querySelector(".upload-dropzone__size");
			assert(size, "the size cap must sit in its own unbreakable span");
			expect(size.textContent).toBe("4.5 MB");
		});

		it("keeps Upload as the no-JS submit after the dropzone", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent.get("/import?mode=upload");

			const doc = new JSDOM(response.text).window.document;
			const dropzone = doc.querySelector(".upload-dropzone__idle > [data-upload-dropzone-zone]");
			assert(dropzone, "the dropzone must sit in the idle region");
			const submit = dropzone.parentElement?.lastElementChild;
			assert(submit, "an element must close the idle region");
			expect(submit.getAttribute("data-test-action")).toBe("upload-file");
			expect(submit.getAttribute("type")).toBe("submit");
		});

		it("includes the import client bundle on the upload page", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent.get("/import?mode=upload");

			const doc = new JSDOM(response.text).window.document;
			const script = doc.querySelector('script[src="/client-dist/import.client.js"]');
			assert(script, "import.client.js bundle must be loaded on the upload page");
		});

		it("renders the import_no_urls message when error_code=import_no_urls", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent.get("/import?mode=upload&error_code=import_no_urls");

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			const error = doc.querySelector('[data-test-alert="import"]');
			assert(error, "error banner must be rendered when an error code is present");
			expect(error.getAttribute("data-test-alert-variant")).toBe("error");
			expect(error.getAttribute("role")).toBe("alert");
			expect(error.classList.contains("alert--visible")).toBe(true);
			expect(error.querySelector("[data-test-alert-message]")?.textContent).toBe("We couldn't find any links in that file.");
		});

		it("renders the import_too_large message when error_code=import_too_large", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent.get("/import?mode=upload&error_code=import_too_large");

			const doc = new JSDOM(response.text).window.document;
			const error = doc.querySelector('[data-test-alert="import"]');
			assert(error, "error banner must be rendered");
			expect(error.getAttribute("data-test-alert-variant")).toBe("error");
			expect(error.getAttribute("role")).toBe("alert");
			expect(error.classList.contains("alert--visible")).toBe(true);
			expect(error.textContent).toContain("split the export into smaller files");
		});

		it("renders the import_session_not_found message when error_code=import_session_not_found", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent.get("/import?mode=upload&error_code=import_session_not_found");

			const doc = new JSDOM(response.text).window.document;
			const error = doc.querySelector('[data-test-alert="import"]');
			assert(error, "error banner must be rendered");
			expect(error.getAttribute("data-test-alert-variant")).toBe("error");
			expect(error.getAttribute("role")).toBe("alert");
			expect(error.classList.contains("alert--visible")).toBe(true);
			expect(error.textContent).toBe("That import session has expired. Please upload the file again.");
		});

		it("renders the default acquisition form when no error code is present", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent.get("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file");

			const doc = new JSDOM(response.text).window.document;
			const form = doc.querySelector('[data-test-form="import-from-url"]');
			assert(form, "the normal acquisition form must render");
			expect(form.classList.contains("import__from-url-form")).toBe(true);
		});
	});

	describe("POST /import (unauthenticated)", () => {
		it("creates an anonymous session (no userId) and redirects to the review page", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp(fixture);
			const { body, contentType } = multipartBody(
				"urls.txt",
				Buffer.from("https://example.com/a https://example.com/b"),
			);

			const response = await request(harness.server)
				.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file")
				.set("Content-Type", contentType)
				.send(body);

			expect(response.status).toBe(303);
			assert(response.headers.location.startsWith("/import/"), "expected redirect to /import/:id");
			const session = await fixture.importSession.importSessionStore.findImportSession({
				id: sessionIdFromLocation(response.headers.location),
				userId: undefined,
			});
			assert(session, "anonymous session must exist");
			expect(session.userId).toBeUndefined();
		});
	});

	describe("POST /import", () => {
		it("creates a session and redirects to the review page when URLs are found", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const file = Buffer.from(
				"<a href=\"https://example.com/post-1\">x</a> https://example.com/post-2",
			);
			const { body, contentType } = multipartBody("pocket.html", file);

			const response = await agent
				.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file")
				.set("Content-Type", contentType)
				.send(body);

			expect(response.status).toBe(303);
			assert(response.headers.location.startsWith("/import/"), "expected redirect to /import/:id");
		});

		it("redirects with import_no_urls when no URLs are found", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const { body, contentType } = multipartBody("empty.txt", Buffer.from("just some prose"));

			const response = await agent
				.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file")
				.set("Content-Type", contentType)
				.send(body);

			expect(response.status).toBe(303);
			expect(response.headers.location).toBe("/import?mode=upload&error_code=import_no_urls");
		});

		it("redirects with import_too_large when the upload exceeds the size cap", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			// 6 MiB body — overshoots the upload cap so express.raw aborts with
			// `entity.too.large`, which the size-limit error handler maps to the
			// import_too_large flash.
			const oversize = Buffer.alloc(6 * 1024 * 1024, 0x41);
			const { body, contentType } = multipartBody("big.bin", oversize);

			const response = await agent
				.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file")
				.set("Content-Type", contentType)
				.send(body);

			expect(response.status).toBe(303);
			expect(response.headers.location).toBe("/import?mode=upload&error_code=import_too_large");
		});

		it("redirects with import_no_urls for non-multipart bodies", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent
				.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file")
				.set("Content-Type", "text/plain")
				.send("https://example.com/x");

			expect(response.status).toBe(303);
			expect(response.headers.location).toBe("/import?mode=upload&error_code=import_no_urls");
		});

		it("redirects with import_is_book when the file is an EPUB, and names the book upload page", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const { body, contentType } = multipartBody("dune.epub", epubFile());

			const response = await agent.post("/import").set("Content-Type", contentType).send(body);

			expect(response.status).toBe(303);
			expect(response.headers.location).toBe("/import?mode=upload&error_code=import_is_book");
			const page = await agent.get(response.headers.location);
			const doc = new JSDOM(page.text).window.document;
			expect(doc.querySelector('[data-test-alert="import"] [data-test-alert-message]')?.textContent).toBe(
				"That file is an EPUB book, not a list of links. Upload it from the book upload page.",
			);
		});

		it("answers a Siren 422 error with import_no_urls when no URLs are found", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { body, contentType } = multipartBody("empty.txt", Buffer.from("just some prose"));

			const response = await request(harness.server).post("/import").set("Accept", SIREN).set("Content-Type", contentType).send(body);

			expect(response.status).toBe(422);
			expect(response.headers["content-type"]).toContain(SIREN);
			expect(response.body).toEqual({
				class: ["error"],
				properties: { code: "import_no_urls", message: "We couldn't find any links in that file." },
			});
		});

		it("answers a Siren 422 error with import_is_book for an EPUB", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { body, contentType } = multipartBody("dune.epub", epubFile());

			const response = await request(harness.server).post("/import").set("Accept", SIREN).set("Content-Type", contentType).send(body);

			expect(response.status).toBe(422);
			expect(response.body.properties.code).toBe("import_is_book");
		});

		it("answers a Siren 413 error with import_too_large when the upload exceeds the size cap", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { body, contentType } = multipartBody("big.bin", Buffer.alloc(6 * 1024 * 1024, 0x41));

			const response = await request(harness.server).post("/import").set("Accept", SIREN).set("Content-Type", contentType).send(body);

			expect(response.status).toBe(413);
			expect(response.body.properties.code).toBe("import_too_large");
			expect(response.body.properties.message).toContain("split the export into smaller files");
		});

		it("still redirects a Siren client to the review page when URLs are found", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { body, contentType } = multipartBody("pocket.html", Buffer.from("https://example.com/post-1"));

			const response = await request(harness.server).post("/import").set("Accept", SIREN).set("Content-Type", contentType).send(body);

			expect(response.status).toBe(303);
			assert(response.headers.location.startsWith("/import/"), "expected redirect to /import/:id");
		});
	});

	describe("POST /import from the dropzone's htmx request", () => {
		const HTMX = { "HX-Request": "true" } as const;

		function refusalOf(html: string): string | null | undefined {
			return new JSDOM(html).window.document.querySelector("[data-upload-dropzone-refusal]")?.textContent;
		}

		it("sends the reader to the review page with a full-page htmx redirect", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const { body, contentType } = multipartBody("pocket.html", Buffer.from("https://example.com/post-1"));

			const response = await agent.post("/import").set(HTMX).set("Content-Type", contentType).send(body);

			expect(response.status).toBe(200);
			const review = response.headers["hx-redirect"];
			assert(typeof review === "string" && review.startsWith("/import/"), "expected an HX-Redirect to /import/:id");
			expect((await agent.get(review)).status).toBe(200);
		});

		it.each([
			{ code: "import_no_urls", file: () => multipartBody("empty.txt", Buffer.from("just some prose")), message: "We couldn't find any links in that file." },
			{ code: "import_is_book", file: () => multipartBody("dune.epub", epubFile()), message: "That file is an EPUB book, not a list of links. Upload it from the book upload page." },
		])("answers $code with a 422 refusal fragment", async ({ file, message }) => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { body, contentType } = file();

			const response = await request(harness.server).post("/import").set(HTMX).set("Content-Type", contentType).send(body);

			expect(response.status).toBe(422);
			expect(response.headers["content-type"]).toContain("text/html");
			expect(refusalOf(response.text)).toBe(message);
		});

		it("answers an upload over the size cap with a 422 refusal telling the reader to split the export", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { body, contentType } = multipartBody("big.bin", Buffer.alloc(6 * 1024 * 1024, 0x41));

			const response = await request(harness.server).post("/import").set(HTMX).set("Content-Type", contentType).send(body);

			expect(response.status).toBe(422);
			expect(refusalOf(response.text)).toContain("split the export into smaller files");
		});
	});

	describe("GET /import/:id", () => {
		it("shows the warning alert when only the first 2,000 links were imported", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const links = Array.from({ length: 2_001 }, (_, index) => `https://example.com/post-${index}`);
			const { body, contentType } = multipartBody("urls.txt", Buffer.from(links.join("\n")));
			const create = await agent
				.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file")
				.set("Content-Type", contentType)
				.send(body);
			const response = await agent.get(create.headers.location);

			const doc = new JSDOM(response.text).window.document;
			const warning = doc.querySelector('[data-test-alert="import-truncated"]');
			assert(warning, "the truncated import must explain which links were retained");
			expect(warning.getAttribute("data-test-alert-variant")).toBe("warning");
			expect(warning.getAttribute("role")).toBe("status");
			expect(warning.classList.contains("alert--visible")).toBe(true);
			expect(warning.querySelector("[data-test-alert-message]")?.textContent).toBe(
				"We found 2001 links. The first 2000 were imported.",
			);
		});

		it("renders the review screen with all URLs checked by default", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const file = Buffer.from(
				"https://example.com/post-1 https://example.com/post-2 https://example.com/post-3",
			);
			const { body, contentType } = multipartBody("urls.txt", file);
			const create = await agent
				.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file")
				.set("Content-Type", contentType)
				.send(body);
			const sessionPath = create.headers.location;

			const response = await agent.get(sessionPath);

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			const checkboxes = doc.querySelectorAll<HTMLInputElement>("[data-test-import-checkbox]");
			expect(checkboxes).toHaveLength(3);
			for (const cb of checkboxes) {
				expect(cb.hasAttribute("checked")).toBe(true);
			}
			expect(summaryText(doc)).toContain("3 of 3 selected");
		});

		it("renders the master and row checkboxes as the shared choice control", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const file = Buffer.from("https://example.com/a https://example.com/b");
			const { body, contentType } = multipartBody("urls.txt", file);
			const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);

			const response = await agent.get(create.headers.location);

			const doc = new JSDOM(response.text).window.document;
			const checkboxes = doc.querySelectorAll("[data-test-import-select-all], [data-test-import-checkbox]");
			expect(Array.from(checkboxes, (checkbox) => checkbox.classList.contains("form-choice"))).toEqual([true, true, true]);
		});

		it("redirects to /queue for an invalid session id", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent.get("/import/not-a-session-id");

			expect(response.status).toBe(303);
			expect(response.headers.location).toBe("/queue");
		});

		it("redirects with import_session_not_found when the session is owned by another user", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp(fixture);
			const { auth } = harness;
			await auth.createUser({ email: "owner@example.com", password: "password123" });
			const owner = request.agent(harness.server);
			await owner.post("/login").type("form").send({ email: "owner@example.com", password: "password123" });
			const { body, contentType } = multipartBody("urls.txt", Buffer.from("https://example.com/owned"));
			const create = await owner.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);
			const sessionPath = create.headers.location;

			await auth.createUser({ email: "intruder@example.com", password: "password123" });
			const intruder = request.agent(harness.server);
			await intruder.post("/login").type("form").send({ email: "intruder@example.com", password: "password123" });

			const response = await intruder.get(sessionPath);

			expect(response.status).toBe(303);
			expect(response.headers.location).toBe("/import?mode=upload&error_code=import_session_not_found");
		});

		it("paginates results across pages", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const urls = Array.from({ length: 60 }, (_v, i) => `https://example.com/post-${i}`);
			const { body, contentType } = multipartBody("many.txt", Buffer.from(urls.join("\n")));
			const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);

			const page1 = await agent.get(create.headers.location);
			const page2 = await agent.get(`${create.headers.location}?page=2`);

			const doc1 = new JSDOM(page1.text).window.document;
			const doc2 = new JSDOM(page2.text).window.document;
			expect(doc1.querySelectorAll("[data-test-import-row]")).toHaveLength(50);
			expect(doc2.querySelectorAll("[data-test-import-row]")).toHaveLength(10);
		});

		it("draws the pager's steps with the shared chevrons, Previous leading and Next trailing", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const urls = Array.from({ length: 60 }, (_v, i) => `https://example.com/post-${i}`);
			const { body, contentType } = multipartBody("many.txt", Buffer.from(urls.join("\n")));
			const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);

			const page2 = await agent.get(`${create.headers.location}?page=2`);

			const { window } = new JSDOM(page2.text);
			const pager = window.document.querySelector("[data-test-import-pagination]");
			assert(pager, "import pager must render on a multi-page session");
			expect(pager.className).toBe("pagination pagination--visible");
			const steps = Array.from(pager.querySelectorAll(".pagination__link")).map((step) => ({
				className: step.className,
				parts: Array.from(step.childNodes)
					.filter((node) => node.textContent?.trim() !== "" || node instanceof window.SVGElement)
					.map((node) => (node instanceof window.SVGElement ? node.innerHTML : node.textContent?.trim())),
			}));
			const chevronLeft = drawingOf(iconSvg("chevron-left"));
			const chevronRight = drawingOf(iconSvg("chevron-right"));
			expect(steps).toEqual([
				{ className: "pagination__link pagination__link--enabled", parts: [chevronLeft, "Previous"] },
				{ className: "pagination__link pagination__link--disabled", parts: ["Next", chevronRight] },
			]);
		});
	});

	describe("POST /import/:id/toggle", () => {
		it("deselects a row and updates the selection summary", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const file = Buffer.from("https://example.com/a https://example.com/b");
			const { body, contentType } = multipartBody("urls.txt", file);
			const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);
			const sessionPath = create.headers.location;

			const toggleResp = await agent
				.post(`${sessionPath}/toggle`)
				.type("form")
				.send({ index: 0, checked: "false" });
			expect(toggleResp.status).toBe(303);

			const review = await agent.get(sessionPath);
			const doc = new JSDOM(review.text).window.document;
			const first = doc.querySelector<HTMLInputElement>('[data-test-import-checkbox="0"]');
			const second = doc.querySelector<HTMLInputElement>('[data-test-import-checkbox="1"]');
			assert(first, "first checkbox must exist");
			assert(second, "second checkbox must exist");
			expect(first.hasAttribute("checked")).toBe(false);
			expect(second.hasAttribute("checked")).toBe(true);
			expect(summaryText(doc)).toContain("1 of 2 selected");
		});

		it("returns 400 for malformed body", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const { body, contentType } = multipartBody("urls.txt", Buffer.from("https://example.com/a"));
			const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);

			const response = await agent
				.post(`${create.headers.location}/toggle`)
				.type("form")
				.send({ index: "not-a-number" });

			expect(response.status).toBe(400);
		});

		it("returns 400 for an invalid session id format", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent
				.post("/import/not-an-id/toggle")
				.type("form")
				.send({ index: 0, checked: "false" });

			expect(response.status).toBe(400);
		});

		it("preserves the current page in the redirect when posting to the rendered row form action", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const urls = Array.from({ length: 60 }, (_v, i) => `https://example.com/post-${i}`);
			const { body, contentType } = multipartBody("many.txt", Buffer.from(urls.join("\n")));
			const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);
			const sessionPath = create.headers.location;

			const page2 = await agent.get(`${sessionPath}?page=2`);
			const doc2 = new JSDOM(page2.text).window.document;
			const row = doc2.querySelector<HTMLElement>("[data-test-import-row]");
			assert(row, "at least one row must be rendered on page 2");
			const form = row.querySelector<HTMLFormElement>("form");
			assert(form, "row toggle form must be rendered");
			const action = form.getAttribute("action");
			assert(action, "row form must have an action attribute");
			const indexInput = form.querySelector<HTMLInputElement>('input[name="index"]');
			assert(indexInput, "row form must have an index hidden input");

			const toggleResp = await agent
				.post(action)
				.type("form")
				.send({ index: indexInput.value, checked: "false" });

			expect(toggleResp.status).toBe(303);
			expect(toggleResp.headers.location).toBe(`${sessionPath}?page=2`);
		});
	});

	describe("GET /import/:id master checkbox", () => {
		it("renders the master checkbox checked when every row is selected", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const file = Buffer.from("https://example.com/a https://example.com/b");
			const { body, contentType } = multipartBody("urls.txt", file);
			const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);

			const response = await agent.get(create.headers.location);

			const doc = new JSDOM(response.text).window.document;
			const master = doc.querySelector<HTMLInputElement>("[data-test-import-select-all]");
			assert(master, "master checkbox must exist");
			expect(master.hasAttribute("checked")).toBe(true);
			expect(master.hasAttribute("data-import-indeterminate")).toBe(false);
		});

		it("renders the master checkbox unchecked-with-indeterminate when partially selected", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const file = Buffer.from("https://example.com/a https://example.com/b");
			const { body, contentType } = multipartBody("urls.txt", file);
			const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);
			const sessionPath = create.headers.location;
			await agent
				.post(`${sessionPath}/toggle`)
				.type("form")
				.send({ index: 0, checked: "false" });

			const response = await agent.get(sessionPath);

			const doc = new JSDOM(response.text).window.document;
			const master = doc.querySelector<HTMLInputElement>("[data-test-import-select-all]");
			assert(master, "master checkbox must exist");
			expect(master.hasAttribute("checked")).toBe(false);
			expect(master.hasAttribute("data-import-indeterminate")).toBe(true);
		});

		it("renders the master checkbox unchecked with no indeterminate marker when all are deselected", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const file = Buffer.from("https://example.com/a https://example.com/b");
			const { body, contentType } = multipartBody("urls.txt", file);
			const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);
			const sessionPath = create.headers.location;
			await agent.post(`${sessionPath}/toggle-all`).type("form").send({ checked: "false" });

			const response = await agent.get(sessionPath);

			const doc = new JSDOM(response.text).window.document;
			const master = doc.querySelector<HTMLInputElement>("[data-test-import-select-all]");
			assert(master, "master checkbox must exist");
			expect(master.hasAttribute("checked")).toBe(false);
			expect(master.hasAttribute("data-import-indeterminate")).toBe(false);
		});
	});

	describe("POST /import/:id/toggle-all", () => {
		it("deselects every row and updates the summary to 0 of N", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const file = Buffer.from("https://example.com/a https://example.com/b https://example.com/c");
			const { body, contentType } = multipartBody("urls.txt", file);
			const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);
			const sessionPath = create.headers.location;

			const toggleResp = await agent
				.post(`${sessionPath}/toggle-all`)
				.type("form")
				.send({ checked: "false" });
			expect(toggleResp.status).toBe(303);

			const review = await agent.get(sessionPath);
			const doc = new JSDOM(review.text).window.document;
			const checkboxes = doc.querySelectorAll<HTMLInputElement>("[data-test-import-checkbox]");
			expect(checkboxes).toHaveLength(3);
			for (const cb of checkboxes) {
				expect(cb.hasAttribute("checked")).toBe(false);
			}
			expect(summaryText(doc)).toContain("0 of 3 selected");
		});

		it("re-selects every row from a partially-deselected state", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const file = Buffer.from("https://example.com/a https://example.com/b");
			const { body, contentType } = multipartBody("urls.txt", file);
			const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);
			const sessionPath = create.headers.location;
			await agent
				.post(`${sessionPath}/toggle`)
				.type("form")
				.send({ index: 0, checked: "false" });

			const toggleResp = await agent
				.post(`${sessionPath}/toggle-all`)
				.type("form")
				.send({ checked: "true" });
			expect(toggleResp.status).toBe(303);

			const review = await agent.get(sessionPath);
			const doc = new JSDOM(review.text).window.document;
			const checkboxes = doc.querySelectorAll<HTMLInputElement>("[data-test-import-checkbox]");
			for (const cb of checkboxes) {
				expect(cb.hasAttribute("checked")).toBe(true);
			}
			expect(summaryText(doc)).toContain("2 of 2 selected");
		});

		it("deselects rows on pages the user is not currently viewing", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const urls = Array.from({ length: 60 }, (_v, i) => `https://example.com/post-${i}`);
			const { body, contentType } = multipartBody("many.txt", Buffer.from(urls.join("\n")));
			const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);
			const sessionPath = create.headers.location;

			await agent.post(`${sessionPath}/toggle-all`).type("form").send({ checked: "false" });

			const page2 = await agent.get(`${sessionPath}?page=2`);
			const doc2 = new JSDOM(page2.text).window.document;
			const page2Checkboxes = doc2.querySelectorAll<HTMLInputElement>("[data-test-import-checkbox]");
			expect(page2Checkboxes).toHaveLength(10);
			for (const cb of page2Checkboxes) {
				expect(cb.hasAttribute("checked")).toBe(false);
			}
		});

		it("preserves the current page in the redirect when posting to the rendered toolbar form action", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const urls = Array.from({ length: 60 }, (_v, i) => `https://example.com/post-${i}`);
			const { body, contentType } = multipartBody("many.txt", Buffer.from(urls.join("\n")));
			const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);
			const sessionPath = create.headers.location;

			const page2 = await agent.get(`${sessionPath}?page=2`);
			const doc2 = new JSDOM(page2.text).window.document;
			const form = doc2.querySelector<HTMLFormElement>('[data-test-form="import-toggle-all"]');
			assert(form, "toggle-all form must be rendered on page 2");
			const action = form.getAttribute("action");
			assert(action, "toggle-all form must have an action attribute");

			const toggleResp = await agent.post(action).type("form").send({ checked: "false" });

			expect(toggleResp.status).toBe(303);
			expect(toggleResp.headers.location).toBe(`${sessionPath}?page=2`);
		});

		it("returns 400 for malformed body", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const { body, contentType } = multipartBody("urls.txt", Buffer.from("https://example.com/a"));
			const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);

			const response = await agent
				.post(`${create.headers.location}/toggle-all`)
				.type("form")
				.send({ checked: "maybe" });

			expect(response.status).toBe(400);
		});

		it("returns 400 for an invalid session id format", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent
				.post("/import/not-an-id/toggle-all")
				.type("form")
				.send({ checked: "false" });

			expect(response.status).toBe(400);
		});
	});

	describe("POST /import/:id/commit", () => {
		describe("an archive.today short id, which names no article until the archive is asked", () => {
			const SHORT_ID = "https://archive.ph/Ab1cD";
			const ORIGINAL = "https://publisher.example/article";

			async function commitFile(harness: ReturnType<typeof useApp>, urls: string) {
				const agent = await loginAgent(harness.server, harness.auth);
				const { body, contentType } = multipartBody("urls.txt", Buffer.from(urls));
				const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);
				const commit = await agent.post(`${create.headers.location}/commit`);
				const userId = (await harness.auth.findUserByEmail("test@example.com"))?.userId;
				assert(userId, "user must exist");
				return { commit, userId };
			}

			it("saves every link to the reader’s queue before resolving the archive", async () => {
				const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
				const harness = useApp(fixture);

				const { commit, userId } = await commitFile(harness, `${SHORT_ID} https://example.com/imported-a`);

				expect(commit.status).toBe(303);
				expect(fixture.submitLink.submitLinks).toEqual([
					{ bookmarkCommitted: true, url: SHORT_ID, userId, provenance: { kind: "import" }, requestedAt: expect.any(String), saveTrigger: "automatic", readlist: "default", saveAttemptId: expect.any(String) },
				]);
				expect(commit.headers.location).toBe("/queue?import_imported=2&import_total=2&import_skipped=0");
				const stored = await harness.articleStore.findArticlesByUser({ userId });
				expect(stored.articles.map((article) => article.url).sort()).toEqual([SHORT_ID, "https://example.com/imported-a"]);
				expect(await harness.articleStore.findArticleByUrl(SHORT_ID)).toBeNull();
				expect(await harness.articleStore.findArticleByUrl("https://example.com/imported-a")).not.toBeNull();
			});

			it("marks a link saved inline as one the reader chose", async () => {
				const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
				const harness = useApp(fixture);

				const { userId } = await commitFile(harness, "https://example.com/imported-a");

				expect(fixture.articleStore.readHandPickedAt({ userId, url: "https://example.com/imported-a" })).toEqual(expect.any(Date));
			});

			it("saves it inline when an earlier save already resolved it to its article", async () => {
				const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
				await fixture.articleStore.claimAlias({ aliasUrl: SHORT_ID, targetOriginalUrl: ORIGINAL, sourceBinding: { contentSourceUrl: SHORT_ID, sourceOriginalUrl: ORIGINAL }, now: new Date() });
				const harness = useApp(fixture);

				await commitFile(harness, SHORT_ID);

				expect(fixture.submitLink.submitLinks).toEqual([]);
				expect(await harness.articleStore.findArticleByUrl(ORIGINAL)).not.toBeNull();
			});

			it("still finishes the import when the background submit cannot be published", async () => {
				const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
				const harness = useApp({
					...fixture,
					submitLink: {
						...fixture.submitLink,
						publishSubmitLink: async () => {
							throw new Error("eventbridge down");
						},
					},
				});

				const { commit, userId } = await commitFile(harness, `${SHORT_ID} https://example.com/imported-a`);

				expect(commit.status).toBe(303);
				expect(commit.headers.location).toBe("/queue?import_imported=2&import_total=2&import_skipped=0");
				const stored = await harness.articleStore.findArticlesByUser({ userId });
				expect(stored.articles.map((article) => article.url).sort()).toEqual([SHORT_ID, "https://example.com/imported-a"]);
			});
		});

		describe("daily new-save limit", () => {
			const DAY_RULE = { limit: 28, windowSeconds: 86_400 };
			const FIVE_NEW = Array.from({ length: 5 }, (_, index) => `https://example.com/daily-${index}`);

			async function commitAfterSpending(input: { spent: number; urls: string[]; rejectedUrl?: string }) {
				const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
				fixture.rateLimit = { ...fixture.rateLimit, rules: { ...fixture.rateLimit.rules, dailySaves: DAY_RULE } };
				const save = fixture.articleStore.saveArticle;
				fixture.articleStore.saveArticle = async params => {
					if (params.url === input.rejectedUrl) {
						assert(params.dailySaveCharge);
						throw new DailySaveLimitExceeded(params.dailySaveCharge.retryAfterSeconds);
					}
					return save(params);
				};
				const harness = useMeteredApp(fixture);
				const agent = await loginAgent(harness.server, harness.auth);
				const userId = (await harness.auth.findUserByEmail("test@example.com"))?.userId;
				assert(userId, "user must exist");
				await fixture.rateLimit.claimRateLimitUnits({ bucket: "daily-saves", key: userId, requested: input.spent, rule: DAY_RULE });
				const { body, contentType } = multipartBody("urls.txt", Buffer.from(input.urls.join(" ")));
				const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);
				const id = sessionIdFromLocation(create.headers.location);
				const commit = await agent.post(`${create.headers.location}/commit`);
				return { harness, fixture, agent, userId, id, commit };
			}

			it("leaves a link selected if another request wins the last slot during import", async () => {
				const { fixture, userId, id, commit } = await commitAfterSpending({
					spent: 26, urls: FIVE_NEW.slice(0, 2), rejectedUrl: FIVE_NEW[1],
				});
				expect(commit.headers.location).toBe(`/import/${id}?import_imported=1&import_daily_limit=1`);
				const session = await fixture.importSession.importSessionStore.findImportSession({ id, userId });
				assert(session);
				expect([...session.deselected]).toEqual([0]);
			});

			it("saves what the day allows, keeps the session and leaves the rest selected", async () => {
				const { harness, fixture, userId, id, commit } = await commitAfterSpending({ spent: 26, urls: FIVE_NEW });

				expect(commit.status).toBe(303);
				expect(commit.headers.location).toBe(`/import/${id}?import_imported=2&import_daily_limit=1`);
				const saved = await harness.articleStore.findArticlesByUser({ userId });
				expect(saved.articles.map((article) => article.url).sort()).toEqual(FIVE_NEW.slice(0, 2));
				const session = await fixture.importSession.importSessionStore.findImportSession({ id, userId });
				assert(session, "the session is kept for the links the day did not allow");
				expect([...session.deselected].sort()).toEqual([0, 1]);
				const committed = harness.analytics.events.filter(
					(e): e is ImportCommittedEvent => e.event === "import_committed",
				);
				assert.equal(committed[0].imported_count, 2);
			});

			it("shows the saved count and the daily limit on the review page it returns to, with the rest still selected", async () => {
				const { agent, commit } = await commitAfterSpending({ spent: 27, urls: FIVE_NEW });

				const review = await agent.get(commit.headers.location);

				expect(review.status).toBe(200);
				const document = new JSDOM(review.text).window.document;
				const banner = document.querySelector("[data-test-import-daily-limit]");
				assert(banner, "the review page must show the daily-limit banner");
				expect(banner.querySelector("[data-test-daily-save-action]")?.textContent).toBe("View plans");
				expect(banner.textContent).toContain(
					"Saved 1 link. You've reached today's limit for new saves; the rest stay selected here so you can save them tomorrow.",
				);
				expect(document.querySelectorAll("[data-test-import-checkbox]:checked")).toHaveLength(4);
			});

			it("uses the plural noun in the review banner when several links were saved", async () => {
				const { agent, commit } = await commitAfterSpending({ spent: 26, urls: FIVE_NEW });

				const review = await agent.get(commit.headers.location);

				const banner = new JSDOM(review.text).window.document.querySelector("[data-test-import-daily-limit]");
				assert(banner, "the review page must show the daily-limit banner");
				expect(banner.textContent).toContain(
					"Saved 2 links. You've reached today's limit for new saves; the rest stay selected here so you can save them tomorrow.",
				);
			});

			it("shows no daily-limit banner on a review page opened without the flag", async () => {
				const { agent, id } = await commitAfterSpending({ spent: 26, urls: FIVE_NEW });

				const review = await agent.get(`/import/${id}`);

				const document = new JSDOM(review.text).window.document;
				expect(document.querySelector("[data-test-import-row]")).not.toBeNull();
				expect(document.querySelector("[data-test-import-daily-limit]")).toBeNull();
			});

			it("keeps the import result alongside the low balance on a full commit", async () => {
				const { agent, commit } = await commitAfterSpending({ spent: 20, urls: FIVE_NEW });
				const queue = await agent.get(commit.headers.location);
				const document = new JSDOM(queue.text).window.document;
				expect(document.querySelector('[data-test-alert="daily-saves"]')?.textContent).toContain("3 free saves left today");
				expect(document.querySelector("[data-test-import-flash]")?.textContent).toContain("5");
			});

			it("commits as before when the day allows every link", async () => {
				const { fixture, userId, id, commit } = await commitAfterSpending({ spent: 0, urls: FIVE_NEW });

				expect(commit.headers.location).toBe("/queue?import_imported=5&import_total=5&import_skipped=0");
				assert.equal(await fixture.importSession.importSessionStore.findImportSession({ id, userId }), undefined);
			});
		});

		describe("engagement activity", () => {
			async function commitRecordingActivity(fixture: ReturnType<typeof createDefaultTestAppFixture>, urls: string[]) {
				const activity: Parameters<RecordEngagementActivity>[0][] = [];
				fixture.engagementStarter.recordEngagementActivity = async (input) => {
					activity.push(input);
				};
				const harness = useApp(fixture);
				const agent = await loginAgent(harness.server, harness.auth);
				const { body, contentType } = multipartBody("urls.txt", Buffer.from(urls.join(" ")));
				const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);
				const commit = await agent.post(`${create.headers.location}/commit`);
				const userId = (await harness.auth.findUserByEmail("test@example.com"))?.userId;
				assert(userId, "user must exist");
				return { commit, userId, recorded: activity.map((input) => ({ userId: input.userId, kind: input.kind })) };
			}

			it("records one personal save for the whole commit, however many links it saves", async () => {
				const urls = Array.from({ length: 30 }, (_, index) => `https://example.com/imported-${index}`);

				const { commit, userId, recorded } = await commitRecordingActivity(createDefaultTestAppFixture(TEST_APP_ORIGIN), urls);

				expect(commit.headers.location).toContain("import_imported=30&");
				expect(recorded).toEqual([
					{ userId, kind: "import-request" },
					{ userId, kind: "personal-save" },
				]);
			});

			it("records no personal save when no link of the commit could be saved", async () => {
				const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
				fixture.articleStore.saveArticle = async () => {
					throw new Error("store down");
				};

				const { userId, recorded } = await commitRecordingActivity(fixture, ["https://example.com/imported-a"]);

				expect(recorded).toEqual([{ userId, kind: "import-request" }]);
			});
		});

		it("tags every committed URL as an import, so the reader can name where it came from", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { auth, articleStore } = harness;
			const agent = await loginAgent(harness.server, harness.auth);
			const { body, contentType } = multipartBody(
				"urls.txt",
				Buffer.from("https://example.com/imported-a https://example.com/imported-b"),
			);
			const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);

			await agent.post(`${create.headers.location}/commit`);

			const userId = (await auth.findUserByEmail("test@example.com"))?.userId;
			assert(userId, "user must exist");
			const result = await articleStore.findArticlesByUser({ userId });
			expect(result.articles.map((article) => article.provenance)).toEqual([
				{ kind: "import" },
				{ kind: "import" },
			]);
		});

		it("imports a twitter.com link as its x.com article, once, even when the file also lists the x.com spelling", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const { body, contentType } = multipartBody(
				"urls.txt",
				Buffer.from("https://twitter.com/jack/status/20 https://x.com/jack/status/20 https://twitter.com/jack/status/21"),
			);
			const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);

			const commit = await agent.post(`${create.headers.location}/commit`);

			expect(commit.headers.location).toContain("import_imported=2&");
			const userId = (await harness.auth.findUserByEmail("test@example.com"))?.userId;
			assert(userId, "user must exist");
			const result = await harness.articleStore.findArticlesByUser({ userId });
			expect(result.articles.map((article) => article.url).sort()).toEqual([
				"https://x.com/jack/status/20",
				"https://x.com/jack/status/21",
			]);
		});

		it("imports two spellings of one Amazon product as one bare product article", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const { body, contentType } = multipartBody(
				"urls.txt",
				Buffer.from(
					"https://www.amazon.com.au/dp/1492043451?ref_=mr_direct_us_au_au&showmri https://www.amazon.com.au/Fundamentals-Software-Architecture-Neal-Ford/dp/1492043451",
				),
			);
			const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);

			const commit = await agent.post(`${create.headers.location}/commit`);

			expect(commit.headers.location).toContain("import_imported=1&");
			const userId = (await harness.auth.findUserByEmail("test@example.com"))?.userId;
			assert(userId, "user must exist");
			const result = await harness.articleStore.findArticlesByUser({ userId });
			expect(result.articles.map((article) => article.url)).toEqual(["https://www.amazon.com.au/dp/1492043451"]);
		});

		it("imports a recorded Substack redirect into its destination membership and keeps audio separate", async () => {
			const tracker = "https://substack.com/redirect/2/synthetic-redirect";
			const headline = "https://newsletter.pragmaticengineer.com/p/example?token=synthetic-subscriber";
			const audio = `${headline}&play_audio=true`;
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			await fixture.articleStore.saveArticleGlobally({
				url: tracker,
				metadata: { title: "Tracker", siteName: "Substack", excerpt: "", wordCount: 0 },
				estimatedReadTime: MinutesSchema.parse(0),
				savedAt: new Date("2026-11-18T10:00:00.000Z"),
			});
			await fixture.articleStore.setDisplayUrl({ url: tracker, displayUrl: `${headline}&r=reader` });
			const harness = useApp(fixture);
			const agent = await loginAgent(harness.server, harness.auth);
			const { body, contentType } = multipartBody("urls.txt", Buffer.from([tracker, headline, audio].join("\n")));
			const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file")
				.set("Content-Type", contentType).send(body);
			expect((await agent.post(`${create.headers.location}/commit`)).status).toBe(303);
			const user = await harness.auth.findUserByEmail("test@example.com");
			assert(user);
			expect((await fixture.articleStore.findArticlesByUser({ userId: user.userId })).articles.map(({ url }) => url).sort())
				.toEqual([headline, audio].sort());
			expect(fixture.wrapperTarget.calls).toEqual([]);
		});

		it("asks to resurface nothing, so a thousands-of-links commit costs no per-link selection", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp(fixture);
			const agent = await loginAgent(harness.server, harness.auth);
			const { body, contentType } = multipartBody(
				"urls.txt",
				Buffer.from("https://example.com/imported-a https://example.com/imported-b"),
			);
			const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);

			const commit = await agent.post(`${create.headers.location}/commit`);

			expect(commit.status).toBe(303);
			const userId = (await harness.auth.findUserByEmail("test@example.com"))?.userId;
			assert(userId, "user must exist");
			const result = await harness.articleStore.findArticlesByUser({ userId });
			expect(result.articles).toHaveLength(2);
			expect(fixture.publishedQueueEntryCreated).toEqual([]);
			expect(fixture.publishedComputeRelatedPasses).toEqual([]);
		});

		it("stamps the URLs of one commit batch with consecutive allocator instants in file order, minted only after the batch's freshness checks resolved", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const allocatorBase = new Date("2031-04-05T06:07:08.090Z");
			let sequenceClaims = 0;
			const events: string[] = [];
			const savedAtByUrl = new Map<string, Date>();
			const harness = useApp({
				...fixture,
				freshness: {
					refreshArticleIfStale: async ({ url }) => {
						if (url.endsWith("/slow")) {
							await new Promise((resolve) => setTimeout(resolve, 20));
						}
						events.push(`refresh ${url}`);
						return { action: "new" };
					},
				},
				articleStore: {
					...fixture.articleStore,
					allocateSavedAtSequence: async ({ count }) => {
						sequenceClaims += 1;
						return Array.from({ length: count }, (_, i) => new Date(allocatorBase.getTime() + i));
					},
					saveArticle: async (params) => {
						events.push(`save ${params.url}`);
						savedAtByUrl.set(params.url, params.savedAt);
						return fixture.articleStore.saveArticle(params);
					},
				},
			});
			const agent = await loginAgent(harness.server, harness.auth);
			const { body, contentType } = multipartBody(
				"urls.txt",
				Buffer.from("https://example.com/slow https://example.com/fast-1 https://example.com/fast-2"),
			);
			const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);

			const commit = await agent.post(`${create.headers.location}/commit`);

			expect(commit.status).toBe(303);
			expect(events[2]).toBe("refresh https://example.com/slow");
			expect(events.slice(3).map((e) => e.split(" ")[0])).toEqual(["save", "save", "save"]);
			expect(sequenceClaims).toBe(1);
			expect(savedAtByUrl.get("https://example.com/slow")).toEqual(allocatorBase);
			expect(savedAtByUrl.get("https://example.com/fast-1")).toEqual(new Date(allocatorBase.getTime() + 1));
			expect(savedAtByUrl.get("https://example.com/fast-2")).toEqual(new Date(allocatorBase.getTime() + 2));
		});

		it("completes the commit without allocating a position when every URL in the batch fails its freshness check", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			let allocations = 0;
			const harness = useApp({
				...fixture,
				freshness: {
					refreshArticleIfStale: async () => {
						throw new Error("crawl exploded");
					},
				},
				articleStore: {
					...fixture.articleStore,
					allocateSavedAtSequence: async ({ count }) => {
						allocations += 1;
						return Array.from({ length: count }, () => new Date());
					},
				},
			});
			const { auth, articleStore } = harness;
			const agent = await loginAgent(harness.server, harness.auth);
			const { body, contentType } = multipartBody(
				"urls.txt",
				Buffer.from("https://example.com/broken-1 https://example.com/broken-2"),
			);
			const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);

			const commit = await agent.post(`${create.headers.location}/commit`);

			expect(commit.status).toBe(303);
			expect(allocations).toBe(0);
			const userId = (await auth.findUserByEmail("test@example.com"))?.userId;
			assert(userId, "user must exist");
			const stored = await articleStore.findArticlesByUser({ userId });
			expect(stored.articles).toEqual([]);
		});

		it("keeps the entire batch selected for retry when the position allocator fails", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp({
				...fixture,
				articleStore: {
					...fixture.articleStore,
					allocateSavedAtSequence: async () => {
						throw new Error("cursor write throttled");
					},
				},
			});
			const { auth, articleStore } = harness;
			const agent = await loginAgent(harness.server, harness.auth);
			const { body, contentType } = multipartBody(
				"urls.txt",
				Buffer.from("https://example.com/a https://example.com/b"),
			);
			const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);
			const sessionPath = create.headers.location;

			const commit = await agent.post(`${sessionPath}/commit`);

			expect(commit.status).toBe(303);
			const userId = (await auth.findUserByEmail("test@example.com"))?.userId;
			assert(userId, "user must exist");
			const stored = await articleStore.findArticlesByUser({ userId });
			expect(stored.articles).toEqual([]);
			expect(commit.headers.location).toBe(sessionPath);
			const reuse = await agent.get(sessionPath);
			expect(reuse.status).toBe(200);
			expect(new JSDOM(reuse.text).window.document.querySelectorAll("[data-test-import-checkbox]:checked")).toHaveLength(2);
		});

		it("imports the rest of a batch when one URL's store write throws", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp({
				...fixture,
				articleStore: {
					...fixture.articleStore,
					saveArticle: async (params) => {
						if (params.url.endsWith("/broken")) throw new Error("write exploded");
						return fixture.articleStore.saveArticle(params);
					},
				},
			});
			const { auth, articleStore } = harness;
			const agent = await loginAgent(harness.server, harness.auth);
			const { body, contentType } = multipartBody(
				"urls.txt",
				Buffer.from("https://example.com/broken https://example.com/healthy"),
			);
			const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);

			const commit = await agent.post(`${create.headers.location}/commit`);

			expect(commit.status).toBe(303);
			const userId = (await auth.findUserByEmail("test@example.com"))?.userId;
			assert(userId, "user must exist");
			const stored = await articleStore.findArticlesByUser({ userId });
			expect(stored.articles.map((a) => a.url)).toEqual(["https://example.com/healthy"]);
			expect(commit.headers.location).toBe(create.headers.location);
			const id = sessionIdFromLocation(create.headers.location);
			const session = await fixture.importSession.importSessionStore.findImportSession({ id, userId });
			assert(session, "the failed link must remain available for retry");
			expect([...session.deselected]).toEqual([1]);
			expect(harness.analytics.events).toContainEqual(expect.objectContaining({ event: "import_committed", imported_count: 1 }));
		});

		it("imports the rest of a batch when one URL's freshness check throws, on a span sized to the surviving URLs", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const allocatorBase = new Date("2031-04-05T06:07:08.090Z");
			const claimedCounts: number[] = [];
			const harness = useApp({
				...fixture,
				freshness: {
					refreshArticleIfStale: async ({ url }) => {
						if (url.endsWith("/broken")) throw new Error("crawl exploded");
						return { action: "new" };
					},
				},
				articleStore: {
					...fixture.articleStore,
					allocateSavedAtSequence: async ({ count }) => {
						claimedCounts.push(count);
						return Array.from({ length: count }, (_, i) => new Date(allocatorBase.getTime() + i));
					},
				},
			});
			const { auth, articleStore } = harness;
			const agent = await loginAgent(harness.server, harness.auth);
			const { body, contentType } = multipartBody(
				"urls.txt",
				Buffer.from("https://example.com/broken https://example.com/healthy"),
			);
			const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);

			const commit = await agent.post(`${create.headers.location}/commit`);

			expect(commit.status).toBe(303);
			expect(claimedCounts).toEqual([1]);
			const userId = (await auth.findUserByEmail("test@example.com"))?.userId;
			assert(userId, "user must exist");
			const stored = await articleStore.findArticlesByUser({ userId });
			expect(stored.articles.map((a) => [a.url, a.savedAt.toISOString()])).toEqual([
				["https://example.com/healthy", allocatorBase.toISOString()],
			]);
		});

		it("imports selected URLs into the user's readlist and deletes the session", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { auth, articleStore } = harness;
			const agent = await loginAgent(harness.server, harness.auth);
			const file = Buffer.from(
				"https://example.com/a https://example.com/b https://example.com/c",
			);
			const { body, contentType } = multipartBody("urls.txt", file);
			const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);
			const sessionPath = create.headers.location;
			await agent
				.post(`${sessionPath}/toggle`)
				.type("form")
				.send({ index: 1, checked: "false" });

			const commit = await agent.post(`${sessionPath}/commit`);

			expect(commit.status).toBe(303);
			expect(commit.headers.location).toBe("/queue?import_imported=2&import_total=3&import_skipped=0");

			const userId = (await auth.findUserByEmail("test@example.com"))?.userId;
			assert(userId, "user must exist");
			const result = await articleStore.findArticlesByUser({ userId });
			const urls = result.articles.map((a) => a.url).sort();
			expect(urls).toEqual(["https://example.com/a", "https://example.com/c"]);

			const reuse = await agent.get(sessionPath);
			expect(reuse.status).toBe(303);
			expect(reuse.headers.location).toBe("/import?mode=upload&error_code=import_session_not_found");
		});

		it("redirects when the session id is malformed", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent.post("/import/not-an-id/commit");

			expect(response.status).toBe(303);
			expect(response.headers.location).toBe("/import?mode=upload&error_code=import_session_not_found");
		});

		it("redirects when the session no longer exists", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const response = await agent.post("/import/00000000000000000000000000000000/commit");

			expect(response.status).toBe(303);
			expect(response.headers.location).toBe("/import?mode=upload&error_code=import_session_not_found");
		});

		it("skips non-saveable URLs, imports the rest, and reports skipped count in the redirect", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { auth, articleStore } = harness;
			const agent = await loginAgent(harness.server, harness.auth);
			const file = Buffer.from(
				"https://example.com/a http://localhost:3000/queue http://router.home.arpa/ https://example.com/b",
			);
			const { body, contentType } = multipartBody("urls.txt", file);
			const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);
			const sessionPath = create.headers.location;

			const commit = await agent.post(`${sessionPath}/commit`);

			expect(commit.status).toBe(303);
			expect(commit.headers.location).toBe(
				"/queue?import_imported=2&import_total=4&import_skipped=2",
			);
			const skippedCookie = findCookie(commit.headers, "import_skipped=");
			assert(skippedCookie, "import_skipped cookie must be set when skips exist");

			const userId = (await auth.findUserByEmail("test@example.com"))?.userId;
			assert(userId);
			const stored = await articleStore.findArticlesByUser({ userId });
			const urls = stored.articles.map((a) => a.url).sort();
			expect(urls).toEqual(["https://example.com/a", "https://example.com/b"]);
		});

		it("does not set the import_skipped cookie when every URL is saveable", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const file = Buffer.from("https://example.com/a https://example.com/b");
			const { body, contentType } = multipartBody("urls.txt", file);
			const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);
			const sessionPath = create.headers.location;

			const commit = await agent.post(`${sessionPath}/commit`);

			expect(commit.status).toBe(303);
			expect(commit.headers.location).toBe(
				"/queue?import_imported=2&import_total=2&import_skipped=0",
			);
			const skippedCookie = findCookie(commit.headers, "import_skipped=");
			expect(skippedCookie).toBeUndefined();
		});

		it("renders the skipped URLs on /queue after commit and clears the cookie on first view", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const file = Buffer.from(
				"https://example.com/a http://localhost/secret http://router.home.arpa/ https://uploads.readplace.invalid/0123456789abcdef0123456789abcdef",
			);
			const { body, contentType } = multipartBody("urls.txt", file);
			const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);
			const sessionPath = create.headers.location;

			await agent.post(`${sessionPath}/commit`);

			const readlistResponse = await agent.get(
				"/queue?import_imported=1&import_total=4&import_skipped=3",
			);
			const doc = new JSDOM(readlistResponse.text).window.document;
			const skipped = doc.querySelectorAll("[data-test-import-skipped-row]");
			expect(skipped.length).toBe(3);
			const urls = Array.from(skipped).map(
				(row) => row.querySelector("[data-test-import-skipped-url]")?.textContent,
			);
			expect(urls).toContain("http://localhost/secret");
			expect(urls).toContain("http://router.home.arpa/");
			expect(urls).toContain("https://uploads.readplace.invalid/0123456789abcdef0123456789abcdef");
			expect(Array.from(skipped, (row) => row.querySelector("[data-test-import-skipped-reason]")?.textContent)).toEqual([
				"Private or local network link",
				"Private or local network link",
				"Private upload link",
			]);

			const clearCookie = findCookie(readlistResponse.headers, "import_skipped=");
			assert(clearCookie, "readlist must clear the import_skipped cookie");
			expect(clearCookie).toMatch(/Expires=Thu, 01 Jan 1970/);

			const again = await agent.get("/queue");
			const docAgain = new JSDOM(again.text).window.document;
			expect(docAgain.querySelectorAll("[data-test-import-skipped-row]").length).toBe(0);
		});
	});

	describe("POST /import/:id/commit on the free plan", () => {
		it("commits for a free-plan account, since importing is core", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const userId = (await harness.auth.findUserByEmail("test@example.com"))?.userId;
			assert(userId, "seeded login user must exist");
			await harness.subscriptionProviders.upsertTrialing({
				userId,
				trialEndsAt: new Date(Date.now() - ONE_DAY_MS).toISOString(),
			});

			const acquire = await agent.get("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file");
			expect(acquire.status).toBe(200);

			const create = await agent
				.post("/import/from-url")
				.type("form")
				.send({ url: "https://news.example/issues/7" });
			expect(create.status).toBe(303);
			const reviewPath = create.headers.location;

			const review = await agent.get(reviewPath);
			expect(review.status).toBe(200);

			const commit = await agent.post(`${reviewPath}/commit`).set("Accept", "text/html");
			expect(commit.status).toBe(303);
			expect(commit.headers.location).toContain("import_imported=");
			expect(harness.analytics.events.filter((e) => e.event === "save_refused")).toEqual([]);
		});

		it("records no refusal when the anonymous commit is sent to sign up", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const commit = await request(harness.server).post("/import/not-a-session/commit");

			expect(commit.status).toBe(303);
			expect(commit.headers.location).toBe("/signup");
			expect(harness.analytics.events.filter((e) => e.event === "save_refused")).toEqual([]);
		});
	});

	describe("Anonymous self-serve flow", () => {
		async function anonUpload(server: Parameters<typeof request>[0], content: string) {
			const { body, contentType } = multipartBody("urls.txt", Buffer.from(content));
			const create = await request(server)
				.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file")
				.set("Content-Type", contentType)
				.send(body);
			return create.headers.location;
		}

		it("renders the review screen with all URLs checked for an anonymous visitor", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const sessionPath = await anonUpload(
				harness.server,
				"https://example.com/a https://example.com/b https://example.com/c",
			);

			const response = await request(harness.server).get(sessionPath);

			expect(response.status).toBe(200);
			const doc = new JSDOM(response.text).window.document;
			const checkboxes = doc.querySelectorAll<HTMLInputElement>("[data-test-import-checkbox]");
			expect(checkboxes).toHaveLength(3);
			for (const cb of checkboxes) {
				expect(cb.hasAttribute("checked")).toBe(true);
			}
		});

		it("persists an anonymous toggle across requests (server-side selection state)", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const sessionPath = await anonUpload(harness.server, "https://example.com/a https://example.com/b");

			const toggle = await request(harness.server)
				.post(`${sessionPath}/toggle`)
				.type("form")
				.send({ index: 0, checked: "false" });
			expect(toggle.status).toBe(303);

			const review = await request(harness.server).get(sessionPath);
			const doc = new JSDOM(review.text).window.document;
			const first = doc.querySelector<HTMLInputElement>('[data-test-import-checkbox="0"]');
			assert(first, "first checkbox must exist");
			expect(first.hasAttribute("checked")).toBe(false);
			expect(summaryText(doc)).toContain("1 of 2 selected");
		});

		it("redirects an anonymous commit to /signup carrying the session id in ?return=, without saving or deleting", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			const harness = useApp(fixture);
			const sessionPath = await anonUpload(harness.server, "https://example.com/a https://example.com/b");
			const id = sessionIdFromLocation(sessionPath);

			const commit = await request(harness.server).post(`${sessionPath}/commit`);

			expect(commit.status).toBe(303);
			expect(commit.headers.location).toBe(`/signup?return=${encodeURIComponent(`/import/${id}`)}`);
			const stillThere = await fixture.importSession.importSessionStore.findImportSession({
				id,
				userId: undefined,
			});
			expect(stillThere).toBeDefined();
		});

		it("redirects an anonymous commit with an unparseable id to a bare /signup", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));

			const commit = await request(harness.server).post("/import/not-an-id/commit");

			expect(commit.status).toBe(303);
			expect(commit.headers.location).toBe("/signup");
		});

		it("lets a just-signed-up user reach the anonymous review with selections intact and commit it", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const { auth, articleStore } = harness;
			const sessionPath = await anonUpload(
				harness.server,
				"https://example.com/a https://example.com/b https://example.com/c",
			);
			await request(harness.server)
				.post(`${sessionPath}/toggle`)
				.type("form")
				.send({ index: 1, checked: "false" });

			// Simulate the post-signup return: the same session id, now reached by an
			// authenticated identity (capability access).
			const agent = await loginAgent(harness.server, auth);

			const review = await agent.get(sessionPath);
			expect(review.status).toBe(200);
			const doc = new JSDOM(review.text).window.document;
			const second = doc.querySelector<HTMLInputElement>('[data-test-import-checkbox="1"]');
			assert(second, "deselected checkbox must persist into the authenticated review");
			expect(second.hasAttribute("checked")).toBe(false);
			expect(summaryText(doc)).toContain("2 of 3 selected");

			const commit = await agent.post(`${sessionPath}/commit`);
			expect(commit.status).toBe(303);
			expect(commit.headers.location).toBe("/queue?import_imported=2&import_total=3&import_skipped=0");

			const userId = (await auth.findUserByEmail("test@example.com"))?.userId;
			assert(userId, "user must exist");
			const stored = await articleStore.findArticlesByUser({ userId });
			expect(stored.articles.map((a) => a.url).sort()).toEqual([
				"https://example.com/a",
				"https://example.com/c",
			]);

			const reuse = await agent.get(sessionPath);
			expect(reuse.status).toBe(303);
			expect(reuse.headers.location).toBe("/import?mode=upload&error_code=import_session_not_found");
		});

		it("refuses an anonymous caller access to a session owned by an authenticated user", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const owner = await loginAgent(harness.server, harness.auth);
			const { body, contentType } = multipartBody("urls.txt", Buffer.from("https://example.com/owned"));
			const create = await owner.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);

			const response = await request(harness.server).get(create.headers.location);

			expect(response.status).toBe(303);
			expect(response.headers.location).toBe("/import?mode=upload&error_code=import_session_not_found");
		});
	});

	describe("Analytics events", () => {
		it("emits import_uploaded event with url_count after a successful upload", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const file = Buffer.from("https://example.com/post-1 https://example.com/post-2");
			const { body, contentType } = multipartBody("urls.txt", file);

			await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);

			const uploaded = harness.analytics.events.filter(
				(e): e is ImportUploadedEvent => e.event === "import_uploaded",
			);
			assert.equal(uploaded.length, 1, "exactly one import_uploaded event");
			assert.equal(uploaded[0].url_count, 2);
			assert.equal(uploaded[0].utm_source, "import-feature");
			assert.equal(uploaded[0].utm_medium, "form");
			assert.equal(uploaded[0].utm_campaign, "file-upload");
			assert.equal(uploaded[0].is_authenticated, 1);
		});

		it("emits import_uploaded with is_authenticated=0 for an anonymous upload", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const file = Buffer.from("https://example.com/post-1 https://example.com/post-2");
			const { body, contentType } = multipartBody("urls.txt", file);

			await request(harness.server)
				.post("/import")
				.set("Content-Type", contentType)
				.set("User-Agent", BROWSER_USER_AGENT)
				.send(body);

			const uploaded = harness.analytics.events.filter(
				(e): e is ImportUploadedEvent => e.event === "import_uploaded",
			);
			assert.equal(uploaded.length, 1, "exactly one import_uploaded event");
			assert.equal(uploaded[0].is_authenticated, 0);
		});

		it("counts an anonymous upload from a browser but not the identical one from a crawler, so the logged-out top of the import funnel measures people rather than bots", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const file = Buffer.from("https://example.com/post-1 https://example.com/post-2");
			const { body, contentType } = multipartBody("urls.txt", file);

			await request(harness.server)
				.post("/import")
				.set("Content-Type", contentType)
				.set("User-Agent", GOOGLEBOT)
				.send(body);

			assert.equal(
				harness.analytics.events.filter((e) => e.event === "import_uploaded").length,
				0,
				"no import_uploaded event for a crawler upload",
			);

			await request(harness.server)
				.post("/import")
				.set("Content-Type", contentType)
				.set("User-Agent", BROWSER_USER_AGENT)
				.send(body);

			assert.equal(
				harness.analytics.events.filter((e) => e.event === "import_uploaded").length,
				1,
				"exactly one import_uploaded event, from the browser upload alone",
			);
		});

		it("emits import_committed event with correct counts after a successful commit", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const file = Buffer.from(
				"https://example.com/a https://example.com/b http://localhost/invalid",
			);
			const { body, contentType } = multipartBody("urls.txt", file);
			const create = await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);
			const sessionPath = create.headers.location;

			await agent.post(`${sessionPath}/commit`);

			const committed = harness.analytics.events.filter(
				(e): e is ImportCommittedEvent => e.event === "import_committed",
			);
			assert.equal(committed.length, 1, "exactly one import_committed event");
			assert.equal(committed[0].imported_count, 2);
			assert.equal(committed[0].skipped_count, 1);
			assert.equal(committed[0].total_in_session, 3);
			assert.equal(committed[0].utm_source, "import-feature");
			assert.equal(committed[0].utm_medium, "form");
			assert.equal(committed[0].utm_campaign, "submit");
			assert.equal(committed[0].is_authenticated, 1);
		});

		it("records the import_committed for a signed-in commit carrying a crawler User-Agent, because the session already proved a person is importing", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const { body, contentType } = multipartBody(
				"urls.txt",
				Buffer.from("https://example.com/crawler-a https://example.com/crawler-b"),
			);
			const create = await agent.post("/import").set("Content-Type", contentType).send(body);

			await agent.post(`${create.headers.location}/commit`).set("User-Agent", GOOGLEBOT);

			assert.ok(
				await harness.articleStore.findArticleByUrl("https://example.com/crawler-a"),
				"the commit still saves the articles, and now records the import beside them",
			);
			assert.equal(
				harness.analytics.events.filter((e) => e.event === "import_committed").length,
				1,
				"an authenticated commit is an import_committed whatever its User-Agent claims",
			);
		});

		it("records exactly one import_committed for the identical commit from a browser, so the bot gate cannot silence a real import", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);
			const { body, contentType } = multipartBody(
				"urls.txt",
				Buffer.from("https://example.com/browser-a https://example.com/browser-b"),
			);
			const create = await agent.post("/import").set("Content-Type", contentType).send(body);

			await agent.post(`${create.headers.location}/commit`).set("User-Agent", BROWSER_USER_AGENT);

			assert.equal(
				harness.analytics.events.filter((e) => e.event === "import_committed").length,
				1,
				"a browser's commit records exactly one import_committed",
			);
		});

		it("does not emit analytics events on error paths (tooLarge, noUrls, sessionNotFound)", async () => {
			const harness = useApp(createDefaultTestAppFixture(TEST_APP_ORIGIN));
			const agent = await loginAgent(harness.server, harness.auth);

			const oversize = Buffer.alloc(6 * 1024 * 1024, 0x41);
			const { body: largeBody, contentType: largeType } = multipartBody("big.bin", oversize);
			await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", largeType).send(largeBody);

			const { body: emptyBody, contentType: emptyType } = multipartBody("empty.txt", Buffer.from("just prose"));
			await agent.post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", emptyType).send(emptyBody);

			await agent.post("/import/00000000000000000000000000000000/commit");

			assert.equal(
				harness.analytics.events.filter((e) => e.event === "import_uploaded" || e.event === "import_committed").length,
				0,
				"no import analytics events on error paths",
			);
		});
	});

	describe("rate limiting", () => {
		it("returns 429 past the per-IP import upload limit", async () => {
			const fixture = createDefaultTestAppFixture(TEST_APP_ORIGIN);
			fixture.rateLimit = { ...fixture.rateLimit,
				consumeRateLimit: initInMemoryRateLimit({ now: () => new Date() }).consumeRateLimit,
				rules: { ...fixture.rateLimit.rules, import: { limit: 1, windowSeconds: 3600 } },
			};
			const harness = useApp(fixture);
			const { body, contentType } = multipartBody("urls.txt", Buffer.from("https://example.com/a"));

			const first = await request(harness.server).post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);
			const throttled = await request(harness.server).post("/import?utm_source=import-acquire&utm_medium=internal&utm_content=upload-file").set("Content-Type", contentType).send(body);

			expect(first.status).toBe(303);
			expect(throttled.status).toBe(429);
			expect(String(throttled.headers["retry-after"])).toMatch(/^\d+$/);
		});
	});
});
