import assert from "node:assert/strict";
import {
	bindTranslator,
	combineSurfaces,
	defineSurface,
	fill,
	localeMessages,
	lookupMessage,
	placeholdersOf,
	translator,
} from "./define-surface";
import { DEFAULT_LOCALE, type SupportedLocale } from "./locale";
import type { LocaleOverrides } from "./message.types";

const sample = defineSurface({
	purpose: "A surface used only by these tests",
	defaultMessages: {
		page: {
			heading: "Your reading list",
			greeting: "Hello, {name}. You have {count} left.",
			articles: { one: "{count} article in {list}", other: "{count} articles in {list}" },
			saved: { one: "One link saved", other: "{count} links saved" },
			blank: "",
		},
	},
	otherLocales: { "en-AU": {} },
});

describe("defineSurface", () => {
	it("keeps the purpose and the en-US tree", () => {
		assert.equal(sample.purpose, "A surface used only by these tests");
		assert.equal(sample.defaultMessages.page.heading, "Your reading list");
	});

	it("refuses a surface with no purpose", () => {
		assert.throws(() => defineSurface({ purpose: " ", defaultMessages: {}, otherLocales: { "en-AU": {} } }), /must state its purpose/);
	});

	it("refuses a key that holds a dot, since keys are dotted paths", () => {
		const messages = { "page.title": "Title" };
		assert.throws(
			() => defineSurface({ purpose: "Dots", defaultMessages: messages, otherLocales: { "en-AU": {} } }),
			/"page.title" under "" must be non-empty and contain no dot/,
		);
	});

	it("refuses a leaf that is neither a string nor a tree", () => {
		const messages = { page: { count: 3 } };
		assert.throws(
			// @ts-expect-error -- a number is not a message
			() => defineSurface({ purpose: "Numbers", defaultMessages: messages, otherLocales: { "en-AU": {} } }),
			/"page.count" must be a string or a nested tree/,
		);
	});

	it("refuses an empty leaf in a surface whose messages may not be empty", () => {
		assert.throws(
			() =>
				defineSurface({
					purpose: "Titles",
					nonEmpty: true,
					// @ts-expect-error -- an empty title is refused at compile time too
					defaultMessages: { action: { save: "" } },
					otherLocales: { "en-AU": {} },
				}),
			/en-US "action.save" must not be empty/,
		);
		assert.doesNotThrow(() =>
			defineSurface({
				purpose: "Titles",
				nonEmpty: true,
				defaultMessages: { action: { save: "Save" } },
				otherLocales: { "en-AU": {} },
			}),
		);
	});

	describe("another locale", () => {
		const defaultMessages = { page: { greeting: "Hello, {name}", title: "Title" } } as const;
		const define = (other: object) =>
			defineSurface({ purpose: "Locales", defaultMessages, otherLocales: { "en-AU": other } });

		it("takes an override over the en-US message", () => {
			const surface = define({ page: { greeting: "G'day, {name}" } });
			assert.equal(lookupMessage(surface.locales["en-AU"], "page.greeting"), "G'day, {name}");
		});

		it("inherits every key it does not override from en-US", () => {
			const surface = define({ page: { greeting: "G'day, {name}" } });
			assert.equal(lookupMessage(surface.locales["en-AU"], "page.title"), "Title");
			assert.deepEqual(define({}).locales["en-AU"], defaultMessages);
		});

		it("is refused when it adds a key", () => {
			assert.throws(() => define({ page: { extra: "X" } }), /en-AU "page" must have exactly the keys greeting, title/);
			assert.throws(() => define({ more: {} }), /en-AU "\(root\)"/);
		});

		it("is refused when it drops or renames a placeholder", () => {
			assert.throws(() => define({ page: { greeting: "G'day, {nme}" } }), /must use the placeholders \{name\}/);
		});

		it("is refused when a string becomes a tree or a tree a string", () => {
			assert.throws(() => define({ page: { greeting: { one: "a" } } }), /"page.greeting" must be a string/);
			assert.throws(() => define({ page: "Page" }), /"page" must be a nested tree/);
		});

		it("is refused at compile time when it adds a key or drops a placeholder", () => {
			type Other = LocaleOverrides<typeof defaultMessages>;
			// @ts-expect-error -- extra is not an en-US key
			const excess: Other = { page: { greeting: "G'day, {name}", extra: "X" } };
			// @ts-expect-error -- {name} is dropped
			const dropped: Other = { page: { greeting: "G'day, mate" } };
			const kept: Other = { page: { title: "" } };
			assert.ok([excess, dropped, kept, {} satisfies Other]);
		});
	});

	describe("a full translation", () => {
		const defaultMessages = { page: { greeting: "Hello, {name}", title: "Title" } } as const;
		const complete = { page: { greeting: "X {name}", title: "Y" } } as const;
		const full = (tree: object) => localeMessages({ locale: "jv", kind: "full", defaultTree: defaultMessages, tree });

		it("is kept as written when it holds every key", () => {
			assert.deepEqual(full(complete), complete);
		});

		it("is refused when it misses or adds a key, instead of showing English", () => {
			const keys = /jv "page" must have exactly the keys greeting, title/;
			assert.throws(() => full({ page: { greeting: "X {name}" } }), keys);
			assert.throws(() => full({ page: { ...complete.page, extra: "Z" } }), keys);
			assert.throws(() => full({}), /jv "\(root\)" must have exactly the keys page/);
		});

		it("is refused when it renames a placeholder", () => {
			assert.throws(
				() => full({ page: { greeting: "X {nme}", title: "Y" } }),
				/jv "page.greeting" must use the placeholders \{name\}/,
			);
		});

		it("is not asked of a spelling variant, which inherits en-US", () => {
			assert.deepEqual(
				localeMessages({ locale: "en-AU", kind: "spelling", defaultTree: defaultMessages, tree: {} }),
				defaultMessages,
			);
		});

		it("is what defineSurface expects of a locale that is not a spelling variant", () => {
			const otherLocales = { "en-AU": {}, "jv": complete } as const;
			const surface = defineSurface({ purpose: "Full", defaultMessages, otherLocales });
			const { t } = bindTranslator({ surface, localeOf: () => "jv" });
			assert.equal(t("page.greeting", { name: "Ada" }), "X Ada");
		});
	});

	it("refuses a surface that omits a supported locale", () => {
		assert.throws(
			// @ts-expect-error -- en-AU must be decided
			() => defineSurface({ purpose: "Missing", defaultMessages: { page: { title: "T" } }, otherLocales: {} }),
			/The surface "Missing" has no messages for en-AU/,
		);
	});

	it("refuses a locale that is supported but has no messages", () => {
		const surface = { ...sample, locales: {} };
		assert.throws(() => translator(surface, DEFAULT_LOCALE), /has no messages for en-US/);
	});
});

