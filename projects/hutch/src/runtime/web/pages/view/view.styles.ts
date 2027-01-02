import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MENU_STYLES } from "@packages/web-shell";
import { ARTICLE_BODY_STYLES } from "../../shared/article-body/article-body.styles";
import { READING_LAYOUT_STYLES } from "../../shared/reading-layout/reading-layout.styles";

const stylesPath = join(__dirname, "view.styles.css");
const VIEW_ONLY_STYLES = readFileSync(stylesPath, "utf-8");

export const VIEW_STYLES = `${MENU_STYLES}\n${ARTICLE_BODY_STYLES}\n${READING_LAYOUT_STYLES}\n${VIEW_ONLY_STYLES}`;
