import assert from "node:assert/strict";
import {
	anchorHighlightFuzzy,
	type FuzzyAnchorableHighlight,
} from "./anchor-highlight-fuzzy";
import { describeRange } from "./text-anchoring";

function highlightOn(params: {
	text: string;
	start: number;
	end: number;
	anchoredContentHash: string;
	anchorState: FuzzyAnchorableHighlight["anchorState"];
}): FuzzyAnchorableHighlight {
	return {
		...describeRange(params),
		anchoredContentHash: params.anchoredContentHash,
		anchorState: params.anchorState,
	};
}

describe("anchorHighlightFuzzy", () => {
	it("keeps the quoted occurrence when a paragraph break leaves an exact copy elsewhere", () => {
		const quote = "Costs fell. Sales rose.";
		const text = `North: ${quote} Results from France. South: ${quote} Results from Brazil.`;
		const start = text.indexOf(quote);
		const highlight = highlightOn({ text, start, end: start + quote.length, anchoredContentHash: "previous", anchorState: "anchored" });
		const changed = text.replace("fell. Sales", "fell.\nSales");

		assert.deepEqual(anchorHighlightFuzzy({ text: changed, contentHash: "current", highlight }), {
			start, end: start + quote.length, anchorState: "anchored",
		});
	});

	it("keeps the nearest matching position when repeated passages have identical surrounding words", () => {
		const exact = "Costs fell. Sales rose.";
		const passage = `Before ${exact} After`;
		const text = `${passage.replace(". ", ".\n")}\n${passage}`;
		const start = text.indexOf("Costs");
		const highlight = {
			...highlightOn({ text: passage, start, end: start + exact.length, anchoredContentHash: "previous", anchorState: "anchored" }),
			prefix: "Before ", suffix: " After",
		};

		assert.deepEqual(anchorHighlightFuzzy({ text, contentHash: "current", highlight }), {
			start, end: start + exact.length, anchorState: "anchored",
		});
	});

	it("does not prefer old offsets when context changed or is absent", () => {
		const exact = "First. Next.";
		const text = `West: First.\nNext. East: ${exact}`;
		const start = text.indexOf("First");
		const old = highlightOn({ text: `East: ${exact}`, start, end: start + exact.length, anchoredContentHash: "previous", anchorState: "anchored" });
		for (const highlight of [old, { ...old, prefix: "" }]) {
			const anchor = anchorHighlightFuzzy({ text, contentHash: "current", highlight });
			assert.equal(anchor.start, text.lastIndexOf(exact));
		}
	});

	it("widens a fuzzy place that ends mid-word to the whole word", () => {
		const oldText =
			"Intro here.\nTwo years on, ridership has passed the forecasts and traffic on the avenue has fallen by a fifth.";
		const newText =
			"Intro here.\nTwo years on, ridership has passed the projections and traffic on the boulevard has fallen by a fifth.";
		const quote = "ridership has passed the forecasts and traffic on the avenue";
		const highlight = highlightOn({
			text: oldText,
			start: oldText.indexOf(quote),
			end: oldText.indexOf(quote) + quote.length,
			anchoredContentHash: "old",
			anchorState: "anchored",
		});
		const anchor = anchorHighlightFuzzy({ text: newText, contentHash: "new", highlight });

		assert.equal(anchor.anchorState, "moved");
		assert.equal(
			newText.slice(anchor.start, anchor.end),
			"ridership has passed the projections and traffic on the boulevard",
		);
	});

	it("reaches the fuzzy pass when the exact pass misses", () => {
		const oldText =
			"Intro sentence here. The committee approved the new budget on Monday after a long debate. Closing remarks follow.";
		const newText =
			"Intro sentence here. The committee approved the new budget on Tuesday after a long debate. Closing remarks follow.";
		const highlight = highlightOn({
			text: oldText,
			start: 21,
			end: 89,
			anchoredContentHash: "old",
			anchorState: "anchored",
		});

		assert.deepEqual(
			anchorHighlightFuzzy({
				text: newText,
				contentHash: "new",
				highlight,
			}),
			{ start: 21, end: 90, anchorState: "moved" },
		);
	});

	it("keeps an orphaned row on the current hash orphaned without searching, though its old offsets hold its quote", () => {
		const text = "Alpha beta gamma delta.";
		const highlight = highlightOn({
			text,
			start: 6,
			end: 10,
			anchoredContentHash: "current",
			anchorState: "orphaned",
		});

		assert.deepEqual(
			anchorHighlightFuzzy({ text, contentHash: "current", highlight }),
			{ start: 6, end: 10, anchorState: "orphaned" },
		);
	});

	it("retries an orphaned row once the hash changes", () => {
		const text = "Alpha beta gamma delta.";
		const highlight = highlightOn({
			text,
			start: 6,
			end: 10,
			anchoredContentHash: "previous",
			anchorState: "orphaned",
		});

		assert.deepEqual(
			anchorHighlightFuzzy({ text, contentHash: "current", highlight }),
			{ start: 6, end: 10, anchorState: "anchored" },
		);
	});

	it("keeps a row on the second of two identical copies through the hash fast path, though prefix and suffix match the first better", () => {
		const text = "Alpha one. Same words. Beta two. Same words.";
		const second = text.lastIndexOf("Same words.");
		const highlight = {
			...highlightOn({
				text,
				start: second,
				end: second + 11,
				anchoredContentHash: "current",
				anchorState: "anchored",
			}),
			prefix: "Alpha one. ",
			suffix: " Beta two.",
		};

		assert.deepEqual(
			anchorHighlightFuzzy({ text, contentHash: "current", highlight }),
			{ start: second, end: second + 11, anchorState: "anchored" },
		);
	});

	it("returns the stored offsets as orphaned when neither pass finds the passage", () => {
		const highlight = highlightOn({
			text: "Before. A passage that was edited away entirely. After.",
			start: 8,
			end: 48,
			anchoredContentHash: "old",
			anchorState: "anchored",
		});

		assert.deepEqual(
			anchorHighlightFuzzy({
				text: "Something else stands here now.",
				contentHash: "new",
				highlight,
			}),
			{ start: 8, end: 48, anchorState: "orphaned" },
		);
	});
});
