import { readFileSync } from "node:fs";
import { join } from "node:path";

export const FEED_LINKS_STYLES = readFileSync(join(__dirname, "feed-links.styles.css"), "utf-8");
