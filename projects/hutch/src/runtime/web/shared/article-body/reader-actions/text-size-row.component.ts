import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TEXT_SIZES, type TextSize } from "@packages/domain/user";
import { readerTranslator } from "@packages/translations/reader-locale";
import { hutchReader } from "@packages/translations/hutch-reader";
import { render } from "@packages/web-shell";

const { t } = readerTranslator(hutchReader);

export const TEXT_SIZE_SCRIPT = `<script src="/client-dist/text-size.client.js" defer></script>`;

const TEMPLATE = readFileSync(join(__dirname, "text-size-row.template.html"), "utf-8");

const OPTION_LABELS: Record<TextSize, string> = {
	small: t("articleBody.textSize.options.small"),
	default: t("articleBody.textSize.options.default"),
	large: t("articleBody.textSize.options.large"),
	"extra-large": t("articleBody.textSize.options.extraLarge"),
	largest: t("articleBody.textSize.options.largest"),
};

export function renderTextSizeRow(input: { action: string; selected: TextSize }): string {
	return render(TEMPLATE, {
		action: input.action,
		selected: input.selected,
		options: TEXT_SIZES.map((value) => ({
			value,
			label: OPTION_LABELS[value],
			selected: value === input.selected,
		})),
	});
}
