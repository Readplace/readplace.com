import { READ_TIME_BUCKETS, SAVED_WINDOWS } from "@packages/domain/article";
import { readTimeLabels, savedWindowLabels } from "./discovery-filter-labels";
import { shownReadlistName } from "./built-in-readlists";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchReadlist } from "@packages/translations/hutch-readlist";
import { selectedSenders, type BulkSelection } from "../../../bulk-articles/selection";
import { senderSourceLabel } from "./readlist-discovery.component";
import { tabLabel } from "./readlist.tabs";

const { t } = readerTranslator(hutchReadlist);

type BulkState = BulkSelection["state"];
export type BulkOperation = "confirm" | "restore" | "retry";

interface Processed {
	done: number;
	total: number;
}

type Phase = "running" | "restoring";

const PHASE_PROCESSED: Record<Phase, (job: BulkSelection) => Processed> = {
	running: job => ({ done: job.completed + job.skipped, total: job.selected }),
	restoring: job => ({ done: job.completed - job.restorable, total: job.completed }),
};

const UNSETTLED_PERCENT_CAP = 99;

const STATE_PHASE: Record<BulkState, (job: BulkSelection) => { phase: Phase; settled: boolean } | undefined> = {
	preparing: () => undefined,
	preview: () => undefined,
	running: () => ({ phase: "running", settled: false }),
	completed: () => ({ phase: "running", settled: true }),
	restoring: () => ({ phase: "restoring", settled: false }),
	restored: () => ({ phase: "restoring", settled: true }),
	failed: job => (job.failedState === "running" || job.failedState === "restoring" ? { phase: job.failedState, settled: false } : undefined),
};

const PROGRESS_STATE_CLASSES = { visible: "bulk-status__progress--visible", hidden: "bulk-status__progress--hidden" } as const;
const HIDDEN_PROGRESS = { stateClass: PROGRESS_STATE_CLASSES.hidden, percent: 0, processedLabel: "", percentLabel: "" };

const STATUS_LOOK: Record<BulkState, { toneClass: string; activityClass: string }> = {
	preparing: { toneClass: "", activityClass: "bulk-status__state--busy" },
	preview: { toneClass: "", activityClass: "bulk-status__state--settled" },
	running: { toneClass: "", activityClass: "bulk-status__state--busy" },
	completed: { toneClass: "chip--success", activityClass: "bulk-status__state--settled" },
	restoring: { toneClass: "", activityClass: "bulk-status__state--busy" },
	restored: { toneClass: "chip--success", activityClass: "bulk-status__state--settled" },
	failed: { toneClass: "chip--error", activityClass: "bulk-status__state--settled" },
};

const RUN_COUNTS = ["selected", "completed", "skipped", "failed"] as const;
const RESTORE_COUNTS = ["restorable", "restoredCount"] as const;
const TILE_LAYOUT_CLASSES = { run: "bulk-status__tiles--run", restorable: "bulk-status__tiles--restorable" } as const;

function deadlineLabels(): Record<BulkOperation, string | undefined> {
	return {
		confirm: t("manage.confirmBy"),
		restore: t("manage.restoreBy"),
		retry: undefined,
	};
}

export function availableOperation(job: BulkSelection): BulkOperation | undefined {
	if (job.state === "preview" && job.selected > 0) return "confirm";
	if (job.state === "completed" && job.restorable > 0) return "restore";
	if (job.state === "failed") return "retry";
	return undefined;
}

function progressOf(job: BulkSelection) {
	const reached = STATE_PHASE[job.state](job);
	if (reached === undefined) return HIDDEN_PROGRESS;
	const { done, total } = PHASE_PROCESSED[reached.phase](job);
	if (total === 0) return HIDDEN_PROGRESS;
	const whole = Math.floor((done / total) * 100);
	const percent = reached.settled ? whole : Math.min(whole, UNSETTLED_PERCENT_CAP);
	return {
		stateClass: PROGRESS_STATE_CLASSES.visible,
		percent,
		processedLabel: t("manage.progress.processed", { done, total }),
		percentLabel: t("manage.progress.percent", { percent }),
	};
}

function actionLabel(job: BulkSelection, list: string): string {
	if (job.spec.action.kind === "remove") return t("manage.removeFrom", { list });
	if (job.spec.action.kind === "read") return t("manage.readIn", { list });
	return t(`manage.action.${job.spec.action.kind}`);
}

export function buildBulkStatus(job: BulkSelection) {
	const list = job.spec.origin ? shownReadlistName(job.spec.origin) : t("defaultReadlist.name");
	const action = actionLabel(job, list);
	const operation = availableOperation(job);
	const unfinished = job.spec.action.kind === "read-everywhere" && job.state === "failed" && job.failedState === "running";
	const restorable = job.spec.action.kind === "remove";
	const counts = restorable ? [...RUN_COUNTS, ...RESTORE_COUNTS] : RUN_COUNTS;
	const discovery = job.spec.discovery;
	return {
		list,
		state: job.state,
		action,
		actionTitle: job.spec.action.kind === "file" ? `${action} ${job.spec.action.label}` : action,
		overlap: job.spec.source === "sender" && job.spec.action.kind === "remove" ? t("manage.overlap", { count: job.picked ?? 0 }) : undefined,
		status: { label: t(`manage.state.${job.state}`), ...STATUS_LOOK[job.state] },
		scope: [
			list,
			t(`manage.extent.${job.spec.extent}`),
			senderSourceLabel(selectedSenders(job.spec)) ?? t(`manage.${job.spec.source}`),
			tabLabel(job.spec.status === "unread" ? "queue" : "done"),
			...(discovery?.q ? [discovery.q] : []),
			...READ_TIME_BUCKETS.filter(bucket => discovery?.time.includes(bucket.id)).map(bucket => readTimeLabels()[bucket.id]),
			...SAVED_WINDOWS.filter(window => discovery?.saved.includes(window.id)).map(window => savedWindowLabels()[window.id]),
		].map(label => ({ label })),
		progress: progressOf(job),
		tilesClass: restorable ? TILE_LAYOUT_CLASSES.restorable : TILE_LAYOUT_CLASSES.run,
		tiles: counts.map(name => {
			const key = unfinished && name === "failed" ? "unfinished" : name;
			return { key, label: t(`manage.count.${key}`), count: job[name] };
		}),
		operation,
		deadline: operation && deadlineLabels()[operation],
		button: operation === "confirm" ? action : operation && t(`manage.${operation}`),
		active: job.state === "preparing" || job.state === "running" || job.state === "restoring",
	};
}
