import { substackLinkDestination } from "./substack-link";

function encodePart(payload: unknown): string {
	return Buffer.from(JSON.stringify(payload)).toString("base64url");
}

describe("substackLinkDestination", () => {
	it("decodes the destination carried by a redirect link", () => {
		const destination = "https://garden.example/p/pruning?utm_campaign=email-share";
		const href = `https://substack.com/redirect/2/${encodePart({ e: destination })}.signature?r=1`;

		expect(substackLinkDestination(href)?.href).toBe(destination);
	});

	it("decodes a redirect link on a subdomain, before its fragment", () => {
		const href = `https://open.substack.com/redirect/2/${encodePart({ e: "https://garden.example/" })}#top`;

		expect(substackLinkDestination(href)?.href).toBe("https://garden.example/");
	});

	it("skips the parts that carry no destination", () => {
		const parts = [
			"not-json",
			encodePart(null),
			encodePart({ alg: "none" }),
			encodePart({ e: 7 }),
			encodePart({ e: "https://garden.example/found" }),
			encodePart({ e: "https://garden.example/later" }),
		];

		expect(
			substackLinkDestination(`https://substack.com/redirect/2/${parts.join(".")}`)?.href,
		).toBe("https://garden.example/found");
	});

	it("reads a redirect link with no decodable part as itself", () => {
		const href = "https://substack.com/redirect/2/not-json.signature";

		expect(substackLinkDestination(href)?.href).toBe(href);
	});

	it.each([
		"https://open.substack.com/pub/garden/p/pruning?utm_source=post-email-title",
		"https://substack.com/redirect/4b1d?j=token",
		"https://garden.example/p/pruning",
	])("reads %s as itself", (href) => {
		expect(substackLinkDestination(href)?.href).toBe(href);
	});

	it("has no destination for a link that is not an absolute URL", () => {
		expect(substackLinkDestination("/p/pruning")).toBe(undefined);
	});

	it("has no destination when the decoded destination is not an absolute URL", () => {
		expect(
			substackLinkDestination(`https://substack.com/redirect/2/${encodePart({ e: "pruning" })}`),
		).toBe(undefined);
	});
});
