import { locateQuote, type QuoteLocation } from "@packages/domain/article";
import { collectTextChunks, normaliseText } from "@packages/domain/article/highlight";
import { parseFragmentRoot } from "../parse-fragment-root";

function hasVisibleText(value: string): boolean {
	return normaliseText([{ text: value, blockBoundaryBefore: false }]).text.trim() !== "";
}

const NOT_FOUND: QuoteLocation = { status: "not-found" };

function decodedFragmentText(fragment: string): string {
	const root = parseFragmentRoot(fragment);
	return normaliseText(collectTextChunks<Node>(root)).text;
}

export function locateQuoteInText(params: { text: string; quote: string; textBefore?: string }): QuoteLocation {
	const { text, textBefore } = params;
	let quote = params.quote;
	let located = hasVisibleText(quote) ? locateQuote({ text, quote, textBefore }) : NOT_FOUND;
	if (located.status === "not-found") {
		quote = decodedFragmentText(params.quote);
		if (!hasVisibleText(quote)) return NOT_FOUND;
		located = locateQuote({ text, quote, textBefore });
	}
	if (located.status !== "ambiguous" || textBefore === undefined) return located;
	return locateQuote({ text, quote, textBefore: decodedFragmentText(textBefore) });
}
