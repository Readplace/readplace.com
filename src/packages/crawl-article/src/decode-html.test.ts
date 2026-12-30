import { decodeHtml } from "./decode-html";

const page = (input: { head: string; body: Buffer }): Buffer =>
	Buffer.concat([Buffer.from(`<html><head>${input.head}</head><body>`), input.body, Buffer.from("</body></html>")]);

const LEGACY_PAGES = [
	{ charset: "gbk", body: Buffer.from("b4baccec", "hex"), text: "春天" },
	{ charset: "Big5", body: Buffer.from("ac4ba4d1", "hex"), text: "春天" },
	{ charset: "koi8-r", body: Buffer.from("d7c5d3cec1", "hex"), text: "весна" },
	{ charset: "iso-8859-1", body: Buffer.from("e974e9", "hex"), text: "été" },
];

describe("decodeHtml", () => {
	it.each(LEGACY_PAGES)("reads a $charset page by the encoding its meta tag declares", ({ charset, body, text }) => {
		const head = `<meta http-equiv="Content-Type" content="text/html; charset=${charset}" />`;

		expect(decodeHtml({ buffer: page({ head, body }), contentType: "text/html" })).toBe(
			`<html><head>${head}</head><body>${text}</body></html>`,
		);
	});

	it.each(LEGACY_PAGES)("reads a $charset page by the encoding its response header declares", ({ charset, body, text }) => {
		expect(decodeHtml({ buffer: page({ head: "", body }), contentType: `text/html; charset="${charset}"` })).toBe(
			`<html><head></head><body>${text}</body></html>`,
		);
	});

	it.each(['encoding="windows-1251"', "encoding = 'windows-1251'"])(
		"reads a feed whose XML declaration alone names its encoding: %s",
		(encoding) => {
			const declaration = `<?xml version="1.0" ${encoding}?>`;
			const buffer = Buffer.concat([
				Buffer.from(`${declaration}<rss><title>`),
				Buffer.from("e2e5f1ede0", "hex"),
				Buffer.from("</title></rss>"),
			]);

			expect(decodeHtml({ buffer, contentType: "application/rss+xml" })).toBe(`${declaration}<rss><title>весна</title></rss>`);
		},
	);

	it.each(['<?xml version="1.0"?>', '<?xml version="1.0" encoding="no-such-encoding"?>', '<?xml version="1.0" encoding="UTF-16"?>', '<?xml version="1.0" encoding?>'])(
		"replaces only the invalid bytes when %s names no readable encoding",
		(declaration) => {
			const buffer = Buffer.concat([Buffer.from(`${declaration}<rss>`), Buffer.from("6f6bff6f6b", "hex")]);

			expect(decodeHtml({ buffer, contentType: "text/xml" })).toBe(`${declaration}<rss>ok\ufffdok`);
		},
	);

	it("takes the header over the meta tag when they disagree", () => {
		const head = '<meta charset="iso-8859-1">';

		expect(decodeHtml({ buffer: page({ head, body: Buffer.from("b4baccec", "hex") }), contentType: "text/html;charset=gbk" })).toBe(
			`<html><head>${head}</head><body>春天</body></html>`,
		);
	});

	it("keeps valid UTF-8 whatever the page declares", () => {
		const head = '<meta charset="gbk">';

		expect(decodeHtml({ buffer: page({ head, body: Buffer.from("春天") }), contentType: "text/html; charset=iso-8859-1" })).toBe(
			`<html><head>${head}</head><body>春天</body></html>`,
		);
	});

	it.each(["text/html", "text/html; charset=utf-8", "text/html; charset=no-such-encoding"])(
		"replaces only the invalid bytes when %s names no other readable encoding",
		(contentType) => {
			expect(decodeHtml({ buffer: page({ head: "", body: Buffer.from("6f6bff6f6b", "hex") }), contentType })).toBe(
				"<html><head></head><body>ok\ufffdok</body></html>",
			);
		},
	);
});
