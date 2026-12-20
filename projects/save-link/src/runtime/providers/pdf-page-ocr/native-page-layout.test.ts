import { initPopplerPages } from "./poppler-pages";

function typeRun(text: string, left: number, top: number, font = "1"): string {
	return `<text font="${font}" left="${left}" top="${top}" width="10">${text}</text>`;
}

function line(text: string, x: number, y: number): string {
	const words = text.split(" ").map((word, i) =>
		`<word xMin="${x + i * 15}" xMax="${x + i * 15 + 12}" yMin="${y}" yMax="${y + 10}">${word}</word>`,
	);
	return `<line xMin="${x}">${words.join("")}</line>`;
}

async function extract(blocks: string[], runs: string[], pageIndex = 0) {
	const page = `<page height="700">${blocks.map(block => `<block>${block}</block>`).join("")}</page>`;
	const fonts = '<fontspec id="1" family="ABCXYZ+Roman" size="15"/><fontspec id="0" family="Book" size="10"/>';
	const provider = initPopplerPages(async command => {
		if (command === "pdftotext") return Buffer.from(page);
		if (command === "pdftohtml") return Buffer.from(`<page height="700">${fonts}${runs.join("")}</page>`);
		return Buffer.alloc(0);
	});
	return (await provider.readPositionedPage({ buffer: Buffer.from("pdf"), pageIndex }))?.layout;
}

it("identifies unique headings and nearby labels using the page's own font IDs", async () => {
	const title = "An interesting discovery";
	const layout = await extract([
		line(title, 50, 10), line("Abstract", 8, 35), line("1", 8, 60), line("Introduction", 27, 60),
		line("1.1 Methods and results", 8, 90), line("Some text.", 8, 115),
	], [
		typeRun(title, 50, 10), typeRun("<b>Abstract</b>", 8, 35), typeRun("1", 8, 60), typeRun("Introduction", 27, 61),
		typeRun("1.1 Methods", 8, 90), typeRun("Some text.", 8, 115, "0"),
	]);
	expect(layout?.fonts).toEqual([
		{ style: "15:Roman", size: 15, characters: 56, numbers: ["1", "1.1"] },
		{ style: "10:Book", size: 10, characters: 10, numbers: [] },
	]);
	expect(layout?.headings).toEqual(expect.arrayContaining([
		{ paragraph: 0, number: null, pair: false, style: "15:Roman", title: true, standalone: true },
		{ paragraph: 1, number: null, pair: false, style: "15:Roman", title: false, standalone: true },
		{ paragraph: 2, number: "1", pair: true, style: "15:Roman", title: false, standalone: false },
		{ paragraph: 4, number: "1.1", pair: false, style: "15:Roman", title: false, standalone: false },
	]));
});

it("pairs a label with its nearest matching run and leaves inline superscripts alone", async () => {
	const sup = '<word xMin="20" xMax="24" yMin="89" yMax="94">2</word>';
	const layout = await extract([
		line("1 Introduction", 8, 50), line("2", 8, 68), line("Time", 8, 90).replace("</line>", `${sup}</line>`),
		line("Evidence from experiments", 8, 110),
	], [
		typeRun("1", 8, 50), typeRun("Later", 47, 50), typeRun("Introduction", 25, 50),
		typeRun("2 Time", 8, 90), typeRun("2 Time", 8, 90), typeRun("Time2", 8, 90),
	], 1);
	expect(layout?.fonts[0].numbers).toEqual(["1", "2"]);
	expect(layout?.headings).toEqual([
		{ paragraph: 0, number: "1", pair: false, style: "15:Roman", title: false, standalone: false },
	]);
});

it("excludes running labels, contents rows, addresses and detached appendix titles", async () => {
	const texts = [
		"Author Name", "mail@example.org", "1 Introduction", "A", "Appendix",
		"8.1.", "Detached", "Header", "Header", "https://example.org", "3", "A distant label",
		"4", "Different font", "5", "123", "References",
	];
	const blocks = texts.map((t, i) => line(t, 20, i * 40));
	const runs = texts.map((t, i) => typeRun(t, 20, i * 40));
	const layout = await extract(blocks, [
		...runs, typeRun("24", 200, 80), typeRun("A distant label", 200, 400),
		typeRun("Different font", 40, 480, "0"), typeRun("123", 40, 560),
		typeRun("xyz", 1, 600, "unknown"), typeRun(" ", 1, 600), typeRun("z".repeat(141), 1, 600),
	]);
	expect(layout?.headings).toEqual([]);
});

it("uses the exact offset of an escaped, unique sentence boundary within a paragraph", async () => {
	const first = "A long sentence containing &amp; signs and enough more words to establish a clear body paragraph ends &quot;here&quot;.";
	const decoded = first.replace("&amp;", "&").replaceAll("&quot;", '"');
	const second = "Next this starts another paragraph for readers.";
	const third = "This continues on the next line.";
	const fourth = "Then more follows here.";
	const layout = await extract([line(first, 20, 10) + line(second, 28, 22) + line(third, 21, 34) + line(fourth, 29, 46)], []);
	expect(layout?.indents).toEqual([
		{ paragraph: 0, offset: decoded.length, height: 10, indent: 8, returnShift: 1 },
		{ paragraph: 0, offset: [decoded, second, third].join(" ").length, height: 10, indent: 8, returnShift: null },
	]);
});

it("rejects duplicated, mid-sentence, too short, and unanchored paragraph probes", async () => {
	const first = `${"A long sentence with many words ".repeat(5)}ends here.`;
	const next = "Those are the same words again.";
	const paragraph = line(first, 20, 10) + line(next, 28, 22) + line(next, 20, 36);
	const layout = await extract([
		paragraph, paragraph, line(first, 5, 50) + line("Never split this", 13, 60),
		line("A line", 10, 75) + line("never begins here", 18, 87) + line("ok.", 10, 102) + line("Not long", 18, 116),
		line(first, 5, 125) + line("lower case start", 13, 140) + line("More", 10, 158),
		line("Small.", 10, 171) + line("Not enough words", 18, 184) + line("Alone.", 10, 199),
		`<line/>${line("Ignore empty lines.", 8, 211)}`,
	], []);
	expect(layout?.indents).toEqual([]);
});
