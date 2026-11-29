import { declaredNewsletterImageSize, isCompactNewsletterImage, newsletterImageBox } from "./newsletter-image-size";

describe("declaredNewsletterImageSize", () => {
	it.each([
		[{ width: "22", height: "22" }, "22x22"],
		[{ width: " 600 ", height: "1200" }, "600x1200"],
		[{ width: "4096", height: "2400" }, "4096x2400"],
		[{ width: "120", height: "10" }, "120x10"],
		[{ width: "600", height: undefined }, "600x"],
		[{ width: "600", height: "auto" }, "600x"],
		[{ width: "600", height: "0" }, "600x"],
		[{ width: "600", height: "50%" }, "600x"],
		[{ width: "600", height: null }, "600x"],
		[{ width: undefined, height: "40" }, "x40"],
		[{ width: "auto", height: "256" }, "x256"],
		[{ width: "2O", height: "40" }, "x40"],
	])("reads %j as %s", (hints, expected) => {
		expect(declaredNewsletterImageSize(hints)).toBe(expected);
	});

	it.each([
		{ width: "1", height: "99999" },
		{ width: "4097", height: "100" },
		{ width: "100", height: "2401" },
		{ width: "121", height: "10" },
		{ width: "10", height: "121" },
		{ width: "5000", height: undefined },
		{ width: undefined, height: "257" },
		{ width: undefined, height: "1200" },
		{ width: "0", height: "0" },
		{ width: "100%", height: "auto" },
		{ width: undefined, height: undefined },
		{ width: "22px", height: "22.5" },
	])("leaves %j to intrinsic sizing", (hints) => {
		expect(declaredNewsletterImageSize(hints)).toBeUndefined();
	});
});

describe("newsletterImageBox", () => {
	it.each([
		["22x22", "--reader-declared-width:22px;--reader-declared-ratio:22 / 22"],
		["600x1200", "--reader-declared-width:600px;--reader-declared-ratio:600 / 1200"],
		["600x", "--reader-declared-width:600px"],
		["x40", "--reader-declared-height:40px"],
	])("turns %s into its box", (stored, style) => {
		expect(newsletterImageBox(stored)).toEqual({ attribute: stored, style });
	});

	it.each([undefined, "", "x", "1x9999", "x300", "5000x", "0x5", "22x22;position:fixed", " 22x22", "022x22"])(
		"refuses %j",
		(stored) => {
			expect(newsletterImageBox(stored)).toBeUndefined();
		},
	);
});

describe("isCompactNewsletterImage", () => {
	it.each([
		["22x22", true],
		["32x32", true],
		["32x33", false],
		["33x32", false],
		["22x", false],
		["x22", false],
		["1x9999", false],
		[undefined, false],
	])("reads %j as compact %s", (stored, expected) => {
		expect(isCompactNewsletterImage(stored)).toBe(expected);
	});
});
