import { positionedText } from "./positioned-text";

function word(text: string, [x, y]: [number, number], width = 10): string {
	return `<word xMin="${x}" yMin="${y}" xMax="${x + width}" yMax="${y + 10}">${text}</word>`;
}

function block(...lines: string[]): string {
	return `<block>${lines.map(line => `<line>${line}</line>`).join("")}</block>`;
}

function page(...blocks: string[]): string {
	return `<html><body><doc><page>${blocks.join("")}</page></doc></body></html>`;
}

describe("positionedText", () => {
	it("leaves empty scans, page numbers and broken character maps to OCR", () => {
		expect(positionedText(page())).toBeUndefined();
		expect(positionedText(page(block(word("Page 13", [10, 10]))))).toBeUndefined();
		expect(positionedText(page(block(word(`This scan has a footer as well as broken text ${"�".repeat(20)}`, [1, 2]))))).toBeUndefined();
	});

	it("keeps the flow of each prose column together and escapes PDF text", () => {
		const xml = page(
			block(word("Read", [10, 10]) + word("&lt;this&gt;", [24, 10]), word("first", [10, 22]), word("please", [10, 34])),
			block(word("Then", [310, 10]), word("read", [310, 22]), word("this &amp; that.", [310, 34])),
		);
		expect(positionedText(xml)).toEqual({
			html: "<p>Read &lt;this&gt; first please</p><p>Then read this &amp; that.</p>",
			needsImage: false,
		});
	});

	it("rejoins split words across lines and preserves hyphens within a line", () => {
		const xml = page(block(
			word("Words can be re-", [10, 10]),
			word("covered without changing well-known words or X-", [10, 22]),
			word("Rays", [10, 34]),
		));
		expect(positionedText(xml)?.html).toBe("<p>Words can be recovered without changing well-known words or X- Rays</p>");
	});

	it("keeps adjoining small capitals together and places raised and lowered text next to its base", () => {
		const title = `${word("V", [0, 10])}<word xMin="10.3" xMax="40" yMin="11" yMax="19">ERSION</word>`;
		const lowered = `${word("p", [10, 30])}<word xMin="20" xMax="30" yMin="35" yMax="41">inc</word>`;
		const raised = `${word("x", [10, 50])}<word xMin="20" xMax="25" yMin="49" yMax="55">2</word>`;
		const xml = page(block(title, word("History and sample expressions", [0, 20]), lowered, raised));
		expect(positionedText(xml)?.html).toBe("<p>VERSION History and sample expressions p<sub>inc</sub> x<sup>2</sup></p>");
	});

	it("regroups interleaved paragraphs on pages with distinct columns", () => {
		const xml = page(
			block(word("Paragraph one", [10, 10])),
			block(word("Paragraph two", [10, 35])),
			block(word("Paragraph three", [100, 12])),
			block(word("Paragraph five", [200, 12])),
			block(word("Paragraph four", [100, 38])),
			block(word("Paragraph six", [200, 38])),
		);
		expect(positionedText(xml)).toEqual({
			html: "<p>Paragraph one</p><p>Paragraph two</p><p>Paragraph three</p><p>Paragraph four</p><p>Paragraph five</p><p>Paragraph six</p>",
			needsImage: false,
		});
	});

	it("requests the original layout for formulas and damaged fonts while preserving usable prose", () => {
		for (const problem of ["∑", "\uE000", "x = y + z"]) {
			const xml = page(block(word("The mean delay is obtained by", [12, 12])), block(word(problem, [25, 26])));
			expect(positionedText(xml)).toEqual({
				html: `<p>The mean delay is obtained by</p><p>${problem}</p>`,
				needsImage: true,
			});
		}
	});

	it("reads both columns between a spanning title and a centered page number", () => {
		const xml = page(
			block(word("Recovering text from PDFs", [10, 5], 220)),
			block(word("Authors", [90, 20], 60)),
			block(word("Abstract", [35, 45], 50)),
			block(word("gibberish.", [130, 45], 100), word("The source", [130, 57], 80)),
			block(word("First paragraph.", [10, 60], 100)),
			block(word("presents a challenge.", [130, 75], 100)),
			block(word("Text is either unavailable or", [10, 85], 100)),
			block(word("78", [115, 120])),
			block(word("Footnote", [130, 100], 50)),
			block(word("Proceedings of the conference", [10, 135], 220)),
		);
		expect(positionedText(xml)).toEqual({
			html: "<p>Recovering text from PDFs</p><p>Authors</p><p>Abstract</p>" +
				"<p>First paragraph.</p><p>Text is either unavailable or</p>" +
				"<p>gibberish. The source</p><p>presents a challenge.</p><p>Footnote</p>" +
				"<p>78</p><p>Proceedings of the conference</p>",
			needsImage: false,
		});
	});

	it("keeps side-by-side tables with their own captions and prose", () => {
		const xml = page(
			block(word("n", [10, 10]), word("niv", [10, 25]), word("yrk", [10, 40])),
			block(word("1", [40, 10]), word("10", [40, 25]), word("17", [40, 40])),
			block(word("2", [70, 10]), word("33", [70, 25]), word("29", [70, 40])),
			block(word("Language", [130, 10], 45), word("Unique characters", [130, 25], 55), word("Words", [130, 40], 30)),
			block(word("Table 1. Proportions", [10, 55], 100)),
			block(word("yrk", [220, 10]), word("68", [220, 25]), word("1530", [220, 40])),
			block(word("Table 2. Counts", [130, 55], 100), word("by language", [130, 67], 60)),
			block(word("Experiments demonstrate", [10, 75], 100)),
			block(word("niv", [190, 10]), word("81", [190, 25]), word("1430", [190, 40])),
			block(word("our approach.", [130, 90], 100)),
		);
		expect(positionedText(xml)).toEqual({
			html: "<table><tbody>" +
				"<tr><td>n</td><td>1</td><td>2</td></tr>" +
				"<tr><td>niv</td><td>10</td><td>33</td></tr>" +
				"<tr><td>yrk</td><td>17</td><td>29</td></tr>" +
				"</tbody></table><p>Table 1. Proportions</p>" +
				"<table><tbody>" +
				"<tr><td>Language</td><td>niv</td><td>yrk</td></tr>" +
				"<tr><td>Unique characters</td><td>81</td><td>68</td></tr>" +
				"<tr><td>Words</td><td>1430</td><td>1530</td></tr>" +
				"</tbody></table><p>Table 2. Counts by language</p>" +
				"<p>Experiments demonstrate</p><p>our approach.</p>",
			needsImage: true,
		});
	});

	it("retains source order for synchronized pairs and for a heading crossing the body", () => {
		for (const offset of [0, 5]) {
			const xml = page(
				block(word("Comparing translations", [10, 5], 220)),
				block(word("First source", [10, 30], 100)),
				block(word("First translation", [130, 30 + offset], 100)),
				block(word("Another example", [10, 50], 220)),
				block(word("Second source", [10, 70], 100)),
				block(word("Second translation", [130, 70 + offset], 100)),
			);
			expect(positionedText(xml)?.html).toBe(
				"<p>Comparing translations</p><p>First source</p><p>First translation</p>" +
				"<p>Another example</p><p>Second source</p><p>Second translation</p>",
			);
		}
	});

	it("keeps centered lines of wrapped descriptions together in a timeline", () => {
		const xml = page(
			block(word("First event", [10, 10], 70), word("occurred on", [20, 25], 50), word("the first day", [15, 40], 60)),
			block(word("Second event", [110, 10], 70), word("took place on", [120, 25], 50), word("the next day", [115, 40], 60)),
			block(word("Final event", [210, 10], 70), word("took place on", [220, 25], 50), word("the last day", [215, 40], 60)),
		);
		expect(positionedText(xml)).toEqual({
			html: "<p>First event occurred on the first day</p><p>Second event took place on the next day</p>" +
				"<p>Final event took place on the last day</p>",
			needsImage: false,
		});
	});

	it("keeps centered values aligned across a missing note and an adjacent total", () => {
		const xml = page(
			block(word("Language", [10, 10], 30), word("ger", [20, 25])),
			block(word("Note", [55, 10])),
			block(word("Period", [80, 10], 35), word("1999", [105, 25]), word("Sum", [105, 45])),
			block(word("Lines", [130, 10], 30), word("1,234", [140, 25], 20), word("1,234", [140, 45], 20)),
			block(word("Code", [180, 10]), word("de", [180, 25])),
		);
		expect(positionedText(xml)).toEqual({
			html: "<table><tbody>" +
				"<tr><td>Language</td><td>Note</td><td>Period</td><td>Lines</td><td>Code</td></tr>" +
				"<tr><td>ger</td><td></td><td>1999</td><td>1,234</td><td>de</td></tr>" +
				"<tr><td></td><td></td><td>Sum</td><td>1,234</td><td></td></tr>" +
				"</tbody></table>",
			needsImage: true,
		});
	});

	it("leaves captions and distant page numbers outside the grid", () => {
		for (const [label, value, x, y] of [
			["Table", "1", 55, 55],
			["Chapter", "2", 40, 105],
			["Source", "Archive", 40, 55],
		] as const) {
			const xml = page(
				block(word("Time", [10, 10]), word("Noon", [10, 25]), word("Dusk", [10, 40])),
				block(word("Place", [40, 10]), word("Park", [40, 25]), word("City", [40, 40])),
				block(word("Count", [70, 10]), word("3", [70, 25]), word("7", [70, 40])),
				block(word(label, [x, y])),
				block(word(value, [70, y])),
			);
			expect(positionedText(xml)?.html).toBe(
				"<table><tbody>" +
				"<tr><td>Time</td><td>Place</td><td>Count</td></tr>" +
				"<tr><td>Noon</td><td>Park</td><td>3</td></tr>" +
				"<tr><td>Dusk</td><td>City</td><td>7</td></tr>" +
				`</tbody></table><p>${label}</p><p>${value}</p>`,
			);
		}
	});

	it("reassembles three aligned columns from separate flows and keeps captions outside the table", () => {
		const xml = page(
			block(word("Recorded events", [10, 1])),
			block(word("Time", [150, 25]), word("15:30", [151, 40]), word("15:31", [150, 55])),
			block(word("Event", [10, 25]), word("First", [10, 40]) + word("entry", [22, 40]), word("Next", [10, 55])),
			block(word("Place", [250, 25]), word("A&amp;B", [250, 40]), word("Melbourne", [250, 55])),
			block(word("End of records", [10, 80])),
		);
		expect(positionedText(xml)).toEqual({
			html: "<p>Recorded events</p><table><tbody>" +
				"<tr><td>Event</td><td>Time</td><td>Place</td></tr>" +
				"<tr><td>First entry</td><td>15:30</td><td>A&amp;B</td></tr>" +
				"<tr><td>Next</td><td>15:31</td><td>Melbourne</td></tr>" +
				"</tbody></table><p>End of records</p>",
			needsImage: true,
		});
	});

	it("keeps an optional footnote column in the same table without shifting any letters", () => {
		const xml = page(
			block(word("Transliteration of the alphabet", [10, 1])),
			block(word("А", [10, 20]), word("Ж", [10, 35]), word("З", [10, 50])),
			block(word("а", [30, 20]), word("ж", [30, 35]), word("з", [30, 50])),
			block(word("(0.1)", [50, 32])),
			block(word("a", [70, 20]), word("zh", [70, 35]), word("z", [70, 50])),
		);
		expect(positionedText(xml)?.html).toBe(
			"<p>Transliteration of the alphabet</p><table><tbody>" +
			"<tr><td>А</td><td>а</td><td></td><td>a</td></tr>" +
			"<tr><td>Ж</td><td>ж</td><td>(0.1)</td><td>zh</td></tr>" +
			"<tr><td>З</td><td>з</td><td></td><td>z</td></tr>" +
			"</tbody></table>",
		);
	});

	it("pairs each glyph with the code directly below it, retaining the code for a missing glyph", () => {
		const xml = page(
			block(word("IPA", [10, 1])),
			block(word("characters", [70, 1])),
			block(word("0", [10, 25]), word("1", [10, 50]), word("2", [10, 75])),
			block(word("ɐ", [40, 25]) + word("ɠ", [70, 25]) + word(":", [100, 25])),
			block(word("ɑ", [40, 50]) + word("ɱ", [100, 50])),
			block(word("ɒ", [40, 75]) + word("ɢ", [70, 75]) + word("ɲ", [100, 75])),
			block(word("0250", [40, 35]), word("0251", [40, 60]), word("0252", [40, 85])),
			block(word("0260", [70, 35]), word("0261", [70, 60]), word("0262", [70, 85])),
			block(word("0270", [100, 35]), word("0271", [100, 60]), word("0272", [100, 85])),
		);
		expect(positionedText(xml)).toEqual({
			html: "<p>IPA</p><p>characters</p><table><tbody>" +
				"<tr><td>0</td><td>ɐ<br>0250</td><td>ɠ<br>0260</td><td>0270</td></tr>" +
				"<tr><td>1</td><td>ɑ<br>0251</td><td>0261</td><td>ɱ<br>0271</td></tr>" +
				"<tr><td>2</td><td>ɒ<br>0252</td><td>ɢ<br>0262</td><td>ɲ<br>0272</td></tr>" +
				"</tbody></table>",
			needsImage: true,
		});
	});

	it("leaves isolated number sequences under unrelated prose in their source flow", () => {
		const xml = page(
			block(word("A selection of years", [10, 5]) + word("follows", [300, 5])),
			block(word("2018", [10, 20]) + word("2019", [80, 20]) + word("2020", [150, 20])),
			block(word("More", [80, 40]) + word("details", [160, 40]) + word("below", [240, 40])),
			block(word("See", [10, 60]) + word("the", [80, 60]) + word("final", [160, 60]) + word("report", [240, 60])),
		);
		expect(positionedText(xml)).toEqual({
			html: "<p>A selection of years follows</p><p>2018 2019 2020</p><p>More details below</p><p>See the final report</p>",
			needsImage: false,
		});
	});
});
