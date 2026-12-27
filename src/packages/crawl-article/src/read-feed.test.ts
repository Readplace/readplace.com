import { readFeed } from "./read-feed";

const FEED_URL = "https://example.com/blog/feed.xml";

function read(xml: string, source: { contentType?: string; baseUrl?: string } = {}) {
	return readFeed({
		buffer: Buffer.from(xml),
		contentType: source.contentType ?? "application/xml",
		baseUrl: source.baseUrl ?? FEED_URL,
	});
}

describe("readFeed", () => {
	it("reads RSS 2.0 posts in order", () => {
		const xml = `<?xml version="1.0"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel>
<link>https://example.com/</link>
<item><link>
	https://example.com/first
</link></item>
<item><link><![CDATA[https://example.com/second?a=1&b=2]]></link></item>
<item><atom:link href="https://example.com/ignored" rel="self"/><link>/third</link></item>
</channel></rss>`;

		expect(read(xml, { baseUrl: "https://name:secret@example.com/feed" })).toEqual({
			posts: [
				{ address: "https://example.com/first" },
				{ address: "https://example.com/second?a=1&b=2" },
				{ address: "https://example.com/third" },
			],
		});
	});

	it("reads RSS 1.0 posts beside the channel", () => {
		const xml = `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/">
<channel rdf:about="https://example.com/"><link>https://example.com/</link></channel>
<item rdf:about="https://example.com/one"><link>https://example.com/one</link></item>
<item rdf:about="https://example.com/two"><link>https://example.com/two</link></item>
</rdf:RDF>`;

		expect(read(xml)).toEqual({
			posts: [{ address: "https://example.com/one" }, { address: "https://example.com/two" }],
		});
	});

	it("reads an Atom post's alternate link", () => {
		const xml = `<feed xmlns="http://www.w3.org/2005/Atom">
<link href="https://example.com/"/>
<entry>
	<link rel="self" href="https://example.com/one.atom"/>
	<link rel="alternate" href="https://example.com/one?x=1&amp;y=2"/>
</entry>
<entry>
	<source><link href="https://example.com/elsewhere"/></source>
	<link href="two"/>
</entry>
</feed>`;

		expect(read(xml)).toEqual({
			posts: [{ address: "https://example.com/one?x=1&y=2" }, { address: "https://example.com/blog/two" }],
		});
	});

	it("uses a guid only when it is a full web address", () => {
		const xml = `<rss><channel>
<item><guid>https://example.com/one</guid></item>
<item><guid isPermaLink="false">https://example.com/two</guid></item>
<item><guid>post-17</guid></item>
</channel></rss>`;

		expect(read(xml)).toEqual({
			posts: [{ address: "https://example.com/one" }, { address: undefined }, { address: undefined }],
		});
	});

	it("skips an empty link", () => {
		const rss = `<rss><channel>
<item><link></link><guid>https://example.com/one</guid></item>
<item><link/></item>
</channel></rss>`;
		const atom = `<feed><entry><link href=""/></entry><entry><link/></entry></feed>`;

		expect(read(rss)).toEqual({ posts: [{ address: "https://example.com/one" }, { address: undefined }] });
		expect(read(atom)).toEqual({ posts: [{ address: undefined }, { address: undefined }] });
	});

	it("keeps a post without a web address", () => {
		const xml = "<rss><channel><item><link>javascript:alert(1)</link></item></channel></rss>";

		expect(read(xml)).toEqual({ posts: [{ address: undefined }] });
	});

	it.each([
		["a system address", '<!DOCTYPE rss PUBLIC "-//Netscape//DTD RSS 0.91//EN" "https://example.com/rss.dtd">'],
		["an internal part", '<!DOCTYPE rss [ <!ENTITY nbsp "&#160;"> ]>'],
	])("reads a feed behind a BOM, comment, stylesheet line and DOCTYPE with %s", (_name, doctype) => {
		const xml = `\uFEFF<?xml version="1.0"?>
<!-- <html> -->
<?xml-stylesheet href="feed.xsl" type="text/xsl"?>
${doctype}
<rss version="2.0"><channel><item><link>https://example.com/one</link></item></channel></rss>`;

		expect(read(xml)).toEqual({ posts: [{ address: "https://example.com/one" }] });
	});

	it.each([
		["an empty feed", "<rss><channel></channel></rss>"],
		["a feed cut off inside its first tag", "<rss "],
	])("returns no posts for %s", (_name, xml) => {
		expect(read(xml)).toEqual({ posts: [] });
	});

	it.each([
		["a sitemap", "application/xml", '<?xml version="1.0"?><urlset><url><loc>https://example.com/</loc></url></urlset>'],
		["an HTML page quoting <rss>", "text/html", "<!DOCTYPE html><html><body><pre><rss></pre></body></html>"],
		["an empty body", "application/rss+xml", ""],
		["an element whose name only starts like a feed's", "application/xml", "<feedback></feedback>"],
		["an unclosed comment", "application/xml", "<!-- <rss>"],
		["an RSS body sent as SVG", "image/svg+xml", "<rss><channel></channel></rss>"],
	])("is not a feed: %s", (_name, contentType, body) => {
		expect(read(body, { contentType })).toBeUndefined();
	});
});
