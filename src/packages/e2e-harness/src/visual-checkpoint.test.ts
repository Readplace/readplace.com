import assert from "node:assert/strict";
import type { Expect, Page, TestInfo } from "@playwright/test";
import {
	type VisualCheckpoint,
	captureCheckpoint,
	initCaptureCheckpoint,
	measuredBox,
} from "./visual-checkpoint";

type Box = { x: number; y: number; width: number; height: number };

type LocatorPlan = { count: number; boxes: (Box | null)[] };

type FakeElement = {
	computedTransform: string;
	style: { transform: string };
	getBoundingClientRect: () => Box;
};

type PagePlan = {
	locators: Record<string, LocatorPlan>;
	viewport: { width: number; height: number } | null;
	scroll: { x: number; y: number };
	pinned: Map<string, { textContent: string | null }>;
	pinnedAll?: Map<string, { textContent: string | null }[]>;
	elements?: Map<string, FakeElement>;
	buttonRoots?: Map<string, FakeButtonRoot[]>;
};

type FakeButton = { innerText: string; getBoundingClientRect: () => Box & { top: number; bottom: number } };

type FakeButtonRoot = { querySelectorAll: (selector: string) => { querySelectorAll: () => FakeButton[] }[] };

function fakeButton(input: { label: string; rect: Box }): FakeButton {
	return {
		innerText: ` ${input.label}\n`,
		getBoundingClientRect: () => ({ ...input.rect, top: input.rect.y, bottom: input.rect.y + input.rect.height }),
	};
}

function fakeButtonRoot(rows: FakeButton[][]): FakeButtonRoot {
	const containers = rows.map((buttons) => ({ querySelectorAll: () => buttons }));
	return { querySelectorAll: (selector) => (selector === "*" ? containers : []) };
}

function fakeElement(input: { rect: Box; computedTransform?: string }): FakeElement {
	return {
		computedTransform: input.computedTransform ?? "none",
		style: { transform: "" },
		getBoundingClientRect: () => input.rect,
	};
}

type ScreenshotOptions = Record<string, unknown>;

type LocatorFake = {
	count: () => Promise<number>;
	boundingBox: () => Promise<Box | null>;
	screenshot: (options: ScreenshotOptions) => Promise<Buffer>;
};

function createCheckpointPage(plan: PagePlan): {
	page: Page;
	calls: string[];
	locatorFor: (selector: string) => LocatorFake;
	imageCaptures: { source: string; options: ScreenshotOptions }[];
} {
	const calls: string[] = [];
	const imageCaptures: { source: string; options: ScreenshotOptions }[] = [];
	const locators = new Map<string, LocatorFake>();
	const windowStub = {
		scrollX: plan.scroll.x,
		scrollY: plan.scroll.y,
		scrollTo: (x: number, y: number) => {
			calls.push(`scrollTo:${x},${y}`);
		},
		getComputedStyle: (el: FakeElement) => ({ transform: el.computedTransform }),
	};
	const documentStub = {
		fonts: {
			forEach: (visit: (font: { family: string; status: string }) => void) => {
				visit({ family: "Inter", status: "loaded" });
			},
		},
		querySelector: (selector: string) =>
			plan.pinned.get(selector) ?? plan.elements?.get(selector) ?? null,
		querySelectorAll: (selector: string) =>
			plan.pinnedAll?.get(selector) ?? plan.buttonRoots?.get(selector) ?? [],
	};
	const inPage = <T>(run: () => T): T => {
		Reflect.set(globalThis, "window", windowStub);
		Reflect.set(globalThis, "document", documentStub);
		try {
			return run();
		} finally {
			Reflect.deleteProperty(globalThis, "window");
			Reflect.deleteProperty(globalThis, "document");
		}
	};
	const locatorFor = (selector: string): LocatorFake => {
		const known = locators.get(selector);
		if (known) return known;
		const locatorPlan = plan.locators[selector];
		assert.ok(locatorPlan, `no locator planned for "${selector}"`);
		let reads = 0;
		const locator: LocatorFake = {
			count: async () => {
				calls.push(`count:${selector}`);
				return locatorPlan.count;
			},
			boundingBox: async () => {
				calls.push(`boundingBox:${selector}`);
				const box = locatorPlan.boxes[Math.min(reads, locatorPlan.boxes.length - 1)];
				reads += 1;
				return box;
			},
			screenshot: async (options) => {
				calls.push(`capture:${selector}`);
				imageCaptures.push({ source: selector, options });
				return Buffer.from(`pixels of ${selector}`);
			},
		};
		locators.set(selector, locator);
		return locator;
	};
	const page = {
		evaluate: async (run: (arg: unknown) => unknown, arg?: unknown) => {
			calls.push("evaluate");
			return inPage(() => run(arg));
		},
		waitForFunction: async (predicate: (arg: unknown) => unknown, arg?: unknown) => {
			calls.push("waitForFunction");
			return inPage(() => predicate(arg));
		},
		locator: (selector: string) => {
			calls.push(`locator:${selector}`);
			return locatorFor(selector);
		},
		viewportSize: () => plan.viewport,
		screenshot: async (options: ScreenshotOptions) => {
			calls.push("capture:page");
			imageCaptures.push({ source: "page", options });
			return Buffer.from("pixels of the page");
		},
	};
	return { page: page as unknown as Page, calls, locatorFor, imageCaptures };
}

