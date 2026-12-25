import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ALERT_STYLES, IN_FLIGHT_DOTS_STYLES, TLDR_DISCLOSURE_STYLES } from "@packages/web-shell";
import { CRAWL_ESTIMATE_STYLES } from "../crawl-estimate/crawl-estimate.styles";
import { DISCLOSURE_CARD_STYLES } from "../disclosure-card/disclosure-card.styles";
import { SENDER_POPOVER_STYLES } from "../sender-popover/sender-popover.styles";
import { SOURCE_EMAIL_PANEL_STYLES } from "../source-email-panel/source-email-panel.styles";
import { ARTICLE_FRAME_STYLES } from "./article-frame.styles";
import { REPORT_ARTICLE_STYLES } from "../report-article/report-article-dialog.component";

const stylesPath = join(__dirname, "article-body.styles.css");
const articleHistoryStylesPath = join(__dirname, "article-history", "article-history.styles.css");
const tableOfContentsStylesPath = join(__dirname, "table-of-contents", "table-of-contents.styles.css");
const progressBarStylesPath = join(__dirname, "progress-bar.styles.css");
const pipelinePanelStylesPath = join(__dirname, "pipeline-panel.styles.css");

export const ARTICLE_BODY_STYLES =
	DISCLOSURE_CARD_STYLES +
	ARTICLE_FRAME_STYLES +
	SENDER_POPOVER_STYLES +
	SOURCE_EMAIL_PANEL_STYLES +
	IN_FLIGHT_DOTS_STYLES +
	ALERT_STYLES +
	TLDR_DISCLOSURE_STYLES +
	readFileSync(stylesPath, "utf-8") +
	readFileSync(articleHistoryStylesPath, "utf-8") +
	readFileSync(tableOfContentsStylesPath, "utf-8") +
	readFileSync(progressBarStylesPath, "utf-8") +
	readFileSync(pipelinePanelStylesPath, "utf-8") +
	REPORT_ARTICLE_STYLES +
	CRAWL_ESTIMATE_STYLES;
