import assert from "node:assert/strict";
import { strFromU8, unzipSync } from "fflate";
import { DOMParser, parseHTML } from "linkedom";
import { ArticleResourceUniqueId } from "@packages/article-resource-unique-id";
import { articleDestinationUrl, ReaderArticleHashId } from "@packages/domain/article";
import { initInMemoryArticleStore } from "@packages/test-fixtures/providers/article-store";
import type { ReadArticleImage } from "@packages/provider-contracts/article-store";
import { initReadArticleImageByIdentity } from "../../../providers/read-article-image-by-identity";
import { type BookChapter, deflatedBookTextBytes, initBuildBookEpub } from "./book-epub";
import { articleBody } from "@packages/test-fixtures";

const MODIFIED_AT = new Date("2026-10-12T08:30:00.000Z");
const FIRST_URL = "https://example.com/first";
const SECOND_URL = "https://example.org/second";

function imageSrc(input: { articleUrl: string; filename: string }): string {
	return ArticleResourceUniqueId.parse(input.articleUrl).toImageCdnUrl({
		baseUrl: "https://cdn.readplace.test",
		filename: input.filename,
	});
}

function chapter(input: Partial<BookChapter> & { articleUrl: string }): BookChapter {
	return {
		title: "Untitled",
		siteName: "Example",
		sourceUrl: articleDestinationUrl({ url: input.articleUrl, displayUrl: undefined }),
		excerpt: "",
		summary: undefined,
		contentHtml: articleBody("<p>Body.</p>"),
		...input,
	};
}

function bookBuilder(deps: { readArticleImage: ReadArticleImage; maxImageBytes: number }) {
	const build = initBuildBookEpub({ readArticleImage: deps.readArticleImage, logError: () => {} });
	return async (params: Omit<Parameters<typeof build>[0], "maxImageBytes">) =>
		(await build({ ...params, maxImageBytes: deps.maxImageBytes })).bytes;
}

function imgSrcsOf(xhtml: string): string[] {
	const document = new DOMParser().parseFromString(xhtml, "text/xml");
	return Array.from(document.querySelectorAll("img"), (img) => String(img.getAttribute("src")));
}

