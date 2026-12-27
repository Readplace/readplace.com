import { GENERATED_CONTENT_OUTSIDE_A_REQUEST } from "@packages/domain/article";
import { UserIdSchema } from "@packages/domain/user";
import { HomeReadlistSlugSchema, ReadlistSlugSchema } from "@packages/domain/readlist";
import { newSelection, type BulkSelection, type SelectionSpec } from "../../../bulk-articles/selection";
import { buildBulkStatus } from "./bulk-status.component";

const reader = UserIdSchema.parse("reader-with-a-long-readlist");
const createdAt = new Date("2026-12-11T09:00:00.000Z");

function bulkJob(spec: Partial<SelectionSpec>, progress: Partial<BulkSelection>): BulkSelection {
	const everyUnreadArticle: SelectionSpec = { extent: "all", source: "all", status: "unread", page: 1, order: "desc", action: { kind: "remove" } };
	return { ...newSelection(reader, { ...everyUnreadArticle, ...spec }, createdAt), ...progress };
}

describe("bulk status progress", () => {
	it("stays hidden while the selection is still being counted and while it waits for confirmation", () => {
		const counting = buildBulkStatus(bulkJob({}, { state: "preparing", selected: 64 }));
		const waiting = buildBulkStatus(bulkJob({}, { state: "preview", selected: 64 }));

		expect(counting.progress.stateClass).toBe("bulk-status__progress--hidden");
		expect(waiting.progress.stateClass).toBe("bulk-status__progress--hidden");
	});

	it("counts completed and skipped articles against the selection while changes apply", () => {
		const { progress } = buildBulkStatus(bulkJob({}, { state: "running", selected: 23, completed: 11, skipped: 1 }));

		expect(progress).toEqual({
			stateClass: "bulk-status__progress--visible",
			percent: 52,
			processedLabel: "Processed 12 of 23",
			percentLabel: "52% complete",
		});
	});

	it("never reads 100% before the run reports that it finished", () => {
		const { progress } = buildBulkStatus(bulkJob({}, { state: "running", selected: 23, completed: 22, skipped: 1 }));

		expect(progress.percent).toBe(99);
		expect(progress.percentLabel).toBe("99% complete");
	});

	it("reads 100% once the run finished", () => {
		const { progress } = buildBulkStatus(bulkJob({}, { state: "completed", selected: 23, completed: 22, skipped: 1, restorable: 22 }));

		expect(progress.percent).toBe(100);
		expect(progress.processedLabel).toBe("Processed 23 of 23");
	});

	it("counts the removals already handled against every removal while a restore runs", () => {
		const { progress } = buildBulkStatus(bulkJob({}, { state: "restoring", selected: 23, completed: 22, skipped: 1, restorable: 11, restoredCount: 10 }));

		expect(progress.percent).toBe(50);
		expect(progress.processedLabel).toBe("Processed 11 of 22");
	});

	it("reads 100% once the restore finished", () => {
		const { progress } = buildBulkStatus(bulkJob({}, { state: "restored", selected: 23, completed: 22, skipped: 2, restorable: 0, restoredCount: 21 }));

		expect(progress.percent).toBe(100);
		expect(progress.processedLabel).toBe("Processed 22 of 22");
	});

	it("keeps the progress of the phase that failed", () => {
		const whileApplying = buildBulkStatus(bulkJob({}, { state: "failed", failedState: "running", selected: 10, completed: 1, failed: 9 }));
		const whileRestoring = buildBulkStatus(bulkJob({}, { state: "failed", failedState: "restoring", selected: 10, completed: 10, restorable: 4, restoredCount: 6, failed: 4 }));

		expect(whileApplying.progress.processedLabel).toBe("Processed 1 of 10");
		expect(whileApplying.progress.percent).toBe(10);
		expect(whileRestoring.progress.processedLabel).toBe("Processed 6 of 10");
		expect(whileRestoring.progress.percent).toBe(60);
	});

	it("stays hidden for a failure that has no applied work to measure", () => {
		const whileCounting = buildBulkStatus(bulkJob({}, { state: "failed", failedState: "preparing", selected: 5 }));
		const withoutARecordedPhase = buildBulkStatus(bulkJob({}, { state: "failed", selected: 3, completed: 1, failed: 2 }));
		const withNothingSelected = buildBulkStatus(bulkJob({}, { state: "failed", failedState: "running", selected: 0 }));

		expect(whileCounting.progress.stateClass).toBe("bulk-status__progress--hidden");
		expect(withoutARecordedPhase.progress.stateClass).toBe("bulk-status__progress--hidden");
		expect(withNothingSelected.progress.stateClass).toBe("bulk-status__progress--hidden");
	});
});

