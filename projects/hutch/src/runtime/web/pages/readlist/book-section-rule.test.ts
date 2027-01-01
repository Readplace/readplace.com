import express from "express";
import request from "supertest";
import { useLoopbackServer } from "@packages/web-test-harness";
import { BOOK_MINIMUM_WORDS } from "../../../providers/reader-book/reader-book";
import type { BookTextIndex } from "../../../providers/reader-book/s3-reader-book";
import { OFFLINE_REQUEST_HEADER } from "../../shared/offline-reader/offline-cache";
import { appSectionAddress, asksForWholeBook, mayReadInSections, opensOnSmallSection, readsInSections } from "./book-section-rule";

const serve = useLoopbackServer();

const APP_ORIGIN = "https://reader.example";
const hugeBook = { wordCount: 750_000 };
const longestArticle = { wordCount: BOOK_MINIMUM_WORDS - 1 };
const shortestBook = { wordCount: BOOK_MINIMUM_WORDS };

function indexOf(opening: number): BookTextIndex {
	return { ranges: [{ start: 0, end: opening }, { start: opening, end: 100 }], textHash: "hash", canonical: undefined };
}

function readerOf({ wordCount, section = 1 }: { wordCount: number; section?: number }) {
	const app = express();
	const queue = express.Router();
	queue.all("/:id/view", (req, res) => {
		const reads = (text: BookTextIndex | undefined) => readsInSections({ req, wordCount, text });
		res.json({
			reads: [reads(indexOf(10)), reads(indexOf(90)), reads(undefined)],
			may: mayReadInSections({ req, wordCount }),
			whole: asksForWholeBook(req),
			address: appSectionAddress({ req, wordCount, appOrigin: APP_ORIGIN })?.(section),
		});
	});
	app.use("/queue", queue);
	return request(serve(app));
}

const IN_SMALL_OPENING_ONLY = [true, false, false];
const ALWAYS = [true, true, true];
const NEVER = [false, false, false];

describe("the book section rule", () => {
	describe("in the iPhone app", () => {
		it("sends a live open of the whole book to its first section", async () => {
			const response = await readerOf(hugeBook).get("/queue/abc/view?platform=ios");

			expect(response.body).toEqual({ reads: IN_SMALL_OPENING_ONLY, may: true, whole: true, address: "/queue/abc/view?platform=ios&section=1" });
		});

		it("reads a section address in sections only when the book opens on a small one, and never sends it elsewhere", async () => {
			const response = await readerOf(hugeBook).get("/queue/abc/view?platform=ios&section=2");

			expect(response.body).toEqual({ reads: IN_SMALL_OPENING_ONLY, may: true, whole: false, address: undefined });
		});

		it.each(["0", "abc", "2&section=3"])("reads section=%s as no section, as for the whole book", async (section) => {
			const response = await readerOf(hugeBook).get(`/queue/abc/view?platform=ios&section=${section}&queue=books`);

			expect(response.body).toMatchObject({ whole: true, address: "/queue/abc/view?platform=ios&section=1&queue=books" });
		});

		it.each(["Sec-Purpose", "Purpose"])("keeps a download (%s: prefetch) of the whole book in place", async (header) => {
			const response = await readerOf(hugeBook).get("/queue/abc/view?platform=ios").set(header, "prefetch");

			expect(response.body).toEqual({ reads: IN_SMALL_OPENING_ONLY, may: true, whole: true, address: undefined });
		});

		it("keeps a form post from the whole book in place", async () => {
			const response = await readerOf(hugeBook).post("/queue/abc/view?platform=ios");

			expect(response.body).toEqual({ reads: IN_SMALL_OPENING_ONLY, may: true, whole: true, address: undefined });
		});

		it("keeps an article under 100,000 words whole and in place", async () => {
			const response = await readerOf(longestArticle).get("/queue/abc/view?platform=ios");

			expect(response.body).toEqual({ reads: NEVER, may: false, whole: true, address: undefined });
		});

		it("sends a live open of a book of exactly 100,000 words to its first section", async () => {
			const response = await readerOf(shortestBook).get("/queue/abc/view?platform=ios");

			expect(response.body.address).toBe("/queue/abc/view?platform=ios&section=1");
		});

		it("sends a sheet that names no platform to the first section", async () => {
			const response = await readerOf(hugeBook).get("/queue/abc/view?shell=app");

			expect(response.body.address).toBe("/queue/abc/view?shell=app&section=1");
		});

		it("names the section it is given", async () => {
			const response = await readerOf({ ...hugeBook, section: 2 }).get("/queue/abc/view?queue=books&platform=ios&shell=app");

			expect(response.body.address).toBe("/queue/abc/view?queue=books&platform=ios&shell=app&section=2");
		});

		it("keeps every parameter of the opened address, in order, and adds only section=1", async () => {
			const response = await readerOf(hugeBook).get("/queue/abc/view?queue=books&platform=ios&shell=app");

			expect(response.body.address).toBe("/queue/abc/view?queue=books&platform=ios&shell=app&section=1");
		});
	});

	it.each([
		{ query: "?platform=android", whole: true },
		{ query: "?platform=android&section=2", whole: false },
	])("keeps the Android app's $query as it was, never in prepared sections", async ({ query, whole }) => {
		const response = await readerOf(hugeBook).get(`/queue/abc/view${query}`);

		expect(response.body).toEqual({ reads: NEVER, may: false, whole, address: undefined });
	});

	describe("on the web", () => {
		it.each(["", "?section=2"])("reads /queue/abc/view%s in sections and never sends it elsewhere", async (query) => {
			const response = await readerOf(hugeBook).get(`/queue/abc/view${query}`);

			expect(response.body).toEqual({ reads: ALWAYS, may: true, whole: false, address: undefined });
		});

		it("keeps the offline copy, fetched with X-Readplace-Offline: 1, whole", async () => {
			const response = await readerOf(hugeBook)
				.get("/queue/abc/view")
				.set("Purpose", "prefetch")
				.set(OFFLINE_REQUEST_HEADER, "1");

			expect(response.body).toEqual({ reads: NEVER, may: false, whole: false, address: undefined });
		});

		it("keeps an article under 100,000 words whole", async () => {
			const response = await readerOf(longestArticle).get("/queue/abc/view?section=2");

			expect(response.body).toEqual({ reads: NEVER, may: false, whole: false, address: undefined });
		});
	});

	it.each([
		{ opening: 50, small: true },
		{ opening: 51, small: false },
		{ opening: 100, small: false },
	])("calls a first section of $opening characters in 100 small: $small", ({ opening, small }) => {
		expect(opensOnSmallSection(indexOf(opening))).toBe(small);
	});

	it("calls the first section of a book without a text index too large", () => {
		expect(opensOnSmallSection(undefined)).toBe(false);
	});
});
