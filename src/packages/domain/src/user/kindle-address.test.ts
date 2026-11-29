import { KindleAddressSchema } from "./kindle-address";

describe("KindleAddressSchema", () => {
	it("accepts an address on each Send to Kindle domain in any case, trimmed and lower-cased", () => {
		expect(KindleAddressSchema.parse("  Reader_42@Kindle.COM ")).toBe("reader_42@kindle.com");
		expect(KindleAddressSchema.parse("Reader_42@FREE.kindle.com")).toBe("reader_42@free.kindle.com");
	});

	it("refuses an address on any other domain, including a look-alike", () => {
		expect(KindleAddressSchema.safeParse("reader@gmail.com").success).toBe(false);
		expect(KindleAddressSchema.safeParse("reader@kindle.com.evil.example").success).toBe(false);
		expect(KindleAddressSchema.safeParse("reader@notkindle.com").success).toBe(false);
	});

	it("refuses a display name, several addresses and an empty value", () => {
		expect(KindleAddressSchema.safeParse("Reader <reader@kindle.com>").success).toBe(false);
		expect(KindleAddressSchema.safeParse("a@kindle.com, b@kindle.com").success).toBe(false);
		expect(KindleAddressSchema.safeParse("a@kindle.com;b@kindle.com").success).toBe(false);
		expect(KindleAddressSchema.safeParse("   ").success).toBe(false);
	});
});