describe("translator", () => {
	const { t, tPlural } = translator(sample, DEFAULT_LOCALE);

	it("returns a message with no placeholders as written", () => {
		assert.equal(t("page.heading"), "Your reading list");
		assert.equal(t("page.blank"), "");
	});

	it("fills every placeholder", () => {
		assert.equal(t("page.greeting", { name: "Ada", count: 3 }), "Hello, Ada. You have 3 left.");
	});

	it("is checked at compile time", () => {
		// @ts-expect-error -- the key does not exist
		assert.throws(() => t("page.missing"), /No en-US message at "page.missing"/);
		// @ts-expect-error -- {name} is misspelled
		assert.throws(() => t("page.greeting", { nme: "Ada", count: 3 }), /takes the params \{count\}, \{name\}/);
		// @ts-expect-error -- a plural is read with tPlural
		assert.throws(() => t("page.articles"), /No en-US message at "page.articles"/);
	});

	it("picks the plural form with the locale's plural rules", () => {
		assert.equal(tPlural("page.articles", { count: 0, list: "All" }), "0 articles in All");
		assert.equal(tPlural("page.articles", { count: 1, list: "All" }), "1 article in All");
		assert.equal(tPlural("page.articles", { count: 2, list: "All" }), "2 articles in All");
	});

	it("passes a form only the params it uses", () => {
		assert.equal(tPlural("page.saved", { count: 1 }), "One link saved");
		assert.equal(tPlural("page.saved", { count: 4 }), "4 links saved");
	});

	it("refuses a param no form uses and a key that is not a plural", () => {
		// @ts-expect-error -- extra is no form's placeholder
		assert.throws(() => tPlural("page.saved", { count: 1, extra: "x" }), /takes the params \{count\}/);
		// @ts-expect-error -- heading is not a plural
		assert.throws(() => tPlural("page.heading", { count: 1 }), /No en-US plural message at "page.heading"/);
	});

	it("refuses a plural whose forms are not strings or miss the selected form", () => {
		const broken = defineSurface({
			purpose: "Broken plurals",
			defaultMessages: { page: { nested: { one: { deeper: "x" }, other: "y" }, partial: { other: "{count} items" } } },
			otherLocales: { "en-AU": {} },
		});
		const plural = translator(broken, DEFAULT_LOCALE).tPlural;
		// @ts-expect-error -- nested is not plural-shaped
		assert.throws(() => plural("page.nested", { count: 1 }), /The "one" form at "page.nested" must be a string/);
		// @ts-expect-error -- partial is not plural-shaped
		assert.throws(() => plural("page.partial", { count: 1 }), /No en-US "one" form at "page.partial"/);
	});
});

