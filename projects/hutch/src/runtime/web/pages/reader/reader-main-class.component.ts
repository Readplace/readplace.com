import type { TextSize } from "@packages/domain/user";

const READER_MAIN_CLASS: Record<TextSize, string> = {
	small: "reader reader--text-small",
	default: "reader",
	large: "reader reader--text-large",
	"extra-large": "reader reader--text-extra-large",
	largest: "reader reader--text-largest",
};

export function readerMainClass(textSize: TextSize | undefined): string {
	return READER_MAIN_CLASS[textSize ?? "default"];
}
