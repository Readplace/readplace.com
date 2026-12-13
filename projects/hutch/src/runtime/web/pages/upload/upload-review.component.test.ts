import assert from "node:assert/strict";
import { UploadReviewPage } from "./upload-review.component";
import { withReaderLocale } from "@packages/translations/reader-locale";

describe("UploadReviewPage", () => {
	it("names a video upload as a video", () => {
		const page = UploadReviewPage({
			state: { view: "rejected", notice: "Refused.", uploadAgainUrl: "/upload" },
			uploadId: "upload-1",
			media: "video",
		});

		assert.equal(page.seo.title, "Upload a video — Readplace");
		assert.equal(page.seo.description, "Review an uploaded video before saving it to Readplace.");
		assert.match(page.content.html, /<h1 class="upload__title">Upload a video<\/h1>/);
	});

	it("names the upload in the reader's locale, which en-AU inherits from en-US", () => {
		const page = withReaderLocale("en-AU", () =>
			UploadReviewPage({
				state: { view: "rejected", notice: "Refused.", uploadAgainUrl: "/upload" },
				uploadId: "upload-1",
				media: "book",
			}),
		);

		assert.match(page.content.html, /<h1 class="upload__title">Upload a book<\/h1>/);
	});
});
