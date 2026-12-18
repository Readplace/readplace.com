import { BulkSaveJobIdSchema } from "../bulk-save-queue/bulk-save-job";
import { type BulkSaveRun, BulkSaveRunIdSchema, type RunLink } from "../bulk-save-run/bulk-save-run";
import { WindowIdSchema } from "../domain/window-id";
import { buildSaveAllView, routeToolbarOpen } from "./save-all-view";

type LiveState = Exclude<RunLink["state"], "skipped" | "failed">;

function link(url: string, state: LiveState, capture: RunLink["capture"] = "settled"): RunLink {
	return { url, state, jobId: BulkSaveJobIdSchema.parse(`job-${url}`), tooBigMb: null, capture, contentJobId: null };
}

function capturing(url: string): RunLink {
	return { url, state: "waiting", jobId: null, tooBigMb: null, capture: "pending", contentJobId: null };
}

function failed(url: string, unauthorized: boolean): RunLink {
	return { url, state: "failed", unauthorized, jobId: null, tooBigMb: null, capture: "settled", contentJobId: null };
}

function runWith(links: RunLink[], overrides: Partial<BulkSaveRun> = {}): BulkSaveRun {
	return {
		id: BulkSaveRunIdSchema.parse("6f1c2a4e-1d1b-4c55-9a77-0d5e3f2b8a10"),
		windowId: WindowIdSchema.parse(1),
		joinedIds: [],
		epoch: 0,
		revision: 1,
		phase: "running",
		links,
		clientSkips: [],
		notified: false,
		outcomeSeen: false,
		...overrides,
	};
}

function many(count: number, state: LiveState | "capturing", prefix: string, capture: RunLink["capture"] = "settled"): RunLink[] {
	return Array.from({ length: count }, (_v, index) => {
		const url = `https://example.com/${prefix}-${index}`;
		return state === "capturing" ? capturing(url) : link(url, state, capture);
	});
}

it("shows a single notice for a partial daily refusal alongside unrelated skip reasons", () => {
	const notice = {
		messages: [{ type: "warning" as const, content: { type: "text/html", body: "None left." } }],
		related: { title: "View plans", href: "https://readplace.com/choose" },
	};
	const skipped = { state: "skipped" as const, jobId: null, tooBigMb: null, capture: "settled" as const, contentJobId: null };
	const run = runWith([
		link("saved", "saved"),
		{ ...skipped, url: "a", code: "daily_save_limit", message: "Limit reached." },
		{ ...skipped, url: "b", code: "invalid", message: "Invalid URL" },
	], { phase: "finished", notice });
	const view = buildSaveAllView({ provisionalCount: null, run });
	expect(view.notice).toEqual(notice);
	expect(view.detailLines).toEqual([{ kind: "skipped", text: "Invalid URL" }]);
});

describe("buildSaveAllView while saving", () => {
	it("reads 'Saving tabs…' with an empty, reserved count line on the click's own frame", () => {
		expect(buildSaveAllView({ provisionalCount: null, run: null })).toMatchObject({
			kind: "saving",
			title: "Saving tabs…",
			countLine: "",
			ariaBusy: true,
			revealPending: false,
		});
	});

	it("names the popup's own count before the background answers, still without a count line", () => {
		expect(buildSaveAllView({ provisionalCount: 28, run: null })).toMatchObject({ title: "Saving 28 tabs…", countLine: "" });
		expect(buildSaveAllView({ provisionalCount: 1, run: null }).title).toBe("Saving 1 tab…");
	});

	it("counts every tab as capturing just after the start, and reveals the hint and Continue", () => {
		const view = buildSaveAllView({ provisionalCount: 72, run: runWith(many(72, "capturing", "c")) });

		expect(view).toMatchObject({ title: "Saving 72 tabs…", countLine: "Sent 0 of 72 · Capturing 72", revealPending: true });
	});

	it("counts the tabs sent beside the ones still capturing", () => {
		const done = runWith([...many(69, "saved", "s"), ...many(3, "capturing", "c")]);
		const mixed = runWith([
			...many(40, "saved", "s"),
			...many(20, "saved", "r", "ready"),
			...many(9, "sending", "x"),
			...many(3, "capturing", "c"),
		]);

		expect(buildSaveAllView({ provisionalCount: 72, run: done }).countLine).toBe("Sent 69 of 72 · Capturing 3");
		expect(buildSaveAllView({ provisionalCount: 72, run: mixed }).countLine).toBe("Sent 40 of 72 · Capturing 3");
	});

	it("names what is still sending once nothing is capturing", () => {
		const run = runWith([...many(47, "saved", "s"), ...many(10, "waiting", "w"), ...many(15, "sending", "x")]);

		expect(buildSaveAllView({ provisionalCount: 72, run }).countLine).toBe("Sent 47 of 72 · Sending 25");
	});

	it("reads 'Sent M of M' once every tab is answered", () => {
		expect(buildSaveAllView({ provisionalCount: 72, run: runWith(many(72, "saved", "s")) }).countLine).toBe("Sent 72 of 72");
	});

	it("takes the count from a joined record over the popup's own", () => {
		expect(buildSaveAllView({ provisionalCount: 28, run: runWith(many(34, "capturing", "c")) }).title).toBe("Saving 34 tabs…");
	});
});

