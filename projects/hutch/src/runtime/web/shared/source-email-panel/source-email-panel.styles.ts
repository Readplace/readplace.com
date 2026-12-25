import { readFileSync } from "node:fs";
import { join } from "node:path";

const stylesPath = join(__dirname, "source-email-panel.styles.css");

export const SOURCE_EMAIL_PANEL_STYLES = readFileSync(stylesPath, "utf-8");
