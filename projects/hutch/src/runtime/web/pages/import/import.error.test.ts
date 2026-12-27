import { importErrorMessageMapping } from "./import.error";
import { withReaderLocale } from "@packages/translations/reader-locale";

describe("importErrorMessageMapping", () => {
	it("returns undefined when error_code is absent", () => {
		expect(importErrorMessageMapping({})).toBeUndefined();
	});

	it("returns undefined when error_code is not a string", () => {
		expect(importErrorMessageMapping({ error_code: 42 })).toBeUndefined();
	});

	it("returns undefined for an unknown error code", () => {
		expect(importErrorMessageMapping({ error_code: "save_failed" })).toBeUndefined();
	});

	it("maps import_too_large to the 4.5 MB / contact fallback message", () => {
		expect(importErrorMessageMapping({ error_code: "import_too_large" })).toBe(
			"That file is too large. The limit is 4.5 MB — split the export into smaller files and import them one at a time.",
		);
	});

	it("maps import_is_book to the message that points at the book upload page", () => {
		expect(importErrorMessageMapping({ error_code: "import_is_book" })).toBe(
			"That file is an EPUB book, not a list of links. Upload it from the book upload page.",
		);
	});

	it("maps import_no_urls to the no-links message", () => {
		expect(importErrorMessageMapping({ error_code: "import_no_urls" })).toBe(
			"We couldn't find any links in that file.",
		);
	});

	it("maps import_session_not_found to the expired-session message", () => {
		expect(importErrorMessageMapping({ error_code: "import_session_not_found" })).toBe(
			"That import session has expired. Please upload the file again.",
		);
	});

	it("maps import_url_invalid to the private-network message", () => {
		expect(importErrorMessageMapping({ error_code: "import_url_invalid" })).toBe(
			"That URL can't be crawled — Readplace blocks private-network and non-http(s) addresses.",
		);
	});

	it("maps import_url_fetch_failed to the can't-fetch message", () => {
		expect(importErrorMessageMapping({ error_code: "import_url_fetch_failed" })).toBe(
			"Readplace couldn't fetch that link. The site returned an error, or it might be down, slow or blocking automated requests. Check the link and try again. If it's a web page, you can also save its HTML and use the upload tab.",
		);
	});

	it("maps import_url_unsupported to the not-a-page-or-feed message", () => {
		expect(importErrorMessageMapping({ error_code: "import_url_unsupported" })).toBe(
			"Readplace couldn't read that link as a web page or a feed. Paste a link to an article index, a newsletter web view, or an RSS or Atom feed.",
		);
	});

	it("maps import_url_too_large to the too-large message", () => {
		expect(importErrorMessageMapping({ error_code: "import_url_too_large" })).toBe(
			"That page or feed is too large to scan for links. The limit is 5.2 MB. Paste a link to a smaller page or feed.",
		);
	});

	it("maps import_url_no_links to the from-url no-links message", () => {
		expect(importErrorMessageMapping({ error_code: "import_url_no_links" })).toBe(
			"Readplace found no links to save on that page or in that feed. Paste a link to another page or feed.",
		);
	});

	it("reads the message in the reader's locale, which en-AU inherits from en-US", () => {
		expect(withReaderLocale("en-AU", () => importErrorMessageMapping({ error_code: "import_no_urls" }))).toBe(
			"We couldn't find any links in that file.",
		);
	});
});
