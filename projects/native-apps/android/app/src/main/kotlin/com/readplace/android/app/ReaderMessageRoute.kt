package com.readplace.android.app

enum class ReaderMessageRoute {
	START_CAPTURE,
	START_AUTOMATIC_CAPTURE,
	MARK_READ,
	RECONCILE_STATUS,
	BOOK_PANEL_OPENED,
	BOOK_PANEL_CLOSED,
	IGNORE,
	;

	companion object {
		private const val CAPTURE_BLOCKED = "captureBlocked"
		private const val CAPTURE_AVAILABLE = "captureAvailable"
		private const val MARKED_READ = "markedRead"
		private const val STATUS_CHANGED = "statusChanged"
		private const val PANEL_OPENED = "bookPanelOpened"
		private const val PANEL_CLOSED = "bookPanelClosed"

		/** The one JavaScript interface name the reader bridge is registered under.
		 * The server's injected script posts to exactly this name, so a message
		 * arriving on any other channel is not ours to act on. */
		const val BRIDGE_NAME = "ReadplaceReader"

		const val CAPTURE_STARTED_SCRIPT = "document.dispatchEvent(new Event(\"readplace-capture-started\"))"

		const val CAPTURE_FAILED_SCRIPT = "document.dispatchEvent(new Event(\"readplace-capture-failed\"))"

		const val BOOK_PANEL_BACK_SCRIPT = "document.dispatchEvent(new Event(\"readplace-book-panel-back\"))"

		fun scriptOnBack(bookPanelOpen: Boolean): String? = if (bookPanelOpen) BOOK_PANEL_BACK_SCRIPT else null

		fun scriptAfterCapture(ending: CaptureEnding): String? =
			when (ending) {
				CaptureEnding.Copied -> null
				CaptureEnding.NotCopied -> CAPTURE_FAILED_SCRIPT
			}

		fun of(
			channelName: String,
			messageType: String?,
			captureInFlight: Boolean,
			alreadyMarkedRead: Boolean,
		): ReaderMessageRoute {
			if (channelName != BRIDGE_NAME) return IGNORE
			return when (messageType) {
				CAPTURE_AVAILABLE -> if (captureInFlight) IGNORE else START_AUTOMATIC_CAPTURE
				CAPTURE_BLOCKED -> if (captureInFlight) IGNORE else START_CAPTURE
				MARKED_READ -> if (alreadyMarkedRead) IGNORE else MARK_READ
				STATUS_CHANGED -> RECONCILE_STATUS
				PANEL_OPENED -> BOOK_PANEL_OPENED
				PANEL_CLOSED -> BOOK_PANEL_CLOSED
				else -> IGNORE
			}
		}
	}
}
