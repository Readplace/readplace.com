import assert from "node:assert";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { DOMParser, parseHTML } from "linkedom";
import { MAX_PDF_PAGES, type SavePdfImage } from "@packages/crawl-article";
import type { Logger } from "@packages/logger";
import type { ReadPositionedPage } from "../../domain/pdf-page-ocr/pdf-page-ocr-handler.types";
import { recoverGlyphs } from "./recover-glyphs";
import { positionedText } from "./positioned-text";
import { nativePageLayout } from "./native-page-layout";

type RunPoppler = (command: string, args: string[]) => Promise<Buffer>;

async function withPdf<T>(buffer: Buffer, read: (path: string) => Promise<T>): Promise<T> {
	const directory = await mkdtemp(join(tmpdir(), "pdf-layout-"));
	const path = join(directory, "source.pdf");
	try {
		await writeFile(path, buffer);
		return await read(path);
	} finally {
		await rm(directory, { force: true, recursive: true });
	}
}

function hasFigures(list: string): boolean {
	return list.split("\n").some(line => {
		const fields = line.trim().split(/\s+/);
		return fields[2] === "image" && Number(fields[3]) / Number(fields[12]) >= 1 &&
			Number(fields[4]) / Number(fields[13]) >= 0.5;
	});
}

export function initPopplerPages(run: RunPoppler) {
	async function checkGlyphs({ path, range, xml, glyphs }: { path: string; range: string[]; xml: string; glyphs: string }) {
		if (!glyphs.includes(">�</text>")) return undefined;
		return recoverGlyphs({
			xml,
			glyphs,
			recognize: async dpi => {
				const prefix = `${path}-ocr`;
				await run("pdftoppm", [...range, "-singlefile", "-r", String(dpi), path, prefix]);
				const table = await run("tesseract", [`${prefix}.ppm`, "stdout", "-l", "script/Latin", "--dpi", String(dpi), "-c", "tessedit_create_tsv=1"]);
				return table.toString("utf8");
			},
		});
	}

	const readPositionedPage: ReadPositionedPage = ({ buffer, pageIndex }) => withPdf(buffer, async path => {
		const number = String(pageIndex + 1);
		const range = ["-f", number, "-l", number];
		const output = await run("pdftotext", [...range, "-bbox-layout", "-enc", "UTF-8", path, "-"]);
		const xml = output.toString("utf8").replace(/[\u2474-\u249B]/gu, digit => digit.normalize("NFKC"));
		const parser = new DOMParser();
		const doc = parser.parseFromString(xml, "text/xml");
		const page = doc.querySelector("page");
		if (!page?.querySelector("word")) return undefined;
		const glyphs = await run("pdftohtml", [...range, "-xml", "-stdout", "-i", "-nomerge", "-zoom", "1", path])
			.then(data => data.toString("utf8")).catch(() => "");
		const verified = /\p{Script=Latin}/u.test(page.textContent)
			? await checkGlyphs({ path, range, xml, glyphs }).catch(() => xml) : undefined;
		const source = verified ? parser.parseFromString(verified, "text/xml") : doc;
		const text = positionedText(source);
		if (!text) return undefined;
		const sourcePage = source.querySelector("page");
		assert(sourcePage);
		const layout = nativePageLayout({ page: sourcePage, pageIndex, fontXml: glyphs, html: text.html });
		if (!glyphs || verified || text.needsImage) return { ...text, layout, needsImage: true };
		const images = await run("pdfimages", [...range, "-list", path]);
		return { ...text, layout, needsImage: hasFigures(images.toString("utf8")) };
	});

	async function renderPageImages(input: {
		buffer: Buffer;
		html: string;
		savePdfImage?: SavePdfImage;
		logger: Logger;
	}): Promise<string> {
		const { html, buffer, savePdfImage, logger } = input;
		if (!html.includes("pdf-source")) return html;
		const { document } = parseHTML(html);
		const pages = Array.from(document.querySelectorAll("section > p.pdf-source:first-child"));
		return withPdf(buffer, async path => {
			for (let start = 0; start < pages.length; start += 3) {
				await Promise.all(pages.slice(start, start + 3).map(async marker => {
					const page = Number(marker.textContent);
					if (!savePdfImage || !Number.isInteger(page) || page < 1 || page > MAX_PDF_PAGES) {
						marker.remove();
						return;
					}
					try {
						const number = String(page);
						const jpeg = await run("pdftoppm", ["-singlefile", "-jpeg", "-scale-to", "1800", "-f", number, "-l", number, path]);
						const figure = document.createElement("figure");
						const image = document.createElement("img");
						image.alt = `PDF · ${number}`;
						image.src = await savePdfImage(jpeg);
						figure.append(image);
						if (!marker.classList.contains("pdf-layout")) {
							const caption = document.createElement("figcaption");
							caption.textContent = image.alt;
							figure.append(caption);
						}
						marker.replaceWith(figure);
					} catch {
						marker.remove();
						logger.warn(`[ocr-pdf] could not preserve the source image for page ${page}`);
					}
				}));
			}
			return document.toString();
		});
	}

	return { readPositionedPage, renderPageImages };
}

export const popplerPages = initPopplerPages(async (command, args) =>
	(await promisify(execFile)(command, args, { encoding: "buffer", maxBuffer: 16 * 1024 * 1024 })).stdout,
);
