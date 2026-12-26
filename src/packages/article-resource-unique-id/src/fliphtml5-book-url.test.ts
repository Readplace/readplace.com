import assert from "node:assert/strict";
import { toFlipHtml5BookUrl } from "./fliphtml5-book-url";

describe("toFlipHtml5BookUrl", () => {
	it.each([
		"https://online.fliphtml5.com/abcde/fghi/",
		"https://online.fliphtml5.com/abcde/fghi",
		"https://online.fliphtml5.com/abcde/fghi/#p=12",
	])("saves the page-image viewer link %s as the book's public page, which holds its text", (url) => {
		assert.equal(toFlipHtml5BookUrl(url), "https://fliphtml5.com/abcde/fghi/");
	});

	it.each([
		"not a url",
		"https://fliphtml5.com/abcde/fghi/",
		"http://online.fliphtml5.com/abcde/fghi/",
		"https://online.fliphtml5.com:8443/abcde/fghi/",
		"https://user@online.fliphtml5.com/abcde/fghi/",
		"https://:pw@online.fliphtml5.com/abcde/fghi/",
		"https://online.fliphtml5.com/abcde/fghi/?page=2",
		"https://online.fliphtml5.com/abcde/",
		"https://online.fliphtml5.com/abcde/fghi/files/shot.jpg",
		"https://online.fliphtml5.com.example/abcde/fghi/",
	])("leaves %s as it is", (url) => {
		assert.equal(toFlipHtml5BookUrl(url), url);
	});
});
