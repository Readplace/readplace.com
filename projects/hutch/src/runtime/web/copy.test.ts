import assert from "node:assert/strict";
import { DEFAULT_LOCALE } from "@packages/translations";
import { collectTemplates, findCopyViolations, helperKeyOf } from "@packages/translations/copy-checker";
import { WEB_CATALOG } from "@packages/translations/web-catalog";

const MIGRATED_DIRECTORIES: readonly string[] = [
	"auth",
	"oauth",
	"onboarding",
	"pages/account",
	"pages/age-lock",
	"pages/export",
	"pages/highlights",
	"pages/import",
	"pages/install",
	"pages/integrations",
	"pages/mcp",
	"pages/queue-digest-unsubscribe",
	"pages/reader",
	"pages/readlist",
	"pages/save",
	"pages/upload",
	"pages/view",
	"shared/article-body",
	"shared/crawl-estimate",
	"shared/download-guide",
	"shared/epub",
	"shared/feed-links",
	"shared/issue-links",
	"shared/next-read",
	"shared/past-reads",
	"shared/player",
	"shared/report-article",
	"shared/share-dialog",
	"shared/source-email-panel",
	"shared/upload-dropzone",
	"shared/wizard",
];

const EXEMPT_TOKENS: readonly string[] = ["Readplace", "https://", "Fayner Brack", "Proficient Pty Ltd"];

describe("user-facing copy", () => {
	it("comes from the translation files in every migrated directory", async () => {
		const templates = await collectTemplates({ root: __dirname, directories: MIGRATED_DIRECTORIES });
		const violations = findCopyViolations({
			templates,
			findMessage: (key) => WEB_CATALOG.findMessage({ locale: DEFAULT_LOCALE, key }),
			keyOf: helperKeyOf,
			exemptTokens: EXEMPT_TOKENS,
		});
		assert.deepEqual(violations, []);
	});
});
