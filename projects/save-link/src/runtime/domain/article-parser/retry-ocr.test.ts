import type { RecognizedPage } from "../pdf-page-ocr/pdf-page-ocr-output";
import { retryPage } from "./retry-ocr";

const latin = { html: "bad", recognition: { script: "Latin", confidence: 20, letters: 500, uncertainLayout: true } } as const;
const good = { html: "good", recognition: { script: "Cyrillic", confidence: 84, letters: 495, uncertainLayout: false } } as const;
const greek = { html: "other", recognition: { script: "Greek", confidence: 93, letters: 500, uncertainLayout: false } } as const;
const retry = (pages: RecognizedPage[], candidate: RecognizedPage = good) => retryPage({
	page: pages[0], pages, index: 0, invoke: async () => candidate,
});

it("requires two confident neighbours within three pages, with a clear winner distinct from the current script", async () => {
	for (const pages of [
		[latin, good, latin, greek, good],
		[latin, { ...latin, recognition: { ...latin.recognition, confidence: 90 } }, { ...latin, recognition: { ...latin.recognition, confidence: 90 } }],
		[latin, { html: "text" }, good], [good, greek, greek], [{ html: "text" }], [latin],
	]) expect(await retry(pages)).toEqual(pages[0]);
	const pages = [good, good, latin, greek, greek];
	expect(await retryPage({ page: latin, pages, index: 2, invoke: async () => good })).toEqual(latin);
});

it("keeps the original if the retry fails, loses letters or only marginally improves confidence", async () => {
	for (const alternative of [
		{ html: "" }, { ...good, recognition: { ...good.recognition, confidence: 29 } },
		{ ...good, recognition: { ...good.recognition, letters: 399 } }, greek,
	]) expect(await retry([latin, good, good], alternative)).toEqual(latin);
	expect(await retryPage({ page: latin, pages: [latin, good, good], index: 0, invoke: async () => undefined })).toEqual(latin);
});

it("uses the layout signal of the winning recognition pass", async () => {
	const plain = { ...latin, recognition: { ...latin.recognition, uncertainLayout: false } };
	const flagged = { ...good, recognition: { ...good.recognition, uncertainLayout: true } };
	expect(await retry([plain, good, good], flagged)).toEqual(flagged);
	expect(await retry([latin, good, good], good)).toEqual(good);
});
