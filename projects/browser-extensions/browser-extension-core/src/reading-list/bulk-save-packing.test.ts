import { Logger, noopLogger } from "@packages/logger";
import { degradeOversizedPages, packRequests, requestFor } from "./bulk-save-packing";
import type { BulkSavePage } from "./reading-list.types";

const logger = Logger.from(noopLogger);

function entryBytes(entry: object): number {
	return new TextEncoder().encode(JSON.stringify(entry)).length;
}

describe("requestFor", () => {
	it("writes keepPosition only on the entries that carry it", () => {
		const fields = requestFor([
			{ url: "https://example.com/a", title: "A", content: { bytes: new ArrayBuffer(2), mediaType: "text/html" }, keepPosition: true },
			{ url: "https://example.com/b" },
		]);

		expect(JSON.parse(fields.manifest ?? "")).toEqual([
			{ url: "https://example.com/a", title: "A", mediaType: "text/html", keepPosition: true },
			{ url: "https://example.com/b" },
		]);
	});
});

describe("packRequests", () => {
	it("counts keepPosition in a page's cost", () => {
		const unflagged: BulkSavePage[] = [{ url: "https://example.com/a" }, { url: "https://example.com/b" }];
		const maxBytes = entryBytes({ url: "https://example.com/a" }) * 2;

		expect(packRequests(unflagged, { maxItems: 20, maxBytes })).toHaveLength(1);
		expect(
			packRequests(
				unflagged.map((page) => ({ ...page, keepPosition: true })),
				{ maxItems: 20, maxBytes },
			),
		).toHaveLength(2);
	});
});

describe("degradeOversizedPages", () => {
	const content = { bytes: new ArrayBuffer(64), mediaType: "text/html" };

	it("keeps keepPosition on a page sent link-only for its size", () => {
		const degraded = degradeOversizedPages({
			pages: [{ url: "https://example.com/a", title: "A", content, keepPosition: true }],
			limits: { maxItems: 20, maxBytes: 32, requestBudget: 10_000 },
			logger,
		});

		expect(degraded.pages).toEqual([{ url: "https://example.com/a", title: "A", keepPosition: true }]);
		expect(degraded.tooBig).toEqual([{ url: "https://example.com/a", mb: 0 }]);
	});

	it("keeps keepPosition on a page sent link-only for the request budget", () => {
		const degraded = degradeOversizedPages({
			pages: [{ url: "https://example.com/a", title: "A", content, keepPosition: true }],
			limits: { maxItems: 20, maxBytes: 10_000, requestBudget: 100 },
			logger,
		});

		expect(degraded.pages).toEqual([{ url: "https://example.com/a", title: "A", keepPosition: true }]);
	});

	it("keeps keepPosition on a page whose title is dropped", () => {
		const title = "T".repeat(200);
		const degraded = degradeOversizedPages({
			pages: [{ url: "https://example.com/a", title, keepPosition: true }],
			limits: { maxItems: 20, maxBytes: 10_000, requestBudget: entryBytes({ url: "https://example.com/a", keepPosition: true }) },
			logger,
		});

		expect(degraded.pages).toEqual([{ url: "https://example.com/a", keepPosition: true }]);
	});
});
