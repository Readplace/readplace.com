import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { parseHTML } from "linkedom";
import { MAX_PDF_PAGES, type SavePdfImage } from "@packages/crawl-article";
import type { Logger } from "@packages/logger";
import type { ReadPositionedPage } from "../../domain/pdf-page-ocr/pdf-page-ocr-handler.types";
import { positionedText } from "./positioned-text";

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
	const readPositionedPage: ReadPositionedPage = ({ buffer, pageIndex }) => withPdf(buffer, async path => {
		const number = String(pageIndex + 1);
		const range = ["-f", number, "-l", number];
		const xml = await run("pdftotext", [...range, "-bbox-layout", "-enc", "UTF-8", path, "-"]);
		const text = positionedText(xml.toString("utf8"));
		if (!text || text.needsImage) return text;
		const images = await run("pdfimages", [...range, "-list", path]);
		return { ...text, needsImage: hasFigures(images.toString("utf8")) };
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
						const caption = document.createElement("figcaption");
						caption.textContent = image.alt;
						figure.append(image, caption);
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
