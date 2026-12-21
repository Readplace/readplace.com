import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ALERT_STYLES, CONFIRM_POPOVER_STYLES } from "@packages/web-shell";
import { READLIST_NAME_FORM_STYLES } from "../readlist/readlist-name-form.styles";

const stylesPath = join(__dirname, "integrations-index.styles.css");
export const INTEGRATIONS_INDEX_STYLES = ALERT_STYLES + CONFIRM_POPOVER_STYLES + READLIST_NAME_FORM_STYLES + readFileSync(stylesPath, "utf-8");
