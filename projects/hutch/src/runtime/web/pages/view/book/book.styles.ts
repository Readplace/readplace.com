import { readFileSync } from "node:fs";
import { join } from "node:path";

const stylesPath = join(__dirname, "book.styles.css");
export const VIEW_BOOK_STYLES = readFileSync(stylesPath, "utf-8");
