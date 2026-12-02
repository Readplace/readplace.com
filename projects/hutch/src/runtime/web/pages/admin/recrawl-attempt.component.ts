import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SaveAttemptId } from "@packages/domain/article";
import { type OperatorRecrawlAttempt, crawlFailureReasonText } from "@packages/domain/article-aggregate";
import { type AlertVariant, MAX_POLLS, render, renderAlert } from "@packages/web-shell";

const TEMPLATE = readFileSync(join(__dirname, "recrawl-attempt.template.html"), "utf-8");
const MESSAGE_TEMPLATE = readFileSync(join(__dirname, "recrawl-attempt-message.template.html"), "utf-8");

type RecrawlAttemptStatus = OperatorRecrawlAttempt["outcome"]["kind"] | "superseded" | "unknown" | "slow";

type AttemptReport = {
	status: RecrawlAttemptStatus;
	variant: AlertVariant;
	title: string;
	text: string;
	linkLabel: string;
	reason?: string;
};

const SAVED_COPY_UNCHANGED = "Any copy saved before this attempt is unchanged.";

function settledReport(outcome: Exclude<OperatorRecrawlAttempt["outcome"], { kind: "pending" }>): AttemptReport {
	switch (outcome.kind) {
		case "replaced":
			return { status: "replaced", variant: "success", title: "Recrawl replaced the saved copy", text: "The fresh fetch is now the saved copy.", linkLabel: "Reload to read it" };
		case "kept":
			return outcome.comparison === "compared"
				? { status: "kept", variant: "success", title: "Recrawl kept the saved copy", text: "The fresh fetch was compared with the saved copy, and the saved copy stays.", linkLabel: "Reload the page" }
				: { status: "kept", variant: "warning", title: "Recrawl kept the saved copy without comparing", text: "The saved copy's stored candidate could not be loaded, so the fresh fetch was not compared with it.", linkLabel: "Reload the page", reason: "uncomparable" };
		case "failed":
			return { status: "failed", variant: "error", title: `Recrawl failed: ${crawlFailureReasonText(outcome.reason)}`, text: SAVED_COPY_UNCHANGED, linkLabel: "Reload the page", reason: JSON.stringify(outcome.reason) };
		case "unsupported":
			return { status: "unsupported", variant: "error", title: `Recrawl could not finish: ${outcome.reason.kind}`, text: SAVED_COPY_UNCHANGED, linkLabel: "Reload the page", reason: JSON.stringify(outcome.reason) };
		case "dispatch-failed":
			return { status: "dispatch-failed", variant: "error", title: "Recrawl was not started", text: `The request could not be sent to the crawl worker. ${SAVED_COPY_UNCHANGED}`, linkLabel: "Reload the page" };
	}
}

function attemptReport(params: { requested: SaveAttemptId; latest: OperatorRecrawlAttempt | undefined; pollCount: number }): AttemptReport {
	const { requested, latest } = params;
	if (latest === undefined) {
		return { status: "unknown", variant: "warning", title: "No record of this recrawl attempt", text: "This article holds no recrawl attempt with this id.", linkLabel: "Check again" };
	}
	if (latest.attemptId !== requested) {
		return { status: "superseded", variant: "warning", title: "A newer recrawl replaced this attempt", text: "Another recrawl of this article started after this one, so this attempt's outcome is no longer recorded.", linkLabel: "Reload the page" };
	}
	if (latest.outcome.kind !== "pending") return settledReport(latest.outcome);
	if (params.pollCount >= MAX_POLLS) {
		return { status: "slow", variant: "warning", title: "This recrawl is still running", text: "This page stopped checking for its outcome.", linkLabel: "Check again" };
	}
	return { status: "pending", variant: "info", title: "Recrawl in progress", text: "The saved copy stays readable while this attempt runs.", linkLabel: "Check again" };
}

export function renderRecrawlAttempt(input: {
	requested: SaveAttemptId;
	latest: OperatorRecrawlAttempt | undefined;
	pollCount: number;
	pageUrl: string;
	pollUrl: (nextPoll: number) => string;
}): string {
	const report = attemptReport(input);
	return render(TEMPLATE, {
		attemptId: input.requested,
		status: report.status,
		reason: report.reason,
		pollUrl: report.status === "pending" ? input.pollUrl(input.pollCount + 1) : undefined,
		alertHtml: renderAlert({
			key: "admin-recrawl-attempt",
			content: {
				variant: report.variant,
				title: { text: report.title, element: "p" },
				message: { html: render(MESSAGE_TEMPLATE, { text: report.text, pageUrl: input.pageUrl, linkLabel: report.linkLabel }) },
			},
		}),
	});
}
