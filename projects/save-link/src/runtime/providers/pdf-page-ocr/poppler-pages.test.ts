import { readFile } from "node:fs/promises";
import { noopLogger } from "@packages/logger";
import { initPopplerPages } from "./poppler-pages";

const buffer = Buffer.from("original pages");
const visible = "The example has a working text layer";
const page = Buffer.from(`<page><block><line><word xMin="1" xMax="80" yMin="2" yMax="10">${visible}</word></line></block></page>`);
const raster = Buffer.from("   1     0 image    1120   800 rgb   3  8 jpeg  no  2  0  150  150 100K  5%");

it("reads one positioned page and preserves significant images", async () => {
	const provider = initPopplerPages(async (command, args) => {
		expect(args).toEqual(expect.arrayContaining(["-f", "3", "-l", "3"]));
		if (command === "pdfimages") return raster;
		return page;
	});
	expect(await provider.readPositionedPage({ buffer, pageIndex: 2 })).toEqual({ html: `<p>${visible}</p>`, needsImage: true });
});

it("avoids mistaking small logos for diagrams or blank pages for prose", async () => {
	const tiny = Buffer.from(raster.toString().replace("1120", "12"));
	const provider = initPopplerPages(async command => command === "pdftotext" ? page : tiny);
	expect(await provider.readPositionedPage({ buffer, pageIndex: 0 })).toMatchObject({ needsImage: false });
	const scan = initPopplerPages(async () => Buffer.from("<page/>"));
	expect(await scan.readPositionedPage({ buffer, pageIndex: 0 })).toBeUndefined();
});

it("renders a bounded JPEG against the original file and cleans it up", async () => {
	let path = "";
	const provider = initPopplerPages(async (command, args) => {
		expect(command).toBe("pdftoppm");
		expect(args).toEqual(expect.arrayContaining(["-singlefile", "-jpeg", "-scale-to", "1800", "-f", "2"]));
		path = args[args.length - 1];
		expect(await readFile(path)).toEqual(buffer);
		return Buffer.from("jpeg");
	});
	const savePdfImage = jest.fn(async () => "https://cdn.example/page.jpg");
	const rendered = await provider.renderPageImages({ html: '<html><body><section><p class="pdf-source">2</p><p>after</p></section></body></html>', buffer, savePdfImage, logger: noopLogger });
	expect(rendered).toContain('<img src="https://cdn.example/page.jpg"');
	expect(rendered).toContain('</figure><p>after</p>');
	expect(savePdfImage).toHaveBeenCalledWith(Buffer.from("jpeg"));
	await expect(readFile(path)).rejects.toThrow();
});

it("preserves text without dangling images if rendering or storage fails", async () => {
	const provider = initPopplerPages(async () => { throw new Error("cannot render"); });
	const params = { html: '<html><body><section><p class="pdf-source">1</p><p>text</p></section></body></html>', buffer, logger: noopLogger };
	expect(await provider.renderPageImages({ ...params, savePdfImage: jest.fn() })).toContain("<section><p>text</p></section>");
	expect(await provider.renderPageImages(params)).toContain("<section><p>text</p></section>");
	expect(await provider.renderPageImages({ ...params, html: "x" })).toBe("x");
	const invalid = params.html.replace(">1<", ">-5<");
	expect(await provider.renderPageImages({ ...params, html: invalid, savePdfImage: jest.fn() })).toContain("<section><p>text</p></section>");
});

describe("missing glyphs in the PDF text layer", () => {
	const glyph = Buffer.from('<pdf2xml><page><text>Text on this page</text><text top="10" left="20" width="6" height="10">�</text></page></pdf2xml>');
	const prefix = '<word xMin="10" xMax="20" yMin="10" yMax="20">so</word>';
	const suffix = '<word xMin="26" xMax="36" yMin="10" yMax="20">om</word>';
	function damaged(words: string) {
		return Buffer.from(`<page width="420" height="600"><block><line>${words}</line><line><word xMin="1" xMax="130" yMin="30" yMax="40">Text in section ⒊2 reads 9⒍11%.</word></line></block></page>`);
	}

	const match = "5\t1\t1\t1\t1\t1\t60\t33\t48\t24\t95\tfrom";
	const provider = (words: string, tsv: string) => initPopplerPages(async (command, args) => {
		if (command === "pdftotext") return damaged(words);
		if (command === "pdftohtml") return glyph;
		if (command === "pdftoppm") return Buffer.alloc(0);
		expect(command).toBe("tesseract");
		expect(args).toContain("tessedit_create_tsv=1");
		return Buffer.from(tsv);
	});
	const input = { buffer, pageIndex: 0 };

	it.each([
		[suffix, match, "from"],
		[prefix, match.replace("60", "30").replace("from", "soft"), "soft"],
		[prefix + suffix.replace("om", "ware"), match.replace("60", "30").replace("48", "78").replace("from", "software"), "software"],
	])("repairs only the missing letters in %s", async (words, tsv, expected) => {
		const result = await provider(words, tsv).readPositionedPage(input);
		expect(result).toEqual({ html: `<p>${expected} Text in section 3.2 reads 96.11%.</p>`, needsImage: true });
	});

	it.each([
		match.replace("95", "94"),
		match.replace("from", "free"),
		match.replace("from", "12om"),
		match.replace("33", "70"),
		match.replace("48", "72"),
		match.replace("60", "40"),
		match.replace("from", "om"),
		`${match}\n${match}`,
	])("preserves original text for uncertain OCR %s", async tsv => {
		const result = await provider(suffix, tsv).readPositionedPage(input);
		expect(result).toEqual({ html: "<p>om Text in section 3.2 reads 96.11%.</p>", needsImage: true });
	});

	it("keeps the native page when the missing glyph has no adjoining letters", async () => {
		expect(await provider("", match).readPositionedPage(input)).toMatchObject({ html: "<p>Text in section 3.2 reads 96.11%.</p>" });
	});

	it("keeps the native page and requests its image when verification fails", async () => {
		const reader = initPopplerPages(async command => {
			if (command === "pdftotext") return damaged(suffix);
			if (command === "pdftohtml") return glyph;
			throw new Error("no raster");
		});
		expect(await reader.readPositionedPage(input)).toEqual({ html: "<p>om Text in section 3.2 reads 96.11%.</p>", needsImage: true });
	});
});
