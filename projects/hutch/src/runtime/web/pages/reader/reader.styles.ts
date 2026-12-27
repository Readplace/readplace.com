import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIRM_POPOVER_STYLES, MENU_STYLES } from "@packages/web-shell";
import { ARTICLE_BODY_STYLES } from "../../shared/article-body/article-body.styles";
import { FEED_LINKS_STYLES } from "../../shared/feed-links/feed-links.styles";
import { HIGHLIGHT_POPOVER_STYLES } from "../../shared/article-body/highlight-popover/highlight-popover.styles";
import { HIGHLIGHT_PREVIEW_STYLES } from "../../shared/article-body/highlights/highlight-preview.styles";
import { HIGHLIGHT_NOTE_STYLES } from "../../shared/article-body/highlights/highlight-note.styles";
import { HIGHLIGHT_TOOLBAR_STYLES } from "../../shared/article-body/highlights/highlight-toolbar.styles";
import { HIGHLIGHTS_RAIL_STYLES } from "../../shared/article-body/highlights-rail/highlights-rail.styles";
import { ISSUE_LINKS_STYLES } from "../../shared/issue-links/issue-links.styles";
import { NEXT_READ_STYLES } from "../../shared/next-read/next-read.styles";
import { PAST_READS_STYLES } from "../../shared/past-reads/past-reads.styles";
import { PLAYER_STYLES } from "../../shared/player/player.styles";
import { BOOK_PANEL_STYLES } from "../../shared/article-body/book-panel/book-panel.styles";
import { READING_LAYOUT_STYLES } from "../../shared/reading-layout/reading-layout.styles";
import { SHARE_DIALOG_STYLES } from "../../shared/share-dialog/share-dialog.styles";
import { ARTICLE_DELETE_STYLES } from "../readlist/readlist-card/article-delete.styles";
import { READLIST_NAME_FORM_STYLES } from "../readlist/readlist-name-form.styles";

const stylesPath = join(__dirname, "reader.styles.css");
export const READER_ONLY_STYLES = readFileSync(stylesPath, "utf-8");

export const READER_STYLES = `${MENU_STYLES}\n${ARTICLE_DELETE_STYLES}\n${ARTICLE_BODY_STYLES}\n${READING_LAYOUT_STYLES}\n${NEXT_READ_STYLES}\n${PAST_READS_STYLES}\n${ISSUE_LINKS_STYLES}\n${FEED_LINKS_STYLES}\n${PLAYER_STYLES}\n${READER_ONLY_STYLES}\n${CONFIRM_POPOVER_STYLES}\n${SHARE_DIALOG_STYLES}\n${READLIST_NAME_FORM_STYLES}\n${HIGHLIGHTS_RAIL_STYLES}\n${HIGHLIGHT_TOOLBAR_STYLES}\n${HIGHLIGHT_NOTE_STYLES}\n${HIGHLIGHT_PREVIEW_STYLES}\n${HIGHLIGHT_POPOVER_STYLES}\n${BOOK_PANEL_STYLES}`;
