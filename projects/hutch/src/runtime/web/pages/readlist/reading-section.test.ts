import express from "express";
import request from "supertest";
import { useLoopbackServer } from "@packages/web-test-harness";
import { readingSectionOf, returnInReadingSection } from "./reading-section";

const serve = useLoopbackServer();

async function returnFrom(input: { page: string | undefined; returnPath: string }) {
	const app = express();
	app.post("/", (req, res) => {
		res.json({ section: readingSectionOf(req), returnPath: returnInReadingSection(req, input.returnPath) });
	});
	const post = request(serve(app)).post("/");
	if (input.page !== undefined) post.set("HX-Current-URL", input.page);
	return (await post).body;
}

describe("the section a reader is in when a form is sent", () => {
	it.each([
		{
			from: "a section of the same reader",
			page: "https://reader.example/queue/abc/view?platform=ios&section=7&utm_source=reader",
			returnPath: "/queue/abc/view?platform=ios",
			expected: { section: 7, returnPath: "/queue/abc/view?platform=ios&section=7" },
		},
		{
			from: "a section scrolled to after the form was rendered",
			page: "https://reader.example/queue/abc/view?section=3",
			returnPath: "/queue/abc/view?section=1&queue=books",
			expected: { section: 3, returnPath: "/queue/abc/view?section=3&queue=books" },
		},
		{
			from: "a page without sections",
			page: "https://reader.example/queue/abc/view?platform=ios",
			returnPath: "/queue/abc/view?platform=ios",
			expected: { returnPath: "/queue/abc/view?platform=ios" },
		},
		{
			from: "another page",
			page: "https://reader.example/queue/other/view?section=4",
			returnPath: "/queue/abc/view",
			expected: { section: 4, returnPath: "/queue/abc/view" },
		},
		{
			from: "an address that does not parse",
			page: "http://[",
			returnPath: "/queue/abc/view",
			expected: { returnPath: "/queue/abc/view" },
		},
		{
			from: "a form sent without a script",
			page: undefined,
			returnPath: "/queue/abc/view",
			expected: { returnPath: "/queue/abc/view" },
		},
	])("returns from $from", async ({ page, returnPath, expected }) => {
		expect(await returnFrom({ page, returnPath })).toEqual(expected);
	});
});