describe("bulk status counters", () => {
	it("adds the restore counters to a removal, the only action that can be restored", () => {
		const removal = buildBulkStatus(bulkJob({ action: { kind: "remove" } }, { state: "completed", selected: 3, completed: 3, restorable: 3 }));

		expect(removal.tiles).toEqual([
			{ key: "selected", label: "Selected", count: 3 },
			{ key: "completed", label: "Completed", count: 3 },
			{ key: "skipped", label: "Skipped", count: 0 },
			{ key: "failed", label: "Failed", count: 0 },
			{ key: "restorable", label: "Restorable", count: 3 },
			{ key: "restoredCount", label: "Restored", count: 0 },
		]);
		expect(removal.tilesClass).toBe("bulk-status__tiles--restorable");
	});

	it("shows only the run counters for an action that cannot be restored", () => {
		const markedRead = buildBulkStatus(bulkJob({ action: { kind: "read" } }, { state: "completed", selected: 3, completed: 2, skipped: 1 }));

		expect(markedRead.tiles.map(tile => tile.key)).toEqual(["selected", "completed", "skipped", "failed"]);
		expect(markedRead.tilesClass).toBe("bulk-status__tiles--run");
	});

	it("names the failed counter for the articles a stopped read-everywhere run left unfinished", () => {
		const stopped = buildBulkStatus(bulkJob({ action: { kind: "read-everywhere" } }, { state: "failed", failedState: "running", selected: 10, completed: 1, failed: 9 }));

		expect(stopped.tiles.at(-1)).toEqual({ key: "unfinished", label: "Unfinished articles", count: 9 });
	});
});

describe("bulk status scope", () => {
	it("lists the readlist, extent, source and tab, then the search and each ticked filter", () => {
		const { scope } = buildBulkStatus(bulkJob(
			{ extent: "page", source: "bulk", status: "read", discovery: { q: "index funds", time: ["5-10"], saved: ["month"], generatedContent: GENERATED_CONTENT_OUTSIDE_A_REQUEST } },
			{ state: "preview", selected: 4 },
		));

		expect(scope.map(part => part.label)).toEqual(["All", "This page", "Bulk import", "Read", "index funds", "5–10 min", "This month"]);
	});

	it("names the readlist the selection started from and the newsletter senders it covers", () => {
		const { scope, list } = buildBulkStatus(bulkJob(
			{ origin: { slug: HomeReadlistSlugSchema.parse("weekend"), label: "Weekend" }, source: "sender", senders: ["daily@example.com", "weekly@example.com"] },
			{ state: "preview", selected: 4 },
		));

		expect(list).toBe("Weekend");
		expect(scope.map(part => part.label)).toEqual(["Weekend", "All matching articles", "Newsletters from 2 senders", "To Read"]);
	});
});

describe("bulk status action", () => {
	it("offers the action itself as the confirmation, with the time it must be confirmed by", () => {
		const ready = buildBulkStatus(bulkJob({ action: { kind: "file", destination: ReadlistSlugSchema.parse("weekend"), label: "Weekend", createdAt: createdAt.toISOString() } }, { state: "preview", selected: 2 }));

		expect(ready.actionTitle).toBe("Add to readlist Weekend");
		expect([ready.operation, ready.button, ready.deadline]).toEqual(["confirm", "Add to readlist", "Confirm by"]);
		expect(ready.active).toBe(false);
	});

	it("offers nothing to confirm when the selection matched no article", () => {
		const empty = buildBulkStatus(bulkJob({}, { state: "preview", selected: 0 }));

		expect([empty.operation, empty.button, empty.deadline]).toEqual([undefined, undefined, undefined]);
	});

	it("offers a restore after a removal, and says how many of the removed articles were also hand-picked", () => {
		const removed = buildBulkStatus(bulkJob({ source: "sender", senders: "all", action: { kind: "remove" } }, { state: "completed", selected: 5, completed: 5, restorable: 5, picked: 2 }));

		expect([removed.operation, removed.button, removed.deadline]).toEqual(["restore", "Restore removed articles", "Restore by"]);
		expect(removed.overlap).toBe("Also hand-picked: 2. The original emails remain in Inbox.");
		expect(removed.actionTitle).toBe("Remove from “All”");
	});

	it("offers a retry with no deadline after a failure", () => {
		const failed = buildBulkStatus(bulkJob({ action: { kind: "read" } }, { state: "failed", failedState: "running", selected: 3, completed: 1, failed: 2 }));

		expect([failed.operation, failed.button, failed.deadline]).toEqual(["retry", "Retry unfinished work", undefined]);
		expect(failed.status).toEqual({ label: "Couldn’t finish", toneClass: "chip--error", activityClass: "bulk-status__state--settled" });
		expect(failed.actionTitle).toBe("Mark as read in “All”");
	});

	it("keeps polling only while work is in flight", () => {
		const inFlight = (["preparing", "running", "restoring"] as const).map(state => buildBulkStatus(bulkJob({}, { state, selected: 2, completed: 2, restorable: 1 })));
		const settled = buildBulkStatus(bulkJob({}, { state: "restored", selected: 2, completed: 2 }));

		expect(inFlight.map(status => [status.active, status.status.activityClass])).toEqual([
			[true, "bulk-status__state--busy"],
			[true, "bulk-status__state--busy"],
			[true, "bulk-status__state--busy"],
		]);
		expect([settled.active, settled.status.toneClass]).toEqual([false, "chip--success"]);
	});
});
