import { iconSvg } from "@packages/ui-icons";
import { combineSurfaces, defineSurface } from "@packages/translations";
import { withReaderLocale } from "@packages/translations/reader-locale";
import Handlebars from "handlebars";
import { createTranslateHelper, render } from "./render";

describe("render", () => {
	it("supplies the reader's locale and its Open Graph form as render data", () => {
		expect(render("{{@locale}} {{@ogLocale}}", {})).toBe("en-US en_US");
		expect(withReaderLocale("en-AU", () => render("{{@locale}} {{@ogLocale}}", {}))).toBe("en-AU en_AU");
	});

	it("should interpolate data into a Handlebars template", () => {
		const result = render("<p>{{name}}</p>", { name: "Alice" });
		expect(result).toBe("<p>Alice</p>");
	});

	it("should HTML-escape interpolated values", () => {
		const result = render("<p>{{content}}</p>", {
			content: '<script>alert("xss")</script>',
		});
		expect(result).toContain("&lt;script&gt;");
	});

	it("should return the same output on repeated calls with the same template", () => {
		const template = "<h1>{{title}}</h1>";
		const first = render(template, { title: "Hello" });
		const second = render(template, { title: "World" });

		expect(first).toBe("<h1>Hello</h1>");
		expect(second).toBe("<h1>World</h1>");
	});

	it("should handle {{#if}} conditionals", () => {
		const template = "{{#if visible}}<p>shown</p>{{/if}}";
		expect(render(template, { visible: true })).toBe("<p>shown</p>");
		expect(render(template, { visible: false })).toBe("");
	});

	it("should handle {{#each}} loops", () => {
		const template = "<ul>{{#each items}}<li>{{this}}</li>{{/each}}</ul>";
		const result = render(template, { items: ["a", "b"] });
		expect(result).toBe("<ul><li>a</li><li>b</li></ul>");
	});

	it("{{track}} stamps internal-click UTM params onto a literal href; Handlebars HTML-escapes the attribute (& → &amp;, = → &#x3D;), which the browser decodes back to a normal query string", () => {
		const result = render("<a href=\"{{track '/account' source='queue' content='subscribe'}}\">Subscribe</a>", {});
		expect(result).toBe(
			'<a href="/account?utm_source&#x3D;queue&amp;utm_medium&#x3D;internal&amp;utm_content&#x3D;subscribe">Subscribe</a>',
		);
	});

	it("{{track}} leaves an absolute external href untouched so analytics params never leak off-site", () => {
		const result = render("<a href=\"{{track 'https://github.com/Readplace/readplace.com' source='home-hero' content='github'}}\">GitHub</a>", {});
		expect(result).toBe('<a href="https://github.com/Readplace/readplace.com">GitHub</a>');
	});

	it("{{track}} stamps utm_term when a term= argument resolves to a string, so a page can mark the surface a shared link was rendered on", () => {
		const result = render("<a href=\"{{track '/' source='header' content='brand' term=surface}}\">Home</a>", { surface: "reader-public" });
		const decoded = result.replaceAll("&amp;", "&").replaceAll("&#x3D;", "=");
		expect(decoded).toBe('<a href="/?utm_source=header&utm_medium=internal&utm_content=brand&utm_term=reader-public">Home</a>');
	});

	it("{{track}} omits utm_term when term= resolves to undefined, so pages that render no surface are byte-identical", () => {
		const result = render("<a href=\"{{track '/' source='header' content='brand' term=surface}}\">Home</a>", {});
		expect(result).not.toContain("utm_term");
	});

	it("{{track}} throws when term= is present but not a string, so a mis-wired surface fails loudly instead of stamping garbage", () => {
		expect(() => render("<a href=\"{{track '/' source='header' content='brand' term=surface}}\">Home</a>", { surface: 7 })).toThrow(
			"{{track}} term= must be a string when present",
		);
	});

	it("{{icon}} emits the icon's markup unescaped, unlike a double-stache value", () => {
		expect(render('{{icon "arrow-right"}}', {})).toBe(iconSvg("arrow-right"));
	});

	it("{{icon}} resolves a name held in the render data, so a loop draws a different icon per item", () => {
		expect(render("{{#each items}}{{icon this}}{{/each}}", { items: ["check", "x"] })).toBe(
			`${iconSvg("check")}${iconSvg("x")}`,
		);
	});

	it("{{icon}} fails the render on a name outside the set rather than drawing nothing", () => {
		expect(() => render('{{icon "fa-solid fa-inbox"}}', {})).toThrow(/does not know the icon/);
	});

	it("{{icon}} fails the render when handed something that is not a name at all", () => {
		expect(() => render("{{icon missing}}", {})).toThrow(/requires an icon name/);
	});

	it('{{icon}} draws the solid glyph when variant="solid", so a current nav item can fill its icon', () => {
		expect(render('{{icon "book" variant="solid"}}', {})).toBe(iconSvg("book", { variant: "solid" }));
	});

	it('{{icon}} draws the stroke glyph when variant="stroke" is named explicitly', () => {
		expect(render('{{icon "book" variant="stroke"}}', {})).toBe(iconSvg("book"));
	});

	it("{{icon}} resolves a variant held in the render data, so a loop can mark one item current", () => {
		const template = "{{#each items}}{{icon name variant=variant}}{{/each}}";
		const items = [
			{ name: "book", variant: "solid" },
			{ name: "inbox", variant: "stroke" },
			{ name: "file-down" },
		];

		expect(render(template, { items })).toBe(
			`${iconSvg("book", { variant: "solid" })}${iconSvg("inbox")}${iconSvg("file-down")}`,
		);
	});

	it("{{icon}} fails the render on a solid variant of an icon that has none rather than drawing nothing", () => {
		expect(() => render('{{icon "check" variant="solid"}}', {})).toThrow(
			'{{icon}} does not know the icon "check" in the solid variant',
		);
	});

	it("{{icon}} fails the render on a variant outside the set, as it does on an unknown name", () => {
		expect(() => render('{{icon "book" variant="duotone"}}', {})).toThrow('There is no "duotone" icon variant');
	});

	it("{{icon}} fails the render when variant= is present but not a string", () => {
		expect(() => render("{{icon \"book\" variant=7}}", {})).toThrow("{{icon}} variant= must be a string when present");
	});

	it("registers caller-provided helpers for that render call", () => {
		const result = render("<p>{{shout text}}</p>", { text: "hi" }, {
			helpers: { shout: (value: string) => value.toUpperCase() },
		});
		expect(result).toBe("<p>HI</p>");
	});

	describe("{{t}}", () => {
		const catalog = combineSurfaces({
			sample: defineSurface({
				purpose: "A surface used only by this test",
				defaultMessages: { page: { heading: "Tom & Jerry’s list", greeting: "Hello, {name}" } },
				otherLocales: { "en-AU": {} },
			}),
		});
		const t = createTranslateHelper(catalog);

		it("renders a message from the catalog, escaping its text minimally and its params fully", () => {
			const result = render('<h1 title="{{t "page.heading"}}">{{t "page.greeting" name=who}}</h1>', { who: "<Ada>" }, { helpers: { t } });
			expect(result).toBe('<h1 title="Tom &amp; Jerry’s list">Hello, &lt;Ada&gt;</h1>');
		});

		it("fails the render on an unknown key, like {{icon}} does on an unknown icon", () => {
			expect(() => render('{{t "page.missing"}}', {}, { helpers: { t } })).toThrow('{{t}} does not know the message "page.missing"');
			expect(() => render('{{t "page.missing"}}', {})).toThrow('{{t}} does not know the message "page.missing"');
		});

		it("fails the render without a string key or without a supported locale", () => {
			expect(() => render("{{t missing}}", {}, { helpers: { t } })).toThrow("{{t}} requires a message key");
			expect(() => Handlebars.compile('{{t "page.heading"}}')({}, { helpers: { t } })).toThrow(
				"{{t}} needs a supported locale in the render data, got undefined",
			);
		});
	});
});
