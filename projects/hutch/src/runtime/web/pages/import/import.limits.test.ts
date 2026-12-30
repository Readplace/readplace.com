import { importLimits } from "./import.limits";

describe("importLimits()", () => {
	it("names the link cap with its thousands separator", () => {
		expect(importLimits().maxLinks).toBe("2,000");
	});

	it("floors the file cap to one decimal megabyte, so the page never promises more than the upload accepts", () => {
		expect(importLimits().maxFileSize).toBe("4.5 MB");
	});

	it("floors the page cap to one decimal megabyte", () => {
		expect(importLimits().maxPageSize).toBe("5.2 MB");
	});
});
