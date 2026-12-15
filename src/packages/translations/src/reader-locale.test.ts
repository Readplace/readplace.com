import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { defineSurface } from "./define-surface";
import { DEFAULT_LOCALE } from "./locale";
import { currentReaderLocale, readerTranslator, withReaderLocale } from "./reader-locale";

const regional = defineSurface({
	purpose: "A regional surface used only by these tests",
	defaultMessages: { page: { heading: "Pick a color", title: "Title" } },
	otherLocales: { "en-AU": { page: { heading: "Pick a colour" } } },
});

describe("currentReaderLocale", () => {
	it("answers the default outside a scope", () => {
		assert.equal(currentReaderLocale(), DEFAULT_LOCALE);
	});

	it("answers the scope's locale inside one and returns what the scope returns", () => {
		assert.equal(
			withReaderLocale("en-AU", () => currentReaderLocale()),
			"en-AU",
		);
	});

	it("answers the innermost scope, then the outer one again", () => {
		const seen = withReaderLocale("en-AU", () => [
			currentReaderLocale(),
			withReaderLocale("en-US", () => currentReaderLocale()),
			currentReaderLocale(),
		]);
		assert.deepEqual(seen, ["en-AU", "en-US", "en-AU"]);
	});

	it("keeps the scope across an await", async () => {
		const seen = await withReaderLocale("en-AU", async () => {
			await setImmediate();
			return currentReaderLocale();
		});
		assert.equal(seen, "en-AU");
		assert.equal(currentReaderLocale(), DEFAULT_LOCALE);
	});
});

describe("readerTranslator", () => {
	const { t } = readerTranslator(regional);

	it("answers en-US outside a scope", () => {
		assert.equal(t("page.heading"), "Pick a color");
	});

	it("answers the override inside an en-AU scope and inherits the rest", () => {
		assert.equal(
			withReaderLocale("en-AU", () => t("page.heading")),
			"Pick a colour",
		);
		assert.equal(
			withReaderLocale("en-AU", () => t("page.title")),
			"Title",
		);
	});
});
