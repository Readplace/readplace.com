import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchReader } from "@packages/translations/hutch-reader";
import { render } from "@packages/web-shell";

const { t } = translator(hutchReader, DEFAULT_LOCALE);

const VISIBLE_TEMPLATE = readFileSync(join(__dirname, "progress-bar.template.html"), "utf-8");
const HIDDEN_TEMPLATE = readFileSync(join(__dirname, "progress-bar-hidden.template.html"), "utf-8");

export function renderProgressBar(input: {
	axis: "reader" | "summary";
	pct: number;
	labelledBy: string;
}): string {
	const pctWhole = Math.floor(input.pct);
	return render(VISIBLE_TEMPLATE, {
		axis: input.axis,
		pct: input.pct,
		pctWhole,
		label: t("articleBody.progressBar.percentComplete", { percent: pctWhole }),
		labelledBy: input.labelledBy,
	});
}

export function renderHiddenProgressBar(input: { axis: "reader" | "summary" }): string {
	return render(HIDDEN_TEMPLATE, { axis: input.axis });
}
