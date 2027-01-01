import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { ALL_SURFACES } from "./all-surfaces";
import type { FullTranslationLocale } from "./locale";

const TRANSLATED_FROM = {} satisfies Record<FullTranslationLocale, Record<keyof typeof ALL_SURFACES, string>>;

describe("the English a full translation was written from", () => {
	it("has not changed since each locale was translated", () => {
		const english = Object.fromEntries(
			Object.entries(ALL_SURFACES).map(([name, surface]) => [
				name,
				createHash("sha256").update(JSON.stringify(surface.defaultMessages)).digest("hex"),
			]),
		);
		for (const [locale, hashes] of Object.entries(TRANSLATED_FROM)) {
			assert.deepEqual(hashes, english, `${locale} was translated from another English text`);
		}
	});
});
