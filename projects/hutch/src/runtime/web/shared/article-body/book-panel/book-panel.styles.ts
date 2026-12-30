import { readFileSync } from "node:fs";
import { join } from "node:path";

export const BOOK_PANEL_STYLES = readFileSync(join(__dirname, "book-panel.styles.css"), "utf-8");
