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

	it("reads the words of an RSS feed and its posts", () => {
		const xml = `<rss xmlns:media="http://search.yahoo.com/mrss/"><channel>
<title>
	Paper  Boats &amp; Kites
</title>
<description>Folding, and flying</description>
<item>
	<media:title>Photo credit</media:title>
	<title><![CDATA[Fold <b> & crease]]></title>
	<link>https://example.com/fold</link>
	<description>&lt;p&gt;First part.&lt;/p&gt;&lt;p&gt;Second &amp;amp; last.&lt;/p&gt;</description>
</item>
<item><title> </title><description><p>Not</p><p>escaped</p></description></item>
<item><description><![CDATA[<style>p { color: red }</style><script>track()</script><p>Real words</p>]]></description></item>
<item/>
</channel></rss>`;

		expect(read(xml)).toEqual({
			title: "Paper Boats & Kites",
			description: "Folding, and flying",
			posts: [
				{ address: "https://example.com/fold", title: "Fold <b> & crease", text: "First part. Second & last." },
				{ address: undefined, text: "Not escaped" },
				{ address: undefined, text: "Real words" },
				{ address: undefined },
			],
		});
	});

	it("reads the words of an Atom feed and its posts", () => {
		const xml = `<feed xmlns="http://www.w3.org/2005/Atom">
<title type="html">Paper &lt;em&gt;Boats&lt;/em&gt;</title>
<subtitle type="html">&lt;p&gt;Folding&lt;/p&gt;&lt;p&gt;Flying&lt;/p&gt;</subtitle>
<entry><title type="html">Fish &amp;amp; chips</title><summary>Short</summary><content>Long</content></entry>
<entry><title>Tags &lt;b&gt; as text</title><summary/><content type="html">Only&lt;br&gt;content</content></entry>
</feed>`;

		expect(read(xml)).toEqual({
			title: "Paper Boats",
			description: "Folding Flying",
			posts: [
				{ address: undefined, title: "Fish & chips", text: "Short" },
				{ address: undefined, title: "Tags <b> as text", text: "Only content" },
			],
		});
	});

	it.each(["", "x", "xx"])("reads a UTF-8 feed labelled UTF-16 however its first bytes fall (%j)", (shift) => {
		const xml = `<?xml version="1.0" encoding="utf-16"?><rss><channel><title>${shift}</title><description>${"春".repeat(2000)}</description><item><link>https://example.com/spring</link></item></channel></rss>`;

		expect(read(xml)?.posts).toEqual([{ address: "https://example.com/spring" }]);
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
