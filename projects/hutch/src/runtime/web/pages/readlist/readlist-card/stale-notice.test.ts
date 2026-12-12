import { staleNoticeHtml } from "./stale-notice";

describe("staleNoticeHtml", () => {
	const base = { url: "https://example.com/a", siteName: "Example", hasOrigin: true, kind: undefined };

	it("links to the source by its site name", () => {
		expect(staleNoticeHtml(base)).toBe(
			'Taking a while — <a href="https://example.com/a" target="_blank" rel="noopener">open on Example</a>',
		);
	});

	it("falls back to naming the source when the site has no name", () => {
		expect(staleNoticeHtml({ ...base, siteName: "" })).toContain(">open on the source</a>");
	});

	it("escapes the url and the site name", () => {
		expect(staleNoticeHtml({ ...base, url: 'https://example.com/"a', siteName: "<b>" })).toBe(
			'Taking a while — <a href="https://example.com/&quot;a" target="_blank" rel="noopener">open on &lt;b&gt;</a>',
		);
	});

	it("names the work instead of a link for an item with no origin", () => {
		expect(staleNoticeHtml({ ...base, hasOrigin: false, kind: "book" })).toBe(
			"Taking a while — we&#x27;re still preparing this book.",
		);
	});

	it("names audio and video in their own sentences", () => {
		expect(staleNoticeHtml({ ...base, hasOrigin: false, kind: "audio" })).toBe(
			"Taking a while — we&#x27;re still preparing this audio.",
		);
		expect(staleNoticeHtml({ ...base, hasOrigin: false, kind: "video" })).toBe(
			"Taking a while — we&#x27;re still preparing this video.",
		);
	});

	it("refuses an item with no origin and no kind", () => {
		expect(() => staleNoticeHtml({ ...base, hasOrigin: false })).toThrow("a private item always carries a media kind");
	});
});
