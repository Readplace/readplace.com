import assert from "node:assert/strict";
import { isDeferrableTransportFailure } from "./tier-1-transport-failure";

const timeout = Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });

describe("isDeferrableTransportFailure", () => {
	const cases: Array<{ name: string; failure: { reason: string; cause?: unknown }; expected: boolean }> = [
		{ name: "a fetch that timed out", failure: { reason: "crawl-failed", cause: timeout }, expected: true },
		{ name: "a fetch that failed without a transport cause", failure: { reason: "crawl-failed", cause: undefined }, expected: false },
		{ name: "a parse failure", failure: { reason: "no-readable-content", cause: timeout }, expected: false },
	];

	for (const { name, failure, expected } of cases) {
		it(`reads ${expected} for ${name}`, () => {
			assert.equal(isDeferrableTransportFailure(failure), expected);
		});
	}
});
