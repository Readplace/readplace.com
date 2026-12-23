import { emailLinkPageKey } from "./email-link-page-key";

const TOKEN = "0123456789abcdef0123456789abcdef01234567";
const TRACKING = `e=${TOKEN}&utm_source=org&utm_medium=email&utm_campaign=update`;
const PAGE = `https://www.org.example/written_submissions?${TRACKING}`;

describe("emailLinkPageKey", () => {
	it("gives the numbered NationBuilder links to one page the same key", () => {
		const keys = [1, 2, 7, 12].map((n) => emailLinkPageKey(`${PAGE}&n=${n}`));

		expect(new Set(keys)).toEqual(new Set([emailLinkPageKey(PAGE)]));
	});

	it("keeps NationBuilder redirects to different destinations apart", () => {
		expect(emailLinkPageKey(`https://www.org.example/r?u=first&${TRACKING}&n=8`)).not.toBe(
			emailLinkPageKey(`https://www.org.example/r?u=second&${TRACKING}&n=9`),
		);
	});

	it.each([
		{ shape: "no subscriber token", query: "utm_medium=email" },
		{ shape: "a token of another length", query: "e=abc123&utm_medium=email" },
		{ shape: "another medium", query: `e=${TOKEN}&utm_medium=social` },
		{ shape: "no medium", query: `e=${TOKEN}` },
	])("keeps n as part of the page with $shape", ({ query }) => {
		expect(emailLinkPageKey(`https://www.org.example/list?${query}&n=1`)).not.toBe(
			emailLinkPageKey(`https://www.org.example/list?${query}&n=2`),
		);
	});

	it("keeps a value of n that is not a counter", () => {
		expect(emailLinkPageKey(`${PAGE}&n=first`)).not.toBe(emailLinkPageKey(`${PAGE}&n=second`));
	});
});
