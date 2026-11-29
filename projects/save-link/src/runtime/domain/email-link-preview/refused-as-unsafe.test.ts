import { refusedAsUnsafe } from "./refused-as-unsafe";

const blockedAddress = Object.assign(new Error("Refusing to connect"), { code: "EBLOCKEDADDRESS" });

describe("refusedAsUnsafe", () => {
	it.each([
		["an unsafe-url refusal", { reason: "unsafe-url" }, true],
		["a blocked address at connect time", { reason: "crawl-failed", cause: blockedAddress }, true],
		["a blocked address wrapped in another error", { reason: "crawl-failed", cause: new Error("fetch failed", { cause: blockedAddress }) }, true],
		["a reset connection", { reason: "crawl-failed", cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }) }, false],
		["a failure with a text cause", { reason: "crawl-failed", cause: "socket closed" }, false],
		["a failure with no cause", { reason: "crawl-failed" }, false],
	])("%s", (_name, failure, expected) => {
		expect(refusedAsUnsafe(failure)).toBe(expected);
	});
});
