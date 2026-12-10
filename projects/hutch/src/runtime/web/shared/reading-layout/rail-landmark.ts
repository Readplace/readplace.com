import { DEFAULT_LOCALE, translator } from "@packages/translations";
import { hutchReader } from "@packages/translations/hutch-reader";

const { t } = translator(hutchReader, DEFAULT_LOCALE);

export interface RailLandmark {
	tag: "aside" | "div";
	attributes: { name: "aria-label"; value: string }[];
}

export function railLandmarkFor(input: { hasCard: boolean }): RailLandmark {
	return input.hasCard
		? { tag: "aside", attributes: [{ name: "aria-label", value: t("articleBody.railLandmark.label") }] }
		: { tag: "div", attributes: [] };
}
