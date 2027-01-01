import { SAVE_LINK_LAMBDA_NAMES } from "./save-link-lambdas";

export const SAVE_LINK_DLQ_SOURCES = {
	saveLinkCommand: SAVE_LINK_LAMBDA_NAMES.saveLinkCommand,
	submitLink: SAVE_LINK_LAMBDA_NAMES.submitLink,
	saveLinkRawHtmlCommand: SAVE_LINK_LAMBDA_NAMES.saveLinkRawHtmlCommand,
	saveAnonymousLinkCommand: SAVE_LINK_LAMBDA_NAMES.saveAnonymousLinkCommand,
	simpleCrawlUnsupportedPolicy: "simple-crawl-unsupported-policy",
	comprehensiveCrawlCommand: SAVE_LINK_LAMBDA_NAMES.comprehensiveCrawlCommand,
	renderCrawlCommand: SAVE_LINK_LAMBDA_NAMES.renderCrawlCommand,
	saveLinkRawPdfCommand: SAVE_LINK_LAMBDA_NAMES.saveLinkRawPdfCommand,
	selectMostCompleteContent: SAVE_LINK_LAMBDA_NAMES.selectMostCompleteContent,
	reselectAfterRemoval: SAVE_LINK_LAMBDA_NAMES.reselectAfterRemoval,
	generateSummary: "generate-summary",
	recrawlLinkInitiated: SAVE_LINK_LAMBDA_NAMES.recrawlLinkInitiated,
	recrawlContentExtracted: "recrawl-content-extracted",
	filterEmailLinks: SAVE_LINK_LAMBDA_NAMES.filterEmailLinks,
	matchSmartReadlists: SAVE_LINK_LAMBDA_NAMES.matchSmartReadlists,
	checkUnreadSaves: SAVE_LINK_LAMBDA_NAMES.checkUnreadSaves,
} as const;

export const INBOX_DLQ_SOURCES = {
	extractEmailLinks: "inbox-extract-email-links",
	crawlEmailLinkPreview: "inbox-crawl-email-link-preview",
	confirmGmailForwarding: "inbox-confirm-gmail-forwarding",
	ingestGmailImport: "inbox-ingest-gmail-import",
	recrawlEmailIssueLinks: "inbox-recrawl-email-issue-links",
} as const;

export const MEDIA_BOOK_DLQ_SOURCES = {
	processBook: "media-book-process-book",
	inspectBook: "media-book-inspect-book",
} as const;

export const MEDIA_AUDIO_DLQ_SOURCES = {
	keepAudio: "media-audio-keep-audio",
	prepareTranscription: "media-audio-prepare-transcription",
	renderTranscript: "media-audio-render-transcript",
} as const;

export const GMAIL_HISTORY_IMPORT_DLQ_SOURCES = {
	pages: "gmail-history-import",
	outcomes: "gmail-history-import-outcomes",
	messageUpdates: "gmail-message-updates",
	markBackfill: "gmail-mark-backfill",
} as const;

type SqsQueueName<T extends string> = `${T}-q`;

type QueueNamesFor<Sources extends Record<string, string>> = {
	readonly [K in keyof Sources]: SqsQueueName<Sources[K]>;
};

