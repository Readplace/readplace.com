import type { OcrScriptPack } from "@packages/crawl-article";
import type { RecognizedPage } from "../pdf-page-ocr/pdf-page-ocr-output";

export async function retryPage(params: {
	page: RecognizedPage;
	pages: readonly (RecognizedPage | undefined)[];
	index: number;
	invoke: (script: OcrScriptPack) => Promise<RecognizedPage | undefined>;
}): Promise<RecognizedPage> {
	const { page, pages, index, invoke } = params;
	const current = page.recognition;
	if (!current || current.confidence >= 60) return page;
	const votes = new Map<OcrScriptPack, number>();
	for (const neighbour of pages.slice(Math.max(index - 3, 0), index + 4)) {
		const evidence = neighbour?.recognition;
		if (evidence && evidence.confidence >= 60) votes.set(evidence.script, (votes.get(evidence.script) ?? 0) + 1);
	}
	const [winner, second] = [...votes].sort((a, b) => b[1] - a[1]);
	if (!winner || winner[1] < 2 || winner[1] === second?.[1] || winner[0] === current.script) return page;

	const candidate = await invoke(winner[0]);
	if (candidate?.recognition?.script === winner[0] &&
		candidate.recognition.confidence >= current.confidence + 10 &&
		candidate.recognition.letters >= current.letters * 0.8) return candidate;
	return page;
}