describe("buildSaveAllView once finished", () => {
	it("paints today's outcome, its detail lines and the readlist control", () => {
		const run = runWith(
			[link("https://example.com/pinned", "already-saved"), ...many(6, "saved", "open-tab"), failed("https://example.com/open-tab-6", false)],
			{ phase: "finished", clientSkips: [{ tabId: 10, reason: "Readplace's own pages aren't saved" }] },
		);

		expect(buildSaveAllView({ provisionalCount: 8, run })).toEqual({
			kind: "finished",
			title: "Tabs saved",
			countLine: "",
			ariaBusy: false,
			revealPending: false,
			summary: "Saved 6 · Already in readlist 1 · Skipped 1 · Failed 1",
			tooBig: null,
			detailLines: [
				{ kind: "failed", text: "Couldn't save https://example.com/open-tab-6" },
				{ kind: "skipped", text: "Readplace's own pages aren't saved" },
			],
			showReadlist: true,
		});
	});

	it("drops the readlist control when a 401 cut the run short after something landed", () => {
		const view = buildSaveAllView({
			provisionalCount: 2,
			run: runWith([link("https://example.com/a", "saved"), failed("https://example.com/b", true)], { phase: "finished" }),
		});

		expect([view.kind, view.title, view.showReadlist]).toEqual(["finished", "Not signed in", false]);
	});

	it("names the failed and signed-out outcomes by their kind", () => {
		expect(buildSaveAllView({ provisionalCount: 1, run: runWith([failed("https://example.com/a", false)], { phase: "finished" }) }).kind).toBe("failed");
		expect(buildSaveAllView({ provisionalCount: 1, run: runWith([failed("https://example.com/a", true)], { phase: "finished" }) }).kind).toBe("login");
	});
});

describe("routeToolbarOpen", () => {
	const active = runWith([link("https://example.com/a", "sending")], {
		clientSkips: [{ tabId: 5, reason: "x" }, { tabId: null, reason: "y" }],
	});

	function route(input: { runs: BulkSaveRun[]; url: string; tabId?: number; windowId?: number }) {
		return routeToolbarOpen({
			runs: input.runs,
			activeTab: { url: input.url, tabId: input.tabId, windowId: WindowIdSchema.parse(input.windowId ?? 1) },
		}).kind;
	}

	it("shows the live run for a tab it holds as a link or as a skipped tab", () => {
		expect(route({ runs: [active], url: "https://example.com/a", tabId: 1 })).toBe("follow");
		expect(route({ runs: [active], url: "https://readplace.com/queue", tabId: 5 })).toBe("follow");
	});

	it("shows the live run from a tab that is not a web page", () => {
		expect(route({ runs: [{ ...active, clientSkips: [] }], url: "chrome://settings", tabId: 5 })).toBe("follow");
	});

	it("saves singly from a web tab the run does not hold", () => {
		expect(route({ runs: [{ ...active, clientSkips: [] }], url: "https://example.com/elsewhere", tabId: 5 })).toBe("single-save");
	});

	it("saves any other tab, a tab in another window's run, or a tab once its run has finished", () => {
		expect(route({ runs: [active], url: "https://example.com/other", tabId: 2 })).toBe("single-save");
		expect(route({ runs: [active], url: "https://example.com/other" })).toBe("single-save");
		expect(route({ runs: [active], url: "https://example.com/a", windowId: 2 })).toBe("single-save");
		expect(route({ runs: [{ ...active, phase: "finished" }], url: "https://example.com/a" })).toBe("single-save");
		expect(route({ runs: [], url: "https://example.com/a" })).toBe("single-save");
	});
});
