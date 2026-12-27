import { readFileSync } from "node:fs";
import { join } from "node:path";

const stylesPath = join(__dirname, "readlist-minutes.styles.css");
export const READLIST_MINUTES_STYLES = readFileSync(stylesPath, "utf-8");
