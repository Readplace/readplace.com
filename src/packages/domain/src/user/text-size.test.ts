import { TEXT_SIZES, TextSizeSchema } from "./text-size";

describe("text size", () => {
	it("lists the sizes from small to largest", () => {
		expect(TEXT_SIZES).toEqual(["small", "default", "large", "extra-large", "largest"]);
		expect(TextSizeSchema.parse("extra-large")).toBe("extra-large");
	});
});
