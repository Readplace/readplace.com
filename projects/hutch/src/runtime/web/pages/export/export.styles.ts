import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ALERT_STYLES } from "@packages/web-shell";

const stylesPath = join(__dirname, "export.styles.css");
export const EXPORT_STYLES = `${ALERT_STYLES}\n${readFileSync(stylesPath, "utf-8")}`;