type AttachedImage = { name: string; body: Buffer | undefined; contentType: string | undefined };

function createTestInfoFake(): {
	testInfo: () => Pick<TestInfo, "attach" | "errors">;
	errors: TestInfo["errors"];
	attached: AttachedImage[];
} {
	const errors: TestInfo["errors"] = [];
	const attached: AttachedImage[] = [];
	const info: Pick<TestInfo, "attach" | "errors"> = {
		errors,
		attach: async (name, options) => {
			const body = options?.body;
			attached.push({
				name,
				body: typeof body === "string" ? Buffer.from(body) : body,
				contentType: options?.contentType,
			});
		},
	};
	return { testInfo: () => info, errors, attached };
}

function createExpectFake(
	calls: string[],
	comparison: { mismatchInto: TestInfo["errors"] | undefined } = { mismatchInto: undefined },
): {
	expect: Pick<Expect, "poll" | "soft">;
	screenshots: { target: unknown; name: string; options?: unknown }[];
	probeCount: () => number;
} {
	const screenshots: { target: unknown; name: string; options?: unknown }[] = [];
	let probes = 0;
	const expectFake = {
		poll: (probe: () => Promise<boolean>) => ({
			toBe: async (wanted: boolean) => {
				for (let attempt = 0; attempt < 10; attempt += 1) {
					probes += 1;
					if ((await probe()) === wanted) return;
				}
				throw new Error(`probe never settled on ${wanted}`);
			},
		}),
		soft: (target: unknown) => ({
			toHaveScreenshot: async (name: string, options?: unknown) => {
				calls.push(`screenshot:${name}`);
				screenshots.push({ target, name, options });
				comparison.mismatchInto?.push({ message: `${name} differs from its baseline` });
			},
		}),
	};
	return {
		expect: expectFake as unknown as Pick<Expect, "poll" | "soft">,
		screenshots,
		probeCount: () => probes,
	};
}

describe("measuredBox", () => {
	it("reports the laid-out geometry of the selector", async () => {
		const { page } = createCheckpointPage({
			locators: { ".card": { count: 1, boxes: [{ x: 8, y: 16, width: 320, height: 96 }] } },
			viewport: null,
			scroll: { x: 0, y: 0 },
			pinned: new Map(),
		});

		expect(await measuredBox(page, ".card")).toEqual({ x: 8, y: 16, width: 320, height: 96 });
	});

	it("rejects a selector the browser cannot measure", async () => {
		const { page } = createCheckpointPage({
			locators: { ".card": { count: 1, boxes: [null] } },
			viewport: null,
			scroll: { x: 0, y: 0 },
			pinned: new Map(),
		});

		await expect(measuredBox(page, ".card")).rejects.toThrow(
			'".card" must be laid out with a measurable bounding box',
		);
	});
});

