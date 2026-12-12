import assert from "node:assert/strict";
import { join } from "node:path";
import { lookupMessage } from "@packages/translations";
import { collectTemplates, findCopyViolations, pathKeyOf } from "@packages/translations/copy-checker";
import { browserExtension } from "@packages/translations/browser-extension";

const SOURCE_ROOT = join(__dirname, "..", "..", "src");

const MIGRATED_DIRECTORIES: readonly string[] = ["popup"];

const EXEMPT_TOKENS: readonly string[] = ["Readplace"];

describe("user-facing copy", () => {
	it("comes from the translation files in every migrated directory", async () => {
		const templates = await collectTemplates({ root: SOURCE_ROOT, directories: MIGRATED_DIRECTORIES });
		const violations = findCopyViolations({
			templates,
			findMessage: (key) => {
				const message = lookupMessage(browserExtension.defaultMessages, key);
				return typeof message === "string" ? message : undefined;
			},
			keyOf: pathKeyOf,
			exemptTokens: EXEMPT_TOKENS,
		});
		assert.deepEqual(violations, []);
	});
});
