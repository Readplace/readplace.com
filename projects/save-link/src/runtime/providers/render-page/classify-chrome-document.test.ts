import { classifyChromeDocument } from "./classify-chrome-document";

describe("classifyChromeDocument", () => {
	it("renders a page the way every other browser's page is classified", () => {
		const page = { httpStatus: 200, headers: { "content-type": "text/html" }, html: "<article>Read me</article>", finalUrl: "https://example.test/story" };

		expect(classifyChromeDocument(page)).toEqual({ kind: "rendered", html: page.html, finalUrl: page.finalUrl, httpStatus: 200 });
		expect(classifyChromeDocument({ ...page, httpStatus: 403 })).toEqual({ kind: "blocked", httpStatus: 403 });
	});

	it("fails a PDF, because Chrome's viewer page holds none of its text", () => {
		const viewer = '<!DOCTYPE html><html style="height:100%;width:100%"><head></head><body style="background-color:rgb(40,40,40);"></body></html>';

		expect(classifyChromeDocument({ httpStatus: 200, headers: { "content-type": "application/pdf" }, html: viewer, finalUrl: "https://example.test/paper.pdf" })).toEqual({
			kind: "failed",
			detail: "main document is a PDF",
			httpStatus: 200,
		});
	});

	it("fails Chrome's own error page, which a page's redirect to a dead address leaves behind", () => {
		const errorPage = "<html><head><title>gone.example.test</title></head><body><h1>This site can’t be reached</h1><p>Check if there is a typo in gone.example.test.</p></body></html>";

		expect(classifyChromeDocument({ httpStatus: 200, headers: { "content-type": "text/html" }, html: errorPage, finalUrl: "chrome-error://chromewebdata/" })).toEqual({
			kind: "failed",
			detail: "Chrome ended on a chrome-error: page",
			httpStatus: 200,
		});
	});
});
