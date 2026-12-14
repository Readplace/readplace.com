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