describe("initBuildBookEpub", () => {
	it("sets each article in its own chapter, in the given order, each opening with that article's front matter, and closes the book with the colophon once", async () => {
		const store = initInMemoryArticleStore();
		const build = bookBuilder({ readArticleImage: store.readArticleImage, maxImageBytes: 1_000 });

		const files = unzipSync(
			await build({
				title: "Waiting in your readlist — Oct 12, 2026",
				identifier: "urn:readplace:queue-digest:send-1",
				modifiedAt: MODIFIED_AT,
				chapters: [
					chapter({ articleUrl: SECOND_URL, title: "Second saved", siteName: "example.org", contentHtml: articleBody("<p>Second body.</p>") }),
					chapter({ articleUrl: FIRST_URL, title: "First saved", siteName: "example.com", contentHtml: articleBody("<p>First body.</p>") }),
				],
			}),
		);

		const outline = ["OEBPS/chapter-01.xhtml", "OEBPS/chapter-02.xhtml"].map((path) => {
			const file = files[path];
			assert(file, `${path} must be in the book`);
			const body = new DOMParser().parseFromString(strFromU8(file), "text/xml").querySelector("body");
			assert(body, `${path} must carry a body`);
			return Array.from(body.children, (element) => element.textContent);
		});
		const linksByChapter = ["OEBPS/chapter-01.xhtml", "OEBPS/chapter-02.xhtml"].map((path) => {
			const file = files[path];
			assert(file, `${path} must be in the book`);
			const { document } = parseHTML(strFromU8(file));
			return Array.from(document.querySelectorAll("a"), (link) => [link.getAttribute("href"), link.textContent]);
		});
		expect(linksByChapter).toEqual([
			[[SECOND_URL, SECOND_URL]],
			[
				[FIRST_URL, FIRST_URL],
				["https://readplace.com/article-to-epub?utm_source=epub-colophon&utm_medium=epub&utm_content=made-with", "readplace.com"],
			],
		]);
		expect(outline).toEqual([
			["Second saved", "example.org", SECOND_URL, "", "Second body."],
			["First saved", "example.com", FIRST_URL, "", "First body.", "", "Read the Web, not the Slop.", "Made with Readplace · readplace.com"],
		]);
		const opf = strFromU8(files["OEBPS/content.opf"]);
		expect(opf).toContain("<dc:title>Waiting in your readlist — Oct 12, 2026</dc:title>");
		expect(opf).toContain('<dc:identifier id="pub-id">urn:readplace:queue-digest:send-1</dc:identifier>');
		expect(opf).toContain('<meta property="dcterms:modified">2026-10-12T08:30:00Z</meta>');
	});

	it("embeds a private book's image and a public article's image through the digest's by-identity reader", async () => {
		const privateUrl = "https://uploads.readplace.invalid/0123456789abcdef0123456789abcdef";
		const privateFile = `${"ab".repeat(32)}.png`;
		const publicFile = "abcdef0123456789.jpg";
		const shared: ReadArticleImage = async ({ filename }) => (filename === publicFile ? new Uint8Array([1]) : undefined);
		const privateImages: ReadArticleImage = async ({ filename }) => (filename === privateFile ? new Uint8Array([2]) : undefined);
		const build = bookBuilder({
			readArticleImage: initReadArticleImageByIdentity({ shared, private: privateImages }),
			maxImageBytes: 1_000,
		});

		const files = unzipSync(
			await build({
				title: "Book",
				identifier: "book",
				modifiedAt: MODIFIED_AT,
				chapters: [
					chapter({ articleUrl: FIRST_URL, contentHtml: articleBody(`<p><img src="${imageSrc({ articleUrl: FIRST_URL, filename: publicFile })}" /></p>`) }),
					chapter({ articleUrl: privateUrl, contentHtml: articleBody(`<p><img src="/queue/${ReaderArticleHashId.from(privateUrl).value}/media/${privateFile}" /></p>`) }),
				],
			}),
		);

		expect(files[`OEBPS/images/01/${publicFile}`]).toEqual(new Uint8Array([1]));
		expect(files[`OEBPS/images/02/${privateFile}`]).toEqual(new Uint8Array([2]));
		expect(imgSrcsOf(strFromU8(files["OEBPS/chapter-02.xhtml"]))).toEqual([`images/02/${privateFile}`]);
	});

	it("keeps two articles' same-named images apart, each chapter pointing at its own", async () => {
		const store = initInMemoryArticleStore();
		const filename = "abcdef0123456789.png";
		await store.writeImage({ url: FIRST_URL, filename, body: Buffer.from([1]), contentType: "image/png" });
		await store.writeImage({ url: SECOND_URL, filename, body: Buffer.from([2]), contentType: "image/png" });
		const build = bookBuilder({ readArticleImage: store.readArticleImage, maxImageBytes: 1_000 });

		const files = unzipSync(
			await build({
				title: "Book",
				identifier: "book",
				modifiedAt: MODIFIED_AT,
				chapters: [FIRST_URL, SECOND_URL].map((articleUrl) =>
					chapter({ articleUrl, contentHtml: articleBody(`<p><img src="${imageSrc({ articleUrl, filename })}" /></p>`) }),
				),
			}),
		);

		expect(files[`OEBPS/images/01/${filename}`]).toEqual(new Uint8Array([1]));
		expect(files[`OEBPS/images/02/${filename}`]).toEqual(new Uint8Array([2]));
		expect(imgSrcsOf(strFromU8(files["OEBPS/chapter-01.xhtml"]))).toEqual([`images/01/${filename}`]);
		expect(imgSrcsOf(strFromU8(files["OEBPS/chapter-02.xhtml"]))).toEqual([`images/02/${filename}`]);
	});

	it("fills one image budget across the whole book in article order, dropping an image that overflows while a later smaller one still fits", async () => {
		const store = initInMemoryArticleStore();
		const images = [
			{ articleUrl: FIRST_URL, filename: "1111111111111111.jpg", bytes: 6 },
			{ articleUrl: SECOND_URL, filename: "2222222222222222.jpg", bytes: 6 },
			{ articleUrl: SECOND_URL, filename: "3333333333333333.jpg", bytes: 3 },
		];
		for (const image of images) {
			await store.writeImage({
				url: image.articleUrl,
				filename: image.filename,
				body: Buffer.alloc(image.bytes),
				contentType: "image/jpeg",
			});
		}
		const build = bookBuilder({ readArticleImage: store.readArticleImage, maxImageBytes: 10 });

		const files = unzipSync(
			await build({
				title: "Book",
				identifier: "book",
				modifiedAt: MODIFIED_AT,
				chapters: [FIRST_URL, SECOND_URL].map((articleUrl) =>
					chapter({
						articleUrl,
						contentHtml: articleBody(images
							.filter((image) => image.articleUrl === articleUrl)
							.map((image) => `<p>Text for ${image.filename}</p><img src="${imageSrc(image)}" />`)
							.join("")),
					}),
				),
			}),
		);

		expect(Object.keys(files).filter((path) => path.startsWith("OEBPS/images/"))).toEqual([
			"OEBPS/images/01/1111111111111111.jpg",
			"OEBPS/images/02/3333333333333333.jpg",
		]);
		const second = strFromU8(files["OEBPS/chapter-02.xhtml"]);
		expect(imgSrcsOf(second)).toEqual(["images/02/3333333333333333.jpg"]);
		expect(second).toContain("<p>Text for 2222222222222222.jpg</p>");
	});

	it("builds the book without a stored image whose format an EPUB cannot carry", async () => {
		const store = initInMemoryArticleStore();
		const build = bookBuilder({ readArticleImage: store.readArticleImage, maxImageBytes: 1_000 });
		const unsupported = imageSrc({ articleUrl: FIRST_URL, filename: "6666666666666666.bin" });

		const files = unzipSync(
			await build({
				title: "Book",
				identifier: "book",
				modifiedAt: MODIFIED_AT,
				chapters: [chapter({ articleUrl: FIRST_URL, contentHtml: articleBody(`<p>Kept text.</p><img src="${unsupported}" />`) })],
			}),
		);

		const xhtml = strFromU8(files["OEBPS/chapter-01.xhtml"]);
		expect(imgSrcsOf(xhtml)).toEqual([]);
		expect(xhtml).toContain("<p>Kept text.</p>");
	});

	it("logs an image missing from the store and builds the book without it", async () => {
		const store = initInMemoryArticleStore();
		const errors: string[] = [];
		const build = initBuildBookEpub({ readArticleImage: store.readArticleImage, logError: (message) => errors.push(message) });
		const filename = "4444444444444444.jpg";

		const book = await build({
			title: "Book",
			identifier: "book",
			modifiedAt: MODIFIED_AT,
			chapters: [chapter({ articleUrl: FIRST_URL, contentHtml: articleBody(`<p>Kept text.</p><img src="${imageSrc({ articleUrl: FIRST_URL, filename })}" />`) })],
			maxImageBytes: 1_000,
		});

		const xhtml = strFromU8(unzipSync(book.bytes)["OEBPS/chapter-01.xhtml"]);
		expect(imgSrcsOf(xhtml)).toEqual([]);
		expect(xhtml).toContain("<p>Kept text.</p>");
		expect(errors).toEqual([`[BookEpub] image ${filename} missing from store; skipping`]);
		expect(book.skippedOverBudget).toEqual([]);
	});

	it("reports the bytes it embedded and each image it left out over the budget", async () => {
		const store = initInMemoryArticleStore();
		await store.writeImage({ url: FIRST_URL, filename: "1111111111111111.jpg", body: Buffer.alloc(6), contentType: "image/jpeg" });
		await store.writeImage({ url: SECOND_URL, filename: "2222222222222222.jpg", body: Buffer.alloc(7), contentType: "image/jpeg" });
		const build = initBuildBookEpub({ readArticleImage: store.readArticleImage, logError: () => {} });

		const book = await build({
			title: "Book",
			identifier: "book",
			modifiedAt: MODIFIED_AT,
			chapters: [
				chapter({ articleUrl: FIRST_URL, contentHtml: articleBody(`<img src="${imageSrc({ articleUrl: FIRST_URL, filename: "1111111111111111.jpg" })}" />`) }),
				chapter({ articleUrl: SECOND_URL, contentHtml: articleBody(`<img src="${imageSrc({ articleUrl: SECOND_URL, filename: "2222222222222222.jpg" })}" />`) }),
			],
			maxImageBytes: 10,
		});

		expect(book.embeddedBytes).toBe(6);
		expect(book.skippedOverBudget).toEqual([{ filename: "2222222222222222.jpg", bytes: 7 }]);
	});

	it("refuses to build a book when reading an image fails", async () => {
		const build = bookBuilder({
			readArticleImage: async () => {
				throw new Error("S3 unavailable");
			},
			maxImageBytes: 1_000,
		});

		await expect(
			build({
				title: "Book",
				identifier: "book",
				modifiedAt: MODIFIED_AT,
				chapters: [
					chapter({
						articleUrl: FIRST_URL,
						contentHtml: articleBody(`<img src="${imageSrc({ articleUrl: FIRST_URL, filename: "5555555555555555.jpg" })}" />`),
					}),
				],
			}),
		).rejects.toThrow("S3 unavailable");
	});

	it("builds the same bytes when the same book is built again later", async () => {
		const store = initInMemoryArticleStore();
		const build = bookBuilder({ readArticleImage: store.readArticleImage, maxImageBytes: 1_000 });
		const book = {
			title: "Book",
			identifier: "book",
			modifiedAt: MODIFIED_AT,
			chapters: [chapter({ articleUrl: FIRST_URL })],
		};

		expect(await build(book)).toEqual(await build(book));
	});
});

describe("deflatedBookTextBytes", () => {
	it("grows with the text of every chapter", () => {
		const one = deflatedBookTextBytes([chapter({ articleUrl: FIRST_URL, contentHtml: articleBody("<p>Short.</p>") })]);
		const two = deflatedBookTextBytes([
			chapter({ articleUrl: FIRST_URL, contentHtml: articleBody("<p>Short.</p>") }),
			chapter({ articleUrl: SECOND_URL, contentHtml: articleBody(`<p>${"Different words in a longer body. ".repeat(40)}</p>`) }),
		]);
		expect(one).toBeGreaterThan(0);
		expect(two).toBeGreaterThan(one);
	});
});
