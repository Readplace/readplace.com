import { toFetchHeaders } from "./fetch-headers";

describe("toFetchHeaders", () => {
	it("keeps each value of a header the browser joined with newlines", () => {
		const headers = toFetchHeaders({ "content-type": "text/html", "set-cookie": "a=1\nb=2" });

		expect([...headers]).toEqual([
			["content-type", "text/html"],
			["set-cookie", "a=1"],
			["set-cookie", "b=2"],
		]);
	});
});
