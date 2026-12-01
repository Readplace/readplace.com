export const SEND_EPUB_PATH = "/send-epub";

export const SEND_EPUB_STATUS_QUERY = "send-status";

export const SEND_EPUB_DESTINATION_QUERY = "send-to";

export const SEND_EPUB_READY_QUERY = "send";

export const SEND_EPUB_STATUSES = ["sent", "rejected", "failed", "verify-email"] as const;

export type SendEpubStatus = (typeof SEND_EPUB_STATUSES)[number];