describe("captureCheckpoint", () => {
	it("captures an element once its box stops moving, then restores the scroll", async () => {
		const clock = { textContent: "just now" };
		const card = fakeElement({ rect: { x: 0, y: 48, width: 320, height: 96 } });
		const { page, calls, locatorFor, imageCaptures } = createCheckpointPage({
			locators: {
				"[data-test-card]": {
					count: 1,
					boxes: [
						{ x: 0, y: 40, width: 320, height: 96 },
						{ x: 0, y: 48, width: 320, height: 96 },
						{ x: 0, y: 48, width: 320, height: 96 },
					],
				},
			},
			viewport: { width: 1280, height: 720 },
			scroll: { x: 24, y: 180 },
			pinned: new Map([["[data-test-clock]", clock]]),
			elements: new Map([["[data-test-card]", card]]),
		});
		const { expect: expectFake, screenshots, probeCount } = createExpectFake(calls);
		const checkpoint: VisualCheckpoint = {
			name: "queue-card",
			settled: async () => {
				calls.push("settled");
			},
			geometry: async () => {
				calls.push("geometry");
			},
			target: "[data-test-card]",
			capture: "element",
			pinnedText: [{ selector: "[data-test-clock]", text: "12 minutes ago" }],
		};

		const { testInfo, attached } = createTestInfoFake();

		await initCaptureCheckpoint({ expect: expectFake, testInfo })(page, checkpoint);

		expect(calls).toEqual([
			"settled",
			"evaluate",
			"waitForFunction",
			"locator:[data-test-card]",
			"count:[data-test-card]",
			"evaluate",
			"locator:[data-test-card]",
			"boundingBox:[data-test-card]",
			"locator:[data-test-card]",
			"boundingBox:[data-test-card]",
			"locator:[data-test-card]",
			"boundingBox:[data-test-card]",
			"geometry",
			"evaluate",
			"evaluate",
			"screenshot:queue-card.png",
			"capture:[data-test-card]",
			"evaluate",
			"scrollTo:24,180",
		]);
		expect(probeCount()).toBe(3);
		expect(clock.textContent).toBe("12 minutes ago");
		expect(card.style.transform).toBe("");
		expect(screenshots).toHaveLength(1);
		expect(screenshots[0].name).toBe("queue-card.png");
		expect(screenshots[0].target).toBe(locatorFor("[data-test-card]"));
		expect(screenshots[0].options).toBeUndefined();
		expect(imageCaptures).toEqual([
			{ source: "[data-test-card]", options: { animations: "disabled", caret: "hide", scale: "css" } },
		]);
		expect(attached).toEqual([
			{ name: "queue-card.png", body: Buffer.from("pixels of [data-test-card]"), contentType: "image/png" },
		]);
	});

	function beyondViewportPlan(input: {
		box: { x: number; y: number; width: number; height: number };
		viewport: { width: number; height: number } | null;
	}): PagePlan {
		return {
			locators: { "[data-test-article]": { count: 1, boxes: [input.box] } },
			viewport: input.viewport,
			scroll: { x: 0, y: 312 },
			pinned: new Map(),
			elements: new Map([["[data-test-article]", fakeElement({ rect: input.box })]]),
		};
	}

	function beyondViewportCheckpoint(calls: string[]): VisualCheckpoint {
		return {
			name: "article",
			settled: async () => {},
			geometry: async () => {
				calls.push("geometry");
			},
			target: "[data-test-article]",
			capture: "element",
			pinnedText: [],
		};
	}

	it("renders an element taller than the viewport through the capture path before measuring it, at the scroll the test left", async () => {
		const { page, calls, imageCaptures } = createCheckpointPage(
			beyondViewportPlan({ box: { x: 0, y: 64, width: 730, height: 1900 }, viewport: { width: 1280, height: 900 } }),
		);
		const { expect: expectFake, probeCount } = createExpectFake(calls);
		const { testInfo } = createTestInfoFake();

		await initCaptureCheckpoint({ expect: expectFake, testInfo })(page, beyondViewportCheckpoint(calls));

		expect(calls.slice(calls.indexOf("count:[data-test-article]") + 2)).toEqual([
			"locator:[data-test-article]",
			"boundingBox:[data-test-article]",
			"locator:[data-test-article]",
			"boundingBox:[data-test-article]",
			"capture:[data-test-article]",
			"evaluate",
			"scrollTo:0,312",
			"locator:[data-test-article]",
			"boundingBox:[data-test-article]",
			"locator:[data-test-article]",
			"boundingBox:[data-test-article]",
			"geometry",
			"evaluate",
			"evaluate",
			"screenshot:article.png",
			"capture:[data-test-article]",
			"evaluate",
			"scrollTo:0,312",
		]);
		expect(probeCount()).toBe(4);
		expect(imageCaptures).toEqual([
			{ source: "[data-test-article]", options: { animations: "disabled", caret: "hide", scale: "css" } },
			{ source: "[data-test-article]", options: { animations: "disabled", caret: "hide", scale: "css" } },
		]);
	});

	it("renders an element wider than the viewport through the capture path before measuring it", async () => {
		const { page, calls } = createCheckpointPage(
			beyondViewportPlan({ box: { x: 0, y: 64, width: 1400, height: 400 }, viewport: { width: 1280, height: 900 } }),
		);
		const { expect: expectFake } = createExpectFake(calls);
		const { testInfo } = createTestInfoFake();

		await initCaptureCheckpoint({ expect: expectFake, testInfo })(page, beyondViewportCheckpoint(calls));

		expect(calls.indexOf("capture:[data-test-article]")).toBeLessThan(calls.indexOf("geometry"));
	});

	it("renders an element through the capture path before measuring it when the browser has no fixed viewport", async () => {
		const { page, calls } = createCheckpointPage(
			beyondViewportPlan({ box: { x: 0, y: 64, width: 320, height: 96 }, viewport: null }),
		);
		const { expect: expectFake } = createExpectFake(calls);
		const { testInfo } = createTestInfoFake();

		await initCaptureCheckpoint({ expect: expectFake, testInfo })(page, beyondViewportCheckpoint(calls));

		expect(calls.indexOf("capture:[data-test-article]")).toBeLessThan(calls.indexOf("geometry"));
	});

	it("measures a page-from-top target taller than the viewport without an earlier capture", async () => {
		const { page, calls, imageCaptures } = createCheckpointPage(
			beyondViewportPlan({ box: { x: 0, y: 64, width: 730, height: 1900 }, viewport: { width: 1280, height: 900 } }),
		);
		const { expect: expectFake } = createExpectFake(calls);
		const { testInfo } = createTestInfoFake();

		await initCaptureCheckpoint({ expect: expectFake, testInfo })(page, {
			...beyondViewportCheckpoint(calls),
			capture: "page-from-top",
		});

		expect(calls.slice(0, calls.indexOf("geometry")).filter((call) => call.startsWith("capture:"))).toEqual([]);
		expect(imageCaptures.map((capture) => capture.source)).toEqual(["page"]);
	});

	it("attaches nothing for a capture that differs from its baseline, leaving the report to show the diff", async () => {
		const card = fakeElement({ rect: { x: 0, y: 48, width: 320, height: 96 } });
		const { page, calls, imageCaptures } = createCheckpointPage({
			locators: {
				"[data-test-card]": { count: 1, boxes: [{ x: 0, y: 48, width: 320, height: 96 }] },
			},
			viewport: { width: 1280, height: 720 },
			scroll: { x: 0, y: 0 },
			pinned: new Map(),
			elements: new Map([["[data-test-card]", card]]),
		});
		const { testInfo, errors, attached } = createTestInfoFake();
		const { expect: expectFake, screenshots } = createExpectFake(calls, { mismatchInto: errors });
		const checkpoint: VisualCheckpoint = {
			name: "queue-card",
			settled: async () => {},
			geometry: async () => {},
			target: "[data-test-card]",
			capture: "element",
			pinnedText: [],
		};

		await initCaptureCheckpoint({ expect: expectFake, testInfo })(page, checkpoint);

		expect(screenshots.map((shot) => shot.name)).toEqual(["queue-card.png"]);
		expect(errors).toEqual([{ message: "queue-card.png differs from its baseline" }]);
		expect(imageCaptures).toEqual([]);
		expect(attached).toEqual([]);
	});

	it("attaches a checkpoint's capture even when an earlier assertion in the test already failed", async () => {
		const card = fakeElement({ rect: { x: 0, y: 48, width: 320, height: 96 } });
		const { page, calls } = createCheckpointPage({
			locators: {
				"[data-test-card]": { count: 1, boxes: [{ x: 0, y: 48, width: 320, height: 96 }] },
			},
			viewport: { width: 1280, height: 720 },
			scroll: { x: 0, y: 0 },
			pinned: new Map(),
			elements: new Map([["[data-test-card]", card]]),
		});
		const { testInfo, errors, attached } = createTestInfoFake();
		errors.push({ message: "an earlier checkpoint differed" });
		const { expect: expectFake } = createExpectFake(calls);
		const checkpoint: VisualCheckpoint = {
			name: "queue-card",
			settled: async () => {},
			geometry: async () => {},
			target: "[data-test-card]",
			capture: "element",
			pinnedText: [],
		};

		await initCaptureCheckpoint({ expect: expectFake, testInfo })(page, checkpoint);

		expect(attached.map((image) => image.name)).toEqual(["queue-card.png"]);
	});

	it("tightens an element capture to the pixel budget the checkpoint asks for", async () => {
		const card = fakeElement({ rect: { x: 0, y: 48, width: 320, height: 96 } });
		const { page, calls } = createCheckpointPage({
			locators: {
				"[data-test-card]": { count: 1, boxes: [{ x: 0, y: 48, width: 320, height: 96 }] },
			},
			viewport: { width: 1280, height: 720 },
			scroll: { x: 0, y: 0 },
			pinned: new Map(),
			elements: new Map([["[data-test-card]", card]]),
		});
		const { expect: expectFake, screenshots } = createExpectFake(calls);
		const checkpoint: VisualCheckpoint = {
			name: "queue-card",
			settled: async () => {},
			geometry: async () => {},
			target: "[data-test-card]",
			capture: "element",
			pinnedText: [],
			maxDiffPixelRatio: 0,
		};

		await initCaptureCheckpoint({ expect: expectFake, testInfo: createTestInfoFake().testInfo })(page, checkpoint);

		expect(screenshots).toHaveLength(1);
		expect(screenshots[0].options).toEqual({ maxDiffPixelRatio: 0 });
	});

	it("clips a page-from-top capture to the viewport width and the target's lower edge", async () => {
		const { page, calls, imageCaptures } = createCheckpointPage({
			locators: {
				"[data-test-panel]": {
					count: 1,
					boxes: [{ x: 0, y: 10.2, width: 900, height: 30.4 }],
				},
			},
			viewport: { width: 1280, height: 720 },
			scroll: { x: 0, y: 0 },
			pinned: new Map(),
			elements: new Map([
				["[data-test-panel]", fakeElement({ rect: { x: 0, y: 10, width: 900, height: 30 } })],
			]),
		});
		const { expect: expectFake, screenshots } = createExpectFake(calls);
		const { testInfo, attached } = createTestInfoFake();
		const checkpoint: VisualCheckpoint = {
			name: "queue-top",
			settled: async () => {},
			geometry: async () => {},
			target: "[data-test-panel]",
			capture: "page-from-top",
			pinnedText: [],
		};

		await initCaptureCheckpoint({ expect: expectFake, testInfo })(page, checkpoint);

		expect(screenshots).toHaveLength(1);
		expect(screenshots[0].name).toBe("queue-top.png");
		expect(screenshots[0].target).toBe(page);
		expect(screenshots[0].options).toEqual({
			clip: { x: 0, y: 0, width: 1280, height: 41 },
		});
		expect(imageCaptures).toEqual([
			{
				source: "page",
				options: {
					clip: { x: 0, y: 0, width: 1280, height: 41 },
					animations: "disabled",
					caret: "hide",
					scale: "css",
				},
			},
		]);
		expect(attached).toEqual([
			{ name: "queue-top.png", body: Buffer.from("pixels of the page"), contentType: "image/png" },
		]);
	});

	it("tightens a page-from-top capture to the pixel budget the checkpoint asks for", async () => {
		const { page, calls } = createCheckpointPage({
			locators: {
				"[data-test-panel]": {
					count: 1,
					boxes: [{ x: 0, y: 10.2, width: 900, height: 30.4 }],
				},
			},
			viewport: { width: 1280, height: 720 },
			scroll: { x: 0, y: 0 },
			pinned: new Map(),
			elements: new Map([
				["[data-test-panel]", fakeElement({ rect: { x: 0, y: 10, width: 900, height: 30 } })],
			]),
		});
		const { expect: expectFake, screenshots } = createExpectFake(calls);
		const checkpoint: VisualCheckpoint = {
			name: "queue-top",
			settled: async () => {},
			geometry: async () => {},
			target: "[data-test-panel]",
			capture: "page-from-top",
			pinnedText: [],
			maxDiffPixelRatio: 0,
		};

		await initCaptureCheckpoint({ expect: expectFake, testInfo: createTestInfoFake().testInfo })(page, checkpoint);

		expect(screenshots).toHaveLength(1);
		expect(screenshots[0].options).toEqual({
			clip: { x: 0, y: 0, width: 1280, height: 41 },
			maxDiffPixelRatio: 0,
		});
	});

	function snapPlanFor(card: FakeElement): PagePlan {
		return {
			locators: {
				"[data-test-card]": { count: 1, boxes: [{ x: 8, y: 100.5, width: 320, height: 96 }] },
			},
			viewport: { width: 1280, height: 720 },
			scroll: { x: 0, y: 0 },
			pinned: new Map(),
			elements: new Map([["[data-test-card]", card]]),
		};
	}

	const snapCheckpoint: VisualCheckpoint = {
		name: "snapped-card",
		settled: async () => {},
		geometry: async () => {},
		target: "[data-test-card]",
		capture: "element",
		pinnedText: [],
	};

	it("snaps a fractionally-positioned target to whole pixels before the screenshot", async () => {
		const card = fakeElement({ rect: { x: 8, y: 100.5, width: 320, height: 96 } });
		const { page, calls } = createCheckpointPage(snapPlanFor(card));
		const { expect: expectFake, screenshots } = createExpectFake(calls);

		await initCaptureCheckpoint({ expect: expectFake, testInfo: createTestInfoFake().testInfo })(page, snapCheckpoint);

		expect(card.style.transform).toBe("translate(0px, 0.5px)");
		expect(screenshots).toHaveLength(1);
	});

	it("leaves a target that carries its own transform unsnapped", async () => {
		const card = fakeElement({
			rect: { x: 8, y: 100.5, width: 320, height: 96 },
			computedTransform: "matrix(1, 0, 0, 1, 4, 0)",
		});
		const { page, calls } = createCheckpointPage(snapPlanFor(card));
		const { expect: expectFake, screenshots } = createExpectFake(calls);

		await initCaptureCheckpoint({ expect: expectFake, testInfo: createTestInfoFake().testInfo })(page, snapCheckpoint);

		expect(card.style.transform).toBe("");
		expect(screenshots).toHaveLength(1);
	});

	it("rejects when the snap target has left the document", async () => {
		const card = fakeElement({ rect: { x: 8, y: 100.5, width: 320, height: 96 } });
		const plan = snapPlanFor(card);
		plan.elements = new Map();
		const { page, calls } = createCheckpointPage(plan);
		const { expect: expectFake } = createExpectFake(calls);

		await expect(initCaptureCheckpoint({ expect: expectFake, testInfo: createTestInfoFake().testInfo })(page, snapCheckpoint)).rejects.toThrow(
			'snap target "[data-test-card]" matched nothing',
		);
	});

	it("rejects a page-from-top capture when the browser has no fixed viewport", async () => {
		const { page, calls } = createCheckpointPage({
			locators: {
				"[data-test-panel]": { count: 1, boxes: [{ x: 0, y: 0, width: 900, height: 30 }] },
			},
			viewport: null,
			scroll: { x: 0, y: 0 },
			pinned: new Map(),
			elements: new Map([
				["[data-test-panel]", fakeElement({ rect: { x: 0, y: 0, width: 900, height: 30 } })],
			]),
		});
		const { expect: expectFake } = createExpectFake(calls);
		const checkpoint: VisualCheckpoint = {
			name: "viewportless",
			settled: async () => {},
			geometry: async () => {},
			target: "[data-test-panel]",
			capture: "page-from-top",
			pinnedText: [],
		};

		await expect(initCaptureCheckpoint({ expect: expectFake, testInfo: createTestInfoFake().testInfo })(page, checkpoint)).rejects.toThrow(
			'visual checkpoint "viewportless": capture "page-from-top" requires a fixed viewport to size the clip',
		);
	});

	it("rejects a target that matches nothing instead of capturing an empty screenshot", async () => {
		const { page } = createCheckpointPage({
			locators: { "[data-test-gone]": { count: 0, boxes: [] } },
			viewport: { width: 1280, height: 720 },
			scroll: { x: 0, y: 0 },
			pinned: new Map(),
		});
		const checkpoint: VisualCheckpoint = {
			name: "stale-target",
			settled: async () => {},
			geometry: async () => {},
			target: "[data-test-gone]",
			capture: "element",
			pinnedText: [],
		};

		await expect(captureCheckpoint(page, checkpoint)).rejects.toThrow(
			'visual checkpoint "stale-target": target "[data-test-gone]" matched 0 elements',
		);
	});

	it("pins the shell's signed-in email to a placeholder everywhere the header shows it", async () => {
		const email = { textContent: "worker-3-1789000000000@example.com" };
		const drawerEmail = { textContent: "worker-3-1789000000000@example.com" };
		const card = fakeElement({ rect: { x: 0, y: 48, width: 320, height: 96 } });
		const { page, calls } = createCheckpointPage({
			locators: {
				"[data-test-card]": { count: 1, boxes: [{ x: 0, y: 48, width: 320, height: 96 }] },
			},
			viewport: { width: 1280, height: 720 },
			scroll: { x: 0, y: 0 },
			pinned: new Map(),
			pinnedAll: new Map([["[data-test-nav-user-name]", [email, drawerEmail]]]),
			elements: new Map([["[data-test-card]", card]]),
		});
		const { expect: expectFake, screenshots } = createExpectFake(calls);
		const checkpoint: VisualCheckpoint = {
			name: "queue-card",
			settled: async () => {},
			geometry: async () => {},
			target: "[data-test-card]",
			capture: "element",
			pinnedText: [],
		};

		await initCaptureCheckpoint({ expect: expectFake, testInfo: createTestInfoFake().testInfo })(page, checkpoint);

		expect(email.textContent).toBe("reader@example.com");
		expect(drawerEmail.textContent).toBe("reader@example.com");
		expect(screenshots).toHaveLength(1);
	});

	it("leaves a display name in the header as rendered", async () => {
		const name = { textContent: "James Davis" };
		const drawerName = { textContent: "James Davis" };
		const card = fakeElement({ rect: { x: 0, y: 48, width: 320, height: 96 } });
		const { page, calls } = createCheckpointPage({
			locators: {
				"[data-test-card]": { count: 1, boxes: [{ x: 0, y: 48, width: 320, height: 96 }] },
			},
			viewport: { width: 1280, height: 720 },
			scroll: { x: 0, y: 0 },
			pinned: new Map(),
			pinnedAll: new Map([["[data-test-nav-user-name]", [name, drawerName]]]),
			elements: new Map([["[data-test-card]", card]]),
		});
		const { expect: expectFake, screenshots } = createExpectFake(calls);
		const checkpoint: VisualCheckpoint = {
			name: "queue-card",
			settled: async () => {},
			geometry: async () => {},
			target: "[data-test-card]",
			capture: "element",
			pinnedText: [],
		};

		await initCaptureCheckpoint({ expect: expectFake, testInfo: createTestInfoFake().testInfo })(page, checkpoint);

		expect([name.textContent, drawerName.textContent]).toEqual(["James Davis", "James Davis"]);
		expect(screenshots).toHaveLength(1);
	});

	it("rejects a pinned-text selector that matches nothing", async () => {
		const { page, calls } = createCheckpointPage({
			locators: {
				"[data-test-card]": { count: 1, boxes: [{ x: 0, y: 0, width: 320, height: 96 }] },
			},
			viewport: { width: 1280, height: 720 },
			scroll: { x: 0, y: 0 },
			pinned: new Map(),
		});
		const { expect: expectFake } = createExpectFake(calls);
		const checkpoint: VisualCheckpoint = {
			name: "stale-pin",
			settled: async () => {},
			geometry: async () => {},
			target: "[data-test-card]",
			capture: "element",
			pinnedText: [{ selector: "[data-test-clock]", text: "12 minutes ago" }],
		};

		await expect(initCaptureCheckpoint({ expect: expectFake, testInfo: createTestInfoFake().testInfo })(page, checkpoint)).rejects.toThrow(
			'pinned text selector "[data-test-clock]" matched nothing',
		);
	});

	function buttonRowPlan(rows: FakeButton[][]): PagePlan {
		return {
			locators: { "[data-test-cta]": { count: 1, boxes: [{ x: 0, y: 0, width: 1280, height: 72 }] } },
			viewport: { width: 1280, height: 720 },
			scroll: { x: 0, y: 0 },
			pinned: new Map(),
			elements: new Map([["[data-test-cta]", fakeElement({ rect: { x: 0, y: 0, width: 1280, height: 72 } })]]),
			buttonRoots: new Map([["[data-test-cta]", [fakeButtonRoot(rows)]]]),
		};
	}

	const ctaCheckpoint: VisualCheckpoint = {
		name: "view-cta",
		settled: async () => {},
		geometry: async () => {},
		target: "[data-test-cta]",
		capture: "element",
		pinnedText: [],
	};

	it("rejects a row whose buttons differ in height instead of capturing it", async () => {
		const { page, calls } = createCheckpointPage(
			buttonRowPlan([
				[
					fakeButton({ label: "Save to My Readlist", rect: { x: 300, y: 12, width: 220, height: 48 } }),
					fakeButton({ label: "Download EPUB", rect: { x: 760, y: 12, width: 220, height: 32 } }),
				],
			]),
		);
		const { expect: expectFake, screenshots } = createExpectFake(calls);

		await expect(
			initCaptureCheckpoint({ expect: expectFake, testInfo: createTestInfoFake().testInfo })(page, ctaCheckpoint),
		).rejects.toThrow(
			'visual checkpoint "view-cta": "Save to My Readlist" is 48px beside "Download EPUB" at 32px — buttons sharing a row share one size',
		);
		expect(screenshots).toEqual([]);
	});

	it("rejects a row whose shorter button comes first", async () => {
		const { page, calls } = createCheckpointPage(
			buttonRowPlan([
				[
					fakeButton({ label: "Paste another link", rect: { x: 300, y: 12, width: 220, height: 46 } }),
					fakeButton({ label: "Save to My Readlist", rect: { x: 760, y: 12, width: 220, height: 48 } }),
				],
			]),
		);
		const { expect: expectFake, screenshots } = createExpectFake(calls);

		await expect(
			initCaptureCheckpoint({ expect: expectFake, testInfo: createTestInfoFake().testInfo })(page, ctaCheckpoint),
		).rejects.toThrow(
			'visual checkpoint "view-cta": "Paste another link" is 46px beside "Save to My Readlist" at 48px — buttons sharing a row share one size',
		);
		expect(screenshots).toEqual([]);
	});

	it("captures a row whose buttons share one height to within a pixel", async () => {
		const { page, calls } = createCheckpointPage(
			buttonRowPlan([
				[
					fakeButton({ label: "Save to My Readlist", rect: { x: 300, y: 12, width: 220, height: 48 } }),
					fakeButton({ label: "Download EPUB", rect: { x: 760, y: 12, width: 220, height: 47 } }),
				],
			]),
		);
		const { expect: expectFake, screenshots } = createExpectFake(calls);

		await initCaptureCheckpoint({ expect: expectFake, testInfo: createTestInfoFake().testInfo })(page, ctaCheckpoint);

		expect(screenshots.map((shot) => shot.name)).toEqual(["view-cta.png"]);
	});

	it("captures buttons of different heights stacked flush, in either document order", async () => {
		const { page, calls } = createCheckpointPage(
			buttonRowPlan([
				[
					fakeButton({ label: "Open Gmail", rect: { x: 16, y: 12, width: 160, height: 40 } }),
					fakeButton({ label: "Copy", rect: { x: 16, y: 52, width: 80, height: 32 } }),
				],
				[
					fakeButton({ label: "Copy", rect: { x: 400, y: 52, width: 80, height: 32 } }),
					fakeButton({ label: "Open Gmail", rect: { x: 400, y: 12, width: 160, height: 40 } }),
				],
			]),
		);
		const { expect: expectFake, screenshots } = createExpectFake(calls);

		await initCaptureCheckpoint({ expect: expectFake, testInfo: createTestInfoFake().testInfo })(page, ctaCheckpoint);

		expect(screenshots.map((shot) => shot.name)).toEqual(["view-cta.png"]);
	});

	it("captures buttons of different heights that sit in separate rows of the target", async () => {
		const { page, calls } = createCheckpointPage(
			buttonRowPlan([
				[fakeButton({ label: "Save to My Readlist", rect: { x: 300, y: 12, width: 220, height: 48 } })],
				[fakeButton({ label: "Copy", rect: { x: 760, y: 12, width: 80, height: 32 } })],
			]),
		);
		const { expect: expectFake, screenshots } = createExpectFake(calls);

		await initCaptureCheckpoint({ expect: expectFake, testInfo: createTestInfoFake().testInfo })(page, ctaCheckpoint);

		expect(screenshots.map((shot) => shot.name)).toEqual(["view-cta.png"]);
	});

	it("captures a row beside a button that is not laid out", async () => {
		const { page, calls } = createCheckpointPage(
			buttonRowPlan([
				[
					fakeButton({ label: "Save to My Readlist", rect: { x: 300, y: -12, width: 220, height: 48 } }),
					fakeButton({ label: "Download EPUB", rect: { x: 0, y: 0, width: 0, height: 0 } }),
				],
			]),
		);
		const { expect: expectFake, screenshots } = createExpectFake(calls);

		await initCaptureCheckpoint({ expect: expectFake, testInfo: createTestInfoFake().testInfo })(page, ctaCheckpoint);

		expect(screenshots.map((shot) => shot.name)).toEqual(["view-cta.png"]);
	});
});
