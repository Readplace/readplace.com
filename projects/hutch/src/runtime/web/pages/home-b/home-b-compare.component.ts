import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, withInternalTracking } from "@packages/web-shell";
import {
	type HomeCompareTone,
	homeCompareContent,
	HOME_COMPARE_FEATURES,
	homeComparePrices,
} from "./home-b-compare.content";

const TEMPLATE = readFileSync(join(__dirname, "home-b-compare.template.html"), "utf-8");

interface CompareColumn {
	readonly label: string;
	readonly tone: HomeCompareTone;
	readonly headClass: string;
	readonly cellClass: string;
}

const READPLACE_COLUMN = {
	tone: "readplace",
	headClass: "home-compare__head--readplace",
	cellClass: "home-compare__cell home-compare__cell--readplace",
} as const;

const AI_COLUMN = {
	tone: "ai",
	headClass: "home-compare__head",
	cellClass: "home-compare__cell home-compare__cell--ai",
} as const;

function columnHeads(): readonly CompareColumn[] {
	const { columns } = homeCompareContent();
	return [
		{ label: columns.readplace, ...READPLACE_COLUMN },
		{ label: columns.claude, ...AI_COLUMN },
		{ label: columns.chatgpt, ...AI_COLUMN },
	];
}

const FEATURE_ANSWER: Record<HomeCompareTone, { readonly text: string; readonly glyph: "check" | "x" }> = {
	readplace: { text: "Yes", glyph: "check" },
	ai: { text: "No", glyph: "x" },
};

export function renderHomeCompareSection(): string {
	const heads = columnHeads();
	return render(TEMPLATE, {
		...homeCompareContent(),
		columnHeads: heads,
		rows: [
			...homeComparePrices().map((price) => ({
				key: price.key,
				label: price.label,
				cells: heads.map((column) => ({
					...column,
					text: price[column.tone],
					textClass: "home-compare__value",
				})),
			})),
			...HOME_COMPARE_FEATURES.map((feature) => ({
				key: feature.key,
				label: feature.label,
				cells: heads.map((column) => ({
					...column,
					...FEATURE_ANSWER[column.tone],
					textClass: "sr-only",
				})),
			})),
		],
		ctaHref: withInternalTracking("/signup", { source: "home-compare", content: "compare-signup" }),
	});
}
