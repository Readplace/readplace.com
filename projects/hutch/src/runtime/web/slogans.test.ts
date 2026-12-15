import { canonicalSlogan, slogans } from "./slogans";

const MAX_SLOGAN_LENGTH = 48;

describe("SLOGANS", () => {
	it("leads with the warm slogan the OG image alt already carries", () => {
		expect(canonicalSlogan()).toBe("A warm, dependable place for your reading list.");
		expect(slogans()[0]).toBe(canonicalSlogan());
	});

	it("rotates through the rest in the order they were written, without the ranking claim", () => {
		expect(slogans()).toEqual([
			"A warm, dependable place for your reading list.",
			"Paste a link. Read it clean.",
			"Your reading list, without the noise.",
			"Your reading universe. Here.",
			"Read what matters",
			"It just works. - Matthew Motz",
		]);
	});

	it("offers more than one slogan so every surface has something to rotate through", () => {
		expect(slogans().length).toBeGreaterThan(1);
	});

	it("never repeats a slogan, which would stall the rotation on a duplicate", () => {
		expect(new Set(slogans()).size).toBe(slogans().length);
	});

	it("keeps every slogan within the one line the iOS login screen renders", () => {
		for (const slogan of slogans()) {
			expect(slogan.length).toBeLessThanOrEqual(MAX_SLOGAN_LENGTH);
		}
	});

	it("carries no leading or trailing whitespace, which a client would render verbatim", () => {
		for (const slogan of slogans()) {
			expect(slogan).toBe(slogan.trim());
			expect(slogan.length).toBeGreaterThan(0);
		}
	});
});
