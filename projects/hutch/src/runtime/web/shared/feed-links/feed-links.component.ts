import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render } from "@packages/web-shell";

const FEED_LINKS_TEMPLATE = readFileSync(join(__dirname, "feed-links.template.html"), "utf-8");

export function renderFeedLinks(input: { url: string }): string {
	return render(FEED_LINKS_TEMPLATE, { url: input.url }).trim();
}
