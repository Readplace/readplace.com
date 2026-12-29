import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	ALERT_STYLES,
	IN_FLIGHT_DOTS_STYLES,
	MENU_STYLES,
	PAGINATION_STYLES,
	UNDERLINE_TABS_STYLES,
} from "@packages/web-shell";
import { DISCLOSURE_CARD_STYLES } from "../../shared/disclosure-card/disclosure-card.styles";
import { READLIST_ROW_STYLES } from "../../shared/readlist-row/readlist-row.styles";
import { CRAWL_ESTIMATE_STYLES } from "../../shared/crawl-estimate/crawl-estimate.styles";
import { SENDER_POPOVER_STYLES } from "../../shared/sender-popover/sender-popover.styles";
import { SOURCE_EMAIL_PANEL_STYLES } from "../../shared/source-email-panel/source-email-panel.styles";
import { ARTICLE_DELETE_STYLES } from "./readlist-card/article-delete.styles";
import { READLIST_KEEP_OFFER_STYLES } from "./readlist-keep-offer.styles";
import { READLIST_MINUTES_STYLES } from "./readlist-minutes/readlist-minutes.styles";
import { READLIST_FILTER_STYLES } from "../../shared/readlist-filter/readlist-filter.styles";
import { READLIST_NAME_FORM_STYLES } from "./readlist-name-form.styles";

const stylesPath = join(__dirname, "readlist.styles.css");
export const READLIST_STYLES = `${UNDERLINE_TABS_STYLES}\n${IN_FLIGHT_DOTS_STYLES}\n${MENU_STYLES}\n${PAGINATION_STYLES}\n${ALERT_STYLES}\n${READLIST_ROW_STYLES}\n${READLIST_NAME_FORM_STYLES}\n${READLIST_KEEP_OFFER_STYLES}\n${READLIST_MINUTES_STYLES}\n${READLIST_FILTER_STYLES}\n${ARTICLE_DELETE_STYLES}\n${DISCLOSURE_CARD_STYLES}\n${readFileSync(stylesPath, "utf-8")}\n${SENDER_POPOVER_STYLES}\n${SOURCE_EMAIL_PANEL_STYLES}\n${CRAWL_ESTIMATE_STYLES}`;
