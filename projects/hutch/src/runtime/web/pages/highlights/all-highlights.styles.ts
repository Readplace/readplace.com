import { readFileSync } from "node:fs";
import { join } from "node:path";

export const ALL_HIGHLIGHTS_STYLES = readFileSync(join(__dirname, "all-highlights.styles.css"), "utf-8");