describe("bindTranslator", () => {
	const regional = defineSurface({
		purpose: "Regional spellings used only by these tests",
		defaultMessages: {
			page: {
				heading: "Choose a color",
				shared: "Saved",
				items: { one: "{count} favorite", other: "{count} favorites" },
			},
		},
		otherLocales: { "en-AU": { page: { heading: "Choose a colour", items: { other: "{count} favourites" } } } },
	});

	it("reads the locale on every call", () => {
		let locale: SupportedLocale = "en-US";
		const { t } = bindTranslator({ surface: regional, localeOf: () => locale });
		assert.equal(t("page.heading"), "Choose a color");
		locale = "en-AU";
		assert.equal(t("page.heading"), "Choose a colour");
		assert.equal(t("page.shared"), "Saved");
	});

	it("picks plural forms per locale", () => {
		let locale: SupportedLocale = "en-AU";
		const { tPlural } = bindTranslator({ surface: regional, localeOf: () => locale });
		assert.equal(tPlural("page.items", { count: 1 }), "1 favorite");
		assert.equal(tPlural("page.items", { count: 3 }), "3 favourites");
		locale = "en-US";
		assert.equal(tPlural("page.items", { count: 3 }), "3 favorites");
		assert.equal(tPlural("page.items", { count: 4 }), "4 favorites");
	});

	it("refuses a call in a locale the surface has no messages for", () => {
		const { t, tPlural } = bindTranslator({ surface: { ...regional, locales: {} }, localeOf: () => "en-AU" });
		assert.throws(() => t("page.heading"), /has no messages for en-AU/);
		assert.throws(() => tPlural("page.items", { count: 1 }), /has no messages for en-AU/);
	});
});

describe("lookupMessage", () => {
	it("finds nothing below a missing key or below a string", () => {
		const tree = { page: { heading: "Heading" } };
		assert.equal(lookupMessage(tree, "page.heading"), "Heading");
		assert.equal(lookupMessage(tree, "page.missing.deeper"), undefined);
		assert.equal(lookupMessage(tree, "page.heading.deeper"), undefined);
	});
});

describe("fill", () => {
	it("substitutes every occurrence and stringifies numbers", () => {
		assert.equal(fill("{a} and {a} make {b}", { a: "one", b: 2 }), "one and one make 2");
	});

	it("refuses missing and extra params", () => {
		assert.throws(() => fill("{a}", {}), /takes the params \{a\}, got \{\}/);
		assert.throws(() => fill("plain", { a: 1 }), /takes the params \{\}, got \{a\}/);
	});

	it("lists placeholders once each, sorted", () => {
		assert.deepEqual(placeholdersOf("{b} {a} {b}"), ["a", "b"]);
	});
});

describe("combineSurfaces", () => {
	const other = defineSurface({ purpose: "Another", defaultMessages: { footer: { link: "Help" } }, otherLocales: { "en-AU": {} } });
	const catalog = combineSurfaces({ sample, other });

	it("finds a string message by its dotted key", () => {
		assert.equal(catalog.findMessage({ locale: DEFAULT_LOCALE, key: "footer.link" }), "Help");
		assert.equal(catalog.findMessage({ locale: DEFAULT_LOCALE, key: "page.greeting" }), "Hello, {name}. You have {count} left.");
	});

	it("finds nothing for an unknown namespace, an unknown key or a plural", () => {
		assert.equal(catalog.findMessage({ locale: DEFAULT_LOCALE, key: "nowhere.link" }), undefined);
		assert.equal(catalog.findMessage({ locale: DEFAULT_LOCALE, key: "page.nowhere" }), undefined);
		assert.equal(catalog.findMessage({ locale: DEFAULT_LOCALE, key: "page.articles" }), undefined);
	});

	it("refuses two surfaces that share a page namespace", () => {
		const clash = defineSurface({ purpose: "Clash", defaultMessages: { footer: { other: "x" } }, otherLocales: { "en-AU": {} } });
		assert.throws(() => combineSurfaces({ other, clash }), /"footer" is defined by both other and clash/);
	});

	it("refuses a surface with no messages for the locale", () => {
		const empty = combineSurfaces({ other: { ...other, locales: {} } });
		assert.throws(() => empty.findMessage({ locale: DEFAULT_LOCALE, key: "footer.link" }), /other has no messages for en-US/);
	});
});
