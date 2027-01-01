import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReadingPlace } from "@packages/domain/article";
import { render } from "@packages/web-shell";

export const READING_PLACE_SCRIPT = `<script src="/client-dist/reading-place.client.js" defer></script>`;

const TEMPLATE = readFileSync(join(__dirname, "reading-place.template.html"), "utf-8");

export function renderReadingPlace(input: { action: string; place: ReadingPlace | undefined }): string {
	return render(TEMPLATE, { action: input.action, ...input.place });
}