export const SAVE_LINK_DLQ_SOURCE_QUEUES = {
	saveLinkCommand: `${SAVE_LINK_DLQ_SOURCES.saveLinkCommand}-q`,
	submitLink: `${SAVE_LINK_DLQ_SOURCES.submitLink}-q`,
	saveLinkRawHtmlCommand: `${SAVE_LINK_DLQ_SOURCES.saveLinkRawHtmlCommand}-q`,
	saveAnonymousLinkCommand: `${SAVE_LINK_DLQ_SOURCES.saveAnonymousLinkCommand}-q`,
	simpleCrawlUnsupportedPolicy: `${SAVE_LINK_DLQ_SOURCES.simpleCrawlUnsupportedPolicy}-q`,
	comprehensiveCrawlCommand: `${SAVE_LINK_DLQ_SOURCES.comprehensiveCrawlCommand}-q`,
	renderCrawlCommand: `${SAVE_LINK_DLQ_SOURCES.renderCrawlCommand}-q`,
	saveLinkRawPdfCommand: `${SAVE_LINK_DLQ_SOURCES.saveLinkRawPdfCommand}-q`,
	selectMostCompleteContent: `${SAVE_LINK_DLQ_SOURCES.selectMostCompleteContent}-q`,
	reselectAfterRemoval: `${SAVE_LINK_DLQ_SOURCES.reselectAfterRemoval}-q`,
	generateSummary: `${SAVE_LINK_DLQ_SOURCES.generateSummary}-q`,
	recrawlLinkInitiated: `${SAVE_LINK_DLQ_SOURCES.recrawlLinkInitiated}-q`,
	recrawlContentExtracted: `${SAVE_LINK_DLQ_SOURCES.recrawlContentExtracted}-q`,
	filterEmailLinks: `${SAVE_LINK_DLQ_SOURCES.filterEmailLinks}-q`,
	matchSmartReadlists: `${SAVE_LINK_DLQ_SOURCES.matchSmartReadlists}-q`,
	checkUnreadSaves: `${SAVE_LINK_DLQ_SOURCES.checkUnreadSaves}-q`,
} as const satisfies QueueNamesFor<typeof SAVE_LINK_DLQ_SOURCES>;

export const INBOX_DLQ_SOURCE_QUEUES = {
	extractEmailLinks: `${INBOX_DLQ_SOURCES.extractEmailLinks}-q`,
	crawlEmailLinkPreview: `${INBOX_DLQ_SOURCES.crawlEmailLinkPreview}-q`,
	confirmGmailForwarding: `${INBOX_DLQ_SOURCES.confirmGmailForwarding}-q`,
	ingestGmailImport: `${INBOX_DLQ_SOURCES.ingestGmailImport}-q`,
	recrawlEmailIssueLinks: `${INBOX_DLQ_SOURCES.recrawlEmailIssueLinks}-q`,
} as const satisfies QueueNamesFor<typeof INBOX_DLQ_SOURCES>;

export const MEDIA_BOOK_DLQ_SOURCE_QUEUES = {
	processBook: `${MEDIA_BOOK_DLQ_SOURCES.processBook}-q`,
	inspectBook: `${MEDIA_BOOK_DLQ_SOURCES.inspectBook}-q`,
} as const satisfies QueueNamesFor<typeof MEDIA_BOOK_DLQ_SOURCES>;

export const MEDIA_AUDIO_DLQ_SOURCE_QUEUES = {
	keepAudio: `${MEDIA_AUDIO_DLQ_SOURCES.keepAudio}-q`,
	prepareTranscription: `${MEDIA_AUDIO_DLQ_SOURCES.prepareTranscription}-q`,
	renderTranscript: `${MEDIA_AUDIO_DLQ_SOURCES.renderTranscript}-q`,
} as const satisfies QueueNamesFor<typeof MEDIA_AUDIO_DLQ_SOURCES>;

export const INSPECT_BOOK_TIMEOUT_SECONDS = 120;

export const GMAIL_HISTORY_IMPORT_DLQ_SOURCE_QUEUES = {
	pages: `${GMAIL_HISTORY_IMPORT_DLQ_SOURCES.pages}-q`,
	outcomes: `${GMAIL_HISTORY_IMPORT_DLQ_SOURCES.outcomes}-q`,
	messageUpdates: `${GMAIL_HISTORY_IMPORT_DLQ_SOURCES.messageUpdates}-q`,
	markBackfill: `${GMAIL_HISTORY_IMPORT_DLQ_SOURCES.markBackfill}-q`,
} as const satisfies QueueNamesFor<typeof GMAIL_HISTORY_IMPORT_DLQ_SOURCES>;
