export { BrowserExtensionCore } from "./core";
export { resolveCanonicalUrlFromDocument } from "./resolve-canonical-url-from-document";
export type { Core, ReadingList } from "./core";
export type { BrowserShell } from "./shell.types";
export type { SetIcon } from "./icon-status";
export type {
	ReadingListItemId,
	ActionDescriptor,
	LinkDescriptor,
} from "./domain/reading-list-item.types";
export type {
	SaveUrlResult,
	SaveWarning,
	InvokeActionResult,
} from "./reading-list/reading-list.types";
export type {
	Auth,
	GuardedResult,
	LoginResult,
	RefreshResult,
	OAuthAuthDeps,
	OAuthTokens,
	TokenStorage,
} from "./auth/auth.types";
export { OAuthTokensSchema } from "./auth/oauth-tokens";
export { initOAuthAuth } from "./auth/oauth-auth";
export { initRecoverableOAuthAuth } from "./auth/recoverable-oauth";
export { initIndexedDbAuthState } from "./auth/indexed-db-auth-state.browser";
export { initRefreshProof } from "./auth/refresh-proof";
export { UnauthorizedError } from "./auth/unauthorized-error";
export { initSirenReadingList } from "./reading-list/siren-reading-list";
export { initExtension } from "./reading-list/siren-walker";
export {
	initSaveArticleUnderstanding,
	initSaveArticlesUnderstanding,
	initSaveContentUnderstanding,
	initListArticlesUnderstanding,
	genericEntityAction,
	groupOf,
} from "./reading-list/siren-understandings";
export { httpCacheable } from "./reading-list/siren-fetch";
export type { SirenReadingListDeps } from "./reading-list/siren-reading-list";
export type { ExtensionDeps } from "./reading-list/siren-walker";
export type {
	NavigationResult,
	ArticleItem,
	BoundAction,
} from "./reading-list/siren-navigation.types";
export type { ContentBodyBuilder } from "./reading-list/content-body-parsers";
export { capturedContentBody } from "./reading-list/content-body-parsers";
export type { SaveUrl, UploadContent, UploadContentResult, InvokeAction, FindByUrl, GetItems, LoadPage, LoadPageResult, PageRel, SavePages, BulkSavePage, BulkSaveResult } from "./reading-list/reading-list.types";
export { initUploadQueue } from "./upload-queue/upload-queue";
export {
	initIndexedDbBulkPayloadStore,
	initIndexedDbBulkSaveJobStore,
	initIndexedDbPayloadStore,
} from "./upload-queue/indexed-db-payload-store.browser";
export type { UploadJob } from "./upload-queue/upload-job";
export { initBulkSaveQueue, type BulkSaveJobStore, type BulkSaveQueue } from "./bulk-save-queue/bulk-save-queue";
export { BulkSaveJobIdSchema, type BulkSaveJob, type BulkSaveJobId } from "./bulk-save-queue/bulk-save-job";
export { BULK_SAVE_RUNS_KEY, type BulkSaveRun, type BulkSaveRunId } from "./bulk-save-run/bulk-save-run";
export { initBulkSaveRunRecord, type BulkSaveRunArea, type BulkSaveRunRecord } from "./bulk-save-run/bulk-save-run-record";
export { initSaveAllRuns, type SaveAllRuns } from "./bulk-save-run/save-all-runs";
export { SaveAllMessageSchema, type SaveAllMessage, type SaveAllReply } from "./bulk-save-run/save-all-messages";
export { WindowIdSchema, type WindowId } from "./domain/window-id";
export type {
	CaptureForJob,
	PayloadStore,
	UploadJobStore,
	UploadQueue,
	WakeScheduler,
} from "./upload-queue/upload-queue.types";
export { PopupMessageSchema } from "./popup-protocol";
export type { PopupMessage, PopupReplyFor } from "./popup-protocol";
export { initAnswerPopupMessage } from "./answer-popup-message";
export type { AnswerPopupMessage } from "./answer-popup-message";
export { initPopup } from "./popup/popup.browser";
export { SAVE_RENDERED_MARK, POPUP_FIRST_FRAME_MARK } from "./popup/saved-view";
export { isAppUrl } from "./popup/is-app-url";
export { SAVE_ALL_RENDERED_MARK } from "./popup/save-all-tabs";
export type { SaveableTab } from "./popup/save-all-tabs";
export {
	MENU_ITEM_SAVE_LINK,
	MENU_ITEM_SAVE_ALL_TABS,
} from "./get-context-menu-target";
export type { ContextMenuItem, ContextMenuItemId } from "./advertised-capabilities";
export {
	ADVERTISED_CAPABILITIES_STORAGE_KEY,
	initSyncContextMenus,
} from "./sync-context-menus";
export type { AdvertisedCapabilityStore } from "./sync-context-menus";
export { installShortcuts } from "./keydown-shortcuts";
export type { Shortcut } from "./keydown-shortcuts";
export {
	COMMAND_BINDINGS_STORAGE_KEY,
	DEFAULT_SAVE_SHORTCUT,
	SAVE_ALL_SHORTCUT_MESSAGE_TYPE,
	SAVE_ALL_TABS_COMMAND,
	commandBindingsFromGetAll,
	matchesShortcut,
	resolveContentShortcuts,
} from "./command-shortcuts";
export type { CommandShortcut, ContentShortcuts } from "./command-shortcuts";
export { captureActiveTabBytes } from "./capture-active-tab-bytes";
export type { CapturedContent, ResponseStart } from "./capture-active-tab-bytes";
export { isHtmlDocument } from "./is-html-document";
export type { TabContent } from "./reading-list/reading-list.types";
export {
	CAPTURE_FAILED_EVENT,
	CAPTURE_STARTED_EVENT,
	READER_RESCUE_ENDED_MESSAGE_TYPE,
	ReaderRescueRequestSchema,
} from "./reader-rescue/reader-rescue-message.types";
export type { ReaderRescueAnswer, ReaderRescueEnded } from "./reader-rescue/reader-rescue-message.types";
export { initAnnounceCaptureStarted } from "./reader-rescue/announce-capture-started";
export { initCaptureHost } from "./reader-rescue/capture-host";
export { navigationResponseStatus } from "./reader-rescue/navigation-response-status";
export { READER_RESCUES_STORAGE_KEY, initRescueAttempts } from "./reader-rescue/rescue-attempts";
export type { RescueAttemptStore } from "./reader-rescue/rescue-attempts";
export { initOpenHiddenTab } from "./reader-rescue/hidden-tab";
export type { Timers } from "./reader-rescue/hidden-tab";
export { initRescueCapture } from "./reader-rescue/rescue-capture";
export { initReaderRescue } from "./reader-rescue/reader-rescue";
