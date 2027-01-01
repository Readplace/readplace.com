import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { ALL_SURFACES } from "./all-surfaces";
import type { FullTranslationLocale } from "./locale";

const TRANSLATED_FROM = {} satisfies Record<FullTranslationLocale, Record<keyof typeof ALL_SURFACES, string>>;

describe("full translations", () => {
	it("were made from the English each surface holds now", () => {
		const englishHashes = Object.fromEntries(
			Object.entries(ALL_SURFACES).map(([name, surface]) => [
				name,
				createHash("sha256").update(JSON.stringify(surface.defaultMessages)).digest("hex"),
			]),
		);
		for (const [locale, hashes] of Object.entries(TRANSLATED_FROM)) {
			assert.deepEqual(hashes, englishHashes, `${locale} was translated from older English`);
		}
	});
});
